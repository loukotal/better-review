import type { PrDetail } from "@better-review/shared";

/** Human reason a verified detail read gives for (not) allowing draft status changes. */
export function draftPermissionReason(detail: PrDetail | undefined): string | null {
  const section = detail?.stageCapabilities;
  return section?.status === "available"
    ? section.data.reason
    : (section?.message ?? "Refresh PR details to verify draft permissions.");
}

/** Subset of `githubConfirmationState.draft(...)` the one-way list action needs. */
export interface DraftConfirmationView {
  pending: readonly unknown[];
  confirmed?: { draft: boolean };
  metadata?: { draft: boolean };
  allowed: boolean;
  action?: { kind: "set-draft"; pullRequestId: string; draft: boolean };
}

export type ReadyForReviewPlan =
  | { kind: "queue"; action: { kind: "set-draft"; pullRequestId: string; draft: false } }
  | { kind: "blocked"; message: string };

/**
 * Decide whether a one-click "Ready for review" may be queued, using only a fresh
 * detail read's confirmation state. Never toggles: only a verified draft PR yields
 * an explicit draft=false action; everything else fails closed with a reason.
 */
export function planReadyForReview(input: {
  state: DraftConfirmationView;
  detail: PrDetail | undefined;
  actorKnown: boolean;
}): ReadyForReviewPlan {
  const { state } = input;
  if (state.pending.length > 0)
    return { kind: "blocked", message: "A draft status change is already queued for this PR." };
  if (state.confirmed)
    return {
      kind: "blocked",
      message: "GitHub already confirmed a draft status change. Refresh the list.",
    };
  if (!input.actorKnown)
    return {
      kind: "blocked",
      message: "GitHub account is not known yet. Run gh auth login for github.com and try again.",
    };
  if (state.metadata && !state.metadata.draft)
    return { kind: "blocked", message: "This PR is already ready for review." };
  const action = state.action;
  if (!state.allowed || !state.metadata || action?.kind !== "set-draft" || action.draft !== false)
    return {
      kind: "blocked",
      message:
        draftPermissionReason(input.detail) ??
        "GitHub did not verify that you can change this PR's draft status.",
    };
  return {
    kind: "queue",
    action: { kind: "set-draft", pullRequestId: action.pullRequestId, draft: false },
  };
}
