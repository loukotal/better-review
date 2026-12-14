import { Effect, Schema } from "effect";

import type { PrCommit, ReviewState, SearchedPr, CiStatus } from "@better-review/shared";

import { diffCache } from "./diff-cache";
import { GhError } from "./errors";
import { readAllReviewThreads } from "./review-threads";
import {
  GraphQLPrSchema,
  GraphQLSearchResponseSchema,
  IssueCommentSchema,
  parseJsonPreserve,
  PRCommentSchema,
  PrStatusSchema,
  PullRequestFileSchema,
  RawCommitSchema,
  SearchedPrSchema,
  decodeGithubReviewStatus,
  type AddCommentParams,
  type AddReplyParams,
  type PullRequestFile,
} from "./schemas";
import {
  getCachedPullRequest,
  getPrInfo,
  parseJsonUnknown,
  readAllPages,
  runGh,
  validatePrUrl,
} from "./transport";

const CURRENT_USER_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedCurrentUser: { login: string; expiresAt: number } | undefined;
let inFlightCurrentUser: Promise<string> | undefined;

const FILE_CONTENT_CACHE_MAX = 256;
const fileContentCache = new Map<string, string | null>();
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;

function isImmutableCommitSha(ref: string): boolean {
  return COMMIT_SHA_RE.test(ref);
}

const hasPatch = (file: PullRequestFile): file is PullRequestFile & { patch: string } =>
  typeof file.patch === "string" && file.patch.length > 0;

function buildUnifiedDiffForPullFile(file: PullRequestFile): string {
  const oldPath = file.previous_filename ?? file.filename;
  const newPath = file.filename;
  const lines: string[] = [`diff --git a/${oldPath} b/${newPath}`];

  if (file.status === "added") {
    lines.push("--- /dev/null", `+++ b/${newPath}`);
  } else if (file.status === "removed") {
    lines.push(`--- a/${oldPath}`, "+++ /dev/null");
  } else if (file.status === "renamed") {
    lines.push(
      `rename from ${oldPath}`,
      `rename to ${newPath}`,
      `--- a/${oldPath}`,
      `+++ b/${newPath}`,
    );
  } else {
    lines.push(`--- a/${oldPath}`, `+++ b/${newPath}`);
  }

  if (hasPatch(file)) {
    lines.push(file.patch.replace(/\n$/, ""));
  }

  return lines.join("\n");
}

export function buildUnifiedDiffFromPullFiles(files: readonly PullRequestFile[]): string {
  return files.map(buildUnifiedDiffForPullFile).join("\n");
}

export const isPullRequestDiffTooLarge = (cause: unknown): boolean => {
  const seen = new Set<unknown>();
  const stack = [cause];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined || current === null || seen.has(current)) continue;
    seen.add(current);

    const message = current instanceof Error ? current.message : String(current);
    if (
      message.includes("PullRequest.diff too_large") ||
      message.includes("diff exceeded the maximum number of files")
    ) {
      return true;
    }

    if (typeof current === "object" && "cause" in current) {
      stack.push((current as { cause?: unknown }).cause);
    }
  }

  return false;
};

const getDiffViaFilesApi = (urlOrNumber: string) =>
  Effect.gen(function* () {
    const { owner, repo, number } = yield* getPrInfo(urlOrNumber);
    const filesJson = yield* runGh(
      "api",
      `repos/${owner}/${repo}/pulls/${number}/files?per_page=100`,
      "--paginate",
      "--slurp",
    );
    const pages = yield* parseJsonPreserve(Schema.Array(Schema.Array(PullRequestFileSchema)))(
      filesJson,
    );
    const files = pages.flat();
    return buildUnifiedDiffFromPullFiles(files);
  });

