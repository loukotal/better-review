/**
 * Review sandbox built on the operating system's own sandbox instead of a microVM:
 * Seatbelt (`sandbox-exec`) on macOS and bubblewrap (`bwrap`) on Linux.
 *
 * Opt in with `BETTER_REVIEW_SANDBOX=native`. Commands run on the host kernel, so isolation is
 * weaker than Microsandbox's VM, but nothing has to be downloaded or booted. The policy matches
 * the microVM's: no network, the review worktree and its Git directory read-only, writes only to
 * a per-conversation scratch directory, and no access to the user's home directory (credentials,
 * SSH keys, tokens) beyond those paths.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { STORE_BASE_DIR } from "../store";
import { BoundedOutput } from "./bounded-output";
import { measure, startMeasurement } from "./metrics";
import {
  assertLineRange,
  DEFAULT_COMMAND_TIMEOUT_MS,
  type FileStat,
  isInside,
  linkedGitRoot,
  quote,
  readLinesCommand,
  type SubmissionSandbox,
  type WorktreeIdentity,
} from "./sandbox-types";

/** Where conversations' scratch directories live (outside every worktree). */
export const NATIVE_SCRATCH_ROOT = path.join(STORE_BASE_DIR, "sandbox-scratch");

/** Host tool locations. Homebrew first on macOS so `git` doesn't hit the Xcode shim. */
const SANDBOX_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

export interface JailSpec {
  /** Read-only paths (the worktree and its Git directory). */
  readable: string[];
  /** The one writable path (this conversation's scratch). */
  writable: string;
  cwd: string;
  argv: string[];
}

/** Turns a command into the program and arguments that run it confined. */
export type Jail = (spec: JailSpec) => { file: string; args: string[] };

// ---------------------------------------------------------------------------------------------
// macOS: Seatbelt
// ---------------------------------------------------------------------------------------------

