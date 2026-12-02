import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Effect } from "effect";

import type { StoreService as StoreApi } from "./store";

// STORE_BASE_DIR is derived from the home directory at import time; isolate it first.
const home = await mkdtemp(join(tmpdir(), "better-review-store-"));
process.env.HOME = home;
const { STORE_BASE_DIR, StoreCorruptError, StoreService, StoreServiceLive } =
  await import("./store");
const { makeReviewSessionService } = await import("./agent-sessions");

test.after(() => rm(home, { recursive: true, force: true }));

const withStore = <A, E>(f: (store: StoreApi) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* f(yield* StoreService);
    }).pipe(Effect.provide(StoreServiceLive)),
  );

const silenceWarnings = (t: { after: (fn: () => void) => void }) => {
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
  t.after(() => {
    console.warn = warn;
  });
  return warnings;
};

test("set writes atomically: readers never see a partial file and no temp files remain", async () => {
  assert.ok(STORE_BASE_DIR.startsWith(home));
  const namespace = "atomic-test";
  const payload = "x".repeat(8 * 1024 * 1024);
  const large = (version: number) => ({ version, payload });
  await withStore((store) => store.set(namespace, "value", { version: 0 }));
  const target = join(STORE_BASE_DIR, namespace, "value.json");

  let writing = true;
  let reads = 0;
  const reader = (async () => {
    while (writing) {
      // A truncated or half-written file would make this parse throw.
      JSON.parse(await readFile(target, "utf8"));
      reads++;
    }
  })();
  try {
    for (let version = 1; version <= 10; version++)
      await withStore((store) => store.set(namespace, "value", large(version)));
  } finally {
    writing = false;
  }
  await reader;

  assert.ok(reads > 0);
  assert.deepEqual(await readdir(join(STORE_BASE_DIR, namespace)), ["value.json"]);
  const roundTrip = await withStore((store) =>
    store.get<{ version: number; payload: string }>(namespace, "value"),
  );
  assert.equal(roundTrip?.version, 10);
  assert.equal(roundTrip?.payload.length, payload.length);
});

test("a failed write leaves the previous value and removes its temp file", async () => {
  const namespace = "failed-write-test";
  // A non-empty directory at the target path makes the final rename fail.
  await mkdir(join(STORE_BASE_DIR, namespace, "blocked.json"), { recursive: true });
  await writeFile(join(STORE_BASE_DIR, namespace, "blocked.json", "keep"), "");
  await assert.rejects(withStore((store) => store.set(namespace, "blocked", { a: 1 })));
  assert.deepEqual(await readdir(join(STORE_BASE_DIR, namespace)), ["blocked.json"]);
});

test("a corrupt file is a typed, logged failure for its key and is left on disk", async (t) => {
  const warnings = silenceWarnings(t);
  const namespace = "corrupt-test";
  const file = join(STORE_BASE_DIR, namespace, "broken.json");
  await mkdir(join(STORE_BASE_DIR, namespace), { recursive: true });
  await writeFile(file, '{"id": "brok');

  const error = await withStore((store) => store.get(namespace, "broken").pipe(Effect.flip));
  assert.ok(error instanceof StoreCorruptError);
  assert.equal(error._tag, "StoreCorruptError");
  assert.equal(error.key, "broken");
  assert.match(warnings.join("\n"), /corrupt-test\/broken/);
  assert.equal(await readFile(file, "utf8"), '{"id": "brok');
});

test("listing review sessions skips a corrupt session file instead of failing", async (t) => {
  silenceWarnings(t);
  const sessions = await Effect.runPromise(
    makeReviewSessionService.pipe(Effect.provide(StoreServiceLive)),
  );
  await Effect.runPromise(
    sessions.createSession({
      id: "healthy",
      mode: "message",
      origin: "manual",
      title: "Review",
      payload: { kind: "message", content: "hello" },
    }),
  );
  await writeFile(join(STORE_BASE_DIR, "review-sessions", "corrupt.json"), "{");

  const listed = await Effect.runPromise(sessions.listSessions());
  assert.deepEqual(
    listed.map((session) => session.id),
    ["healthy"],
  );
  assert.equal(
    await readFile(join(STORE_BASE_DIR, "review-sessions", "corrupt.json"), "utf8"),
    "{",
  );
});
