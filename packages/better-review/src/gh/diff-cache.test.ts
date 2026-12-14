import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { Effect } from "effect";

import { prRouter } from "../trpc/routers/pr";
import { DiffCache } from "./diff-cache";
import { setGhCommandRunnerForTests } from "./transport";

const caller = prRouter.createCaller({});
const sha = "a".repeat(40);
const ok = (stdout: string) => ({ stdout, stderr: "", exitCode: 0, timedOut: false });
const fail = (stderr: string) => ({ stdout: "", stderr, exitCode: 1, timedOut: false });

function fixture(t: TestContext, number: number) {
  const url = `https://github.com/o/r/pull/${number}`;
  const state = {
    head: sha,
    base: "b".repeat(40),
    failMetadata: false,
    failCommits: false,
    tooLarge: false,
    patch: async () => ok("exact patch\n"),
  };
  const calls = { metadata: 0, patches: 0, lists: 0, files: 0, commits: 0 };
  t.after(
    setGhCommandRunnerForTests(async (_, args) => {
      if (args[0] === "pr" && args[1] === "diff") {
        calls.patches++;
        if (state.tooLarge) return fail("HTTP 406: PullRequest.diff too_large");
        return state.patch();
      }
      const path = args[1];
      if (path === `repos/o/r/pulls/${number}`) {
        calls.metadata++;
        if (state.failMetadata) return fail("metadata unavailable");
        return ok(
          JSON.stringify({
            state: "open",
            draft: false,
            mergeable: null,
            merged: false,
            title: "test",
            body: null,
            user: { login: "fixture" },
            html_url: url,
            head: { ref: "topic", sha: state.head },
            base: { ref: "main", sha: state.base },
          }),
        );
      }
      if (path === `repos/o/r/pulls/${number}/commits?per_page=100`) {
        calls.lists++;
        if (state.failCommits) return fail("no commits");
        return ok(
          JSON.stringify([
            [
              {
                sha: state.head,
                commit: { message: "change", author: { date: "2026-01-01" } },
                author: null,
              },
            ],
          ]),
        );
      }
      if (path === `repos/o/r/pulls/${number}/files?per_page=100`) {
        calls.files++;
        assert.ok(args.includes("--paginate") && args.includes("--slurp"));
        return ok(
          JSON.stringify(
            ["a", "b"].map((filename) => [
              { filename, status: "added", patch: "@@ -0,0 +1 @@\n+test" },
            ]),
          ),
        );
      }
      if (path.startsWith("repos/o/r/commits/")) {
        calls.commits++;
        return ok("commit patch");
      }
      throw new Error("unexpected gh call " + args.join(" "));
    }),
  );
  return { state, calls, url, core: () => caller.core({ url }), diff: () => caller.diff({ url }) };
}

test("concurrent page loads share one verified download and warm loads check only the revision", async (t) => {
  const { core, diff, calls, state } = fixture(t, 11);
  const responses = await Promise.all(Array.from({ length: 8 }, core));
  for (const result of responses) {
    assert.equal(result.diff, "exact patch\n");
    assert.equal(result.headSha, sha);
    assert.equal(result.commits[0]?.sha, sha);
  }
  assert.deepEqual(calls, { metadata: 2, patches: 1, lists: 1, files: 0, commits: 0 });
  assert.deepEqual(await core(), responses[0]);
  assert.deepEqual(await diff(), { diff: "exact patch\n" });
  assert.deepEqual(calls, { metadata: 4, patches: 1, lists: 1, files: 0, commits: 0 });
  state.head = "c".repeat(40);
  state.patch = async () => ok("pushed");
  assert.equal((await core()).diff, "pushed");
  state.base = "d".repeat(40);
  state.patch = async () => ok("retargeted");
  assert.equal((await core()).diff, "retargeted");
  assert.equal(calls.patches, 3);
  assert.equal(calls.lists, 3);
});

