import { Show } from "solid-js";

import { SpinnerIcon } from "../icons/spinner-icon";

/** Centre of the Changes tab before a diff is ready: a loading spinner or the open-a-PR hint. */
export function ChangesPlaceholder(props: { loading: boolean }) {
  return (
    <div class="flex-1 flex items-center justify-center">
      <Show
        when={props.loading}
        fallback={
          <div class="w-full max-w-md px-6 text-center">
            <h2 class="text-lg font-semibold tracking-tight text-text">Open a pull request</h2>
            <p class="mt-2 text-sm leading-relaxed text-text-muted">
              Paste a GitHub PR URL above to start reviewing.
            </p>
            <p class="mt-4 font-mono text-xs text-text-faint">github.com/owner/repo/pull/123</p>
          </div>
        }
      >
        <div class="flex items-center gap-3">
          <SpinnerIcon class="animate-spin text-accent" size={20} />
          <span class="text-text-faint text-base">Loading PR...</span>
        </div>
      </Show>
    </div>
  );
}
