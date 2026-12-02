import { For, Show } from "solid-js";

import { Button } from "../design-system";
import type { useStaleDiff } from "../hooks/useStaleDiff";

type MovableComment = ReturnType<ReturnType<typeof useStaleDiff>["movableComments"]>[number];

/** Saved inline comments from an older head that can be moved onto the displayed diff. */
export function MoveSavedComments(props: {
  comments: MovableComment[];
  movingComment?: MovableComment;
  movingCommentId?: string;
  onCancelMove: () => void;
  onStartMove: (operationId: string) => void;
}) {
  return (
    <section
      aria-label="Move saved inline comments"
      class="space-y-2 border-b border-border p-3 text-sm"
    >
      <Show when={props.movingComment} fallback={<p>Move a saved comment to this diff:</p>}>
        {(comment) => (
          <p role="status" class="flex flex-wrap items-center gap-2">
            Choose a line or range on this diff for the comment from {comment().action.anchor.path}:
            {comment().action.anchor.line}.
            <Button size="xs" onClick={() => props.onCancelMove()}>
              Cancel move
            </Button>
          </p>
        )}
      </Show>
      <ul class="max-h-28 space-y-1 overflow-y-auto">
        <For each={props.comments}>
          {(comment) => (
            <li class="flex min-w-0 items-center gap-2">
              <Button
                size="xs"
                disabled={props.movingCommentId === comment.operationId}
                onClick={() => props.onStartMove(comment.operationId)}
              >
                Move comment
              </Button>
              <span class="truncate">
                {comment.action.anchor.path}:{comment.action.anchor.line}
                {" · "}
                {comment.action.body}
              </span>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}
