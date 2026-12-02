export interface PreparePrCheckoutInput {
  owner: string;
  repo: string;
  number: number;
  prUrl: string;
  baseSha: string;
  headSha: string;
  baseRef: string;
  headRef: string;
  reviewMode: "full" | "commit";
  commitSha: string | null;
  files: string[];
}

export interface PreparedPrCheckout {
  worktreePath: string;
  repoAccess: RepoAccessCheck;
}

export interface RepoAccessCheck {
  checkedAt: number;
  trackedFileCount: number;
  sampledFiles: string[];
  sparseCheckout: boolean;
}

export interface RepoGitQueueInfo {
  queued: boolean;
  waitedMs: number;
}

export interface WorktreeCleanupOptions {
  worktreesRoot?: string;
  gitCacheRoot?: string;
  maxUnusedMs?: number;
  now?: number;
  getPrState?: (prUrl: string) => Promise<PullRequestState | null>;
}

export type PullRequestState = "OPEN" | "CLOSED" | "MERGED";

export interface WorktreeCleanupError {
  worktreePath: string;
  message: string;
}

export interface WorktreeCleanupResult {
  scanned: number;
  removed: number;
  skipped: number;
  errors: WorktreeCleanupError[];
}

export interface PreparedCheckoutManifest {
  version: 1;
  owner: string;
  repo: string;
  number: number;
  prUrl: string;
  baseSha: string;
  headSha: string;
  baseRef: string;
  headRef: string;
  reviewMode: "full" | "commit";
  commitSha: string | null;
  files: string[];
  repoAccess: RepoAccessCheck;
  preparedAt: number;
  lastUsedAt?: number;
}
