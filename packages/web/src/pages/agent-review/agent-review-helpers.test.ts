import assert from "node:assert/strict";
import test from "node:test";

import type { ReviewSessionAnnotation } from "@better-review/shared";

import {
  annotationLabel,
  annotationLocation,
  createAnnotationId,
  statusVariant,
} from "./agent-review-helpers";

const base: ReviewSessionAnnotation = {
  id: "a1",
  quote: "q",
  comment: "c",
  createdAt: 0,
  kind: "selection",
};

test("annotationLocation describes file line ranges, single lines and file notes", () => {
  assert.deepEqual(
    annotationLocation({ ...base, filePath: "src/a.ts", startLine: 3, endLine: 7 }),
    { title: "src/a.ts", detail: "Lines 3-7" },
  );
  assert.deepEqual(
    annotationLocation({ ...base, filePath: "src/a.ts", startLine: 4, endLine: 4 }),
    { title: "src/a.ts", detail: "Line 4" },
  );
  assert.deepEqual(annotationLocation({ ...base, filePath: "src/a.ts", line: 9 }), {
    title: "src/a.ts",
    detail: "Line 9",
  });
  assert.deepEqual(annotationLocation({ ...base, filePath: "src/a.ts" }), {
    title: "src/a.ts",
    detail: "File note",
  });
});

test("annotationLocation describes non-file annotations by kind", () => {
  assert.deepEqual(annotationLocation({ ...base, kind: "line-range" }), {
    title: "Line range",
    detail: null,
  });
  assert.deepEqual(annotationLocation({ ...base, kind: "file" }), {
    title: "File note",
    detail: null,
  });
  assert.deepEqual(annotationLocation(base), { title: "Selection note", detail: null });
});

test("annotationLabel joins title and detail, stripping only the first 'Line '", () => {
  assert.equal(
    annotationLabel({ ...base, filePath: "src/a.ts", startLine: 3, endLine: 7 }),
    "src/a.ts:Lines 3-7",
  );
  assert.equal(annotationLabel({ ...base, filePath: "src/a.ts", line: 9 }), "src/a.ts:9");
  assert.equal(annotationLabel({ ...base, filePath: "src/a.ts" }), "src/a.ts:File note");
  assert.equal(annotationLabel(base), "Selection note");
});

test("statusVariant maps session status to badge variants", () => {
  assert.equal(statusVariant("approved"), "success");
  assert.equal(statusVariant("feedback"), "warning");
  assert.equal(statusVariant("pending"), "accent");
});

test("createAnnotationId produces a prefixed base36 id", () => {
  assert.match(createAnnotationId("quote", "comment"), /^review-annotation-[0-9a-z]+$/);
});
