import assert from "node:assert/strict";
import test from "node:test";

import type { PrDetail } from "@better-review/shared";

import { prDetailFixture } from "../browser-tests/pr-detail-fixture";
import {
  draftPermissionReason,
  planReadyForReview,
  type DraftConfirmationView,
} from "./pr-ready-for-review";

const url = "https://github.com/browser-fixture/isolated/pull/1";
function detail(canSetDraft = true, reason: string | null = null): PrDetail {
  const value = prDetailFixture(url);
  value.stageCapabilities = { status: "available", complete: true, data: { canSetDraft, reason } };
  return value;
}
const draftState: DraftConfirmationView = {
  pending: [],
  metadata: { draft: true },
  allowed: true,
  action: { kind: "set-draft", pullRequestId: "PR_fixture", draft: false },
};

test("verified draft queues an explicit draft=false for the verified node", () => {
  assert.deepEqual(planReadyForReview({ state: draftState, detail: detail(), actorKnown: true }), {
    kind: "queue",
    action: { kind: "set-draft", pullRequestId: "PR_fixture", draft: false },
  });
});

test("never toggles a ready PR back to draft", () => {
  const plan = planReadyForReview({
    state: {
      ...draftState,
      metadata: { draft: false },
      action: { kind: "set-draft", pullRequestId: "PR_fixture", draft: true },
    },
    detail: detail(),
    actorKnown: true,
  });
  assert.deepEqual(plan, { kind: "blocked", message: "This PR is already ready for review." });
});

test("pending or confirmed stage changes block another intent", () => {
  assert.equal(
    planReadyForReview({
      state: { ...draftState, pending: [{}] },
      detail: detail(),
      actorKnown: true,
    }).kind,
    "blocked",
  );
  assert.equal(
    planReadyForReview({
      state: { ...draftState, confirmed: { draft: false } },
      detail: detail(),
      actorKnown: true,
    }).kind,
    "blocked",
  );
});

test("unknown actor fails closed", () => {
  const plan = planReadyForReview({ state: draftState, detail: detail(), actorKnown: false });
  assert.equal(plan.kind, "blocked");
});

test("missing capability fails closed with the detail's reason", () => {
  assert.deepEqual(
    planReadyForReview({
      state: { ...draftState, allowed: false, action: undefined },
      detail: detail(false, "Permission denied"),
      actorKnown: true,
    }),
    { kind: "blocked", message: "Permission denied" },
  );
  const unavailable = detail();
  unavailable.stageCapabilities = { status: "unavailable", message: "Offline permissions" };
  assert.deepEqual(
    planReadyForReview({
      state: { ...draftState, allowed: false, action: undefined },
      detail: unavailable,
      actorKnown: true,
    }),
    { kind: "blocked", message: "Offline permissions" },
  );
  const plan = planReadyForReview({
    state: { pending: [], allowed: false },
    detail: undefined,
    actorKnown: true,
  });
  assert.deepEqual(plan, {
    kind: "blocked",
    message: "Refresh PR details to verify draft permissions.",
  });
});

test("allowed state without the expected one-way action fails closed", () => {
  const plan = planReadyForReview({
    state: { ...draftState, action: undefined },
    detail: detail(),
    actorKnown: true,
  });
  assert.equal(plan.kind, "blocked");
});

test("draftPermissionReason mirrors capability evidence", () => {
  assert.equal(draftPermissionReason(detail(false, "Denied")), "Denied");
  assert.equal(draftPermissionReason(detail()), null);
  const missing = detail();
  delete missing.stageCapabilities;
  assert.equal(draftPermissionReason(missing), "Refresh PR details to verify draft permissions.");
});
