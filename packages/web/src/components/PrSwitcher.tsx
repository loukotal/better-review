import { Show } from "solid-js";

import { Button, TextInput } from "../design-system";
import type { PrLoadError } from "../lib/errors";

/** The "open a pull request" URL form in the header, and the PR load error. */
export function PrSwitcher(props: {
  prUrl: string;
  onPrUrlInput: (value: string) => void;
  loadedPrUrl: string | null;
  switchingPr: boolean;
  loading: boolean;
  error: PrLoadError | null;
  onSubmit: (event: SubmitEvent) => void;
  onCancel: () => void;
}) {
  return (
    <Show when={!props.loadedPrUrl || props.switchingPr || props.error}>
      <div class="px-4 pb-3">
        <Show when={!props.loadedPrUrl || props.switchingPr}>
          <form
            id="pr-switcher"
            onSubmit={(e) => props.onSubmit(e)}
            class="mt-2 flex items-center gap-2 border-t border-border pt-2"
          >
            <TextInput
              type="text"
              inputMode="url"
              size="sm"
              value={props.prUrl}
              onInput={(e) => props.onPrUrlInput(e.currentTarget.value)}
              placeholder="github.com/owner/repo/pull/123"
              aria-label="Pull request URL"
              class="min-w-0 flex-1 font-mono"
            />
            <Show when={!props.loadedPrUrl || props.prUrl.trim() !== props.loadedPrUrl}>
              <Button
                type="submit"
                disabled={props.loading || !props.prUrl.trim()}
                variant="primary"
                size="sm"
              >
                {props.loading ? "Opening…" : props.error ? "Try again" : "Open"}
              </Button>
            </Show>
            <Show when={props.loadedPrUrl}>
              <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>
                Cancel
              </Button>
            </Show>
          </form>
        </Show>

        <Show when={props.error}>
          {(loadError) => (
            <div
              role="alert"
              aria-live="polite"
              class="mt-3 flex max-w-3xl items-start gap-2.5 border border-error/50 bg-diff-remove-bg px-3 py-2.5"
            >
              <span
                aria-hidden="true"
                class="mt-0.5 flex size-4 shrink-0 items-center justify-center border border-error/60 font-mono text-xs font-semibold text-diff-remove-text"
              >
                !
              </span>
              <div class="min-w-0">
                <p class="m-0 text-sm font-medium text-diff-remove-text">{loadError().title}</p>
                <p class="m-0 mt-0.5 text-sm leading-5 text-text">{loadError().message}</p>
              </div>
            </div>
          )}
        </Show>
      </div>
    </Show>
  );
}
