import { Effect, Schema } from "effect";

import { viewerApprovalForReview } from "@better-review/shared";

// ============================================================================
// Schemas (for runtime validation - types come from @better-review/shared)
// ============================================================================

export const parseJsonPreserve =
  <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  (json: string): Effect.Effect<S["Type"]> =>
    Effect.sync(() => Schema.decodeUnknownSync(schema)(JSON.parse(json)));

const UserSchema = Schema.Struct({
  login: Schema.String,
  avatar_url: Schema.String,
});

// Raw comment from GitHub API (without canEdit which is added by the router)
export const PRCommentSchema = Schema.Struct({
  id: Schema.Number,
  node_id: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  original_line: Schema.NullOr(Schema.Number),
  side: Schema.Literals(["LEFT", "RIGHT"]),
  body: Schema.String,
  html_url: Schema.String,
  user: UserSchema,
  created_at: Schema.String,
  updated_at: Schema.optional(Schema.String),
  commit_id: Schema.optional(Schema.String),
  original_commit_id: Schema.optional(Schema.String),
  in_reply_to_id: Schema.optional(Schema.Number),
});
/** Raw PR comment from GitHub API (without canEdit) */
export type RawPRComment = typeof PRCommentSchema.Type;
/** Keep REST modification evidence through decoding for causal outbox retirement. */
export const decodeGithubReviewComments = Schema.decodeUnknownSync(Schema.Array(PRCommentSchema));

// Issue comments (top-level PR conversation comments)
export const IssueCommentSchema = Schema.Struct({
  id: Schema.Number,
  body: Schema.String,
  html_url: Schema.String,
  user: UserSchema,
  created_at: Schema.String,
  updated_at: Schema.String,
});
/** Raw issue comment from GitHub API (without canEdit) */
export type RawIssueComment = typeof IssueCommentSchema.Type;

export interface AddCommentParams {
  expectedHeadSha?: string;
  prUrl: string;
  filePath: string;
  line: number;
  body: string;
  side?: "LEFT" | "RIGHT";
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
}

export interface AddReplyParams {
  prUrl: string;
  commentId: number;
  body: string;
}

const PrStateSchema = Schema.Literals(["open", "closed", "merged"]);

const CheckRunSchema = Schema.Struct({
  name: Schema.String,
  status: Schema.Literals(["queued", "in_progress", "completed", "pending"]),
  conclusion: Schema.NullOr(
    Schema.Literals([
      "success",
      "failure",
      "neutral",
      "cancelled",
      "skipped",
      "timed_out",
      "action_required",
    ]),
  ),
});

