import { createSignal } from "solid-js";

import type { ReviewSessionAnnotation } from "@better-review/shared";

import {
  getSelectionOffsets,
  normalizeSelectedText,
  type TextOffsetRange,
} from "../../lib/review-annotation-dom";
import { createAnnotationId, type FloatingComposerPosition } from "./agent-review-helpers";

/**
 * Text selection in the rendered markdown -> floating "Add note" action ->
 * note composer -> new selection annotation.
 */
export function useSelectionComposer(options: {
  /** The rendered markdown container (read lazily; assigned by a JSX ref). */
  markdownRoot: () => HTMLElement | undefined;
  onAddAnnotation: (annotation: ReviewSessionAnnotation) => void;
}) {
  const [annotationComment, setAnnotationComment] = createSignal("");
  const [draftQuote, setDraftQuote] = createSignal<string | null>(null);
  const [composerOpen, setComposerOpen] = createSignal(false);
  const [composerPosition, setComposerPosition] = createSignal<FloatingComposerPosition | null>(
    null,
  );
  const [selectionActionPosition, setSelectionActionPosition] =
    createSignal<FloatingComposerPosition | null>(null);
  const [draftOffsets, setDraftOffsets] = createSignal<TextOffsetRange | null>(null);
  let composerTextareaRef: HTMLTextAreaElement | undefined;

  const dismissComposer = (clearSelection = true) => {
    setDraftQuote(null);
    setAnnotationComment("");
    setComposerOpen(false);
    setComposerPosition(null);
    setSelectionActionPosition(null);
    setDraftOffsets(null);
    if (clearSelection) {
      window.getSelection()?.removeAllRanges();
    }
  };

  const updateComposerFromSelection = () => {
    const root = options.markdownRoot();
    if (!root) return;

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      dismissComposer(false);
      return;
    }

    const range = selection.getRangeAt(0);
    const commonAncestor = range.commonAncestorContainer;
    const anchorNode =
      commonAncestor.nodeType === Node.TEXT_NODE ? commonAncestor.parentNode : commonAncestor;

    if (!anchorNode || !root.contains(anchorNode)) {
      dismissComposer(false);
      return;
    }

    const selected = normalizeSelectedText(selection.toString());
    if (selected.length === 0) {
      dismissComposer(false);
      return;
    }

    const rect = range.getBoundingClientRect();
    const nextTop = Math.max(24, rect.bottom + 14);
    const nextLeft = Math.min(
      Math.max(24, rect.left + rect.width / 2 - 190),
      Math.max(16, window.innerWidth - 400),
    );

    setDraftQuote(selected);
    setDraftOffsets(getSelectionOffsets(root, range));
    setComposerOpen(false);
    setComposerPosition({
      top: nextTop,
      left: nextLeft,
    });
    setSelectionActionPosition({
      top: Math.max(12, rect.bottom + 8),
      left: Math.min(Math.max(12, rect.left + rect.width / 2 - 45), window.innerWidth - 102),
    });
  };

  const openComposer = () => {
    if (!draftQuote() || !composerPosition()) return;
    setComposerOpen(true);
    setSelectionActionPosition(null);
    queueMicrotask(() => composerTextareaRef?.focus());
  };

  const addAnnotation = () => {
    const quote = draftQuote();
    const comment = annotationComment().trim();
    if (!quote || comment.length === 0) return;

    const annotation: ReviewSessionAnnotation = {
      id: createAnnotationId(quote, comment),
      quote,
      comment,
      createdAt: Date.now(),
      kind: "selection",
      ...draftOffsets(),
    };

    options.onAddAnnotation(annotation);
    dismissComposer(true);
  };

  const captureSelection = () => {
    updateComposerFromSelection();
  };

  const clearDraftSelection = () => {
    dismissComposer(true);
  };

  return {
    annotationComment,
    setAnnotationComment,
    draftQuote,
    composerOpen,
    composerPosition,
    selectionActionPosition,
    dismissComposer,
    openComposer,
    addAnnotation,
    captureSelection,
    clearDraftSelection,
    setComposerTextareaRef: (element: HTMLTextAreaElement) => {
      composerTextareaRef = element;
    },
  };
}

export type SelectionComposer = ReturnType<typeof useSelectionComposer>;
