import assert from "node:assert/strict";
import { test } from "node:test";

import {
  loadStoredReviewOrder,
  REVIEW_ORDER_STORE_KEY,
  saveStoredReviewOrder,
} from "./review-order-store";

function memory() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

test("displayed review orders persist per PR, newest 200 kept", () => {
  const store = memory();
  assert.equal(loadStoredReviewOrder("pr/1", store), null);
  saveStoredReviewOrder("pr/1", ["b", "a"], store);
  saveStoredReviewOrder("pr/2", ["c"], store);
  saveStoredReviewOrder("pr/1", ["a", "b"], store);
  assert.deepEqual(loadStoredReviewOrder("pr/1", store), ["a", "b"]);
  for (let index = 0; index < 200; index++) saveStoredReviewOrder(`pr/x${index}`, ["f"], store);
  assert.equal(loadStoredReviewOrder("pr/2", store), null);
  assert.equal(loadStoredReviewOrder("pr/x199", store)?.[0], "f");
});

test("corrupt or blocked storage cannot break review order", () => {
  const store = memory();
  store.values.set(REVIEW_ORDER_STORE_KEY, "not json");
  assert.equal(loadStoredReviewOrder("pr/1", store), null);
  const blocked = {
    getItem: (): never => {
      throw new Error("blocked");
    },
    setItem: (): never => {
      throw new Error("blocked");
    },
  };
  assert.equal(loadStoredReviewOrder("pr/1", blocked), null);
  assert.doesNotThrow(() => saveStoredReviewOrder("pr/1", ["a"], blocked));
});
