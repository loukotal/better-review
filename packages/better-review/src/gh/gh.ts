import { Context, Effect, Layer } from "effect";

import type {
  PrInfo,
  PrState,
  PrStatus,
  CheckRun,
  ReviewState,
  CiStatus,
  SearchedPr,
  PRComment,
  PrCommit,
  ProjectSummary,
  ProjectBoard,
  ProjectBoardColumn,
  ProjectBoardItem,
  ProjectStatusField,
  ProjectGraphqlRateLimit,
} from "@better-review/shared";

import type { PrRevision } from "./diff-cache";
import { GhError } from "./errors";
import { ghProjectMethods, type MoveProjectItemParams } from "./projects";
import { ghPullRequestMethods } from "./pull-requests";
import type { AddCommentParams, AddReplyParams, RawIssueComment, RawPRComment } from "./schemas";

// The GhService is assembled from cohesive modules:
// - ./errors: GhError
// - ./schemas: runtime schemas and decoders for GitHub responses
// - ./transport: the `gh` process runner, pagination, PR URL parsing and the PR cache
// - ./pull-requests: PR reads and writes
// - ./projects: GitHub Projects v2 helpers and methods
export { GhError } from "./errors";
export type { MoveProjectItemParams } from "./projects";
export { buildUnifiedDiffFromPullFiles, isPullRequestDiffTooLarge } from "./pull-requests";
export {
  decodeGithubPrSearchResponse,
  decodeGithubReviewComments,
  decodeGithubReviewStatus,
  type AddCommentParams,
  type AddReplyParams,
  type RawIssueComment,
  type RawPRComment,
} from "./schemas";
export { setGhCommandRunnerForTests } from "./transport";

// Re-export shared types for convenience
export type {
  PrInfo,
  PrState,
  PrStatus,
  CheckRun,
  ReviewState,
  CiStatus,
  SearchedPr,
  PRComment,
  PrCommit,
  ProjectSummary,
  ProjectBoard,
  ProjectBoardColumn,
  ProjectBoardItem,
  ProjectStatusField,
  ProjectGraphqlRateLimit,
};

/** GhCli methods */
interface GhCli {
  getPrRevision: (prUrl: string, fresh?: boolean) => Effect.Effect<PrRevision, GhError>;
  getDiff: (urlOrNumber: string) => Effect.Effect<string, GhError, never>;
  getPrInfo: (urlOrNumber: string) => Effect.Effect<PrInfo, GhError, never>;
  getPrStatus: (urlOrNumber: string) => Effect.Effect<PrStatus, GhError, never>;
  listComments: (prUrl: string) => Effect.Effect<readonly RawPRComment[], GhError, never>;
  listIssueComments: (prUrl: string) => Effect.Effect<readonly RawIssueComment[], GhError, never>;
  addComment: (params: AddCommentParams) => Effect.Effect<RawPRComment, GhError, never>;
  replyToComment: (params: AddReplyParams) => Effect.Effect<RawPRComment, GhError, never>;
  getCurrentUser: () => Effect.Effect<string, GhError, never>;
  /** Get review thread node IDs and resolution state for a PR */
  getReviewThreads: (
    prUrl: string,
  ) => Effect.Effect<
    readonly { threadId: string; isResolved: boolean; commentNodeIds: string[] }[],
    GhError,
    never
  >;
  searchReviewRequested: () => Effect.Effect<readonly SearchedPr[], GhError, never>;
  listProjects: (owner: string) => Effect.Effect<readonly ProjectSummary[], GhError, never>;
  getProjectBoard: (
    owner: string,
    number: number,
    itemQuery?: string,
  ) => Effect.Effect<ProjectBoard, GhError, never>;
  moveProjectItem: (params: MoveProjectItemParams) => Effect.Effect<void, GhError, never>;
  getProjectGraphqlRateLimit: () => Effect.Effect<ProjectGraphqlRateLimit, GhError, never>;
  listCommits: (prUrl: string) => Effect.Effect<readonly PrCommit[], GhError, never>;
  getCommitDiff: (params: {
    owner: string;
    repo: string;
    sha: string;
  }) => Effect.Effect<string, GhError, never>;
  getPrCiStatus: (prUrl: string) => Effect.Effect<CiStatus | null, GhError, never>;
  getHeadSha: (prUrl: string, fresh?: boolean) => Effect.Effect<string, GhError, never>;
  getBaseSha: (prUrl: string) => Effect.Effect<string, GhError, never>;
  getHeadRef: (prUrl: string) => Effect.Effect<string, GhError, never>;
  getBaseRef: (prUrl: string) => Effect.Effect<string, GhError, never>;
  /** Fetch raw file content at a specific git ref. Returns null if file doesn't exist at that ref. */
  getFileContent: (params: {
    owner: string;
    repo: string;
    path: string;
    ref: string;
  }) => Effect.Effect<string | null, GhError, never>;
}

export type GhServiceApi = GhCli;

const ghCli: GhCli = {
  getPrRevision: ghPullRequestMethods.getPrRevision,
  getPrInfo: ghPullRequestMethods.getPrInfo,
  getDiff: ghPullRequestMethods.getDiff,
  getPrStatus: ghPullRequestMethods.getPrStatus,
  listComments: ghPullRequestMethods.listComments,
  listIssueComments: ghPullRequestMethods.listIssueComments,
  addComment: ghPullRequestMethods.addComment,
  replyToComment: ghPullRequestMethods.replyToComment,
  getCurrentUser: ghPullRequestMethods.getCurrentUser,
  getReviewThreads: ghPullRequestMethods.getReviewThreads,
  listCommits: ghPullRequestMethods.listCommits,
  getCommitDiff: ghPullRequestMethods.getCommitDiff,
  searchReviewRequested: ghPullRequestMethods.searchReviewRequested,
  listProjects: ghProjectMethods.listProjects,
  getProjectBoard: ghProjectMethods.getProjectBoard,
  moveProjectItem: ghProjectMethods.moveProjectItem,
  getProjectGraphqlRateLimit: ghProjectMethods.getProjectGraphqlRateLimit,
  getPrCiStatus: ghPullRequestMethods.getPrCiStatus,
  getHeadSha: ghPullRequestMethods.getHeadSha,
  getBaseSha: ghPullRequestMethods.getBaseSha,
  getHeadRef: ghPullRequestMethods.getHeadRef,
  getBaseRef: ghPullRequestMethods.getBaseRef,
  getFileContent: ghPullRequestMethods.getFileContent,
};

export type GhService = typeof ghCli;
export const GhService = Context.Service<GhService>("better-review/GhService");

export const GhServiceLive = Layer.succeed(GhService)(ghCli);
