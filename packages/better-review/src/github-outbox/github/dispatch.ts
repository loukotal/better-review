import type { GithubOutboxOperation } from "@better-review/shared";

import type { GithubDispatchOutcome } from "../types";
import { context, creationActionFacts } from "./context";
import {
  actorMatches,
  belongs,
  comment,
  creationMatch,
  creationResult,
  stageResult,
  targetPath,
} from "./decode";
import {
  error,
  Failure,
  hash,
  invalid,
  markerPattern,
  object,
  text,
  wire,
  type Json,
} from "./evidence";
import type { GithubReads } from "./reads";
import type { GithubTransport } from "./transport";

/** The mutations. Every path verifies identity and target evidence before writing. */
export function createGithubDispatch(
  { request, graphql }: Pick<GithubTransport, "request" | "graphql">,
  { verify, head, reviewedCommit, target, replyRoot, thread, stage }: GithubReads,
) {
  async function dispatch(operation: GithubOutboxOperation): Promise<GithubDispatchOutcome> {
    let mutated = false;
    try {
      const ctx = context(operation);
      await verify(ctx.command.expectedActor);
      const action = ctx.command.action;
      if (action.kind === "set-draft") {
        const before = await stage(ctx);
        if (before.draft === action.draft) return { outcome: "accepted", result: before };
        const field = action.draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
        const data = await graphql(
          `mutation($id:ID!){${field}(input:{pullRequestId:$id}){pullRequest{id url state isDraft}}}`,
          { id: action.pullRequestId },
          true,
        );
        mutated = true;
        const payload = data[field];
        const result = stageResult(ctx, object(payload) ? payload.pullRequest : undefined);
        if (result.draft !== action.draft) throw invalid();
        return { outcome: "accepted", result };
      }
      if (action.kind === "resolve-thread" || action.kind === "unresolve-thread") {
        if (action.target.source !== "remote") throw invalid();
        const before = await thread(ctx, action.target.nodeId);
        const resolved = action.kind === "resolve-thread";
        if (before.resolved === resolved) return { outcome: "accepted", result: before };
        const field = resolved ? "resolveReviewThread" : "unresolveReviewThread";
        const data = await graphql(
          `mutation($id:ID!){${field}(input:{threadId:$id}){thread{id isResolved}}}`,
          { id: action.target.nodeId },
          true,
        );
        mutated = true;
        const result = data[field];
        if (
          !object(result) ||
          !object(result.thread) ||
          result.thread.id !== action.target.nodeId ||
          result.thread.isResolved !== resolved
        )
          throw invalid();
        return {
          outcome: "accepted",
          result: { kind: "thread", nodeId: action.target.nodeId, resolved },
        };
      }
      if (action.kind === "edit-comment" || action.kind === "delete-comment") {
        if (action.target.source !== "remote") throw invalid();
        const original = await target(ctx, action.target.kind, action.target.id);
        if (hash(original.body) !== hash(action.expectedBody))
          throw new Failure(
            error("target-changed", "The comment has changed since it was observed."),
          );
        // GitHub comment endpoints do not support conditional unsafe requests:
        // https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests
        // Keep the fresh expectedBody check above, but do not forward the GET ETag.
        // This is an optimistic preflight, not an atomic compare-and-swap.
        const path = targetPath(ctx, action.target.kind, action.target.id);
        if (action.kind === "delete-comment") {
          await request(path, "DELETE");
          mutated = true;
          return { outcome: "accepted", result: { kind: "deleted", target: action.target } };
        }
        const suffix = text(original.data.body)
          ? (original.data.body.match(markerPattern) ?? [])
          : [];
        const body = suffix.length ? `${action.body}\n\n${suffix.join("\n")}` : action.body;
        const { data } = await request(path, "PATCH", { body });
        mutated = true;
        if (
          !object(data) ||
          data.id !== action.target.id ||
          !actorMatches(data, ctx) ||
          !belongs(data, action.target.kind, ctx) ||
          data.body !== body
        )
          throw invalid();
        return { outcome: "accepted", result: comment(data, action.target.kind) };
      }
      const facts = creationActionFacts(ctx);
      if (!facts) throw invalid();
      let path = facts.collection;
      let payload: Json;
      let replyTarget: Json | undefined;
      const body = wire(facts.action.body, ctx.command.operationId);
      switch (facts.resultKind) {
        case "approval":
        case "review":
          await head(ctx, facts.action.expectedHeadSha);
          payload = {
            event: facts.event,
            commit_id: facts.action.expectedHeadSha,
            body,
          };
          break;
        case "issue-comment":
          payload = { body };
          break;
        case "review-comment": {
          const action = facts.action;
          if (action.kind === "reply") {
            if (action.target.source !== "remote") throw invalid();
            replyTarget = await replyRoot(ctx, action.target.id);
            // Replies POST only to the verified root, never to the list collection.
            path = `${ctx.pr}/comments/${replyTarget.id}/replies`;
            payload = { body };
            break;
          }
          await reviewedCommit(ctx, action.expectedHeadSha);
          const a = action.anchor;
          payload = {
            body,
            commit_id: action.expectedHeadSha,
            path: a.path,
            side: a.side,
            line: a.line,
            ...(a.startLine === undefined
              ? {}
              : { start_line: a.startLine, start_side: a.startSide }),
          };
          break;
        }
      }
      const { data } = await request(path, "POST", payload);
      mutated = true;
      if (!object(data) || !creationMatch(data, ctx, facts, replyTarget)) throw invalid();
      return { outcome: "accepted", result: creationResult(data, facts) };
    } catch (cause) {
      const failure = cause instanceof Failure ? cause : invalid();
      return {
        outcome: mutated || failure.uncertain ? "uncertain" : "rejected",
        error: failure.error,
      };
    }
  }

  return dispatch;
}
