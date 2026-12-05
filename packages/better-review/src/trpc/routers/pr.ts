import { parsePatchFiles } from "@pierre/diffs";
import { Effect } from "effect";
import { z } from "zod";

import { GhService } from "../../gh/gh";
import { PrCheckoutService } from "../../pr-checkout";
import { getOrGenerateReadingDiff } from "../../reading-diff";
import { router, publicProcedure, runEffect } from "../index";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Per-call timing and error logs for the PR page load endpoints. */
function logPrLoad(endpoint: string, startTime: number) {
  const timed =
    (label: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.tap(() =>
          Effect.log(`[${endpoint}] ${label} completed in ${Date.now() - startTime}ms`),
        ),
        Effect.tapError((error) =>
          Effect.logError(
            `[${endpoint}] ${label} failed after ${Date.now() - startTime}ms: ${errorMessage(error)}`,
          ),
        ),
      );

  const optional =
    <B>(label: string, fallback: B) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      timed(label)(effect).pipe(Effect.orElseSucceed((): A | B => fallback));

  return { timed, optional };
}

export const prRouter = router({
  // =========================================================================
  // Read Operations
  // =========================================================================

  diff: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const gh = yield* GhService;
        return { diff: yield* gh.getDiff(input.url) };
      }),
    ),
  ),

  info: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const gh = yield* GhService;
        return yield* gh.getPrInfo(input.url);
      }),
    ),
  ),

  status: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const gh = yield* GhService;
        return yield* gh.getPrStatus(input.url);
      }),
    ),
  ),

  commits: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const gh = yield* GhService;
        return { commits: yield* gh.listCommits(input.url) };
      }),
    ),
  ),

  commitDiff: publicProcedure
    .input(z.object({ url: z.string(), sha: z.string() }))
    .query(({ input }) =>
      runEffect(
        Effect.gen(function* () {
          const gh = yield* GhService;
          const { owner, repo } = yield* gh.getPrInfo(input.url);
          const diff = yield* gh.getCommitDiff({ owner, repo, sha: input.sha });
          return { diff, sha: input.sha };
        }),
      ),
    ),

  readingDiff: publicProcedure
    .input(
      z.object({
        url: z.string(),
        sha: z.string().min(7).max(64).optional(),
        force: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) =>
      runEffect(
        Effect.gen(function* () {
          const gh = yield* GhService;
          const checkout = yield* PrCheckoutService;
          const pr = yield* gh.getPrInfo(input.url);
          const [headSha, baseSha, headRef, baseRef] = yield* Effect.all(
            [
              gh.getHeadSha(input.url),
              gh.getBaseSha(input.url),
              gh.getHeadRef(input.url),
              gh.getBaseRef(input.url),
            ],
            { concurrency: "unbounded" },
          );
          let diff: string;
          if (input.sha) {
            diff = yield* gh.getCommitDiff({ owner: pr.owner, repo: pr.repo, sha: input.sha });
          } else {
            diff = yield* gh.getDiff(input.url);
          }
          const files = parsePatchFiles(diff)
            .flatMap((patch) => patch.files)
            .map((file) => file.name);

          return yield* Effect.tryPromise({
            try: () =>
              getOrGenerateReadingDiff(diff, {
                force: input.force,
                sourceHeadSha: input.sha ?? headSha,
                prepareRepository: async () => {
                  const prepared = await Effect.runPromise(
                    checkout.prepare({
                      owner: pr.owner,
                      repo: pr.repo,
                      number: Number(pr.number),
                      prUrl: input.url,
                      baseSha,
                      headSha,
                      baseRef,
                      headRef,
                      reviewMode: input.sha ? "commit" : "full",
                      commitSha: input.sha ?? null,
                      files,
                    }),
                  );
                  return prepared.worktreePath;
                },
              }),
            catch: (error) => (error instanceof Error ? error : new Error(String(error))),
          });
        }),
      ),
    ),

  commitDiffsBatch: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const gh = yield* GhService;
        const { owner, repo } = yield* gh.getPrInfo(input.url);
        const commits = yield* gh.listCommits(input.url);

        const diffs = yield* Effect.all(
          commits.map((commit) =>
            gh.getCommitDiff({ owner, repo, sha: commit.sha }).pipe(
              Effect.map((diff) => ({ sha: commit.sha, diff })),
              Effect.catch(() => Effect.succeed({ sha: commit.sha, diff: null })),
            ),
          ),
          { concurrency: 5 },
        );

        return {
          diffs: Object.fromEntries(diffs.map((d) => [d.sha, d.diff])),
        };
      }),
    ),
  ),

  comments: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const gh = yield* GhService;
        const [comments, currentUser, threads] = yield* Effect.all(
          [gh.listComments(input.url), gh.getCurrentUser(), gh.getReviewThreads(input.url)],
          { concurrency: "unbounded" },
        );

        // Build maps from comment node_id -> isResolved and threadId
        const resolvedByNodeId = new Map<string, boolean>();
        const threadIdByNodeId = new Map<string, string>();
        for (const thread of threads) {
          for (const nodeId of thread.commentNodeIds) {
            resolvedByNodeId.set(nodeId, thread.isResolved);
            threadIdByNodeId.set(nodeId, thread.threadId);
          }
        }

        return {
          comments: comments.map((c) => ({
            ...c,
            canEdit: c.user.login === currentUser,
            isResolved: resolvedByNodeId.get(c.node_id),
            threadId: threadIdByNodeId.get(c.node_id),
            threadMetadataStatus: threadIdByNodeId.has(c.node_id)
              ? ("available" as const)
              : ("unknown" as const),
          })),
        };
      }),
    ),
  ),

  issueComments: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const gh = yield* GhService;
        const [comments, currentUser] = yield* Effect.all(
          [gh.listIssueComments(input.url), gh.getCurrentUser()],
          { concurrency: "unbounded" },
        );
        return {
          comments: comments.map((c) => ({
            ...c,
            canEdit: c.user.login === currentUser,
          })),
        };
      }),
    ),
  ),

  /** Data needed to render the PR page; the page waits for this. */
  core: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const startTime = Date.now();
        const log = logPrLoad("pr.core", startTime);
        const gh = yield* GhService;

        const headBefore = yield* gh
          .getHeadSha(input.url, true)
          .pipe(Effect.orElseSucceed(() => null));
        const [diff, info, commits] = yield* Effect.all(
          [
            gh.getDiff(input.url).pipe(log.timed("getDiff")),
            gh.getPrInfo(input.url).pipe(log.timed("getPrInfo")),
            gh.listCommits(input.url).pipe(log.optional("listCommits", [])),
          ],
          { concurrency: "unbounded" },
        );

        yield* Effect.log(`[pr.core] DONE url=${input.url} total=${Date.now() - startTime}ms`);
        const [headAfter, comparisonBaseSha] = yield* Effect.all(
          [
            gh.getHeadSha(input.url, true).pipe(Effect.orElseSucceed(() => null)),
            gh.getBaseSha(input.url).pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: "unbounded" },
        );
        return {
          diff,
          info,
          commits,
          headSha: headBefore === headAfter ? headAfter : null,
          comparisonBaseSha,
        };
      }),
    ),
  ),

  /**
   * Data the page fills in after it renders. Each part fails on its own and comes back as
   * null, so a slow or failing GitHub call does not block or break the rest.
   */
  extras: publicProcedure.input(z.object({ url: z.string() })).query(({ input }) =>
    runEffect(
      Effect.gen(function* () {
        const startTime = Date.now();
        const log = logPrLoad("pr.extras", startTime);
        const gh = yield* GhService;

        const [comments, issueComments, status, currentUser, threads] = yield* Effect.all(
          [
            gh.listComments(input.url).pipe(log.optional("listComments", null)),
            gh.listIssueComments(input.url).pipe(log.optional("listIssueComments", null)),
            gh.getPrStatus(input.url).pipe(log.optional("getPrStatus", null)),
            gh.getCurrentUser().pipe(log.optional("getCurrentUser", null)),
            gh.getReviewThreads(input.url).pipe(log.optional("getReviewThreads", null)),
          ],
          { concurrency: 4 },
        );

        yield* Effect.log(`[pr.extras] DONE url=${input.url} total=${Date.now() - startTime}ms`);

        // Build maps from comment node_id -> isResolved and threadId
        const resolvedByNodeId = new Map<string, boolean>();
        const threadIdByNodeId = new Map<string, string>();
        for (const thread of threads ?? []) {
          for (const nodeId of thread.commentNodeIds) {
            resolvedByNodeId.set(nodeId, thread.isResolved);
            threadIdByNodeId.set(nodeId, thread.threadId);
          }
        }

        return {
          comments:
            comments?.map((c) => ({
              ...c,
              canEdit: c.user.login === currentUser,
              isResolved: resolvedByNodeId.get(c.node_id),
              threadId: threadIdByNodeId.get(c.node_id),
              threadMetadataStatus: threadIdByNodeId.has(c.node_id)
                ? ("available" as const)
                : ("unknown" as const),
            })) ?? null,
          issueComments:
            issueComments?.map((c) => ({
              ...c,
              canEdit: c.user.login === currentUser,
            })) ?? null,
          status,
          reviewThreads:
            threads === null
              ? {
                  status: "unavailable" as const,
                  message: "Review thread evidence unavailable. Resolution is unknown.",
                }
              : { status: "available" as const, data: threads, complete: true },
        };
      }),
    ),
  ),

  /** Fetch full file contents (old + new) for expanding unchanged lines in the diff viewer */
  fileContent: publicProcedure
    .input(
      z.object({
        url: z.string(),
        path: z.string(),
        /** For renamed files, the old path (before rename) */
        prevPath: z.string().optional(),
      }),
    )
    .query(({ input }) =>
      runEffect(
        Effect.gen(function* () {
          const gh = yield* GhService;
          const { owner, repo } = yield* gh.getPrInfo(input.url);

          const [baseSha, headSha] = yield* Effect.all(
            [gh.getBaseSha(input.url), gh.getHeadSha(input.url)],
            { concurrency: 2 },
          );

          // For renamed files, fetch old content from prevPath
          const oldPath = input.prevPath ?? input.path;

          const [oldContent, newContent] = yield* Effect.all(
            [
              gh
                .getFileContent({ owner, repo, path: oldPath, ref: baseSha })
                .pipe(Effect.catch(() => Effect.succeed(null))),
              gh
                .getFileContent({ owner, repo, path: input.path, ref: headSha })
                .pipe(Effect.catch(() => Effect.succeed(null))),
            ],
            { concurrency: 2 },
          );

          yield* Effect.log(
            `[fileContent] ${input.path} old=${oldContent ? oldContent.length : "null"}b new=${newContent ? newContent.length : "null"}b`,
          );

          return { oldContent, newContent, baseSha, headSha };
        }),
      ),
    ),

  // =========================================================================
  // Write Operations (Mutations)
  // =========================================================================

  addComment: publicProcedure
    .input(
      z.object({
        prUrl: z.string(),
        filePath: z.string(),
        line: z.number(),
        body: z.string(),
        side: z.enum(["LEFT", "RIGHT"]).optional(),
        startLine: z.number().optional(),
        startSide: z.enum(["LEFT", "RIGHT"]).optional(),
        expectedHeadSha: z
          .string()
          .regex(/^[a-f\d]{40,64}$/i)
          .optional(),
      }),
    )
    .mutation(({ input }) =>
      runEffect(
        Effect.gen(function* () {
          const gh = yield* GhService;
          const side = input.side ?? "RIGHT";
          const startSide = input.startSide ?? side;

          // The cached patch omits expanded context; GitHub validates comment targets.
          const comment = yield* gh.addComment({
            prUrl: input.prUrl,
            filePath: input.filePath,
            line: input.line,
            body: input.body,
            side,
            startLine: input.startLine,
            startSide,
            ...(input.expectedHeadSha ? { expectedHeadSha: input.expectedHeadSha } : {}),
          });
          // User just created this comment, so they can edit it
          return { comment: { ...comment, canEdit: true } };
        }),
      ),
    ),

  replyToComment: publicProcedure
    .input(
      z.object({
        prUrl: z.string(),
        commentId: z.number(),
        body: z.string(),
      }),
    )
    .mutation(({ input }) =>
      runEffect(
        Effect.gen(function* () {
          const gh = yield* GhService;
          const comment = yield* gh.replyToComment({
            prUrl: input.prUrl,
            commentId: input.commentId,
            body: input.body,
          });
          // User just created this comment, so they can edit it
          return { comment: { ...comment, canEdit: true } };
        }),
      ),
    ),
});
