import { type Resource, Match, Show, Switch } from "solid-js";

import type { ReviewSessionResult } from "@better-review/shared";

import { Alert, Badge, Button, Textarea, MessageForm } from "../../design-system";
import { formatTimestamp } from "./agent-review-helpers";

export function SubmitBar(props: {
  feedback: string;
  setFeedback: (v: string) => void;
  submitting: boolean;
  submitError: string | null;
  canSubmit: boolean;
  result: Resource<ReviewSessionResult | null>;
  onSubmit: (approved: boolean) => void;
  autoCloseCountdown: number | null;
}) {
  return (
    <Switch>
      <Match when={props.result.loading}>
        <div class="px-4 py-3 text-sm text-text-faint">Loading existing result...</div>
      </Match>
      <Match when={!props.result.error && props.result()}>
        {(existingResult) => (
          <div class="px-4 py-3 space-y-2">
            <div class="flex items-center gap-3">
              <Badge variant={existingResult().approved ? "success" : "warning"}>
                {existingResult().approved ? "Approved" : "Changes Requested"}
              </Badge>
              <span class="text-xs text-text-faint">
                Submitted {formatTimestamp(existingResult().submittedAt)}
              </span>
            </div>
            <p class="text-sm text-text-muted">
              Review submitted. The CLI should continue now. You can close this tab.
            </p>
            <Show when={props.autoCloseCountdown !== null}>
              <p class="text-xs text-text-faint">Closing in {props.autoCloseCountdown}s...</p>
            </Show>
          </div>
        )}
      </Match>
      <Match when={true}>
        <MessageForm
          class="space-y-3 px-4 py-3"
          aria-label="Submit review"
          onSubmit={(event) =>
            props.onSubmit((event.submitter as HTMLButtonElement)?.value === "approve")
          }
        >
          <Show when={props.result.error}>
            <Alert intent="danger" title="Could not load review result">
              {props.result.error?.message}
            </Alert>
          </Show>

          <Textarea
            aria-label="Review verdict"
            value={props.feedback}
            onInput={(event) => props.setFeedback(event.currentTarget.value)}
            placeholder="Write your verdict..."
            class="min-h-20"
            disabled={props.submitting}
          />

          <Show when={props.submitError}>
            <Alert intent="danger" title="Could not submit review">
              {props.submitError}
            </Alert>
          </Show>

          <div class="flex gap-2">
            <Button
              type="submit"
              value="approve"
              variant="success"
              size="sm"
              disabled={!props.canSubmit || props.submitting}
            >
              {props.submitting ? "Submitting..." : "Approve"}
            </Button>
            <Button
              type="submit"
              value="request-changes"
              data-default-submit
              title="Request changes (Cmd/Ctrl+Enter)"
              variant="danger"
              size="sm"
              disabled={!props.canSubmit || props.submitting}
            >
              {props.submitting ? "Submitting..." : "Request Changes"}
            </Button>
          </div>
        </MessageForm>
      </Match>
    </Switch>
  );
}
