import assert from "node:assert/strict";
import { test } from "node:test";

import type { GithubCommentView } from "./github-outbox-projection";
import {
  isOutsideThreadRead,
  setOutsideThreadRead,
  threadReadFingerprint,
} from "./outside-thread-read";

function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

const comment = (id: number): GithubCommentView => ({
  key: `remote:review-comment:${id}`,
  operationIds: [],
  pending: false,
  ref: { source: "remote", kind: "review-comment", id },
  body: `body ${id}`,
  deleted: false,
});

test("persists read state per thread and resurfaces when a new reply arrives", () => {
  const storage = memoryStorage();
  const prUrl = "https://github.com/o/r/pull/1";
  const c1 = comment(1);
  const fp1 = threadReadFingerprint([c1]);

  assert.equal(isOutsideThreadRead(prUrl, c1.key, fp1, storage), false);

  setOutsideThreadRead(prUrl, c1.key, fp1, storage);
  assert.equal(isOutsideThreadRead(prUrl, c1.key, fp1, storage), true);

  const fp2 = threadReadFingerprint([c1, comment(2)]);
  assert.equal(isOutsideThreadRead(prUrl, c1.key, fp2, storage), false);

  setOutsideThreadRead(prUrl, c1.key, null, storage);
  assert.equal(isOutsideThreadRead(prUrl, c1.key, fp1, storage), false);
});
