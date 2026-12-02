import type { ReviewSessionAnnotation } from "@better-review/shared";

/*
 * DOM annotation engine for markdown review sessions: maps text selections to
 * character offsets over the rendered markdown (excluding injected note
 * buttons), resolves stored offsets or quotes back to ranges, and renders
 * highlight marks plus note threads into the container.
 */

export function normalizeSelectedText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export interface TextOffsetRange {
  startOffset: number;
  endOffset: number;
}

export interface IndexedTextNode {
  node: Text;
  start: number;
  end: number;
}

export function collectAnnotationTextNodes(root: HTMLElement): IndexedTextNode[] {
  const nodes: IndexedTextNode[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let offset = 0;

  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest("[data-review-annotation-comment]")) continue;
    const end = offset + node.data.length;
    nodes.push({ node, start: offset, end });
    offset = end;
  }

  return nodes;
}

export function getSelectionOffsets(root: HTMLElement, range: Range): TextOffsetRange | null {
  if (range.startContainer.nodeType !== Node.TEXT_NODE) return null;
  if (range.endContainer.nodeType !== Node.TEXT_NODE) return null;

  let startOffset: number | null = null;
  let endOffset: number | null = null;

  for (const entry of collectAnnotationTextNodes(root)) {
    if (entry.node === range.startContainer) {
      startOffset = entry.start + range.startOffset;
    }
    if (entry.node === range.endContainer) {
      endOffset = entry.start + range.endOffset;
    }
  }

  if (startOffset === null || endOffset === null || endOffset <= startOffset) return null;
  return { startOffset, endOffset };
}

export function findQuoteOffsets(text: string, quote: string): TextOffsetRange | null {
  const normalizedQuote = normalizeSelectedText(quote);
  if (!normalizedQuote) return null;

  let normalizedText = "";
  const starts: number[] = [];
  const ends: number[] = [];

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (/\s/.test(character)) {
      if (normalizedText.length === 0) continue;
      if (normalizedText.endsWith(" ")) {
        ends[ends.length - 1] = index + 1;
      } else {
        normalizedText += " ";
        starts.push(index);
        ends.push(index + 1);
      }
      continue;
    }

    normalizedText += character;
    starts.push(index);
    ends.push(index + 1);
  }

  if (normalizedText.endsWith(" ")) {
    normalizedText = normalizedText.slice(0, -1);
    starts.pop();
    ends.pop();
  }

  const normalizedStart = normalizedText.indexOf(normalizedQuote);
  if (normalizedStart < 0) return null;
  const normalizedEnd = normalizedStart + normalizedQuote.length - 1;

  return {
    startOffset: starts[normalizedStart] ?? 0,
    endOffset: ends[normalizedEnd] ?? text.length,
  };
}

export function renderInlineAnnotations(
  root: HTMLElement,
  html: string,
  annotations: ReviewSessionAnnotation[],
): void {
  root.innerHTML = html;
  const rootText = root.textContent ?? "";

  const resolved = annotations
    .filter((annotation) => !annotation.filePath && annotation.kind !== "file")
    .map((annotation) => {
      const storedOffsets =
        annotation.startOffset !== undefined &&
        annotation.endOffset !== undefined &&
        annotation.startOffset >= 0 &&
        annotation.endOffset > annotation.startOffset &&
        annotation.endOffset <= rootText.length
          ? { startOffset: annotation.startOffset, endOffset: annotation.endOffset }
          : null;

      return {
        annotation,
        offsets: storedOffsets ?? findQuoteOffsets(rootText, annotation.quote),
      };
    })
    .filter(
      (item): item is { annotation: ReviewSessionAnnotation; offsets: TextOffsetRange } =>
        item.offsets !== null,
    )
    .sort((a, b) => b.offsets.startOffset - a.offsets.startOffset);

  for (const { annotation, offsets } of resolved) {
    const textNodes = collectAnnotationTextNodes(root);
    const overlaps = textNodes.filter(
      (entry) => entry.end > offsets.startOffset && entry.start < offsets.endOffset,
    );
    const endEntry = overlaps.at(-1);
    const anchor = endEntry?.node.parentElement?.closest<HTMLElement>(
      "p, li, pre, blockquote, h1, h2, h3, h4, h5, h6",
    );

    for (const entry of overlaps.reverse()) {
      const localStart = Math.max(0, offsets.startOffset - entry.start);
      const localEnd = Math.min(entry.node.data.length, offsets.endOffset - entry.start);
      if (localEnd <= localStart) continue;

      const highlightRange = document.createRange();
      highlightRange.setStart(entry.node, localStart);
      highlightRange.setEnd(entry.node, localEnd);
      const mark = document.createElement("mark");
      mark.className = "review-annotation-highlight";
      mark.dataset.reviewAnnotationId = annotation.id;
      highlightRange.surroundContents(mark);
    }

    if (!anchor) continue;

    let thread: HTMLElement | null = null;
    if (anchor.tagName === "LI") {
      thread =
        (Array.from(anchor.children).find((child) =>
          child.classList.contains("review-annotation-thread"),
        ) as HTMLElement | undefined) ?? null;
      if (!thread) {
        thread = document.createElement("div");
        thread.className = "review-annotation-thread";
        anchor.append(thread);
      }
    } else {
      const sibling = anchor.nextElementSibling;
      if (sibling?.classList.contains("review-annotation-thread")) {
        thread = sibling as HTMLElement;
      } else {
        thread = document.createElement("div");
        thread.className = "review-annotation-thread";
        anchor.after(thread);
      }
    }

    const note = document.createElement("button");
    note.type = "button";
    note.className = "review-annotation-note";
    note.dataset.reviewAnnotationComment = "";
    note.dataset.reviewAnnotationId = annotation.id;
    note.title = "Show annotation in review panel";

    const label = document.createElement("span");
    label.className = "review-annotation-label";
    label.textContent = "Review note";
    const comment = document.createElement("span");
    comment.className = "review-annotation-comment";
    comment.textContent = annotation.comment;
    note.append(label, comment);
    thread.append(note);
  }
}
