import { access, readdir } from "node:fs/promises";
import { resolve, sep } from "node:path";

import { runCommand } from "../command";

export const CHECKOUT_TIMEOUT_MS = Number(process.env.BETTER_REVIEW_CHECKOUT_TIMEOUT_MS ?? 120_000);
// Converting an old shallow cache or cloning full commit history can take longer than a
// normal checkout step, but only happens once per repository.
export const HISTORY_TIMEOUT_MS = Number(process.env.BETTER_REVIEW_HISTORY_TIMEOUT_MS ?? 600_000);
const GIT_LOCK_RETRY_ATTEMPTS = Number(process.env.BETTER_REVIEW_GIT_LOCK_RETRY_ATTEMPTS ?? 20);
const GIT_LOCK_RETRY_DELAY_MS = Number(process.env.BETTER_REVIEW_GIT_LOCK_RETRY_DELAY_MS ?? 250);
export const WORKTREE_MAX_UNUSED_MS = Number(
  process.env.BETTER_REVIEW_WORKTREE_MAX_UNUSED_MS ??
    Number(process.env.BETTER_REVIEW_WORKTREE_MAX_UNUSED_DAYS ?? 3) * 24 * 60 * 60 * 1000,
);
export const WORKTREE_CLEANUP_INTERVAL_MS = Number(
  process.env.BETTER_REVIEW_WORKTREE_CLEANUP_INTERVAL_MS ?? 6 * 60 * 60 * 1000,
);

export function safePathPart(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!safe) throw new Error(`Invalid repository path segment: ${value}`);
  return safe;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export function getErrnoCode(error: unknown): string | undefined {
  let current = error;

  while (current && typeof current === "object") {
    const record = current as { code?: unknown; cause?: unknown; error?: unknown };
    if (typeof record.code === "string") return record.code;
    current = record.cause ?? record.error;
  }

  return undefined;
}

export async function readDirSafe(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (getErrnoCode(error) === "ENOENT") return [];
    throw error;
  }
}

export function isPathInside(parent: string, child: string): boolean {
  const root = resolve(parent);
  const target = resolve(child);
  return target === root || target.startsWith(`${root}${sep}`);
}

export function parseNullSeparatedList(value: string): string[] {
  return value.split("\0").filter(Boolean);
}

function isGitLockError(message: string): boolean {
  return (
    message.includes(".lock") &&
    message.includes("File exists") &&
    message.includes("Another git process")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runRequired(
  command: string,
  args: string[],
  cwd?: string,
  timeoutMs = CHECKOUT_TIMEOUT_MS,
): Promise<string> {
  for (let attempt = 0; attempt <= GIT_LOCK_RETRY_ATTEMPTS; attempt += 1) {
    const result = await runCommand(command, args, { cwd, timeoutMs });
    if (result.timedOut) {
      throw new Error(`${command} ${args.join(" ")} timed out after ${timeoutMs}ms`);
    }
    if (result.exitCode === 0) {
      return result.stdout;
    }

    const output = result.stderr || result.stdout;
    if (command === "git" && isGitLockError(output) && attempt < GIT_LOCK_RETRY_ATTEMPTS) {
      await sleep(GIT_LOCK_RETRY_DELAY_MS);
      continue;
    }

    throw new Error(`${command} ${args.join(" ")} failed: ${output}`);
  }

  throw new Error(`${command} ${args.join(" ")} failed`);
}

export async function runWorktreeGit(worktreePath: string, args: string[]): Promise<string> {
  return runRequired("git", ["-C", worktreePath, ...args]);
}

export async function runGit(
  repoGitDir: string,
  args: string[],
  timeoutMs?: number,
): Promise<string> {
  return runRequired("git", ["-C", repoGitDir, ...args], undefined, timeoutMs);
}

export function parseLines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
