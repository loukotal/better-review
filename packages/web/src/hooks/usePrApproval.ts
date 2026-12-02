import { createEffect, type Accessor } from "solid-js";

import type { PrDetail, PrStatus } from "@better-review/shared";

import { githubConfirmationState } from "../lib/github-comment-views";
import { currentGithubActor, githubPrScope, githubWrites } from "../lib/github-writes";
import { knownPrAuthorship, rememberPrAuthorship } from "../lib/pr-authorship";

export type PrMetadata = Extract<
  NonNullable<PrDetail["metadata"]>,
  { status: "available" }
>["data"];
export type OutboxOperations = ReturnType<typeof githubWrites.getState>["operations"];

/**
 * PR authorship and the approval / draft-action gating that depends on it.
 * Call synchronously inside the component so the authorship effect shares its owner.
 */
export function usePrApproval(options: {
  prUrl: Accessor<string>;
  loadedPrUrl: Accessor<string | null>;
  detailMetadata: Accessor<PrMetadata | undefined>;
  displayMetadata: Accessor<PrMetadata | undefined>;
  detailError: Accessor<string | undefined>;
  detailHead: Accessor<string | undefined>;
  changesActive: Accessor<boolean>;
  focusMode: Accessor<boolean>;
  outboxVersion: Accessor<number>;
  outboxOperations: Accessor<OutboxOperations>;
  prStatus: Accessor<PrStatus | null>;
}) {
  const {
    prUrl,
    loadedPrUrl,
    detailMetadata,
    displayMetadata,
    detailError,
    detailHead,
    changesActive,
    focusMode,
    outboxVersion,
    outboxOperations,
    prStatus,
  } = options;

  /**
   * GitHub rejects self-approval. PR detail is authoritative; until it arrives the cached PR
   * list and the last confirmed value answer immediately, so the right button shows at once.
   */
  const viewerAuthorship = (): "author" | "other" | "unknown" => {
    const url = loadedPrUrl() ?? prUrl();
    if (!url) return "unknown";
    const metadata = detailMetadata() ?? displayMetadata();
    let confirmed: boolean | undefined;
    try {
      if (metadata && githubPrScope(metadata.url).url === githubPrScope(url).url)
        confirmed = metadata.viewerDidAuthor === true;
    } catch {
      /* Fall through to the hint. */
    }
    const known = confirmed ?? knownPrAuthorship(url);
    if (known === undefined) return detailError() ? "other" : "unknown";
    return known ? "author" : "other";
  };
  createEffect(() => {
    const url = loadedPrUrl();
    const metadata = detailMetadata();
    if (!url || !metadata || typeof metadata.viewerDidAuthor !== "boolean") return;
    try {
      if (githubPrScope(metadata.url).url !== githubPrScope(url).url) return;
    } catch {
      return;
    }
    rememberPrAuthorship(url, metadata.viewerDidAuthor);
  });
  const viewerAuthored = () => viewerAuthorship() === "author";
  const canOfferApprove = () => viewerAuthorship() === "other";
  /** The authored PR's Approve slot (Changes status bar) carries the draft action. */
  const draftInStatusSlot = () =>
    !!loadedPrUrl() && viewerAuthored() && changesActive() && !focusMode();
  const approval = (head: string | null | undefined) => {
    outboxVersion();
    const url = loadedPrUrl();
    const selected = url
      ? githubConfirmationState.approval({
          url,
          head,
          actor: currentGithubActor(),
          status: prStatus(),
          operations: outboxOperations(),
        })
      : { operations: [], state: undefined };
    // Saved intents remain accessible for the displayed head even when fresh
    // detail has moved ahead. Only the approval badge needs current-read authority.
    return {
      ...selected,
      state:
        url && url === prUrl() && (!detailHead() || detailHead() === head)
          ? selected.state
          : undefined,
    };
  };

  return { canOfferApprove, draftInStatusSlot, approval };
}
