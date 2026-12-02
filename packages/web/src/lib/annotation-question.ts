import type { Annotation } from "../utils/parseReviewTokens";

/** Chat input that quotes a finding, so the reviewer only types the question. */
export function annotationQuestionDraft(annotation: Annotation, current = ""): string {
  const quote = annotation.message
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const draft = `About the AI ${annotation.severity} at ${annotation.file}:${annotation.line}:\n${quote}\n\n`;
  return current.trim() ? `${current.trimEnd()}\n\n${draft}` : draft;
}
