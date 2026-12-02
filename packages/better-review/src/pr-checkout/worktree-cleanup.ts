import { join } from "node:path";

import { runCommand } from "../command";
import { removeMicrosandboxForWorktree } from "../review/microsandbox";
import { STORE_BASE_DIR } from "../store";
import { withRepoGitQueue } from "./git-cache";
import {
  CHECKOUT_TIMEOUT_MS,
  WORKTREE_MAX_UNUSED_MS,
  isPathInside,
  parseNullSeparatedList,
  pathExists,
  readDirSafe,
  runGit,
  safePathPart,
} from "./support";
import type {
  PreparedCheckoutManifest,
  PullRequestState,
  WorktreeCleanupOptions,
  WorktreeCleanupResult,
} from "./types";
import { checkoutLastUsedAt, readCheckoutManifest } from "./worktree-manifest";

async function listPreparedWorktrees(worktreesRoot: string): Promise<string[]> {
  const worktrees: string[] = [];

  for (const owner of await readDirSafe(worktreesRoot)) {
    if (!owner.isDirectory()) continue;
    const ownerPath = join(worktreesRoot, owner.name);

    for (const repo of await readDirSafe(ownerPath)) {
      if (!repo.isDirectory()) continue;
      const repoPath = join(ownerPath, repo.name);

      for (const worktree of await readDirSafe(repoPath)) {
        if (!worktree.isDirectory()) continue;
        worktrees.push(join(repoPath, worktree.name));
      }
    }
  }

  return worktrees;
}

function repoGitDirForManifest(gitCacheRoot: string, manifest: PreparedCheckoutManifest): string {
  return join(gitCacheRoot, safePathPart(manifest.owner), `${safePathPart(manifest.repo)}.git`);
}

async function getWorktreeRemovalBlocker(worktreePath: string): Promise<string | null> {
  const result = await runCommand("git", [
    "-C",
    worktreePath,
    "status",
    "--porcelain",
    "-z",
    "--untracked-files=all",
  ]);
  if (result.exitCode !== 0 || result.timedOut) {
    return `git status failed: ${result.stderr || result.stdout || "unknown error"}`;
  }

  for (const entry of parseNullSeparatedList(result.stdout)) {
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const file = entry.slice(3);
    if (status === "??" && (file === ".better-review" || file.startsWith(".better-review/"))) {
      continue;
    }
    return `worktree has local changes: ${entry}`;
  }

  return null;
}

async function removePreparedWorktree(repoGitDir: string, worktreePath: string): Promise<void> {
  await removeMicrosandboxForWorktree(worktreePath);
  await runGit(repoGitDir, ["worktree", "remove", "--force", worktreePath]);
  await runGit(repoGitDir, ["worktree", "prune"]);
}

async function getGitHubPrState(prUrl: string): Promise<PullRequestState | null> {
  const result = await runCommand(
    "gh",
    ["pr", "view", prUrl, "--json", "state", "--jq", ".state"],
    { timeoutMs: CHECKOUT_TIMEOUT_MS },
  );
  if (result.exitCode !== 0 || result.timedOut) return null;

  const state = result.stdout.trim();
  return state === "OPEN" || state === "CLOSED" || state === "MERGED" ? state : null;
}

export async function cleanupExpiredWorktrees(
  options: WorktreeCleanupOptions = {},
): Promise<WorktreeCleanupResult> {
  const worktreesRoot = options.worktreesRoot ?? join(STORE_BASE_DIR, "worktrees", "github");
  const gitCacheRoot = options.gitCacheRoot ?? join(STORE_BASE_DIR, "git-cache", "github");
  const maxUnusedMs = options.maxUnusedMs ?? WORKTREE_MAX_UNUSED_MS;
  const now = options.now ?? Date.now();
  const getPrState = options.getPrState ?? getGitHubPrState;
  const prStates = new Map<string, Promise<PullRequestState | null>>();
  const result: WorktreeCleanupResult = { scanned: 0, removed: 0, skipped: 0, errors: [] };

  for (const worktreePath of await listPreparedWorktrees(worktreesRoot)) {
    result.scanned += 1;

    try {
      if (!isPathInside(worktreesRoot, worktreePath)) {
        result.skipped += 1;
        continue;
      }

      const manifest = await readCheckoutManifest(worktreePath);
      if (!manifest) {
        result.skipped += 1;
        continue;
      }

      const unusedMs = now - checkoutLastUsedAt(manifest);
      if (unusedMs < maxUnusedMs) {
        let statePromise = prStates.get(manifest.prUrl);
        if (!statePromise) {
          statePromise = getPrState(manifest.prUrl);
          prStates.set(manifest.prUrl, statePromise);
        }
        if ((await statePromise) !== "MERGED") {
          result.skipped += 1;
          continue;
        }
      }

      const repoGitDir = repoGitDirForManifest(gitCacheRoot, manifest);
      if (!(await pathExists(repoGitDir))) {
        result.errors.push({
          worktreePath,
          message: `cached git repository is missing: ${repoGitDir}`,
        });
        continue;
      }

      await withRepoGitQueue(repoGitDir, async () => {
        const blocker = await getWorktreeRemovalBlocker(worktreePath);
        if (blocker) {
          result.skipped += 1;
          return;
        }

        await removePreparedWorktree(repoGitDir, worktreePath);
        result.removed += 1;
      });
    } catch (error) {
      result.errors.push({
        worktreePath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return result;
}
