import { isGithubOutboxCommand, type GithubOutboxOperation } from "@better-review/shared";

import { error, Failure, markerPattern } from "./evidence";

export function context(operation: GithubOutboxOperation) {
  const command = operation.command;
  if (!isGithubOutboxCommand(command))
    throw new Failure(error("invalid", "Invalid GitHub operation."));
  if (
    ("body" in command.action && command.action.body.match(markerPattern)) ||
    ("expectedBody" in command.action && command.action.expectedBody.match(markerPattern))
  )
    throw new Failure(error("invalid", "Comment text contains a reserved operation marker."));
  if ("target" in command.action && command.action.target.source === "local")
    throw new Failure(error("dependency", "The GitHub target has not been resolved."));
  const { scope } = command;
  const base = `/repos/${encodeURIComponent(scope.owner)}/${encodeURIComponent(scope.repo)}`;
  return {
    command,
    base,
    pr: `${base}/pulls/${scope.number}`,
    issue: `${base}/issues/${scope.number}`,
  };
}
export type Ctx = ReturnType<typeof context>;
export type Action = Ctx["command"]["action"];
export type CreationFacts = {
  collection: string;
  candidateCollection: string;
} & (
  | {
      action: Extract<Action, { kind: "approve" }>;
      resultKind: "approval";
      event: "APPROVE";
      state: "APPROVED";
    }
  | {
      action: Extract<Action, { kind: "request-changes" }>;
      resultKind: "review";
      event: "REQUEST_CHANGES";
      state: "CHANGES_REQUESTED";
    }
  | {
      action: Extract<Action, { kind: "review-comment" }>;
      resultKind: "review";
      event: "COMMENT";
      state: "COMMENTED";
    }
  | { action: Extract<Action, { kind: "issue-comment" }>; resultKind: "issue-comment" }
  | {
      action: Extract<Action, { kind: "inline-comment" | "reply" }>;
      resultKind: "review-comment";
    }
);
export function creationActionFacts(ctx: Ctx): CreationFacts | undefined {
  const action = ctx.command.action;
  const reviews = `${ctx.pr}/reviews`;
  switch (action.kind) {
    case "approve":
      return {
        action,
        collection: reviews,
        candidateCollection: reviews,
        resultKind: "approval",
        event: "APPROVE",
        state: "APPROVED",
      };
    case "request-changes":
      return {
        action,
        collection: reviews,
        candidateCollection: reviews,
        resultKind: "review",
        event: "REQUEST_CHANGES",
        state: "CHANGES_REQUESTED",
      };
    case "review-comment":
      return {
        action,
        collection: reviews,
        candidateCollection: reviews,
        resultKind: "review",
        event: "COMMENT",
        state: "COMMENTED",
      };
    case "issue-comment":
      return {
        action,
        collection: `${ctx.issue}/comments`,
        candidateCollection: `${ctx.base}/issues/comments`,
        resultKind: "issue-comment",
      };
    case "inline-comment":
    case "reply":
      return {
        action,
        collection: `${ctx.pr}/comments`,
        candidateCollection: `${ctx.base}/pulls/comments`,
        resultKind: "review-comment",
      };
    case "set-draft":
    case "edit-comment":
    case "delete-comment":
    case "resolve-thread":
    case "unresolve-thread":
      return undefined;
  }
  const exhaustive: never = action;
  return exhaustive;
}
