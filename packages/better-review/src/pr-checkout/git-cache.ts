import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { runCommand } from "../command";
import { STORE_BASE_DIR } from "../store";
import {
  CHECKOUT_TIMEOUT_MS,
  HISTORY_TIMEOUT_MS,
  parseLines,
  pathExists,
  runGit,
  runRequired,
  safePathPart,
} from "./support";
import type { PreparePrCheckoutInput, RepoGitQueueInfo } from "./types";

const repoGitQueues = new Map<string, Promise<void>>();

export function githubRepoRemoteUrl(owner: string, repo: string, gitProtocol: string): string {
  if (gitProtocol.trim() === "ssh") {
    return `git@github.com:${owner}/${repo}.git`;
  }
  return `https://github.com/${owner}/${repo}.git`;
}

const GIT_PROTOCOL_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedGitProtocol: { value: string; expiresAt: number } | undefined;

async function getConfiguredGitHubRepoRemoteUrl(owner: string, repo: string): Promise<string> {
  if (cachedGitProtocol && Date.now() < cachedGitProtocol.expiresAt) {
    return githubRepoRemoteUrl(owner, repo, cachedGitProtocol.value);
  }

  const result = await runCommand("gh", ["config", "get", "git_protocol", "--host", "github.com"], {
    timeoutMs: CHECKOUT_TIMEOUT_MS,
  });
  const protocol = result.exitCode === 0 && !result.timedOut ? result.stdout : "https";
  cachedGitProtocol = { value: protocol, expiresAt: Date.now() + GIT_PROTOCOL_CACHE_TTL_MS };
  return githubRepoRemoteUrl(owner, repo, protocol);
}

export async function withRepoGitQueue<T>(
  repoGitDir: string,
  operation: (queue: RepoGitQueueInfo) => Promise<T>,
): Promise<T> {
  const queuedAt = Date.now();
  const queuedBehindAnotherOperation = repoGitQueues.has(repoGitDir);
  const previous = repoGitQueues.get(repoGitDir) ?? Promise.resolve();
  let release: () => void = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.catch(() => undefined).then(() => current);
  repoGitQueues.set(repoGitDir, queued);

  await previous.catch(() => undefined);
  const queue = {
    queued: queuedBehindAnotherOperation,
    waitedMs: Date.now() - queuedAt,
  };

  try {
    return await operation(queue);
  } finally {
    release();
    if (repoGitQueues.get(repoGitDir) === queued) {
      repoGitQueues.delete(repoGitDir);
    }
  }
}

export async function ensureBareRepo(
  owner: string,
  repo: string,
  repoGitDir: string,
): Promise<void> {
  const remoteUrl = await getConfiguredGitHubRepoRemoteUrl(owner, repo);

  if (!(await pathExists(repoGitDir))) {
    await mkdir(join(repoGitDir, ".."), { recursive: true });
    // Full commit history without trees: small, and merge bases always resolve locally.
    await runRequired(
      "gh",
      [
        "repo",
        "clone",
        `${owner}/${repo}`,
        repoGitDir,
        "--",
        "--bare",
        "--filter=tree:0",
        "--no-tags",
      ],
      undefined,
      HISTORY_TIMEOUT_MS,
    );
  }

  await runRequired("git", ["-C", repoGitDir, "remote", "set-url", "origin", remoteUrl]);
  await runRequired("git", ["-C", repoGitDir, "config", "remote.origin.promisor", "true"]);
  await runRequired("git", [
    "-C",
    repoGitDir,
    "config",
    "remote.origin.partialclonefilter",
    "blob:none",
  ]);
  await ensureFullCommitHistory(repoGitDir);
}

function baseRemoteRef(input: PreparePrCheckoutInput): string {
  return reviewBaseRef(input);
}

export function reviewBaseRef(input: Pick<PreparePrCheckoutInput, "number" | "headSha">): string {
  return `refs/better-review/pr-${input.number}-${input.headSha.slice(0, 12)}/base`;
}

