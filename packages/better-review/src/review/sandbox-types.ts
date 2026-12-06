import { readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { STORE_BASE_DIR } from "../store";

export interface FileStat {
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  size: number;
  mtime?: unknown;
}

export interface SubmissionSandbox {
  cwd: string;
  exec(
    command: string,
    options?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  /** Trusted repository inspection: no login/startup files and a clean, controlled environment. */
  execStructured(
    command: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  readFile(path: string): Promise<string>;
  readLines(path: string, offset: number, limit: number, signal?: AbortSignal): Promise<string>;
  readFileBuffer(path: string): Promise<Uint8Array>;
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  stat(path: string): Promise<FileStat>;
  readdir(path: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  /** Releases its own resources when it rejects; `endSubmission` is only called after success. */
  beginSubmission(): Promise<void>;
  endSubmission(): Promise<void>;
}

export interface WorktreeIdentity {
  owner: string;
  repo: string;
  number: number;
  headSha: string;
  worktreePath: string;
}

export const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;

export const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The shared Git directory a prepared worktree links to; it must live in Better Review's cache. */
export async function linkedGitRoot(worktreePath: string): Promise<string> {
  const gitFile = await readFile(path.join(worktreePath, ".git"), "utf8");
  const match = /^gitdir:\s*(.+)\s*$/m.exec(gitFile);
  if (!match?.[1])
    throw new Error(`Prepared worktree has no linked Git directory: ${worktreePath}`);

  const gitDir = path.resolve(worktreePath, match[1]);
  const marker = `${path.sep}worktrees${path.sep}`;
  const markerIndex = gitDir.lastIndexOf(marker);
  if (markerIndex < 0) throw new Error(`Unexpected linked Git directory: ${gitDir}`);

  const root = await realpath(gitDir.slice(0, markerIndex));
  const expectedRoot = path.join(STORE_BASE_DIR, "git-cache", "github");
  if (!isInside(expectedRoot, root)) {
    throw new Error(`Linked Git directory is outside Better Review's cache: ${root}`);
  }
  return root;
}

export function assertLineRange(offset: number, limit: number): void {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 2000
  )
    throw new Error("Invalid file line range");
}

/** Slices numbered lines inside the sandbox, so neither the whole file nor unlimited lines leave it. */
export function readLinesCommand(file: string, offset: number, limit: number): string {
  return `awk -v start=${offset} -v count=${limit} 'BEGIN { budget=20000 } NR >= start { text=NR ": " $0; size=length(text)+1; if(size > budget) { print substr(text,1,budget); print "[Read output truncated; request a narrower range]"; exit } print text; budget-=size; if (++n >= count) exit }' ${quote(file)}`;
}
