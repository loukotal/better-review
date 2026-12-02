import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";

import { githubRetriesOnReviewedCommit } from "@better-review/shared";

import { currentGithubActor } from "../lib/github-writes";
import type { OutboxOperations } from "./usePrApproval";

/**
 * Outdated-diff detection (PR head moved, or GitHub rejected an inline comment as
 * `head-changed`), the stale-diff dialog/refresh state, and saved inline comments that can be
 * moved onto the displayed diff. The owning component resets this state on PR load and refresh.
 */
export function useStaleDiff(options: {
  prUrl: Accessor<string>;
  loadedPrUrl: Accessor<string | null>;
  diffRevision: Accessor<{ headSha?: string | null; comparisonBaseSha?: string | null }>;
  detailHead: Accessor<string | undefined>;
  outboxOperations: Accessor<OutboxOperations>;
}) {
  const { prUrl, loadedPrUrl, diffRevision, detailHead, outboxOperations } = options;

  const displayedDiffKey = createMemo(() => {
    const url = loadedPrUrl();
    const head = diffRevision().headSha;
    return url && url === prUrl() && head ? `${url}:${head}` : undefined;
  });
  const [rejectedDiff, setRejectedDiff] = createSignal<string>();
  const [dismissedStaleDialog, setDismissedStaleDialog] = createSignal<string>();
  const [refreshingDiff, setRefreshingDiff] = createSignal(false);
  const [diffRefreshError, setDiffRefreshError] = createSignal<string>();
  const verifiedRejections = new Map<string, number>();
  const rejectedInlineComments = createMemo(() =>
    outboxOperations().flatMap(({ command, operation }) =>
      command.action.kind === "inline-comment" &&
      command.action.expectedHeadSha === diffRevision().headSha &&
      operation?.status === "retry-failed" &&
      operation.error?.code === "head-changed"
        ? [operation]
        : [],
    ),
  );
  createEffect(() => {
    const key = displayedDiffKey();
    if (
      key &&
      rejectedInlineComments().some(
        ({ command, revision }) => revision > (verifiedRejections.get(command.operationId) ?? -1),
      )
    )
      setRejectedDiff(key);
  });
  const staleDiff = () => {
    const key = displayedDiffKey();
    return key &&
      (rejectedDiff() === key || (detailHead() && detailHead() !== diffRevision().headSha))
      ? key
      : undefined;
  };
  const canStartInlineComment = () => {
    if (!staleDiff()) return true;
    setDismissedStaleDialog(undefined);
    return false;
  };
  const [movingCommentId, setMovingCommentId] = createSignal<string>();
  const [movedCommentIds, setMovedCommentIds] = createSignal(new Set<string>());
  const [moveCommentNotice, setMoveCommentNotice] = createSignal<string>();
  const movingSubmissions = new Set<string>();
  const movableComments = createMemo(() => {
    if (!displayedDiffKey() || staleDiff()) return [];
    return outboxOperations().flatMap(({ operation }) => {
      if (!operation || !githubRetriesOnReviewedCommit(operation)) return [];
      const { action, operationId, expectedActor } = operation.command;
      return action.kind === "inline-comment" &&
        action.expectedHeadSha !== diffRevision().headSha &&
        expectedActor.id === currentGithubActor()?.id &&
        !movedCommentIds().has(operationId)
        ? [{ action, body: action.body, operationId, operation }]
        : [];
    });
  });
  const movingComment = () =>
    movableComments().find(({ operationId }) => operationId === movingCommentId());

  return {
    verifiedRejections,
    rejectedInlineComments,
    setRejectedDiff,
    staleDiff,
    canStartInlineComment,
    dismissedStaleDialog,
    setDismissedStaleDialog,
    refreshingDiff,
    setRefreshingDiff,
    diffRefreshError,
    setDiffRefreshError,
    movingSubmissions,
    movableComments,
    movingComment,
    movingCommentId,
    setMovingCommentId,
    setMovedCommentIds,
    moveCommentNotice,
    setMoveCommentNotice,
  };
}