test("a new head never joins a download still running for the previous head", async (t) => {
  const { core, state, calls } = fixture(t, 16);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  state.patch = async () => {
    started.resolve();
    await finish.promise;
    return ok("old");
  };
  const old = core();
  await started.promise;
  state.head = "d".repeat(40);
  state.patch = async () => ok("current");
  try {
    assert.equal((await core()).diff, "current");
  } finally {
    finish.resolve();
  }
  assert.equal((await old).headSha, null);
  assert.equal((await core()).diff, "current");
  assert.equal(calls.patches, 2);
});

test("neither a racing push nor a base-only change can seed a verified patch", async (t) => {
  const { core, state, calls } = fixture(t, 12);
  for (const field of ["head", "base"] as const) {
    const original = state[field];
    state.patch = async () => {
      state[field] = "f".repeat(40);
      return ok("racing");
    };
    assert.equal((await core()).headSha, null);
    state[field] = original;
  }
  state.patch = async () => ok("verified");
  assert.equal((await core()).diff, "verified");
  assert.equal(calls.patches, 3);
  state.failMetadata = true;
  state.patch = async () => ok("unverified");
  const unavailable = await core();
  assert.equal(unavailable.headSha, null);
  assert.equal(unavailable.diff, "unverified");
  state.failMetadata = false;
  assert.equal((await core()).diff, "verified");
});

test("failed downloads are retryable and optional commit-list failures do not poison a hit", async (t) => {
  const { core, state, calls } = fixture(t, 13);
  state.patch = async () => fail("download failed");
  await assert.rejects(core(), /download failed/);
  state.patch = async () => ok("recovered");
  state.failCommits = true;
  assert.deepEqual((await core()).commits, []);
  state.failCommits = false;
  assert.equal((await core()).commits.length, 1);
  assert.equal((await core()).commits.length, 1);
  assert.equal(calls.lists, 3);
  assert.equal(calls.patches, 2);
});

test("paginated fallback populates the shared patch even when the diff-only endpoint runs first", async (t) => {
  const { core, diff, state, calls } = fixture(t, 14);
  state.tooLarge = true;
  const first = await diff();
  assert.match(first.diff, /diff --git a\/a b\/a/);
  assert.match(first.diff, /diff --git a\/b b\/b/);
  const page = await core();
  assert.equal(page.diff, first.diff);
  assert.equal(page.commits.length, 1);
  assert.equal(calls.patches, 1);
  assert.equal(calls.files, 1);
  assert.equal(calls.lists, 1);
});

test("commit and batch endpoints share complete SHAs but never pin a branch or abbreviation", async (t) => {
  const { url, calls } = fixture(t, 15);
  const read = (sha: string) => caller.commitDiff({ url, sha });
  await Promise.all([read(sha), read(sha)]);
  assert.deepEqual((await caller.commitDiffsBatch({ url })).diffs, { [sha]: "commit patch" });
  assert.equal(calls.commits, 1);
  for (const ref of ["main", sha.slice(0, 7)]) {
    await read(ref);
    await read(ref);
  }
  assert.equal(calls.commits, 5);
});

test("commit cache isolates repos, handles empty patches and evicts by recency, bytes and age", async (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const cache = new DiffCache(1024, 2, 100);
  let downloads = 0;
  const read = (repo: string, patch = "") =>
    Effect.runPromise(
      cache.commit(
        { owner: "o", repo, sha },
        Effect.sync(() => {
          downloads++;
          return patch;
        }),
      ),
    );
  await read("one");
  await read("two");
  assert.equal(await read("one", "wrong"), "");
  await read("three");
  await read("two");
  assert.equal(downloads, 4);
  now += 101;
  await read("two");
  assert.equal(downloads, 5);
  for (let i = 0; i < 2; i++) assert.equal((await read("huge", "x".repeat(2048))).length, 2048);
  assert.equal(downloads, 7);
  await read("two");
  assert.equal(downloads, 7, "oversized entries should not displace smaller hits");
});