/** Pull request reads and writes of the GhService. */
export const ghPullRequestMethods = {
  getPrInfo: (urlOrNumber: string) =>
    getPrInfo(urlOrNumber).pipe(
      Effect.mapError((cause) => new GhError({ command: "getPrInfo", cause })),
      Effect.withSpan("GhService.getPrInfo", { attributes: { urlOrNumber } }),
    ),

  getDiff: (urlOrNumber: string) =>
    Effect.gen(function* () {
      yield* validatePrUrl(urlOrNumber);
      return yield* runGh("pr", "diff", urlOrNumber).pipe(
        Effect.catch((cause) =>
          isPullRequestDiffTooLarge(cause) ? getDiffViaFilesApi(urlOrNumber) : Effect.fail(cause),
        ),
      );
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getDiff", cause })),
      Effect.withSpan("GhService.getDiff", { attributes: { urlOrNumber } }),
    ),

  getPrStatus: (urlOrNumber: string) =>
    Effect.gen(function* () {
      const { owner, repo, number } = yield* getPrInfo(urlOrNumber);

      // Status must be current, so always refetch; this also refreshes the shared PR cache.
      const pr = yield* getCachedPullRequest(urlOrNumber, { fresh: true });

      // Fetch the aggregate decision alongside checks, without another per-PR request.
      // Verify the head in the same response so a racing push cannot approve the viewed head.
      const reviewStatus = yield* runGh(
        "api",
        "graphql",
        "-f",
        `query=query($owner: String!, $repo: String!, $number: Int!) {
          viewer { login databaseId }
          repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
              headRefOid reviewDecision
              latestReviews(first: 100) { nodes { author { login } state commit { oid } } }
              reviewRequests(first: 100) {
                pageInfo { hasNextPage }
                nodes { requestedReviewer { __typename ... on User { login } } }
              }
              commits(last: 1) { nodes { commit {
                statusCheckRollup { contexts(first: 100) { nodes {
                  __typename ... on CheckRun { name status conclusion }
                } } }
              } } }
            }
          }
        }`,
        "-F",
        `owner=${owner}`,
        "-F",
        `repo=${repo}`,
        "-F",
        `number=${number}`,
      ).pipe(
        Effect.flatMap(parseJsonUnknown),
        Effect.flatMap((value) => Effect.try(() => decodeGithubReviewStatus(value, pr.head.sha))),
        Effect.catch(() =>
          Effect.succeed({ reviewDecision: null, viewerApproval: null, checks: [] }),
        ),
      );

      // Determine actual state (open/closed/merged)
      const state = pr.merged ? "merged" : pr.state;

      return Schema.decodeUnknownSync(PrStatusSchema)({
        state,
        draft: pr.draft,
        mergeable: pr.mergeable,
        title: pr.title,
        body: pr.body ?? "",
        author: pr.user.login,
        url: pr.html_url,
        headRef: pr.head.ref,
        ...reviewStatus,
      });
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getPrStatus", cause })),
      Effect.withSpan("GhService.getPrStatus", { attributes: { urlOrNumber } }),
    ),

  listComments: (urlOrNumber: string) =>
    Effect.gen(function* () {
      const { owner, repo, number } = yield* getPrInfo(urlOrNumber);
      return yield* readAllPages(
        `repos/${owner}/${repo}/pulls/${number}/comments`,
        PRCommentSchema,
      );
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getComments", cause })),
      Effect.withSpan("GhService.getComments", { attributes: { urlOrNumber } }),
    ),

  listIssueComments: (urlOrNumber: string) =>
    Effect.gen(function* () {
      const { owner, repo, number } = yield* getPrInfo(urlOrNumber);
      // PRs are issues in GitHub's API, so we use the issues endpoint for top-level comments
      return yield* readAllPages(
        `repos/${owner}/${repo}/issues/${number}/comments`,
        IssueCommentSchema,
      );
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getIssueComments", cause })),
      Effect.withSpan("GhService.getIssueComments", {
        attributes: { urlOrNumber },
      }),
    ),

  addComment: (params: AddCommentParams) =>
    Effect.gen(function* () {
      const { owner, repo, number } = yield* getPrInfo(params.prUrl);

      // Get the HEAD commit SHA
      const commitSha = (yield* runGh(
        "api",
        `repos/${owner}/${repo}/pulls/${number}`,
        "--jq",
        ".head.sha",
      )).trim();

      if (params.expectedHeadSha && params.expectedHeadSha !== commitSha)
        return yield* Effect.fail(
          new Error(
            "The PR head changed since this finding was reviewed. Reload and revalidate it before posting; your comment draft was preserved.",
          ),
        );

      const side = params.side ?? "RIGHT";
      const args = [
        "api",
        `repos/${owner}/${repo}/pulls/${number}/comments`,
        "-X",
        "POST",
        "-H",
        "Accept: application/vnd.github+json",
        "-f",
        `body=${params.body}`,
        "-f",
        `commit_id=${commitSha}`,
        "-f",
        `path=${params.filePath}`,
        "-F",
        `line=${params.line}`,
        "-f",
        `side=${side}`,
      ];

      if (params.startLine !== undefined && params.startLine !== params.line) {
        args.push(
          "-F",
          `start_line=${params.startLine}`,
          "-f",
          `start_side=${params.startSide ?? side}`,
        );
      }

      // Create a PR review comment
      const result = yield* runGh(...args);
      return yield* parseJsonPreserve(PRCommentSchema)(result);
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "addComment", cause })),
      Effect.withSpan("GhService.addComment", {
        attributes: {
          prUrl: params.prUrl,
          filePath: params.filePath,
          line: params.line,
        },
      }),
    ),

  replyToComment: (params: AddReplyParams) =>
    Effect.gen(function* () {
      const { owner, repo, number } = yield* getPrInfo(params.prUrl);

      // Use the dedicated reply endpoint
      const result = yield* runGh(
        "api",
        `repos/${owner}/${repo}/pulls/${number}/comments/${params.commentId}/replies`,
        "-X",
        "POST",
        "-H",
        "Accept: application/vnd.github+json",
        "-f",
        `body=${params.body}`,
      );
      return yield* parseJsonPreserve(PRCommentSchema)(result);
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "replyToComment", cause })),
      Effect.withSpan("GhService.replyToComment", {
        attributes: {
          prUrl: params.prUrl,
          commentId: params.commentId,
        },
      }),
    ),

  getCurrentUser: () =>
    Effect.gen(function* () {
      const now = Date.now();
      if (cachedCurrentUser && now < cachedCurrentUser.expiresAt) {
        return cachedCurrentUser.login;
      }
      if (!inFlightCurrentUser) {
        inFlightCurrentUser = Effect.runPromise(runGh("api", "user", "--jq", ".login"))
          .then((stdout) => {
            const login = stdout.trim();
            cachedCurrentUser = { login, expiresAt: Date.now() + CURRENT_USER_CACHE_TTL_MS };
            return login;
          })
          .finally(() => {
            inFlightCurrentUser = undefined;
          });
      }
      return yield* Effect.tryPromise({
        try: () => inFlightCurrentUser!,
        catch: (error) => (error instanceof Error ? error : new Error(String(error))),
      });
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getCurrentUser", cause })),
      Effect.withSpan("GhService.getCurrentUser"),
    ),

  getReviewThreads: (prUrl: string) =>
    Effect.gen(function* () {
      const { owner, repo, number } = yield* getPrInfo(prUrl);

      return yield* Effect.tryPromise({
        try: () =>
          readAllReviewThreads(
            async (query, variables) => {
              const args = ["api", "graphql", "-f", `query=${query}`];
              for (const [name, value] of Object.entries(variables))
                args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
              return JSON.parse(await Effect.runPromise(runGh(...args)));
            },
            { owner, repo, number: Number(number) },
          ),
        catch: (cause) => new GhError({ command: "getReviewThreads", cause }),
      });
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getReviewThreads", cause })),
      Effect.withSpan("GhService.getReviewThreads", { attributes: { prUrl } }),
    ),

  listCommits: (prUrl: string) =>
    Effect.gen(function* () {
      const { owner, repo, number } = yield* getPrInfo(prUrl);
      // Paginated, but GitHub itself caps this endpoint at 250 commits.
      const rawCommits = yield* readAllPages(
        `repos/${owner}/${repo}/pulls/${number}/commits`,
        RawCommitSchema,
      );

      return rawCommits.map((c) => ({
        sha: c.sha,
        message: c.commit.message,
        author: {
          login: c.author?.login ?? "unknown",
          avatar_url: c.author?.avatar_url ?? "",
        },
        date: c.commit.author.date,
      })) satisfies readonly PrCommit[];
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "listCommits", cause })),
      Effect.withSpan("GhService.listCommits", { attributes: { prUrl } }),
    ),

  getCommitDiff: (params: { owner: string; repo: string; sha: string }) =>
    diffCache
      .commit(
        params,
        runGh(
          "api",
          `repos/${params.owner}/${params.repo}/commits/${params.sha}`,
          "-H",
          "Accept: application/vnd.github.diff",
        ).pipe(Effect.mapError((cause) => new GhError({ command: "getCommitDiff", cause }))),
      )
      .pipe(
        Effect.withSpan("GhService.getCommitDiff", {
          attributes: { sha: params.sha },
        }),
      ),

  searchReviewRequested: () =>
    Effect.gen(function* () {
      // Get current user login
      const currentUser = (yield* runGh("api", "user", "--jq", ".login")).trim();

      // GraphQL query to get PRs with review state, CI status, and line counts
      const prFields = `
        number
        headRefOid
        reviewDecision
        title
        url
        isDraft
        createdAt
        additions
        deletions
        repository { name, nameWithOwner }
        author { login }
        reviews(last: 20) {
          nodes { author { login }, state }
        }

      `;

      const query = `
        query($requestedQuery: String!, $reviewedQuery: String!, $authoredQuery: String!) {
          requested: search(query: $requestedQuery, type: ISSUE, first: 100) {
            nodes {
              ... on PullRequest { ${prFields} }
            }
          }
          reviewed: search(query: $reviewedQuery, type: ISSUE, first: 100) {
            nodes {
              ... on PullRequest { ${prFields} }
            }
          }
          authored: search(query: $authoredQuery, type: ISSUE, first: 100) {
            nodes {
              ... on PullRequest { ${prFields} }
            }
          }
        }
      `;

      const result = yield* runGh(
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-f",
        "requestedQuery=is:pr is:open review-requested:@me",
        "-f",
        "reviewedQuery=is:pr is:open reviewed-by:@me",
        "-f",
        "authoredQuery=is:pr is:open author:@me",
      );
      const data = yield* parseJsonPreserve(GraphQLSearchResponseSchema)(result);

      type GraphQLPr = typeof GraphQLPrSchema.Type;

      // Helper to get user's latest review state
      const getMyReviewState = (pr: GraphQLPr): ReviewState => {
        const myReviews = pr.reviews.nodes.filter((r) => r.author.login === currentUser);
        if (myReviews.length === 0) return null;
        // Return the last review state
        return myReviews[myReviews.length - 1].state as ReviewState;
      };

      // Track which PRs came from which query
      const requestedUrls = new Set(
        data.data.requested.nodes.filter((pr): pr is GraphQLPr => pr !== null).map((pr) => pr.url),
      );

      // Helper to convert GraphQL PR to SearchedPr (ciStatus loaded lazily)
      const toSearchedPr = (pr: GraphQLPr) =>
        Schema.decodeUnknownSync(SearchedPrSchema)({
          number: pr.number,
          headRefOid: pr.headRefOid,
          reviewDecision: pr.reviewDecision ?? null,
          title: pr.title,
          url: pr.url,
          isDraft: pr.isDraft,
          createdAt: pr.createdAt,
          additions: pr.additions,
          deletions: pr.deletions,
          repository: pr.repository,
          author: pr.author,
          myReviewState: getMyReviewState(pr),
          isAuthor: pr.author.login === currentUser,
          reviewRequested: requestedUrls.has(pr.url),
          ciStatus: null, // Loaded lazily via /api/prs/ci-status
        });

      // Merge and deduplicate by URL
      const seen = new Set<string>();
      const merged: SearchedPr[] = [];

      for (const pr of data.data.requested.nodes) {
        if (pr && !seen.has(pr.url)) {
          seen.add(pr.url);
          merged.push(toSearchedPr(pr));
        }
      }

      for (const pr of data.data.reviewed.nodes) {
        if (pr && !seen.has(pr.url)) {
          seen.add(pr.url);
          merged.push(toSearchedPr(pr));
        }
      }

      for (const pr of data.data.authored.nodes) {
        if (pr && !seen.has(pr.url)) {
          seen.add(pr.url);
          merged.push(toSearchedPr(pr));
        }
      }

      // Sort by createdAt descending (newest first)
      merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      return merged;
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "searchReviewRequested", cause })),
      Effect.withSpan("GhService.searchReviewRequested"),
    ),

  getPrCiStatus: (prUrl: string) =>
    Effect.gen(function* () {
      const { owner, repo, number } = yield* getPrInfo(prUrl);

      // GraphQL query to get CI status for a single PR
      const query = `
        query($owner: String!, $repo: String!, $number: Int!) {
          repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
              commits(last: 1) {
                nodes {
                  commit {
                    statusCheckRollup {
                      state
                      contexts(first: 100) {
                        nodes {
                          __typename
                          ... on StatusContext { state }
                          ... on CheckRun { conclusion, status }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      `;

      const result = yield* runGh(
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-F",
        `owner=${owner}`,
        "-F",
        `repo=${repo}`,
        "-F",
        `number=${number}`,
      );
      type CiRollupPayload = {
        data?: {
          repository?: {
            pullRequest?: {
              commits?: {
                nodes?: Array<{
                  commit?: {
                    statusCheckRollup?: {
                      state: CiStatus["state"];
                      contexts?: {
                        nodes?: Array<
                          | { __typename: "StatusContext"; state: string }
                          | { __typename: "CheckRun"; conclusion: string | null; status: string }
                        >;
                      };
                    };
                  };
                }>;
              };
            };
          };
        };
      };
      const data = yield* Effect.sync(() => JSON.parse(result) as CiRollupPayload);

      const rollup =
        data?.data?.repository?.pullRequest?.commits?.nodes?.[0]?.commit?.statusCheckRollup;
      if (!rollup) return null;

      const contexts = rollup.contexts?.nodes ?? [];
      let passed = 0;
      const total = contexts.length;

      for (const ctx of contexts) {
        if (ctx.__typename === "StatusContext") {
          if (ctx.state === "SUCCESS") passed++;
        } else if (ctx.__typename === "CheckRun") {
          if (
            ctx.conclusion === "SUCCESS" ||
            ctx.conclusion === "NEUTRAL" ||
            ctx.conclusion === "SKIPPED"
          ) {
            passed++;
          }
        }
      }

      return {
        passed,
        total,
        state: rollup.state as CiStatus["state"],
      };
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getPrCiStatus", cause })),
      Effect.withSpan("GhService.getPrCiStatus", { attributes: { prUrl } }),
    ),

  getPrRevision: (prUrl: string, fresh = false) =>
    getCachedPullRequest(prUrl, { fresh }).pipe(
      Effect.map(({ head, base }) => ({
        headSha: head.sha,
        headRef: head.ref,
        baseSha: base.sha,
        baseRef: base.ref,
      })),
      Effect.mapError((cause) => new GhError({ command: "getPrRevision", cause })),
    ),

  getHeadSha: (prUrl: string, fresh = false) =>
    getCachedPullRequest(prUrl, { fresh }).pipe(
      Effect.map((pr) => pr.head.sha),
      Effect.mapError((cause) => new GhError({ command: "getHeadSha", cause })),
      Effect.withSpan("GhService.getHeadSha", { attributes: { prUrl } }),
    ),

  getBaseSha: (prUrl: string) =>
    getCachedPullRequest(prUrl).pipe(
      Effect.map((pr) => pr.base.sha),
      Effect.mapError((cause) => new GhError({ command: "getBaseSha", cause })),
      Effect.withSpan("GhService.getBaseSha", { attributes: { prUrl } }),
    ),

  getHeadRef: (prUrl: string) =>
    getCachedPullRequest(prUrl).pipe(
      Effect.map((pr) => pr.head.ref),
      Effect.mapError((cause) => new GhError({ command: "getHeadRef", cause })),
      Effect.withSpan("GhService.getHeadRef", { attributes: { prUrl } }),
    ),

  getBaseRef: (prUrl: string) =>
    getCachedPullRequest(prUrl).pipe(
      Effect.map((pr) => pr.base.ref),
      Effect.mapError((cause) => new GhError({ command: "getBaseRef", cause })),
      Effect.withSpan("GhService.getBaseRef", { attributes: { prUrl } }),
    ),

  getFileContent: (params: { owner: string; repo: string; path: string; ref: string }) =>
    Effect.gen(function* () {
      const cacheKey = isImmutableCommitSha(params.ref)
        ? `${params.owner}/${params.repo}@${params.ref}:${params.path}`
        : null;
      if (cacheKey && fileContentCache.has(cacheKey)) {
        const cached = fileContentCache.get(cacheKey)!;
        fileContentCache.delete(cacheKey);
        fileContentCache.set(cacheKey, cached);
        return cached;
      }

      const result = yield* runGh(
        "api",
        `repos/${params.owner}/${params.repo}/contents/${params.path}?ref=${params.ref}`,
        "-H",
        "Accept: application/vnd.github.raw+json",
      ).pipe(Effect.catch(() => Effect.succeed(null)));

      if (cacheKey) {
        if (fileContentCache.size >= FILE_CONTENT_CACHE_MAX) {
          const oldestKey = fileContentCache.keys().next().value;
          if (oldestKey !== undefined) fileContentCache.delete(oldestKey);
        }
        fileContentCache.set(cacheKey, result);
      }
      return result;
    }).pipe(
      Effect.mapError((cause) => new GhError({ command: "getFileContent", cause })),
      Effect.withSpan("GhService.getFileContent", {
        attributes: { path: params.path, ref: params.ref },
      }),
    ),
};
