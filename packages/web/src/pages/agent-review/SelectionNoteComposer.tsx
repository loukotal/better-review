import { Show } from "solid-js";

import { Button, Textarea, MessageForm } from "../../design-system";
import type { SelectionComposer } from "./useSelectionComposer";

/** Floating "Add note" action and note composer for markdown text selections. */
export function SelectionNoteComposer(props: {
  composer: SelectionComposer;
  isDiffSession: boolean;
  setComposerRef: (element: HTMLElement) => void;
}) {
  return (
    <>
      <Show
        when={!props.isDiffSession && props.composer.draftQuote() && !props.composer.composerOpen()}
      >
        <Show when={props.composer.selectionActionPosition()}>
          {(position) => (
            <button
              ref={(element) => {
                props.setComposerRef(element);
              }}
              type="button"
              class="fixed z-50 border border-border bg-bg-surface px-2.5 py-1.5 text-xs font-medium text-text shadow-md hover:border-accent/50 hover:bg-bg-elevated"
              style={{
                top: `${position().top}px`,
                left: `${position().left}px`,
              }}
              onPointerDown={(event) => event.preventDefault()}
              onClick={props.composer.openComposer}
            >
              Add note
            </button>
          )}
        </Show>
      </Show>

      <Show
        when={!props.isDiffSession && props.composer.draftQuote() && props.composer.composerOpen()}
      >
        {(quote) => (
          <Show when={props.composer.composerPosition()}>
            {(position) => (
              <div
                ref={(element) => {
                  props.setComposerRef(element);
                  return undefined;
                }}
                class="fixed z-50 w-[min(380px,calc(100vw-2rem))] border border-accent/30 bg-bg shadow-lg"
                style={{
                  top: `${position().top}px`,
                  left: `${position().left}px`,
                }}
              >
                <div class="border-b border-accent/20 bg-accent/5 px-4 py-3">
                  <div class="flex items-center justify-between gap-3">
                    <div class="text-xs text-accent">Attach Note</div>
                    <div class="text-xs text-text-faint">Cmd/Ctrl+Enter to save</div>
                  </div>
                </div>
                <MessageForm
                  onSubmit={props.composer.addAnnotation}
                  aria-label="Attach note"
                  class="space-y-3 px-4 py-4"
                >
                  <blockquote class="m-0 bg-accent/5 px-3 py-2 text-sm text-text">
                    {quote()}
                  </blockquote>
                  <Textarea
                    ref={(element) => {
                      props.composer.setComposerTextareaRef(element);
                    }}
                    value={props.composer.annotationComment()}
                    onInput={(event) =>
                      props.composer.setAnnotationComment(event.currentTarget.value)
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && !event.isComposing) {
                        event.preventDefault();
                        event.stopPropagation();
                        props.composer.clearDraftSelection();
                      }
                    }}
                    placeholder="Attach a comment to this selection..."
                    class="min-h-24"
                  />
                  <div class="flex items-center justify-between gap-3">
                    <div class="text-xs text-text-faint">Esc to cancel</div>
                    <div class="flex gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={props.composer.clearDraftSelection}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        disabled={props.composer.annotationComment().trim().length === 0}
                      >
                        Save Note
                      </Button>
                    </div>
                  </div>
                </MessageForm>
              </div>
            )}
          </Show>
        )}
      </Show>
    </>
  );
}
