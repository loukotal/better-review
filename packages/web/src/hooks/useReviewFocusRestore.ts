import { createRenderEffect, on, type Accessor } from "solid-js";

/**
 * Remembers the focused element (and text selection) inside the Changes tab when it is hidden,
 * and restores it when Changes becomes active again. Call synchronously inside the component:
 * the render effect must be created before the JSX that hides/inerts Changes.
 */
export function useReviewFocusRestore(changesActive: Accessor<boolean>) {
  let changesRoot: HTMLDivElement | undefined;
  let reviewFocus:
    | {
        element: HTMLElement;
        selection?: [number | null, number | null, "forward" | "backward" | "none" | null];
      }
    | undefined;
  const rememberReviewFocus = () => {
    const element = document.activeElement;
    if (
      !(element instanceof HTMLElement) ||
      (!changesRoot?.contains(element) && !element.closest('[aria-label="Ask about selection"]'))
    )
      return;
    reviewFocus = {
      element,
      selection:
        element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement
          ? [element.selectionStart, element.selectionEnd, element.selectionDirection]
          : undefined,
    };
  };
  // Run before JSX hides/inerts Changes, including browser history transitions.
  createRenderEffect(
    on(
      changesActive,
      (active, previous) => {
        if (previous && !active) rememberReviewFocus();
        if (!active) return;
        const saved = reviewFocus;
        const focusAtTransition = document.activeElement;
        requestAnimationFrame(() => {
          if (!changesActive() || !saved?.element.isConnected || saved.element.closest("[inert]"))
            return;
          if (
            document.activeElement !== focusAtTransition ||
            (focusAtTransition !== document.body &&
              focusAtTransition !== document.documentElement &&
              focusAtTransition !== saved.element &&
              !(
                focusAtTransition instanceof Element &&
                focusAtTransition.closest('[aria-label="Pull request tabs"]')
              ))
          )
            return;
          saved.element.focus({ preventScroll: true });
          if (
            saved.selection &&
            (saved.element instanceof HTMLTextAreaElement ||
              saved.element instanceof HTMLInputElement)
          ) {
            const [start, end, direction] = saved.selection;
            if (start !== null && end !== null)
              saved.element.setSelectionRange(start, end, direction ?? undefined);
          }
        });
      },
      { defer: true },
    ),
  );

  return {
    rememberReviewFocus,
    /** Drop the remembered focus, e.g. when another PR loads. */
    forgetReviewFocus: () => {
      reviewFocus = undefined;
    },
    /** Ref for the Changes root; only focus inside it (or the ask editor) is remembered. */
    setChangesRoot: (element: HTMLDivElement) => {
      changesRoot = element;
    },
  };
}
