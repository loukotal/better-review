import assert from "node:assert/strict";
import { test } from "node:test";

import { annotationQuestionDraft } from "./annotation-question";

const annotation = {
  id: "a",
  file: "src/a.ts",
  line: 12,
  severity: "warning" as const,
  message: "First line.\nSecond line.",
};

test("asking about a finding quotes it with its location", () => {
  assert.equal(
    annotationQuestionDraft(annotation),
    "About the AI warning at src/a.ts:12:\n> First line.\n> Second line.\n\n",
  );
});

test("asking keeps text already typed in the chat", () => {
  assert.ok(
    annotationQuestionDraft(annotation, "Earlier note  ").startsWith("Earlier note\n\nAbout"),
  );
});
