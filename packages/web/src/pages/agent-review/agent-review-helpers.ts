import type { ReviewSession, ReviewSessionAnnotation } from "@better-review/shared";

import { fetchWithApiAuth } from "../../lib/apiAuth";

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetchWithApiAuth(url, init);
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return (await response.json()) as T;
}

export function formatTimestamp(value: number): string {
  return new Date(value).toLocaleString();
}

export function statusVariant(
  status: ReviewSession["status"],
): "accent" | "success" | "warning" | "neutral" {
  if (status === "approved") return "success";
  if (status === "feedback") return "warning";
  if (status === "pending") return "accent";
  return "neutral";
}

export function createAnnotationId(quote: string, comment: string): string {
  const seed = `${quote}:${comment}:${Date.now()}:${Math.random()}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash << 5) - hash + seed.charCodeAt(i);
    hash |= 0;
  }
  return `review-annotation-${Math.abs(hash).toString(36)}`;
}

export function annotationLocation(annotation: ReviewSessionAnnotation): {
  title: string;
  detail: string | null;
} {
  if (annotation.filePath) {
    if (annotation.startLine && annotation.endLine) {
      const range =
        annotation.startLine !== annotation.endLine
          ? `Lines ${annotation.startLine}-${annotation.endLine}`
          : `Line ${annotation.endLine}`;
      return { title: annotation.filePath, detail: range };
    }

    if (annotation.line) return { title: annotation.filePath, detail: `Line ${annotation.line}` };
    return { title: annotation.filePath, detail: "File note" };
  }

  if (annotation.kind === "line-range") return { title: "Line range", detail: null };
  if (annotation.kind === "file") return { title: "File note", detail: null };
  return { title: "Selection note", detail: null };
}

export function annotationLabel(annotation: ReviewSessionAnnotation): string {
  const location = annotationLocation(annotation);
  return location.detail
    ? `${location.title}:${location.detail.replace("Line ", "")}`
    : location.title;
}

export interface FloatingComposerPosition {
  top: number;
  left: number;
}

export type ReviewSessionWithContext = ReviewSession & {
  prUrl?: string | null;
};

export type SessionCommit = { sha: string; shortSha: string; subject: string };
export type SessionDiffResponse = { rawPatch: string; headSha: string };

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;

  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}
