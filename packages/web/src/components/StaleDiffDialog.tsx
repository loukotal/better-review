import { Show } from "solid-js";

import { Button, Dialog } from "../design-system";

/** Prompt shown when the displayed diff is behind the PR head (or GitHub rejected a comment). */
export function StaleDiffDialog(props: {
  open: boolean;
  onDismiss: () => void;
  refreshError?: string;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <Dialog open={props.open} onClose={props.onDismiss} title="Outdated diff">
      <p class="text-sm">
        The pull request changed. Refresh the diff before adding more inline comments. Saved
        comments are available in the GitHub queue and can be moved to a line on the refreshed diff.
        Copy any unsent text before refreshing.
      </p>
      <Show when={props.refreshError}>
        <p role="alert" class="mt-3 text-sm text-warning">
          {props.refreshError}
        </p>
      </Show>
      <div class="mt-4 flex justify-end gap-2">
        <Button onClick={props.onDismiss}>Close</Button>
        <Button onClick={props.onRefresh} disabled={props.refreshing}>
          {props.refreshing ? "Refreshing…" : "Refresh diff"}
        </Button>
      </div>
    </Dialog>
  );
}