const ReviewDecisionSchema = Schema.NullOr(
  Schema.Literals(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"]),
);

export const PrStatusSchema = Schema.Struct({
  reviewContext: Schema.optional(
    Schema.Struct({
      actor: Schema.Struct({ id: Schema.Number, login: Schema.String }),
      headSha: Schema.String,
    }),
  ),
  reviewDecision: Schema.optional(ReviewDecisionSchema),
  viewerApproval: Schema.optional(
    Schema.NullOr(Schema.Struct({ login: Schema.String, commitSha: Schema.String })),
  ),
  state: PrStateSchema,
  draft: Schema.Boolean,
  mergeable: Schema.NullOr(Schema.Boolean),
  title: Schema.String,
  body: Schema.String,
  author: Schema.String,
  url: Schema.String,
  headRef: Schema.String,
  checks: Schema.Array(CheckRunSchema),
});

const ReviewStateSchema = Schema.NullOr(
  Schema.Literals(["PENDING", "APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"]),
);

const RepositorySchema = Schema.Struct({
  name: Schema.String,
  nameWithOwner: Schema.String,
});

const AuthorSchema = Schema.Struct({
  login: Schema.String,
});

const CiStatusSchema = Schema.Struct({
  passed: Schema.Number,
  total: Schema.Number,
  state: Schema.Literals(["SUCCESS", "FAILURE", "PENDING", "EXPECTED", "ERROR", "NEUTRAL"]),
});

export const SearchedPrSchema = Schema.Struct({
  reviewDecision: Schema.optional(ReviewDecisionSchema),
  number: Schema.Number,
  headRefOid: Schema.String,
  title: Schema.String,
  url: Schema.String,
  repository: RepositorySchema,
  author: AuthorSchema,
  createdAt: Schema.String,
  isDraft: Schema.Boolean,
  myReviewState: ReviewStateSchema,
  isAuthor: Schema.Boolean,
  reviewRequested: Schema.Boolean,
  additions: Schema.Number,
  deletions: Schema.Number,
  ciStatus: Schema.NullOr(CiStatusSchema),
});

// ============================================================================
// Internal API Response Schemas
// ============================================================================

// Schema for the pull request API response
export const PullRequestSchema = Schema.Struct({
  state: Schema.String,
  draft: Schema.Boolean,
  mergeable: Schema.NullOr(Schema.Boolean),
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  user: Schema.Struct({ login: Schema.String }),
  merged: Schema.Boolean,
  html_url: Schema.String,
  head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
  base: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
});
export type PullRequest = typeof PullRequestSchema.Type;

// Schema for raw commit from listCommits API
export const RawCommitSchema = Schema.Struct({
  sha: Schema.String,
  commit: Schema.Struct({
    message: Schema.String,
    author: Schema.Struct({ date: Schema.String }),
  }),
  author: Schema.NullOr(
    Schema.Struct({
      login: Schema.String,
      avatar_url: Schema.String,
    }),
  ),
});

export const PullRequestFileSchema = Schema.Struct({
  filename: Schema.String,
  status: Schema.String,
  previous_filename: Schema.optional(Schema.NullOr(Schema.String)),
  patch: Schema.optional(Schema.NullOr(Schema.String)),
});
export type PullRequestFile = typeof PullRequestFileSchema.Type;

// Schema for GraphQL PR in searchReviewRequested
const GraphQLReviewSchema = Schema.Struct({
  author: Schema.Struct({ login: Schema.String }),
  state: Schema.String,
});

export const GraphQLPrSchema = Schema.Struct({
  reviewDecision: Schema.optional(ReviewDecisionSchema),
  number: Schema.Number,
  headRefOid: Schema.String,
  title: Schema.String,
  url: Schema.String,
  isDraft: Schema.Boolean,
  createdAt: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  repository: Schema.Struct({
    name: Schema.String,
    nameWithOwner: Schema.String,
  }),
  author: Schema.Struct({ login: Schema.String }),
  reviews: Schema.Struct({ nodes: Schema.Array(GraphQLReviewSchema) }),
});

export const GraphQLSearchResponseSchema = Schema.Struct({
  data: Schema.Struct({
    requested: Schema.Struct({
      nodes: Schema.Array(Schema.NullOr(GraphQLPrSchema)),
    }),
    reviewed: Schema.Struct({
      nodes: Schema.Array(Schema.NullOr(GraphQLPrSchema)),
    }),
    authored: Schema.Struct({
      nodes: Schema.Array(Schema.NullOr(GraphQLPrSchema)),
    }),
  }),
});

export const decodeGithubPrSearchResponse = Schema.decodeUnknownSync(GraphQLSearchResponseSchema);

const GithubReviewStatusSchema = Schema.Struct({
  data: Schema.Struct({
    viewer: Schema.optional(
      Schema.Struct({
        login: Schema.String,
        databaseId: Schema.optional(Schema.NullOr(Schema.Number)),
      }),
    ),
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            headRefOid: Schema.String,
            reviewDecision: Schema.optional(ReviewDecisionSchema),
            reviewRequests: Schema.optional(
              Schema.NullOr(
                Schema.Struct({
                  pageInfo: Schema.optional(
                    Schema.NullOr(Schema.Struct({ hasNextPage: Schema.Boolean })),
                  ),
                  nodes: Schema.optional(
                    Schema.NullOr(
                      Schema.Array(
                        Schema.NullOr(
                          Schema.Struct({
                            requestedReviewer: Schema.NullOr(
                              Schema.Struct({
                                __typename: Schema.String,
                                login: Schema.optional(Schema.String),
                              }),
                            ),
                          }),
                        ),
                      ),
                    ),
                  ),
                }),
              ),
            ),
            latestReviews: Schema.optional(
              Schema.Struct({
                nodes: Schema.Array(
                  Schema.Struct({
                    author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
                    state: Schema.String,
                    commit: Schema.NullOr(Schema.Struct({ oid: Schema.String })),
                  }),
                ),
              }),
            ),
            commits: Schema.Struct({
              nodes: Schema.Array(
                Schema.Struct({
                  commit: Schema.Struct({
                    statusCheckRollup: Schema.NullOr(
                      Schema.Struct({
                        contexts: Schema.Struct({
                          nodes: Schema.Array(
                            Schema.Union([
                              Schema.Struct({
                                __typename: Schema.Literal("CheckRun"),
                                name: Schema.String,
                                status: Schema.String,
                                conclusion: Schema.NullOr(Schema.String),
                              }),
                              Schema.Struct({ __typename: Schema.Literal("StatusContext") }),
                            ]),
                          ),
                        }),
                      }),
                    ),
                  }),
                }),
              ),
            }),
          }),
        ),
      }),
    ),
  }),
});

