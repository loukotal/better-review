import assert from "node:assert/strict";
import test from "node:test";

import {
  formatResetAt,
  formatTargetWeekBadgeText,
  getStatusBadgeVariant,
  getTypeBadgeVariant,
  isDoneStatus,
  isRateLimitError,
  parseRepositoryContext,
  statusIconClass,
} from "./kanban-helpers";

test("status helpers classify by keyword", () => {
  assert.equal(isDoneStatus("Merged"), true);
  assert.equal(isDoneStatus("In progress"), false);
  assert.equal(isDoneStatus(null), false);
  assert.equal(getStatusBadgeVariant("Done"), "success");
  assert.equal(getStatusBadgeVariant("Blocked"), "warning");
  assert.equal(getStatusBadgeVariant("In review"), "accent");
  assert.equal(getStatusBadgeVariant("Todo"), "neutral");
  assert.equal(statusIconClass("Shipped"), "text-success");
  assert.equal(statusIconClass("stuck"), "text-warning");
  assert.equal(statusIconClass("QA"), "text-accent");
  assert.equal(statusIconClass(null), "text-text-faint");
});

test("getTypeBadgeVariant", () => {
  assert.equal(getTypeBadgeVariant("PullRequest"), "accent");
  assert.equal(getTypeBadgeVariant("DraftIssue"), "warning");
  assert.equal(getTypeBadgeVariant("Issue"), "neutral");
  assert.equal(getTypeBadgeVariant(undefined), "neutral");
});

test("parseRepositoryContext", () => {
  assert.deepEqual(parseRepositoryContext("owner/repo"), { owner: "owner", repo: "repo" });
  assert.equal(parseRepositoryContext("owner"), null);
  assert.equal(parseRepositoryContext(null), null);
});

test("isRateLimitError", () => {
  assert.equal(isRateLimitError(new Error("API rate limit already exceeded")), true);
  assert.equal(isRateLimitError("Rate Limit hit"), true);
  assert.equal(isRateLimitError(new Error("Not found")), false);
});

test("formatResetAt rejects missing and invalid dates", () => {
  assert.equal(formatResetAt(null), null);
  assert.equal(formatResetAt("not a date"), null);
  assert.equal(typeof formatResetAt("2026-01-01T10:00:00Z"), "string");
});

test("formatTargetWeekBadgeText strips a 'Target week' prefix", () => {
  assert.equal(formatTargetWeekBadgeText("Target week: 12"), "TW 12");
  assert.equal(formatTargetWeekBadgeText("  W12 "), "TW W12");
  assert.equal(formatTargetWeekBadgeText("target week"), "TW target week");
});
