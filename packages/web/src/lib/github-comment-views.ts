import type { FileDiffMetadata } from "@pierre/diffs";

import type {
  GithubActor,
  IssueComment,
  PRComment,
  PrDetail,
  PrStatus,
} from "@better-review/shared";

import { createGithubConfirmationState } from "./github-confirmation-state";
import type { BrowserGithubOperation } from "./github-outbox";
import {
  createGithubOutboxProjection,
  type GithubCommentView,
  type GithubReadToken,
  type GithubRemoteRead,
  type GithubRemoteReview,
  type GithubThreadView,
} from "./github-outbox-projection";
import { currentGithubActor, githubPrScope, githubWrites } from "./github-writes";

const projection = createGithubOutboxProjection();
const reads = new Map<string, { comments: PRComment[]; issueComments: IssueComment[] }>();
const reviewReads = new Map<string, GithubRemoteReview[]>();
const commentReadSerials = new Map<string, number>();
const reviewReadSerials = new Map<string, number>();
// One production owner survives App/tab/PR remounts; the factory itself is isolated.
export const githubConfirmationState = createGithubConfirmationState();
githubWrites.subscribe(() => {
  for (const state of githubWrites.getStates()) githubConfirmationState.observe(state.operations);
});
const listeners = new Set<() => void>();
export function subscribeGithubComments(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function beginGithubCommentRead(url: string) {
  const state = githubWrites.getState(githubPrScope(url));
  return githubConfirmationState.captureRead(
    projection.beginRead(state),
    currentGithubActor(),
    state.operations,
  );
}
function normalize(data: {
  comments: PRComment[];
  issueComments: IssueComment[];
}): GithubRemoteRead {
  return {
    comments: [
      ...data.comments.map((raw) => ({
        ref: { source: "remote" as const, kind: "review-comment" as const, id: raw.id },
        body: raw.body,
        updatedAt: raw.updated_at,
        raw,
      })),
      ...data.issueComments.map((raw) => ({
        ref: { source: "remote" as const, kind: "issue-comment" as const, id: raw.id },
        body: raw.body,
        updatedAt: raw.updated_at,
        raw,
      })),
    ],
    threads: data.comments.flatMap((raw) =>
      raw.threadId && typeof raw.isResolved === "boolean"
        ? [
            {
              ref: { source: "remote" as const, kind: "thread" as const, nodeId: raw.threadId },
              resolved: raw.isResolved,
              raw,
            },
          ]
        : [],
    ),
    approvals: [],
  };
}

/** Canonical GitHub review URLs carry the REST identity used by durable write results. */
export function acceptGithubDetailRead(token: GithubReadToken, detail: PrDetail) {
  githubConfirmationState.acceptDetail(token, detail);
  if (detail.reviews.status !== "available") return false;
  if (token.serial < (reviewReadSerials.get(token.scope.url) ?? 0)) return false;
  const reviews: GithubRemoteReview[] = detail.reviews.data.flatMap((review) => {
    if (
      !review.commitSha ||
      !["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"].includes(review.state)
    )
      return [];
    let id: number;
    try {
      const link = new URL(review.url);
      const pr = new URL(detail.url);
      if (link.origin !== pr.origin || link.pathname.toLowerCase() !== pr.pathname.toLowerCase())
        return [];
      const match = /^#pullrequestreview-(\d+)$/.exec(link.hash);
      if (!match) return [];
      id = Number(match[1]);
      if (!Number.isSafeInteger(id) || id <= 0) return [];
    } catch {
      return [];
    }
    const state = review.state;
    if (
      state !== "APPROVED" &&
      state !== "CHANGES_REQUESTED" &&
      state !== "COMMENTED" &&
      state !== "DISMISSED"
    )
      return [];
    return [
      {
        id,
        commitSha: review.commitSha,
        state,
        body: review.body,
        submittedAt: review.submittedAt ?? undefined,
        url: review.url,
        raw: review,
      },
    ];
  });
  const previous = reads.get(token.scope.url) ?? { comments: [], issueComments: [] };
  const current = githubWrites.getState(token.scope);
  const confirmed = new Map(
    [...token.confirmed].filter(([id]) => {
      const result = current.operations.find((item) => item.command.operationId === id)?.operation
        ?.result;
      return result?.kind === "review" || result?.kind === "approval";
    }),
  );
  // Extras and detail are independent network resources. Merge each with the latest
  // accepted sibling without allowing an older read of that same resource to win.
  // Keep the original confirmation fence: completion after request start is not evidence.
  const merged = projection.beginRead(current);
  if (!projection.acceptRemote({ ...merged, confirmed }, { ...normalize(previous), reviews }))
    return false;
  reviewReadSerials.set(token.scope.url, token.serial);
  reviewReads.set(token.scope.url, reviews);
  for (const listener of listeners) listener();
  return true;
}
export function acceptGithubCommentRead(
  token: GithubReadToken,
  data: {
    comments: PRComment[] | null;
    issueComments: IssueComment[] | null;
    status?: PrStatus | null;
  },
) {
  if (token.serial < (commentReadSerials.get(token.scope.url) ?? 0)) return false;
  const previous = reads.get(token.scope.url);
  const next = {
    comments: data.comments ?? previous?.comments ?? [],
    issueComments: data.issueComments ?? previous?.issueComments ?? [],
  };
  // An optional extras resource that failed is not fresh evidence for retirement.
  const current = githubWrites.getState(token.scope);
  const confirmed = new Map(
    [...token.confirmed].filter(([id]) => {
      const result = current.operations.find((item) => item.command.operationId === id)?.operation
        ?.result;
      if (!result) return false;
      if (result.kind === "issue-comment") return data.issueComments !== null;
      if (result.kind === "review-comment" || result.kind === "thread")
        return data.comments !== null;
      if (result.kind === "deleted")
        return result.target.kind === "issue-comment"
          ? data.issueComments !== null
          : data.comments !== null;
      return false;
    }),
  );
  const merged = projection.beginRead(current);
  if (
    !projection.acceptRemote(
      { ...merged, confirmed },
      { ...normalize(next), reviews: reviewReads.get(token.scope.url) },
    )
  )
    return false;
  commentReadSerials.set(token.scope.url, token.serial);
  githubConfirmationState.acceptStatus(token, data.status);
  reads.set(token.scope.url, next);
  for (const listener of listeners) listener();
  return true;
}
/** Cached data is not a post-confirmation network read and cannot retire an overlay. */
export function seedGithubCommentRead(
  url: string,
  data: { comments: PRComment[] | null; issueComments: IssueComment[] | null },
) {
  const scope = githubPrScope(url);
  if (reads.has(scope.url)) return;
  const state = githubWrites.getState(scope);
  const token = projection.beginRead({ ...state, operations: [] });
  acceptGithubCommentRead(token, data);
}
export function projectGithubComments(url: string) {
  return projection.project(githubWrites.getState(githubPrScope(url)));
}

/** A confirmed receipt bridges read latency, never a timer or an optimistic write.
 * Only a complete, same-head/account read STARTED after confirmation supersedes it.
 */
export function githubApprovalState(
  url: string,
  head: string | null | undefined,
  actor: GithubActor | undefined,
  status: PrStatus | null,
): "pending" | "synced" | undefined {
  if (!head || !actor) return;
  return githubConfirmationState.approval({
    url,
    head,
    actor,
    status,
    operations: githubWrites.getState(githubPrScope(url)).operations,
  }).state;
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
export function remoteCommentDetails(view: GithubCommentView) {
  const raw = object(view.raw) ? view.raw : undefined;
  const user = raw && object(raw.user) ? raw.user : undefined;
  const knownLogin =
    view.author?.login ??
    view.confirmed?.author.login ??
    (typeof user?.login === "string" ? user.login : undefined);
  return {
    login: knownLogin ?? "GitHub user",
    knownLogin,
    avatar: typeof user?.avatar_url === "string" ? user.avatar_url : undefined,
    canEdit: raw?.canEdit === true || !!view.localRef || !!view.confirmed,
    url: view.confirmed?.url ?? (typeof raw?.html_url === "string" ? raw.html_url : undefined),
    createdAt:
      view.confirmed?.createdAt ??
      (typeof raw?.created_at === "string" ? raw.created_at : undefined),
    // Thread discovery after posting can fail; the next GitHub read still carries the thread.
    threadId:
      (view.confirmed?.kind === "review-comment" ? view.confirmed.threadId : undefined) ??
      (typeof raw?.threadId === "string" ? raw.threadId : undefined),
    inReplyToId:
      view.confirmed?.kind === "review-comment"
        ? view.confirmed.inReplyToId
        : typeof raw?.in_reply_to_id === "number"
          ? raw.in_reply_to_id
          : undefined,
  };
}
const operationsIndexCache = new WeakMap<
  BrowserGithubOperation[],
  Map<string, BrowserGithubOperation>
>();

function getOperationsIndex(operations: BrowserGithubOperation[]) {
  let index = operationsIndexCache.get(operations);
  if (!index) {
    index = new Map();
    for (const item of operations) {
      if (!index.has(item.command.operationId)) index.set(item.command.operationId, item);
    }
    operationsIndexCache.set(operations, index);
  }
  return index;
}

interface CommentsIndex {
  byLocalOpId: Map<string, GithubCommentView>;
  byRemoteKey: Map<string, GithubCommentView>;
}

const commentsIndexCache = new WeakMap<GithubCommentView[], CommentsIndex>();

function getCommentsIndex(comments: GithubCommentView[]): CommentsIndex {
  let index = commentsIndexCache.get(comments);
  if (!index) {
    const byLocalOpId = new Map<string, GithubCommentView>();
    const byRemoteKey = new Map<string, GithubCommentView>();
    for (const comment of comments) {
      if (comment.localRef?.operationId && !byLocalOpId.has(comment.localRef.operationId)) {
        byLocalOpId.set(comment.localRef.operationId, comment);
      }
      if (comment.ref.source === "local") {
        if (!byLocalOpId.has(comment.ref.operationId)) {
          byLocalOpId.set(comment.ref.operationId, comment);
        }
      } else {
        const key = `${comment.ref.kind}:${comment.ref.id}`;
        if (!byRemoteKey.has(key)) byRemoteKey.set(key, comment);
      }
    }
    index = { byLocalOpId, byRemoteKey };
    commentsIndexCache.set(comments, index);
  }
  return index;
}

interface ThreadsIndex {
  byRemoteNodeId: Map<string, GithubThreadView>;
  byLocalOpId: Map<string, GithubThreadView>;
}

const threadsIndexCache = new WeakMap<GithubThreadView[], ThreadsIndex>();

function getThreadsIndex(threads: GithubThreadView[]): ThreadsIndex {
  let index = threadsIndexCache.get(threads);
  if (!index) {
    const byRemoteNodeId = new Map<string, GithubThreadView>();
    const byLocalOpId = new Map<string, GithubThreadView>();
    for (const thread of threads) {
      if (thread.ref.source === "remote") {
        if (!byRemoteNodeId.has(thread.ref.nodeId)) byRemoteNodeId.set(thread.ref.nodeId, thread);
      } else if (!byLocalOpId.has(thread.ref.operationId)) {
        byLocalOpId.set(thread.ref.operationId, thread);
      }
    }
    index = { byRemoteNodeId, byLocalOpId };
    threadsIndexCache.set(threads, index);
  }
  return index;
}

export function githubCommentLocation(
  view: GithubCommentView,
  operations: BrowserGithubOperation[],
  comments: GithubCommentView[] = [],
  seen = new Set<string>(),
): { path: string; line: number; side: "LEFT" | "RIGHT"; expectedHeadSha?: string } | undefined {
  if (seen.has(view.key)) return;
  seen.add(view.key);
  const opId =
    view.localRef?.operationId ?? (view.ref.source === "local" ? view.ref.operationId : undefined);
  const opsIndex = getOperationsIndex(operations);
  const creation = opId ? opsIndex.get(opId) : undefined;
  const expectedHeadSha =
    creation?.command.action.kind === "inline-comment"
      ? creation.command.action.expectedHeadSha
      : undefined;
  const raw = object(view.raw) ? view.raw : undefined;
  if (raw && typeof raw.path === "string") {
    const line = typeof raw.line === "number" ? raw.line : raw.original_line;
    if (typeof line === "number" && (raw.side === "LEFT" || raw.side === "RIGHT"))
      return { path: raw.path, line, side: raw.side, expectedHeadSha };
  }
  if (view.confirmed?.kind === "review-comment") {
    const location = view.confirmed.location;
    const line = location.line ?? location.originalLine;
    if (line !== null) return { path: location.path, line, side: location.side, expectedHeadSha };
  }
  if (creation?.command.action.kind === "inline-comment")
    return {
      ...creation.command.action.anchor,
      expectedHeadSha: creation.command.action.expectedHeadSha,
    };
  if (creation?.command.action.kind === "reply") {
    const target = creation.command.action.target;
    const commentsIndex = getCommentsIndex(comments);
    const parentView =
      target.source === "local"
        ? commentsIndex.byLocalOpId.get(target.operationId)
        : commentsIndex.byRemoteKey.get(`${target.kind}:${target.id}`);
    if (parentView) return githubCommentLocation(parentView, operations, comments, seen);
    if (target.source === "local") {
      const parent = opsIndex.get(target.operationId);
      if (parent?.command.action.kind === "inline-comment")
        return {
          ...parent.command.action.anchor,
          expectedHeadSha: parent.command.action.expectedHeadSha,
        };
    }
  }
  return undefined;
}

/** Whether a review comment belongs on the displayed head. GitHub reports posted comments at the
 * current head, with no line once outdated; unposted ones only apply to the head they were written on. */
export function githubCommentOnHead(
  view: GithubCommentView,
  location: { expectedHeadSha?: string },
  headSha: string | null | undefined,
): boolean {
  const raw = object(view.raw) ? view.raw : undefined;
  if (raw) return typeof raw.line === "number";
  if (view.confirmed?.kind === "review-comment") return view.confirmed.location.line !== null;
  return !location.expectedHeadSha || location.expectedHeadSha === headSha;
}

export function githubLocationInPatch(
  location: { line: number; side: "LEFT" | "RIGHT" },
  file: FileDiffMetadata,
) {
  return file.hunks.some((hunk) => {
    const start = location.side === "LEFT" ? hunk.deletionStart : hunk.additionStart;
    const count = location.side === "LEFT" ? hunk.deletionCount : hunk.additionCount;
    return location.line >= start && location.line < start + count;
  });
}

export function githubThreadForComment(
  comment: GithubCommentView,
  threads: GithubThreadView[],
  operations: BrowserGithubOperation[],
  comments: GithubCommentView[] = [],
): GithubThreadView | undefined {
  if (comment.ref.kind !== "review-comment") return;
  comment = githubReviewThreadRoot(comment, comments, operations);
  const details = remoteCommentDetails(comment);
  const threadsIndex = getThreadsIndex(threads);
  const thread =
    (details.threadId ? threadsIndex.byRemoteNodeId.get(details.threadId) : undefined) ??
    (comment.localRef?.operationId
      ? threadsIndex.byLocalOpId.get(comment.localRef.operationId)
      : undefined);
  if (thread) return thread;
  const id = comment.localRef?.operationId;
  if (id) {
    const op = getOperationsIndex(operations).get(id);
    if (op?.command.action.kind === "inline-comment")
      return {
        key: `local:thread:${id}`,
        ref: { source: "local", kind: "thread", operationId: id },
        resolved: false,
        pending: false,
        operationIds: [id],
      };
  }
}

/** Keep local reply ancestry for presentation; the HTTP adapter alone normalizes
 * the write target to GitHub's root. Edit/delete still use the comment's own ref. */
export function githubReviewThreadRoot(
  comment: GithubCommentView,
  comments: GithubCommentView[],
  operations: BrowserGithubOperation[],
  seen = new Set<string>(),
): GithubCommentView {
  if (seen.has(comment.key)) return comment;
  seen.add(comment.key);
  const opId =
    comment.localRef?.operationId ??
    (comment.ref.source === "local" ? comment.ref.operationId : undefined);
  const creation = opId ? getOperationsIndex(operations).get(opId) : undefined;
  const action = creation?.command.action;
  const target = action?.kind === "reply" ? action.target : undefined;
  const details = remoteCommentDetails(comment);
  const commentsIndex = getCommentsIndex(comments);
  let parent: GithubCommentView | undefined;
  if (target?.source === "local") {
    parent = commentsIndex.byLocalOpId.get(target.operationId);
  } else {
    const remoteId = target?.source === "remote" ? target.id : details.inReplyToId;
    if (remoteId !== undefined) {
      parent = commentsIndex.byRemoteKey.get(`review-comment:${remoteId}`);
    }
  }
  if (parent?.key === comment.key) parent = undefined;
  return parent ? githubReviewThreadRoot(parent, comments, operations, seen) : comment;
}

export interface GithubDiffComment {
  comment: GithubCommentView;
  location: NonNullable<ReturnType<typeof githubCommentLocation>>;
}

export function groupGithubDiffViewsByFile(
  comments: GithubCommentView[] | undefined,
  threads: GithubThreadView[] | undefined,
  operations: BrowserGithubOperation[] | undefined,
  headSha: string | null | undefined,
): {
  commentsByFile: Map<string, GithubDiffComment[]>;
  threadsByFile: Map<string, GithubThreadView[]>;
} {
  const commentsByFile = new Map<string, GithubDiffComment[]>();
  const threadsByFile = new Map<string, GithubThreadView[]>();
  if (!comments || comments.length === 0) return { commentsByFile, threadsByFile };

  const ops = operations ?? [];
  const threadList = threads ?? [];
  const knownThreads = new Set(threadList);
  const threadSetsByFile = new Map<string, Set<GithubThreadView>>();

  for (const comment of comments) {
    if (comment.ref.kind !== "review-comment") continue;
    const location = githubCommentLocation(comment, ops, comments);
    if (!location || !githubCommentOnHead(comment, location, headSha)) continue;
    let fileComments = commentsByFile.get(location.path);
    if (!fileComments) {
      fileComments = [];
      commentsByFile.set(location.path, fileComments);
    }
    fileComments.push({ comment, location });

    if (knownThreads.size > 0) {
      const thread = githubThreadForComment(comment, threadList, ops, comments);
      if (thread && knownThreads.has(thread)) {
        let fileThreads = threadSetsByFile.get(location.path);
        if (!fileThreads) {
          fileThreads = new Set();
          threadSetsByFile.set(location.path, fileThreads);
        }
        fileThreads.add(thread);
      }
    }
  }

  for (const [path, threadSet] of threadSetsByFile) {
    threadsByFile.set(path, [...threadSet]);
  }

  return { commentsByFile, threadsByFile };
}

export type GithubDiscussionLocation = NonNullable<ReturnType<typeof githubCommentLocation>> & {
  /** GitHub's review head. LEFT coordinates still require its immutable comparison revision. */
  sourceRef?: string;
  historical: boolean;
};

/** Where a review comment was written: GitHub's original commit once its line is outdated. */
export function githubDiscussionLocation(
  comment: GithubCommentView,
  operations: BrowserGithubOperation[],
  comments: GithubCommentView[] = [],
): GithubDiscussionLocation | undefined {
  const target = githubCommentLocation(comment, operations, comments);
  if (!target) return;
  const raw = object(comment.raw) ? comment.raw : undefined;
  const historical = raw?.line === null;
  const sha = historical ? raw?.original_commit_id : raw?.commit_id;
  const confirmed = comment.confirmed;
  return {
    ...target,
    historical,
    sourceRef:
      typeof sha === "string"
        ? sha
        : confirmed?.kind === "review-comment"
          ? confirmed.location.commitSha
          : target.expectedHeadSha,
  };
}

export function groupGithubReviewComments(
  comments: GithubCommentView[],
  operations: BrowserGithubOperation[],
) {
  const groups = new Map<string, { root: GithubCommentView; comments: GithubCommentView[] }>();
  for (const comment of comments) {
    const root = githubReviewThreadRoot(comment, comments, operations);
    let group = groups.get(root.key);
    if (!group) groups.set(root.key, (group = { root, comments: [] }));
    group.comments.push(comment);
  }
  return [...groups.values()];
}
