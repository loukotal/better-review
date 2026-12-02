import { For, Show } from "solid-js";

import type { ReviewSession, ReviewSessionDiffVariant } from "@better-review/shared";

import { Popover, Select } from "../../design-system";
import { getVariantCommits } from "../../lib/agent-review-context";
import { formatTimestamp, type ReviewSessionWithContext } from "./agent-review-helpers";

/** "Session details" popover: session history switcher, scope, commits and metadata. */
export function SessionDetailsPopover(props: {
  session: ReviewSessionWithContext;
  sessionHistory: ReviewSession[] | undefined;
  sessionId: string;
  rangeBaseSha: string | null;
  selectedDiffVariant: ReviewSessionDiffVariant | null;
}) {
  return (
    <Popover label="Session details" width={360}>
      <div class="space-y-2 mb-4">
        <p class="text-sm text-text-muted">Review session history</p>
        <Show when={(props.sessionHistory?.length ?? 0) > 1}>
          <Select
            compact
            value={props.sessionId}
            aria-label="Review session history"
            class="w-full"
            onInput={(event) => {
              const sessionId = event.currentTarget.value;
              if (sessionId !== props.sessionId) {
                window.location.assign(`/agent-review/${encodeURIComponent(sessionId)}`);
              }
            }}
          >
            <For each={props.sessionHistory ?? []}>
              {(reviewSession) => (
                <option value={reviewSession.id}>
                  {new Date(reviewSession.createdAt).toLocaleString()} - {reviewSession.title}
                </option>
              )}
            </For>
          </Select>
        </Show>
      </div>
      <dl class="space-y-3 text-sm">
        <Show when={props.session.branch !== undefined}>
          <div>
            <dt class="text-text-muted">Branch at creation</dt>
            <dd class="break-all font-mono text-xs">{props.session.branch ?? "Detached HEAD"}</dd>
          </div>
        </Show>
        <Show when={!props.rangeBaseSha && props.selectedDiffVariant}>
          {(variant) => (
            <>
              <div>
                <dt class="text-text-muted">Review scope</dt>
                <dd>{variant().label}</dd>
                <Show when={variant().description}>
                  {(description) => <dd class="text-xs text-text-faint">{description()}</dd>}
                </Show>
              </div>
              <Show when={getVariantCommits(variant()).length > 0}>
                <div>
                  <dt class="text-text-muted">Commits ({getVariantCommits(variant()).length})</dt>
                  <dd class="max-h-64 overflow-y-auto space-y-3 mt-1">
                    <For each={getVariantCommits(variant())}>
                      {(commit) => (
                        <div>
                          <p class="break-all font-mono text-xs">{commit.sha}</p>
                          <p class="mt-1 whitespace-pre-wrap break-words">{commit.message}</p>
                        </div>
                      )}
                    </For>
                  </dd>
                </div>
              </Show>
            </>
          )}
        </Show>
        <div>
          <dt class="text-text-muted">Created</dt>
          <dd>{formatTimestamp(props.session.createdAt)}</dd>
        </div>
        <div>
          <dt class="text-text-muted">Origin</dt>
          <dd>{props.session.origin}</dd>
        </div>
        <Show when={props.session.cwd}>
          {(cwd) => (
            <div>
              <dt class="text-text-muted">Working directory</dt>
              <dd class="break-all font-mono text-xs">{cwd()}</dd>
            </div>
          )}
        </Show>
      </dl>
    </Popover>
  );
}
