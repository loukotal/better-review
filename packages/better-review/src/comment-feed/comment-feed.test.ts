import assert from "node:assert/strict";
import test from "node:test";

import { formatUtcDate, subtractBusinessDays } from "./business-days";
import type { CommentFeedUpsertItem } from "./database";
import type { CommentFeedGithubClient, IndexedAuthoredPr } from "./github";
import { createCommentFeedRuntime } from "./runtime";

test("subtractBusinessDays skips weekends", () => {
  // Monday 2026-12-07 minus 2 business days -> Thursday 2026-12-03
  const monday = new Date("2026-12-07T14:30:00.000Z");
  assert.equal(formatUtcDate(subtractBusinessDays(monday, 2)), "2026-12-03");

  // Tuesday 2026-12-08 minus 2 business days -> Friday 2026-12-04
  const tuesday = new Date("2026-12-08T10:00:00.000Z");
  assert.equal(formatUtcDate(subtractBusinessDays(tuesday, 2)), "2026-12-04");

  // Wednesday 2026-12-09 minus 2 business days -> Monday 2026-12-07
  const wednesday = new Date("2026-12-09T10:00:00.000Z");
  assert.equal(formatUtcDate(subtractBusinessDays(wednesday, 2)), "2026-12-07");

  // Sunday 2026-12-06 minus 2 business days -> Thursday 2026-12-03
  const sunday = new Date("2026-12-06T10:00:00.000Z");
  assert.equal(formatUtcDate(subtractBusinessDays(sunday, 2)), "2026-12-03");
});

function makePr(overrides: Partial<IndexedAuthoredPr> = {}): IndexedAuthoredPr {
  return {
    prUrl: "https://github.com/acme/web/pull/42",
    owner: "acme",
    repo: "web",
    number: 42,
    title: "Add comment feed",
    state: "OPEN",
    repository: "acme/web",
    isAuthored: true,
    closedAt: null,
    mergedAt: null,
    githubUpdatedAt: "2026-12-02T10:00:00.000Z",
    commentsCount: 1,
    reviewsCount: 0,
    threadsCount: 1,
    threadCommentsCount: 1,
    ...overrides,
  };
}

function makeItem(overrides: Partial<CommentFeedUpsertItem> = {}): CommentFeedUpsertItem {
  return {
    id: "review_comment:RC_1",
    prUrl: "https://github.com/acme/web/pull/42",
    prNumber: 42,
    prTitle: "Add comment feed",
    prState: "OPEN",
    repository: "acme/web",
    kind: "review_comment",
    githubId: 101,
    nodeId: "RC_1",
    threadId: "THREAD_1",
    threadResolved: false,
    isReply: false,
    reviewState: null,
    authorLogin: "reviewer",
    authorAvatarUrl: null,
    isBot: false,
    body: "Please handle empty state.",
    filePath: "src/app.ts",
    line: 24,
    side: "RIGHT",
    htmlUrl: "https://github.com/acme/web/pull/42#discussion_r101",
    createdAt: "2026-12-02T09:50:00.000Z",
    updatedAt: "2026-12-02T09:50:00.000Z",
    ...overrides,
  };
}