function pullHeadRef(input: PreparePrCheckoutInput): string {
  return `refs/pull/${input.number}/head`;
}

function reviewHeadRef(input: Pick<PreparePrCheckoutInput, "number" | "headSha">): string {
  return `refs/better-review/pr-${input.number}-${input.headSha.slice(0, 12)}/head`;
}

/**
 * Review caches are shared by every review of a repository, so they must never be shallow.
 * A `--depth` or `--deepen` fetch rewrites the repository-wide shallow boundary, and one
 * review's fetch could then cut the history another review needs for its merge base.
 * Converts caches created by older versions, which cloned and fetched with `--depth`.
 */
export async function ensureFullCommitHistory(repoGitDir: string): Promise<void> {
  if (!(await isShallowRepository(repoGitDir))) return;

  // Commits only; trees and blobs are still fetched on demand for the commits a review uses.
  await runGit(
    repoGitDir,
    ["fetch", "--no-tags", "--filter=tree:0", "--unshallow", "origin", "HEAD"],
    HISTORY_TIMEOUT_MS,
  );
  if (!(await isShallowRepository(repoGitDir))) return;

  // Commits that are not reachable from the default branch, such as unmerged PR heads.
  const remaining = parseLines(await readFile(join(repoGitDir, "shallow"), "utf8"));
  await runGit(
    repoGitDir,
    ["fetch", "--no-tags", "--filter=tree:0", "--unshallow", "origin", ...remaining],
    HISTORY_TIMEOUT_MS,
  );
  if (await isShallowRepository(repoGitDir)) {
    throw new Error(`Could not fetch the full commit history for ${repoGitDir}`);
  }
}

async function hasCommit(repoGitDir: string, commitSha: string): Promise<boolean> {
  const result = await runCommand("git", [
    "-C",
    repoGitDir,
    "--no-lazy-fetch",
    "cat-file",
    "-e",
    `${commitSha}^{commit}`,
  ]);
  return result.exitCode === 0;
}

/** Points `ref` at `commitSha`, fetching `source` only when the commit is not cached yet. */
async function ensureRefAtCommit(
  repoGitDir: string,
  ref: string,
  commitSha: string,
  source: string,
): Promise<void> {
  if (await refMatchesCommit(repoGitDir, ref, commitSha)) return;

  if (await hasCommit(repoGitDir, commitSha)) {
    await runGit(repoGitDir, ["update-ref", ref, commitSha]);
  } else {
    await runGit(repoGitDir, [
      "fetch",
      "--no-tags",
      "--filter=blob:none",
      "origin",
      `+${source}:${ref}`,
    ]);
  }
}

async function refMatchesCommit(
  repoGitDir: string,
  ref: string,
  commitSha: string,
): Promise<boolean> {
  const result = await runCommand("git", [
    "-C",
    repoGitDir,
    "rev-parse",
    "--verify",
    `${ref}^{commit}`,
  ]);
  return result.exitCode === 0 && result.stdout.trim() === commitSha;
}

export function repoGitDirFor(input: Pick<PreparePrCheckoutInput, "owner" | "repo">): string {
  return join(
    STORE_BASE_DIR,
    "git-cache",
    "github",
    safePathPart(input.owner),
    `${safePathPart(input.repo)}.git`,
  );
}

export async function ensureBaseRef(
  repoGitDir: string,
  input: PreparePrCheckoutInput,
): Promise<void> {
  await ensureRefAtCommit(repoGitDir, baseRemoteRef(input), input.baseSha, input.baseSha);
  if (!(await refMatchesCommit(repoGitDir, baseRemoteRef(input), input.baseSha))) {
    throw new Error(`Fetched review base does not match recorded base ${input.baseSha}`);
  }
}

