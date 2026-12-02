import { type Resource, createSignal, For, Show } from "solid-js";

import type { ReviewSessionAnnotation, ReviewSessionResult } from "@better-review/shared";

import { Badge, Button, Textarea, PanelHeader, MessageForm } from "../../design-system";
import { annotationLabel, annotationLocation } from "./agent-review-helpers";

export function AnnotationsPanel(props: {
  annotations: ReviewSessionAnnotation[];
  result: Resource<ReviewSessionResult | null>;
  isDiffSession: boolean;
  onRemove: (id: string) => void;
  onUpdate: (id: string, comment: string) => void;
  annotationsHidden: boolean;
  onAnnotationsHiddenChange: (hidden: boolean) => void;
  onNavigate?: (annotation: ReviewSessionAnnotation) => void;
}) {
  const items = () => props.result()?.annotations ?? props.annotations;
  const [editingAnnotationId, setEditingAnnotationId] = createSignal<string | null>(null);
  const [editingComment, setEditingComment] = createSignal("");

  const startEditing = (annotation: ReviewSessionAnnotation) => {
    setEditingAnnotationId(annotation.id);
    setEditingComment(annotation.comment);
  };

  const cancelEditing = () => {
    setEditingAnnotationId(null);
    setEditingComment("");
  };

  const saveEditing = () => {
    const annotationId = editingAnnotationId();
    const comment = editingComment().trim();
    if (!annotationId || comment.length === 0) return;
    props.onUpdate(annotationId, comment);
    cancelEditing();
  };

  return (
    <div class="p-3 space-y-3">
      <PanelHeader
        class="-mx-3 -mt-3"
        title="Review notes"
        actions={
          <>
            <Badge variant="neutral">{items().length}</Badge>
            <Show when={items().length > 0}>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={items().length === 0}
                onClick={() => props.onAnnotationsHiddenChange(!props.annotationsHidden)}
                title={
                  props.annotationsHidden
                    ? "Show all comments and annotations"
                    : "Hide all comments and annotations"
                }
              >
                {props.annotationsHidden ? "Show all" : "Hide all"}
              </Button>
            </Show>
          </>
        }
      />

      <Show
        when={!props.annotationsHidden}
        fallback={
          <div class="border border-border border-dashed px-3 py-4 text-center text-xs text-text-faint">
            All comments and annotations are hidden.
          </div>
        }
      >
        <Show
          when={items().length > 0}
          fallback={
            <div class="text-xs text-text-faint py-3">
              {props.isDiffSession
                ? "Add comments on lines as you review."
                : "Highlight text to attach notes."}
            </div>
          }
        >
          <div class="space-y-2">
            <For each={items()}>
              {(annotation) => {
                const location = () => annotationLocation(annotation);
                return (
                  <MessageForm
                    onSubmit={saveEditing}
                    id={annotation.id}
                    aria-label="Edit review note"
                    class="border border-border bg-bg p-3"
                  >
                    <div class="flex items-start justify-between gap-2">
                      <div class="min-w-0 flex-1 text-left">
                        <button
                          type="button"
                          class="flex min-w-0 max-w-full items-baseline gap-2 text-left disabled:cursor-default"
                          onClick={() => props.onNavigate?.(annotation)}
                          disabled={!props.onNavigate}
                          title={
                            annotation.filePath ? `Go to ${annotationLabel(annotation)}` : undefined
                          }
                        >
                          <span
                            class="truncate font-mono text-[0.6875rem] text-text"
                            title={location().title}
                          >
                            {location().title}
                          </span>
                          <Show when={location().detail}>
                            {(detail) => (
                              <span class="shrink-0 text-[0.6875rem] text-text-faint">
                                {detail()}
                              </span>
                            )}
                          </Show>
                        </button>
                        <Show
                          when={editingAnnotationId() === annotation.id}
                          fallback={
                            <p class="m-0 mt-2 whitespace-pre-wrap text-xs leading-5 text-text">
                              {annotation.comment}
                            </p>
                          }
                        >
                          <Textarea
                            value={editingComment()}
                            onInput={(event) => setEditingComment(event.currentTarget.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Escape" && !event.isComposing) {
                                event.preventDefault();
                                event.stopPropagation();
                                cancelEditing();
                              }
                            }}
                            class="mt-2 min-h-20 text-xs"
                            onClick={(event) => event.stopPropagation()}
                          />
                        </Show>
                        <blockquote class="m-0 mt-2 line-clamp-3 border-l border-border pl-2 text-[0.6875rem] leading-4 text-text-faint">
                          {annotation.quote}
                        </blockquote>
                      </div>
                      <Show when={!props.result()}>
                        <div class="flex shrink-0 flex-col gap-1">
                          <Show
                            when={editingAnnotationId() === annotation.id}
                            fallback={
                              <>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => startEditing(annotation)}
                                  title="Edit annotation"
                                >
                                  Edit
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => props.onRemove(annotation.id)}
                                  title="Remove annotation"
                                >
                                  ×
                                </Button>
                              </>
                            }
                          >
                            <Button
                              type="submit"
                              variant="primary"
                              size="xs"
                              disabled={editingComment().trim().length === 0}
                              title="Save annotation"
                            >
                              Save
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={cancelEditing}
                              title="Cancel editing"
                            >
                              Cancel
                            </Button>
                          </Show>
                        </div>
                      </Show>
                    </div>
                  </MessageForm>
                );
              }}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
