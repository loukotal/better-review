import {
  isGithubRemoteResult,
  type GithubOutboxOperation,
  type GithubRemoteResult,
} from "@better-review/shared";

import type { GithubReconcileOutcome } from "../types";
import { context, creationActionFacts } from "./context";
import { actorMatches, belongs, comment, creationMatch, creationResult } from "./decode";
import { clean, error, Failure, invalid, marker, object, text } from "./evidence";
import type { GithubReads } from "./reads";
import type { GithubTransport } from "./transport";

/** Read-only reconciliation of uncertain or claimed-applied operations. */
export function createGithubReconciliation(
  { request, pages }: Pick<GithubTransport, "request" | "pages">,
  { verify, target, replyRoot, thread, stage, enrich }: GithubReads,
) {
  async function reconcile(
    operation: GithubOutboxOperation,
    verified = false,
  ): Promise<GithubReconcileOutcome> {
    try {
      const ctx = context(operation);
      if (!verified) await verify(ctx.command.expectedActor);
      const action = ctx.command.action;
      if (action.kind === "set-draft") {
        const result = await stage(ctx);
        // Desired state is confirmed, not proof that this operation caused it.
        return result.draft === action.draft
          ? { outcome: "matched", result }
          : {
              outcome: "conflict",
              error: error(
                "target-changed",
                "The pull request is not in the requested draft state.",
              ),
            };
      }
      // Synced delivery is already durable. Enrich its immutable remote identity even
      // after a later edit changed its clean body; uncertain writes still use strict
      // marker + original-body reconciliation below.
      if (
        operation.status === "synced" &&
        (action.kind === "inline-comment" || action.kind === "reply") &&
        operation.result?.kind === "review-comment"
      ) {
        const durable = operation.result;
        if (!isGithubRemoteResult(durable) || durable.author.id !== ctx.command.expectedActor.id)
          throw invalid();
        const found = await target(ctx, "review-comment", durable.id);
        const result = comment(found.data, "review-comment");
        const created = Date.parse(durable.createdAt);
        const updated = Date.parse(durable.updatedAt);
        if (
          result.kind !== "review-comment" ||
          !Number.isFinite(created) ||
          !Number.isFinite(updated) ||
          Date.parse(result.createdAt) !== created ||
          !(Date.parse(result.updatedAt) >= updated) ||
          (durable.nodeId !== undefined && durable.nodeId !== result.nodeId)
        )
          throw new Failure(
            error(
              "target-changed",
              "The confirmed comment has conflicting identity or revision evidence.",
            ),
          );
        return { outcome: "matched", result: await enrich(result, ctx, operation) };
      }
      if (action.kind === "resolve-thread" || action.kind === "unresolve-thread") {
        if (action.target.source !== "remote") throw invalid();
        const result = await thread(ctx, action.target.nodeId);
        return result.resolved === (action.kind === "resolve-thread")
          ? { outcome: "matched", result }
          : {
              outcome: "conflict",
              error: error("target-changed", "The thread is not in the requested state."),
            };
      }
      if (action.kind === "edit-comment" || action.kind === "delete-comment") {
        if (action.target.source !== "remote") throw invalid();
        // A generic GET 404 is not deletion proof. A complete, accessible PR-scoped list is.
        const list = await pages(
          action.target.kind === "issue-comment" ? `${ctx.issue}/comments` : `${ctx.pr}/comments`,
        );
        const targetId = action.target.id;
        const found = list.filter((item) => item.id === targetId);
        if (found.length > 1) throw invalid();
        if (!found.length) {
          return action.kind === "delete-comment"
            ? { outcome: "matched", result: { kind: "deleted", target: action.target } }
            : {
                outcome: "conflict",
                error: error("target-changed", "The edited comment is no longer accessible."),
              };
        }
        const data = found[0]!;
        if (!belongs(data, action.target.kind, ctx) || !actorMatches(data, ctx) || !text(data.body))
          throw invalid();
        const body = clean(data.body);
        if (action.kind === "edit-comment" && body === action.body)
          return { outcome: "matched", result: comment(data, action.target.kind) };
        if (body === action.expectedBody) return { outcome: "absent" };
        return {
          outcome: "conflict",
          error: error("target-changed", "The comment has a different remote version."),
        };
      }
      const facts = creationActionFacts(ctx);
      if (!facts) throw invalid();
      const replyTarget =
        action.kind === "reply" && action.target.source === "remote"
          ? await replyRoot(ctx, action.target.id)
          : undefined;
      const all = await pages(facts.collection);
      const matches = all.filter((data) => creationMatch(data, ctx, facts, replyTarget));
      const results = matches.map((data) => creationResult(data, facts));
      if (results.length > 1) return { outcome: "ambiguous", candidates: results };
      if (results.length === 1)
        return { outcome: "matched", result: await enrich(results[0]!, ctx, operation) };
      // A marker with mismatched evidence must not be reported as clean absence.
      if (
        all.some((data) => text(data.body) && data.body.includes(marker(ctx.command.operationId)))
      )
        return {
          outcome: "conflict",
          error: error("conflict", "The operation marker has conflicting remote evidence."),
        };
      return { outcome: "absent" };
    } catch (cause) {
      const diagnostic =
        cause instanceof Failure
          ? cause.error
          : error("unavailable", "GitHub reconciliation failed.", true);
      return {
        outcome:
          diagnostic.code === "auth" ||
          diagnostic.code === "identity-mismatch" ||
          diagnostic.code === "permission"
            ? "auth"
            : "conflict",
        error: diagnostic,
      };
    }
  }
  async function verifyApplied(
    operation: GithubOutboxOperation,
    candidate: GithubRemoteResult,
  ): Promise<GithubReconcileOutcome> {
    try {
      const ctx = context(operation);
      if (!isGithubRemoteResult(candidate)) throw invalid();
      await verify(ctx.command.expectedActor);
      const action = ctx.command.action;
      if (action.kind === "set-draft") {
        if (
          candidate.kind !== "pull-request-draft" ||
          candidate.nodeId !== action.pullRequestId ||
          candidate.url !== ctx.command.scope.url ||
          candidate.draft !== action.draft
        )
          throw invalid();
        return reconcile(operation, true);
      }
      if (action.kind === "delete-comment") {
        if (
          candidate.kind !== "deleted" ||
          action.target.source !== "remote" ||
          candidate.target.kind !== action.target.kind ||
          candidate.target.id !== action.target.id
        )
          throw invalid();
        return reconcile(operation, true);
      }
      if (action.kind === "resolve-thread" || action.kind === "unresolve-thread") {
        if (
          candidate.kind !== "thread" ||
          action.target.source !== "remote" ||
          candidate.nodeId !== action.target.nodeId
        )
          throw invalid();
        const result = await thread(ctx, action.target.nodeId);
        return result.resolved === (action.kind === "resolve-thread")
          ? { outcome: "matched", result }
          : {
              outcome: "conflict",
              error: error("target-changed", "The thread is not in the requested state."),
            };
      }
      if (action.kind === "edit-comment") {
        if (
          action.target.source !== "remote" ||
          candidate.kind !== action.target.kind ||
          !("id" in candidate) ||
          candidate.id !== action.target.id
        )
          throw invalid();
        const found = await target(ctx, action.target.kind, action.target.id);
        if (found.body !== action.body)
          return {
            outcome: "conflict",
            error: error("target-changed", "The comment is not in the requested state."),
          };
        return { outcome: "matched", result: comment(found.data, action.target.kind) };
      }
      const facts = creationActionFacts(ctx);
      if (!facts || candidate.kind !== facts.resultKind || !("id" in candidate)) throw invalid();
      const path = `${facts.candidateCollection}/${candidate.id}`;
      const replyTarget =
        action.kind === "reply" && action.target.source === "remote"
          ? await replyRoot(ctx, action.target.id)
          : undefined;
      const { data } = await request(path);
      if (
        !object(data) ||
        data.id !== candidate.id ||
        !creationMatch(data, ctx, facts, replyTarget)
      )
        return {
          outcome: "conflict",
          error: error("conflict", "The candidate does not confirm this operation."),
        };
      return {
        outcome: "matched",
        result: await enrich(creationResult(data, facts), ctx, operation),
      };
    } catch (cause) {
      const diagnostic =
        cause instanceof Failure
          ? cause.error
          : error("unavailable", "GitHub verification failed.", true);
      return {
        outcome:
          diagnostic.code === "auth" ||
          diagnostic.code === "identity-mismatch" ||
          diagnostic.code === "permission"
            ? "auth"
            : "conflict",
        error: diagnostic,
      };
    }
  }

  return { reconcile, verifyApplied };
}