export async function fetchPullHeadBranch(
  repoGitDir: string,
  input: PreparePrCheckoutInput,
  localBranch: string,
): Promise<void> {
  const localBranchRef = `refs/heads/${localBranch}`;
  await ensureRefAtCommit(repoGitDir, localBranchRef, input.headSha, pullHeadRef(input));

  if (!(await refMatchesCommit(repoGitDir, localBranchRef, input.headSha))) {
    throw new Error(
      `Fetched PR head ${localBranchRef} does not match recorded head ${input.headSha}. Reload the PR before preparing its checkout.`,
    );
  }
}

async function hasMergeBase(repoGitDir: string, input: PreparePrCheckoutInput): Promise<boolean> {
  const result = await runCommand("git", [
    "-C",
    repoGitDir,
    "merge-base",
    baseRemoteRef(input),
    input.headSha,
  ]);

  return result.exitCode === 0 && result.stdout.trim().length > 0;
}

async function hasCommitParent(repoGitDir: string, commitSha: string): Promise<boolean> {
  const result = await runCommand("git", [
    "-C",
    repoGitDir,
    "rev-parse",
    "--verify",
    `${commitSha}^`,
  ]);

  return result.exitCode === 0 && result.stdout.trim().length > 0;
}

async function isShallowRepository(repoGitDir: string): Promise<boolean> {
  const result = await runCommand("git", [
    "-C",
    repoGitDir,
    "rev-parse",
    "--is-shallow-repository",
  ]);
  return result.exitCode === 0 && result.stdout.trim() === "true";
}

async function ensureFullPrHistory(repoGitDir: string, input: PreparePrCheckoutInput) {
  if (await hasMergeBase(repoGitDir, input)) return;

  // Only caches created before full history was required are missing it.
  await ensureFullCommitHistory(repoGitDir);
  await ensureBaseRef(repoGitDir, input);
  await ensureRefAtCommit(repoGitDir, reviewHeadRef(input), input.headSha, pullHeadRef(input));
  if (await hasMergeBase(repoGitDir, input)) return;

  throw new Error(
    `Could not find a merge base for ${baseRemoteRef(input)} and ${input.headSha}. The PR checkout cannot produce the canonical three-dot diff.`,
  );
}

async function ensureCommitReviewHistory(repoGitDir: string, input: PreparePrCheckoutInput) {
  if (!input.commitSha) return;
  if (await hasCommitParent(repoGitDir, input.commitSha)) return;

  await ensureFullCommitHistory(repoGitDir);
  await ensureRefAtCommit(repoGitDir, reviewHeadRef(input), input.headSha, pullHeadRef(input));
  if (await hasCommitParent(repoGitDir, input.commitSha)) return;

  throw new Error(
    `Could not fetch parent commit for ${input.commitSha}. The PR checkout cannot produce the canonical commit diff.`,
  );
}

export async function ensureReviewHistory(
  repoGitDir: string,
  input: PreparePrCheckoutInput,
): Promise<void> {
  if (input.reviewMode === "commit" && input.commitSha) {
    await ensureCommitReviewHistory(repoGitDir, input);
    return;
  }

  await ensureFullPrHistory(repoGitDir, input);
}

export function reviewDiffRange(input: PreparePrCheckoutInput, headRef = input.headSha): string {
  if (input.reviewMode === "commit" && input.commitSha) {
    return `${input.commitSha}^..${input.commitSha}`;
  }
  return `${reviewBaseRef(input)}...${headRef}`;
}

export async function ensureOfflineReviewDiff(
  repoGitDir: string,
  input: PreparePrCheckoutInput,
): Promise<void> {
  const range = reviewDiffRange(input);

  // Fast-path when blobs are already present locally; otherwise hydrate over network and re-verify.
  try {
    await runGit(repoGitDir, ["--no-lazy-fetch", "diff", "--no-ext-diff", "--stat", range]);
    return;
  } catch {
    await runGit(repoGitDir, ["diff", "--no-ext-diff", "--stat", range]);
    await runGit(repoGitDir, ["--no-lazy-fetch", "diff", "--no-ext-diff", "--stat", range]);
  }
}
