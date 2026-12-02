import assert from "node:assert/strict";
import test from "node:test";

import { findQuoteOffsets, normalizeSelectedText } from "./review-annotation-dom";

// Characterization tests: these pin the current offset/quote maths. The DOM
// parts (collectAnnotationTextNodes, getSelectionOffsets,
// renderInlineAnnotations) need a real document and are covered by browser tests.

test("normalizeSelectedText collapses whitespace runs and trims", () => {
  assert.equal(normalizeSelectedText("  a \n\t b  c "), "a b c");
  assert.equal(normalizeSelectedText("\n \t"), "");
  assert.equal(normalizeSelectedText("plain"), "plain");
});

test("findQuoteOffsets returns raw offsets for an exact match", () => {
  const text = "Hello world, again";
  assert.deepEqual(findQuoteOffsets(text, "world"), { startOffset: 6, endOffset: 11 });
  assert.equal(text.slice(6, 11), "world");
});

test("findQuoteOffsets uses the first occurrence", () => {
  assert.deepEqual(findQuoteOffsets("ab ab ab", "ab"), { startOffset: 0, endOffset: 2 });
});

test("findQuoteOffsets matches across collapsed whitespace in the text", () => {
  const text = "first\n\n  second line";
  const offsets = findQuoteOffsets(text, "first second");
  assert.deepEqual(offsets, { startOffset: 0, endOffset: 15 });
  assert.equal(text.slice(offsets!.startOffset, offsets!.endOffset), "first\n\n  second");
});

test("findQuoteOffsets normalizes whitespace in the quote", () => {
  assert.deepEqual(findQuoteOffsets("one two three", "  two\n three "), {
    startOffset: 4,
    endOffset: 13,
  });
});

test("findQuoteOffsets skips leading whitespace in the text", () => {
  const text = "   lead text";
  assert.deepEqual(findQuoteOffsets(text, "lead"), { startOffset: 3, endOffset: 7 });
});

test("findQuoteOffsets maps a single quote space onto a whole whitespace run", () => {
  const text = "a   b";
  assert.deepEqual(findQuoteOffsets(text, "a b"), { startOffset: 0, endOffset: 5 });
});

test("findQuoteOffsets returns null for empty or missing quotes", () => {
  assert.equal(findQuoteOffsets("text", ""), null);
  assert.equal(findQuoteOffsets("text", " \n "), null);
  assert.equal(findQuoteOffsets("text", "absent"), null);
  assert.equal(findQuoteOffsets("", "x"), null);
});

test("findQuoteOffsets is case sensitive", () => {
  assert.equal(findQuoteOffsets("Hello", "hello"), null);
});