test("comment feed seeds initial items as read, surfaces new comments as unread, and prunes old closed PRs", async () => {
  let currentNow = new Date("2026-12-02T12:00:00.000Z");
  let indexedPrs: IndexedAuthoredPr[] = [makePr()];
  let itemsByPr = new Map<string, CommentFeedUpsertItem[]>([
    ["https://github.com/acme/web/pull/42", [makeItem()]],
  ]);
  let detailFetchCount = 0;

  const client: CommentFeedGithubClient = {
    async fetchAuthoredPrIndex() {
      return { viewerLogin: "me", prs: indexedPrs };
    },
    async fetchPrCommentItems(pr) {
      detailFetchCount += 1;
      return itemsByPr.get(pr.prUrl) ?? [];
    },
  };

  const feed = await createCommentFeedRuntime({
    databasePath: ":memory:",
    client,
    syncIntervalMs: 60_000,
    now: () => currentNow,
  });

  try {
    // Initial sync marks historical comments as read
    const initial = await feed.list();
    assert.equal(initial.items.length, 1);
    assert.equal(initial.unreadCount, 0);
    assert.equal(detailFetchCount, 1);

    // Background sync skips unchanged PR when counts and updatedAt match
    currentNow = new Date("2026-12-02T12:02:00.000Z");
    await feed.sync({ force: false });
    assert.equal(detailFetchCount, 1);

    // Reply in existing thread bumps threadCommentsCount even if updatedAt/threadsCount lag
    indexedPrs = [
      makePr({
        threadCommentsCount: 2,
      }),
    ];
    itemsByPr.set("https://github.com/acme/web/pull/42", [
      makeItem(),
      makeItem({
        id: "review_comment:RC_2",
        githubId: 102,
        nodeId: "RC_2",
        threadId: "THREAD_2",
        isReply: true,
        body: "Looks good otherwise",
        createdAt: "2026-12-02T12:04:00.000Z",
        updatedAt: "2026-12-02T12:04:00.000Z",
      }),
      makeItem({
        id: "issue:IC_1",
        kind: "issue_comment",
        githubId: 201,
        nodeId: "IC_1",
        threadId: null,
        threadResolved: null,
        isReply: false,
        authorLogin: "coderabbitai[bot]",
        isBot: true,
        body: "Summary",
        filePath: null,
        line: null,
        side: null,
        createdAt: "2026-12-02T12:05:00.000Z",
        updatedAt: "2026-12-02T12:05:00.000Z",
      }),
    ]);

    currentNow = new Date("2026-12-02T12:05:00.000Z");
    await feed.sync({ force: false });
    const afterNew = await feed.list();
    assert.equal(detailFetchCount, 2);
    assert.equal(afterNew.unreadCount, 2);
    assert.equal(afterNew.items.find((i) => i.id === "review_comment:RC_2")?.isReply, true);
    assert.equal(feed.unreadCount({ hideBots: true }).unreadCount, 1);

    // Mark read by id
    feed.markRead(["review_comment:RC_2"]);
    assert.equal(feed.unreadCount({ hideBots: true }).unreadCount, 0);
    assert.equal(feed.unreadCount({ hideBots: false }).unreadCount, 1);

    // Mark unread + auto-read via outbox resolve-thread
    feed.markUnread(["review_comment:RC_2"]);
    assert.equal(feed.unreadCount({ hideBots: true }).unreadCount, 1);
    feed.handleOutboxSynced({
      command: {
        operationId: "op-1",
        scope: {
          host: "github.com",
          owner: "acme",
          repo: "web",
          number: 42,
          url: "https://github.com/acme/web/pull/42",
        },
        expectedActor: { id: 1, login: "me" },
        action: {
          kind: "resolve-thread",
          target: { source: "remote", kind: "thread", nodeId: "THREAD_2" },
        },
        dependencies: [],
      },
      status: "synced",
      sequence: 1,
      revision: 1,
      attempts: 1,
      retryMode: "blocked",
      createdAt: "2026-12-02T12:06:00.000Z",
      updatedAt: "2026-12-02T12:06:00.000Z",
    });
    assert.equal(feed.unreadCount({ hideBots: true }).unreadCount, 0);

    // PR gets merged; 3 business days later it gets pruned
    indexedPrs = [
      makePr({
        state: "MERGED",
        mergedAt: "2026-12-02T12:10:00.000Z",
        closedAt: "2026-12-02T12:10:00.000Z",
        githubUpdatedAt: "2026-12-02T12:10:00.000Z",
      }),
    ];
    await feed.refresh();
    assert.equal((await feed.list()).totalCount, 3);

    currentNow = new Date("2026-12-08T12:00:00.000Z");
    indexedPrs = [];
    const afterPrune = await feed.refresh();
    assert.equal(afterPrune.totalCount, 0);
  } finally {
    feed.close();
  }
});
