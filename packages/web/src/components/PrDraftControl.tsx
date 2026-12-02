import { createEffect, createMemo, createSignal, on, Show } from "solid-js";

import type { PrDetail } from "@better-review/shared";

import { Button } from "../design-system";
import { githubConfirmationState } from "../lib/github-comment-views";
import type { BrowserGithubOperation } from "../lib/github-outbox";
import { currentGithubActor, githubPrScope, queueGithubWrite } from "../lib/github-writes";
import { draftPermissionReason } from "../lib/pr-ready-for-review";
import { GithubSyncStatus, githubSyncState } from "./GithubSyncStatus";

/**
 * Detail is live evidence, never the retained display snapshot.
 *
 * Placements share one state machine (state lives in the outbox, not here):
 * "header" (tab bar) and "status" (the Approve slot of an authored PR's status bar)
 * offer the prominent draft-side action (Ready for review) only when the viewer may
 * use it or an intent is in flight; "overview" keeps the rarer ready-side action
 * (Convert to draft). The parent mounts at most one draft-side placement; a confirmed
 * receipt stays where the user acted until fresh details retire it.
 */
export function PrDraftControl(props: {
  url: string;
  detail?: PrDetail;
  canSubmit: boolean;
  operations: readonly BrowserGithubOperation[];
  placement: "header" | "status" | "overview";
}) {
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string>();
  createEffect(
    on(
      () => props.url,
      () => setError(undefined),
    ),
  );
  const confirmation = createMemo(() =>
    githubConfirmationState.draft({
      url: props.url,
      detail: props.detail,
      actor: currentGithubActor(),
      operations: props.operations,
    }),
  );
  const confirmed = () => confirmation().confirmed;
  const pending = () => confirmation().pending;
  const metadata = () => confirmation().metadata;
  const waitingForDetail = () => !!confirmed();
  const allowed = () => props.canSubmit && confirmation().allowed;
  const submit = async () => {
    const action = confirmation().action,
      url = props.url;
    if (!action || !allowed() || saving() || pending().length || waitingForDetail()) return;
    // Freeze identity and desired state before any await. Never toggle remotely.
    setSaving(true);
    setError(undefined);
    try {
      await queueGithubWrite(url, action);
    } catch (cause) {
      if (props.url === url)
        setError(cause instanceof Error ? cause.message : "Draft status could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  const reason = () => draftPermissionReason(props.detail);
  const header = () => props.placement !== "overview";
  const compact = () => props.placement === "status";
  const draftSide = () => {
    const receipt = confirmed();
    return receipt ? !receipt.draft : metadata()?.draft === true;
  };
  const visible = () =>
    header()
      ? draftSide() &&
        (allowed() || saving() || pending().length > 0 || waitingForDetail() || !!error())
      : !draftSide();
  return (
    <Show when={visible()}>
      <div
        class={header() ? "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" : "space-y-1"}
        title={!allowed() ? (reason() ?? undefined) : undefined}
        data-pr-draft-control={props.placement}
      >
        <div class="flex items-center gap-2">
          <Button
            size="sm"
            variant={header() ? "primary" : "secondary"}
            disabled={!allowed() || saving() || pending().length > 0 || waitingForDetail()}
            onClick={() => void submit()}
          >
            {waitingForDetail()
              ? confirmed()?.draft
                ? "Converted to draft"
                : "Ready for review"
              : metadata()?.draft
                ? "Ready for review"
                : "Convert to draft"}
          </Button>
          <Show when={saving() || pending().length}>
            <GithubSyncStatus
              status={saving() ? "saving-local" : (githubSyncState(pending()) ?? "queued")}
              scope={githubPrScope(props.url)}
              operations={pending()}
              iconOnly={compact()}
            />
          </Show>
        </div>
        <Show when={waitingForDetail()}>
          <p
            role="status"
            class="text-xs text-text-muted"
            title={compact() ? "Refresh PR details before changing status again." : undefined}
          >
            {compact()
              ? "GitHub confirmed."
              : "GitHub confirmed. Refresh PR details before changing status again."}
          </p>
        </Show>
        <Show when={error()}>
          <p role="alert" class={`text-xs text-danger ${compact() ? "max-w-64" : ""}`}>
            {error()}
          </p>
        </Show>
      </div>
    </Show>
  );
}