export function decodeGithubReviewStatus(value: unknown, expectedHeadSha: string) {
  const { data } = Schema.decodeUnknownSync(GithubReviewStatusSchema)(value);
  const pr = data.repository?.pullRequest;
  if (!pr || pr.headRefOid !== expectedHeadSha)
    return { reviewDecision: null, viewerApproval: null, checks: [] };
  const ownReview = pr.latestReviews?.nodes.find(
    (review) => review.author?.login === data.viewer?.login,
  );
  // Only a complete set of known user requests can rule out a renewed request.
  // Team membership is unknown here; never guess that a team request excludes the viewer.
  const requests = pr.reviewRequests;
  return {
    ...(data.viewer?.databaseId &&
    Number.isSafeInteger(data.viewer.databaseId) &&
    data.viewer.databaseId > 0
      ? {
          reviewContext: {
            actor: { id: data.viewer.databaseId, login: data.viewer.login },
            headSha: pr.headRefOid,
          },
        }
      : {}),
    reviewDecision: pr.reviewDecision ?? null,
    viewerApproval: data.viewer
      ? viewerApprovalForReview({
          login: data.viewer.login,
          headSha: expectedHeadSha,
          latest: ownReview
            ? { state: ownReview.state, commitSha: ownReview.commit?.oid ?? null }
            : undefined,
          requests:
            requests?.pageInfo && requests.nodes
              ? {
                  complete: !requests.pageInfo.hasNextPage,
                  items: requests.nodes.map((request) => ({
                    kind: request?.requestedReviewer?.__typename === "User" ? "user" : "unknown",
                    name:
                      request?.requestedReviewer?.__typename === "User"
                        ? (request.requestedReviewer.login ?? "")
                        : "",
                  })),
                }
              : undefined,
        })
      : null,
    checks: Schema.decodeUnknownSync(Schema.Array(CheckRunSchema))(
      (pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [])
        .filter((context) => context.__typename === "CheckRun")
        .map((check) => ({
          name: check.name,
          status: ["WAITING", "REQUESTED"].includes(check.status)
            ? "pending"
            : check.status.toLowerCase(),
          conclusion:
            check.conclusion === "STARTUP_FAILURE"
              ? "failure"
              : check.conclusion === "STALE"
                ? "cancelled"
                : (check.conclusion?.toLowerCase() ?? null),
        })),
    ),
  };
}
