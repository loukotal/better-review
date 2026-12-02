import { lstat, open, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import { runCommand } from "../command";
import { STORE_BASE_DIR } from "../store";
import { repoGitDirFor, reviewDiffRange } from "./git-cache";
import {
  CHECKOUT_TIMEOUT_MS,
  getErrnoCode,
  parseLines,
  parseNullSeparatedList,
  pathExists,
  runWorktreeGit,
  safePathPart,
} from "./support";
import type { PreparePrCheckoutInput, RepoAccessCheck } from "./types";

export async function getWorktreeHead(worktreePath: string): Promise<string | null> {
  if (!(await pathExists(join(worktreePath, ".git")))) return null;

  const result = await runCommand(
    "git",
    ["-C", worktreePath, "rev-parse", "--is-inside-work-tree", "HEAD"],
    { timeoutMs: CHECKOUT_TIMEOUT_MS },
  );
  if (result.exitCode !== 0 || result.timedOut) return null;
  const [insideWorktree, head] = parseLines(result.stdout);
  return insideWorktree === "true" && head ? head : null;
}

export async function ensureWorktreeConfig(worktreePath: string): Promise<void> {
  if (!(await pathExists(join(worktreePath, ".git")))) return;

  const worktreeConfig = (
    await runWorktreeGit(worktreePath, [
      "config",
      "--bool",
      "--default=false",
      "--get",
      "extensions.worktreeConfig",
    ])
  ).trim();
  if (worktreeConfig !== "true") return;

  // With worktreeConfig enabled, linked worktrees inherit the bare cache's core.bare.
  // Override it only for this checkout; the shared repository must stay bare.
  await runWorktreeGit(worktreePath, ["config", "--worktree", "core.bare", "false"]);
}

export function preparedWorktreePath(
  input: Pick<PreparePrCheckoutInput, "owner" | "repo" | "number" | "headSha">,
): string {
  return join(
    STORE_BASE_DIR,
    "worktrees",
    "github",
    safePathPart(input.owner),
    safePathPart(input.repo),
    `pr-${input.number}-${input.headSha.slice(0, 12)}`,
  );
}

export function localPrBranchName(input: PreparePrCheckoutInput): string {
  return safePathPart(`pr-${input.number}-${input.headRef}-${input.headSha.slice(0, 12)}`);
}

/**
 * Cheap check, without network access, that a previously prepared checkout can still serve
 * the reviewer: the worktree is on the reviewed head and the canonical diff resolves.
 */
export async function isPreparedCheckoutUsable(input: PreparePrCheckoutInput): Promise<boolean> {
  if ((await getWorktreeHead(preparedWorktreePath(input))) !== input.headSha) return false;

  const result = await runCommand(
    "git",
    [
      "-C",
      repoGitDirFor(input),
      "--no-lazy-fetch",
      "diff",
      "--no-ext-diff",
      "--stat",
      reviewDiffRange(input),
    ],
    { timeoutMs: CHECKOUT_TIMEOUT_MS },
  );
  // --stat reads every changed file, so missing blobs fail here rather than in the sandbox.
  return !result.timedOut && result.exitCode === 0;
}

function resolveWorktreePath(worktreePath: string, file: string): string {
  const root = resolve(worktreePath);
  const absolutePath = resolve(root, file);
  if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
    throw new Error(`Tracked file escapes worktree: ${file}`);
  }
  return absolutePath;
}

function selectAccessCandidateFiles(
  trackedFiles: string[],
  changedFiles: string[],
  sampleLimit = 32,
): string[] {
  const tracked = new Set(trackedFiles);
  const changed = new Set(changedFiles);
  const candidates = [
    ...changedFiles.filter((file) => tracked.has(file)),
    ...trackedFiles.filter((file) => !changed.has(file)),
    trackedFiles[0],
    trackedFiles[Math.floor(trackedFiles.length / 2)],
    trackedFiles[trackedFiles.length - 1],
  ].filter((file): file is string => Boolean(file));

  return [...new Set(candidates)].slice(0, sampleLimit);
}

async function readFileSample(worktreePath: string, file: string): Promise<boolean> {
  const path = resolveWorktreePath(worktreePath, file);
  const stats = await lstat(path);
  if (!stats.isFile()) return false;

  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(1);
    await handle.read(buffer, 0, buffer.length, 0);
    return true;
  } finally {
    await handle.close();
  }
}

async function isSparseCheckoutEnabled(worktreePath: string): Promise<boolean> {
  const result = await runCommand("git", [
    "-C",
    worktreePath,
    "config",
    "--bool",
    "core.sparseCheckout",
  ]);

  return result.exitCode === 0 && result.stdout.trim() === "true";
}

export async function verifyWorktreeAccess(
  worktreePath: string,
  input: PreparePrCheckoutInput,
): Promise<RepoAccessCheck> {
  const root = (await runWorktreeGit(worktreePath, ["rev-parse", "--show-toplevel"])).trim();
  if ((await realpath(root)) !== (await realpath(worktreePath))) {
    throw new Error(`Reviewer worktree root mismatch: expected ${worktreePath}, got ${root}`);
  }

  const trackedFiles = parseNullSeparatedList(
    await runWorktreeGit(worktreePath, ["ls-files", "-z"]),
  );
  if (trackedFiles.length === 0) {
    throw new Error("Reviewer worktree has no tracked files");
  }

  const sparseCheckout = await isSparseCheckoutEnabled(worktreePath);
  if (sparseCheckout) {
    throw new Error("Reviewer worktree is sparse; full repository access is not available");
  }

  const candidateFiles = selectAccessCandidateFiles(trackedFiles, input.files);
  const sampledFiles: string[] = [];
  for (const file of candidateFiles) {
    if (sampledFiles.length >= 8) break;
    try {
      if (await readFileSample(worktreePath, file)) {
        sampledFiles.push(file);
      }
    } catch (error) {
      const code = getErrnoCode(error);
      if (code !== "ENOENT" && code !== "EISDIR") {
        throw error;
      }
    }
  }

  if (sampledFiles.length === 0) {
    throw new Error("Reviewer worktree has no readable regular file samples");
  }

  return {
    checkedAt: Date.now(),
    trackedFileCount: trackedFiles.length,
    sampledFiles,
    sparseCheckout,
  };
}