function sbplString(value: string): string {
  if (/["\\\p{Cc}]/u.test(value)) throw new Error(`Unsupported sandbox path: ${value}`);
  return `"${value}"`;
}

/**
 * The Seatbelt policy. Rules are evaluated last-match-wins: reads are allowed broadly (system
 * libraries, the dyld cache, Homebrew/Xcode tools), then denied for every home directory,
 * external volume and per-user temp/cache directory, then re-allowed for the review paths only.
 * Network and IPC to other services (LaunchServices, AppleEvents, pasteboard) stay denied, so a
 * command can neither connect out nor ask another process to.
 */
export function seatbeltProfile(spec: Pick<JailSpec, "readable" | "writable">, home = homedir()) {
  const subpaths = (paths: string[]) => paths.map((p) => `(subpath ${sbplString(p)})`).join(" ");
  const privateDirs = [
    "/Users",
    "/Volumes",
    "/private/var/folders",
    "/private/var/root",
    "/private/tmp",
  ];
  if (!privateDirs.some((d) => isInside(d, home))) privateDirs.push(home);
  return `(version 1)
(deny default)
(allow process-fork)
(allow process-exec)
(allow signal (target same-sandbox))
(allow process-info* (target same-sandbox))
(allow sysctl-read)
(allow file-read*)
(deny file-read* ${subpaths(privateDirs)})
(allow file-read* ${subpaths([...spec.readable, spec.writable])})
(allow file-read-metadata)
(allow file-write* ${subpaths([spec.writable])})
(allow file-read* file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center"))
`;
}

export const seatbeltJail: Jail = (spec) => ({
  file: "/usr/bin/sandbox-exec",
  args: ["-p", seatbeltProfile(spec), ...spec.argv],
});

// ---------------------------------------------------------------------------------------------
// Linux: bubblewrap
// ---------------------------------------------------------------------------------------------

/**
 * A fresh mount namespace with only system directories, the review paths and scratch, plus new
 * network/PID/IPC namespaces. Home directories don't exist inside it at all.
 */
export const bubblewrapJail: Jail = (spec) => {
  const args = ["--unshare-all", "--die-with-parent", "--new-session", "--ro-bind", "/usr", "/usr"];
  for (const dir of ["/bin", "/sbin", "/lib", "/lib64", "/lib32"]) {
    try {
      const target = spawnSync("readlink", [dir], { encoding: "utf8" }).stdout.trim();
      if (target) args.push("--symlink", target, dir);
      else if (existsSync(dir)) args.push("--ro-bind", dir, dir);
    } catch {
      // Missing on this distribution.
    }
  }
  for (const file of [
    "/etc/ld.so.cache",
    "/etc/passwd",
    "/etc/group",
    "/etc/nsswitch.conf",
    "/etc/localtime",
    "/etc/gitconfig",
  ])
    args.push("--ro-bind-try", file, file);
  args.push("--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp");
  for (const p of spec.readable) args.push("--ro-bind", p, p);
  args.push("--bind", spec.writable, spec.writable, "--chdir", spec.cwd, "--", ...spec.argv);
  return { file: "bwrap", args };
};

export function platformJail(): Jail {
  if (process.platform === "darwin") return seatbeltJail;
  if (process.platform === "linux") return bubblewrapJail;
  throw new Error(`BETTER_REVIEW_SANDBOX=native is not supported on ${process.platform}`);
}

// ---------------------------------------------------------------------------------------------
// Running commands
// ---------------------------------------------------------------------------------------------

interface Running {
  pid: number;
  kill(): void;
}

function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

async function runJailed(
  jail: Jail,
  spec: JailSpec,
  env: Record<string, string>,
  options: { timeoutMs: number; signal?: AbortSignal },
  active: Set<Running>,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  options.signal?.throwIfAborted();
  const { file, args } = jail(spec);
  const child = spawn(file, args, {
    cwd: spec.cwd,
    env,
    // Its own process group, so a timeout or abort kills everything it started.
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = new BoundedOutput();
  const stderr = new BoundedOutput();
  child.stdout.on("data", (chunk: Buffer) => stdout.append(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.append(chunk));
  const running: Running = { pid: child.pid ?? 0, kill: () => child.pid && killGroup(child.pid) };
  active.add(running);
  const abort = () => running.kill();
  const timeout = setTimeout(abort, options.timeoutMs);
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    const exitCode = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve(code ?? (signal ? 128 + 9 : 1)));
    });
    measure("sandbox.output.bytes", stdout.totalBytes + stderr.totalBytes);
    return { stdout: stdout.text(), stderr: stderr.text(), exitCode };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    active.delete(running);
  }
}

// ---------------------------------------------------------------------------------------------
// The sandbox
// ---------------------------------------------------------------------------------------------

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function nativeScratchRoot(conversationId: string): string {
  return path.join(NATIVE_SCRATCH_ROOT, hash(conversationId).slice(0, 24));
}

/** Resolves `value` against `cwd`, following symlinks, and requires the result inside `roots`. */
async function confined(roots: string[], cwd: string, value: string, what: string) {
  const resolved = path.resolve(cwd, value);
  if (!roots.some((root) => isInside(root, resolved)))
    throw new Error(`Sandbox ${what} are restricted to the review worktree: ${resolved}`);
  // A symlink inside the worktree must not lead out of it.
  let real: string;
  try {
    real = await realpath(resolved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    real = path.join(await realpath(path.dirname(resolved)), path.basename(resolved));
  }
  if (!roots.some((root) => isInside(root, real)))
    throw new Error(`Sandbox ${what} are restricted to the review worktree: ${resolved}`);
  return real;
}

export async function createNativeSandbox(
  identity: WorktreeIdentity,
  conversationId: string,
  jail: Jail = platformJail(),
): Promise<SubmissionSandbox> {
  const worktree = await realpath(identity.worktreePath);
  const gitRoot = await linkedGitRoot(worktree);
  await mkdir(NATIVE_SCRATCH_ROOT, { recursive: true });
  const baseScratch = path.join(
    await realpath(NATIVE_SCRATCH_ROOT),
    path.basename(nativeScratchRoot(conversationId)),
  );
  let scratch = path.join(baseScratch, randomUUID());
  const active = new Set<Running>();
  const readable = [worktree, gitRoot];
  const readRoots = () => [worktree, gitRoot, baseScratch];

  const run = async (
    command: string,
    options: { cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {},
    trusted = false,
  ) => {
    const timeoutMs = Math.min(
      options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
      DEFAULT_COMMAND_TIMEOUT_MS,
    );
    const cwd = await confined(readRoots(), worktree, options.cwd ?? worktree, "reads");
    const done = startMeasurement("sandbox.exec");
    try {
      // A clean environment: nothing from the server (API keys, tokens) reaches the command.
      const env: Record<string, string> = trusted
        ? { PATH: SANDBOX_PATH, HOME: scratch, TMPDIR: scratch, LC_ALL: "C" }
        : {
            PATH: SANDBOX_PATH,
            HOME: scratch,
            TMPDIR: scratch,
            GIT_CONFIG_GLOBAL: path.join(baseScratch, "gitconfig"),
          };
      // Trusted inspection skips login/startup files; the agent's shell gets a login shell
      // whose HOME is disposable scratch.
      const argv = ["/bin/sh", trusted ? "-c" : "-lc", command];
      return await runJailed(
        jail,
        { readable, writable: baseScratch, cwd, argv },
        env,
        { timeoutMs, signal: options.signal },
        active,
      );
    } finally {
      done();
    }
  };

  const killAll = () => {
    for (const running of active) running.kill();
    active.clear();
  };

  const writable = (value: string) => confined([baseScratch], worktree, value, "writes");

  const driver: Omit<SubmissionSandbox, "cwd" | "beginSubmission" | "endSubmission"> = {
    exec: (command, options) => run(command, options),
    execStructured: (command, options) => run(command, options, true),
    async readLines(value, offset, limit, signal) {
      assertLineRange(offset, limit);
      const file = await confined(readRoots(), worktree, value, "reads");
      const done = startMeasurement("sandbox.read");
      try {
        const result = await driver.execStructured(readLinesCommand(file, offset, limit), {
          signal,
        });
        if (result.exitCode !== 0) throw new Error(result.stderr || "Could not read file");
        return result.stdout;
      } finally {
        done();
      }
    },
    readFile: async (value) =>
      readFile(await confined(readRoots(), worktree, value, "reads"), "utf8"),
    readFileBuffer: async (value) =>
      readFile(await confined(readRoots(), worktree, value, "reads")),
    async writeFile(value, content) {
      const target = await writable(value);
      const existing = await lstat(target).catch(() => undefined);
      if (existing?.isSymbolicLink())
        throw new Error(`Refusing to write through a symlink: ${value}`);
      await writeFile(target, content);
    },
    async stat(value) {
      const resolved = path.resolve(worktree, value);
      // lstat semantics: confine the containing directory, then describe the entry itself.
      const parent = await confined(readRoots(), worktree, path.dirname(resolved), "reads");
      const target = path.join(parent, path.basename(resolved));
      if (!readRoots().some((root) => isInside(root, target)))
        throw new Error(`Sandbox reads are restricted to the review worktree: ${resolved}`);
      const s = await lstat(target);
      const result: FileStat = {
        isFile: s.isFile(),
        isDirectory: s.isDirectory(),
        isSymbolicLink: s.isSymbolicLink(),
        size: s.size,
        mtime: s.mtime,
      };
      return result;
    },
    async readdir(value) {
      return readdir(await confined(readRoots(), worktree, value, "reads"));
    },
    async exists(value) {
      try {
        await stat(await confined(readRoots(), worktree, value, "reads"));
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    },
    async mkdir(value, options) {
      const resolved = path.resolve(worktree, value);
      if (!isInside(baseScratch, resolved))
        throw new Error(`Sandbox writes are restricted to submission scratch: ${resolved}`);
      // Confine the deepest existing ancestor so a symlink can't redirect the new directories.
      let existing = resolved;
      while (!existsSync(existing)) existing = path.dirname(existing);
      await confined([baseScratch], worktree, existing, "writes");
      await mkdir(resolved, { recursive: options?.recursive ?? false });
    },
    async rm(value, options) {
      const resolved = path.resolve(worktree, value);
      if (!isInside(baseScratch, resolved) || resolved === baseScratch)
        throw new Error(`Sandbox writes are restricted to submission scratch: ${resolved}`);
      const parent = await confined([baseScratch], worktree, path.dirname(resolved), "writes");
      // rm removes a symlink itself, never what it points to.
      await rm(path.join(parent, path.basename(resolved)), {
        recursive: options?.recursive ?? false,
        force: options?.force ?? false,
      });
    },
  };

  return {
    ...driver,
    cwd: worktree,
    async beginSubmission() {
      const done = startMeasurement("sandbox.setup");
      try {
        killAll();
        await rm(baseScratch, { recursive: true, force: true });
        scratch = path.join(baseScratch, randomUUID());
        await mkdir(scratch, { recursive: true, mode: 0o700 });
        await writeFile(path.join(baseScratch, "gitconfig"), `[safe]\n\tdirectory = ${worktree}\n`);
      } finally {
        done();
      }
    },
    async endSubmission() {
      const done = startMeasurement("sandbox.cleanup");
      try {
        killAll();
        await rm(baseScratch, { recursive: true, force: true });
      } finally {
        done();
      }
    },
  };
}

/**
 * Fails fast (like the Microsandbox runtime check) when the OS sandbox is unavailable or doesn't
 * confine as expected: commands must run, and the network and home directory must be off limits.
 */
export async function checkNativeSandbox(jail: Jail = platformJail()): Promise<void> {
  await mkdir(NATIVE_SCRATCH_ROOT, { recursive: true });
  const scratch = path.join(await realpath(NATIVE_SCRATCH_ROOT), `check-${randomUUID()}`);
  await mkdir(scratch, { recursive: true });
  const cleanup = [scratch];
  try {
    // A file in the user's data directory, outside every path the sandbox may read.
    const canary = path.join(
      path.dirname(await realpath(NATIVE_SCRATCH_ROOT)),
      `sandbox-canary-${randomUUID()}`,
    );
    await writeFile(canary, "secret\n");
    cleanup.push(canary);
    const probe = [
      "git --version >/dev/null || { echo 'git is not available inside the sandbox'; exit 10; }",
      `echo ok > ${quote(path.join(scratch, "probe"))} || { echo 'scratch is not writable'; exit 11; }`,
      `if cat ${quote(canary)} >/dev/null 2>&1; then echo 'files outside the review are readable'; exit 12; fi`,
      `if [ -n "$(ls -A ${quote(homedir())} 2>/dev/null | grep -vx '.local')" ]; then echo 'the home directory is listable'; exit 14; fi`,
      "if command -v curl >/dev/null && curl -s -m 3 -o /dev/null https://example.com; then echo 'network is reachable'; exit 13; fi",
      "echo sandbox-ok",
    ].join("\n");
    const result = await runJailed(
      jail,
      { readable: [], writable: scratch, cwd: scratch, argv: ["/bin/sh", "-c", probe] },
      { PATH: SANDBOX_PATH, HOME: scratch, TMPDIR: scratch },
      { timeoutMs: 30_000 },
      new Set(),
    );
    if (result.exitCode !== 0 || !result.stdout.includes("sandbox-ok"))
      throw new Error(
        `The native review sandbox failed its self-check: ${(result.stdout + result.stderr).trim() || `exit ${result.exitCode}`}`,
      );
  } finally {
    for (const p of cleanup) await rm(p, { recursive: true, force: true });
  }
}

/** Removes scratch left by a previous server run (no processes outlive their sandbox). */
export async function cleanupNativeScratch(): Promise<void> {
  await rm(NATIVE_SCRATCH_ROOT, { recursive: true, force: true });
}
