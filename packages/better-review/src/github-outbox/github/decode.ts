import {
  isGithubRemoteResult,
  type GithubCommentKind,
  type GithubRemoteResult,
} from "@better-review/shared";

import type { CreationFacts, Ctx } from "./context";
import {
  clean,
  error,
  Failure,
  invalid,
  marker,
  object,
  positive,
  text,
  wire,
  type Json,
} from "./evidence";

export function actorMatches(data: Json, ctx: Ctx) {
  return object(data.user) && data.user.id === ctx.command.expectedActor.id;
}
export function comment(data: Json, kind: GithubCommentKind): GithubRemoteResult {
  if (
    !positive(data.id) ||
    !text(data.body) ||
    !text(data.html_url) ||
    !data.html_url.startsWith("https://github.com/") ||
    !object(data.user) ||
    !positive(data.user.id) ||
    !text(data.user.login) ||
    !data.user.login ||
    !text(data.created_at) ||
    !data.created_at ||
    !text(data.updated_at) ||
    !data.updated_at
  )
    throw invalid();
  const common = {
    id: data.id,
    url: data.html_url,
    body: clean(data.body),
    author: { id: data.user.id, login: data.user.login },
    createdAt: data.created_at,
    updatedAt: data.updated_at,
    ...(text(data.node_id) ? { nodeId: data.node_id } : {}),
  };
  if (kind === "issue-comment") return { kind, ...common };
  if (
    !text(data.path) ||
    (data.side !== "LEFT" && data.side !== "RIGHT") ||
    !(data.line === null || positive(data.line)) ||
    !(data.original_line === null || positive(data.original_line)) ||
    !text(data.commit_id) ||
    !/^[0-9a-f]{40}$/i.test(data.commit_id) ||
    !(
      data.in_reply_to_id === null ||
      data.in_reply_to_id === undefined ||
      positive(data.in_reply_to_id)
    )
  )
    throw invalid();
  return {
    kind,
    ...common,
    location: {
      path: data.path,
      side: data.side,
      line: data.line,
      originalLine: data.original_line,
      commitSha: data.commit_id,
      ...(text(data.original_commit_id) && /^[0-9a-f]{40}$/i.test(data.original_commit_id)
        ? { originalCommitSha: data.original_commit_id }
        : {}),
    },
    ...(positive(data.in_reply_to_id) ? { inReplyToId: data.in_reply_to_id } : {}),
  };
}
export function belongs(data: Json, kind: GithubCommentKind, ctx: Ctx) {
  const value = data[kind === "issue-comment" ? "issue_url" : "pull_request_url"];
  if (!text(value)) return false;
  try {
    const url = new URL(value);
    if (
      url.origin !== "https://api.github.com" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return false;
    // Parse the raw path, not URL.pathname, which normalizes dot segments. Decode
    // owner/repo once only; encoded slashes or double-encoded escapes cannot match scope.
    const rawPath = value.match(/^https:\/\/[^/]+(\/[^?#]*)$/i)?.[1];
    const parts = rawPath?.match(/^\/repos\/([^/]+)\/([^/]+)\/(issues|pulls)\/([1-9]\d*)$/);
    return (
      !!parts &&
      decodeURIComponent(parts[1]!).toLowerCase() === ctx.command.scope.owner &&
      decodeURIComponent(parts[2]!).toLowerCase() === ctx.command.scope.repo &&
      parts[3] === (kind === "issue-comment" ? "issues" : "pulls") &&
      parts[4] === String(ctx.command.scope.number)
    );
  } catch {
    return false;
  }
}
export function targetPath(ctx: Ctx, kind: GithubCommentKind, id: number) {
  return `${ctx.base}/${kind === "issue-comment" ? "issues" : "pulls"}/comments/${id}`;
}

export function creationMatch(
  data: Json,
  ctx: Ctx,
  facts: CreationFacts,
  replyTarget?: Json,
): boolean {
  const action = facts.action;
  if (
    !actorMatches(data, ctx) ||
    !text(data.body) ||
    !data.body.includes(marker(ctx.command.operationId)) ||
    clean(data.body) !== action.body
  )
    return false;
  switch (facts.resultKind) {
    case "issue-comment":
      return belongs(data, "issue-comment", ctx);
    case "approval":
      return data.state === facts.state && data.commit_id === facts.action.expectedHeadSha;
    case "review":
      return (
        data.state === facts.state &&
        data.commit_id === facts.action.expectedHeadSha &&
        data.body === wire(action.body, ctx.command.operationId)
      );
    case "review-comment": {
      const action = facts.action;
      if (action.kind === "inline-comment") {
        const a = action.anchor;
        return (
          belongs(data, "review-comment", ctx) &&
          // original_* keep the posted location after GitHub moves or outdates the comment.
          (data.original_commit_id ?? data.commit_id) === action.expectedHeadSha &&
          (data.in_reply_to_id === null || data.in_reply_to_id === undefined) &&
          data.path === a.path &&
          data.side === a.side &&
          (data.original_line ?? data.line) === a.line &&
          (data.original_start_line ?? data.start_line ?? undefined) === a.startLine &&
          (data.start_side ?? undefined) === a.startSide
        );
      }
      return (
        action.target.source === "remote" &&
        belongs(data, "review-comment", ctx) &&
        replyTarget !== undefined &&
        data.in_reply_to_id === replyTarget.id &&
        text(replyTarget.commit_id) &&
        data.commit_id === replyTarget.commit_id &&
        data.path === replyTarget.path
      );
    }
  }
}
export function creationResult(data: Json, facts: CreationFacts): GithubRemoteResult {
  if (facts.resultKind === "review") {
    const result = {
      kind: "review",
      id: data.id,
      url: data.html_url,
      state: data.state,
      commitSha: data.commit_id,
      body: text(data.body) ? clean(data.body) : undefined,
      author: object(data.user) ? { id: data.user.id, login: data.user.login } : undefined,
      submittedAt: data.submitted_at,
    };
    if (
      !isGithubRemoteResult(result) ||
      !text(data.html_url) ||
      !data.html_url.startsWith("https://github.com/")
    )
      throw invalid();
    return result;
  }
  if (facts.resultKind === "approval") {
    if (
      !positive(data.id) ||
      !text(data.html_url) ||
      data.commit_id !== facts.action.expectedHeadSha
    )
      throw invalid();
    return { kind: "approval", id: data.id, url: data.html_url, commitSha: data.commit_id };
  }
  return comment(data, facts.resultKind);
}

export function stageResult(ctx: Ctx, node: unknown) {
  const action = ctx.command.action;
  if (
    action.kind !== "set-draft" ||
    !object(node) ||
    node.id !== action.pullRequestId ||
    !text(node.url) ||
    node.url.toLowerCase() !== ctx.command.scope.url
  )
    throw new Failure(error("target-changed", "The pull request identity does not match."));
  if (node.state !== "OPEN")
    throw new Failure(error("target-changed", "The pull request is no longer open."));
  if (typeof node.isDraft !== "boolean") throw invalid();
  return {
    kind: "pull-request-draft" as const,
    nodeId: action.pullRequestId,
    url: ctx.command.scope.url,
    draft: node.isDraft,
  };
}
