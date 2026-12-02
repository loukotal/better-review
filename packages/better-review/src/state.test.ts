import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";

import { createPrListCacheServiceApi } from "./state";
import { StoreService, StoreServiceLive } from "./store";

test("store treats missing files and namespaces as empty", async () => {
  const namespace = `missing-test-${Date.now()}`;
  const key = "does-not-exist";

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* StoreService;

      assert.equal(yield* store.get(namespace, key), null);
      assert.deepEqual(yield* store.list(namespace), []);
      yield* store.delete(namespace, key);
    }).pipe(Effect.provide(StoreServiceLive)),
  );
});

test("a post-review refresh waits for an older search and then fetches fresh review state", async () => {
  const started = Promise.withResolvers<void>();
  const oldSearch = Promise.withResolvers<void>();
  let calls = 0;
  const cache = await Effect.runPromise(
    createPrListCacheServiceApi({
      searchReviewRequested: () =>
        Effect.promise(async () => {
          calls += 1;
          if (calls === 1) {
            started.resolve();
            await oldSearch.promise;
          }
          return [];
        }),
    }),
  );
  const background = Effect.runPromise(cache.refresh);
  await started.promise;
  const afterReview = Effect.runPromise(cache.forceRefresh);
  oldSearch.resolve();
  const [oldResult, freshResult] = await Promise.all([background, afterReview]);
  assert.equal(calls, 2, "The pre-review search cannot satisfy a post-review refresh");
  assert.notEqual(freshResult, oldResult);
  assert.equal(await Effect.runPromise(cache.get), freshResult);
});

test("ordinary concurrent list refreshes share fresh results instead of returning stale data", async () => {
  const started = Promise.withResolvers<void>();
  const search = Promise.withResolvers<void>();
  let calls = 0;
  const cache = await Effect.runPromise(
    createPrListCacheServiceApi({
      searchReviewRequested: () =>
        Effect.promise(async () => {
          calls += 1;
          started.resolve();
          await search.promise;
          return [];
        }),
    }),
  );
  const first = Effect.runPromise(cache.refresh);
  await started.promise;
  const second = Effect.runPromise(cache.refresh);
  search.resolve();
  const [one, two] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(one, two);
  assert.notEqual(two, null);
});
