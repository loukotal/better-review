import path from "node:path";

import { TRPCError } from "@trpc/server";

import type { CommentFeedListResult, GithubOutboxOperation } from "@better-review/shared";

import { STORE_BASE_DIR } from "../store";
import { subtractBusinessDays } from "./business-days";
import {
  CommentFeedDatabase,
  type CommentFeedQueryOptions,
  type TrackedPrRecord,
} from "./database";
import {
  createCommentFeedGithubClient,
  type CommentFeedGithubClient,
  type IndexedAuthoredPr,
} from "./github";

const CLOSED_PR_BUSINESS_DAYS = 2;
const DEFAULT_SYNC_INTERVAL_MS = 90_000;
const DETAIL_CONCURRENCY = 4;

function isPrDirty(indexed: IndexedAuthoredPr, tracked: TrackedPrRecord | undefined): boolean {
  if (!tracked) return true;
  return (
    tracked.githubUpdatedAt !== indexed.githubUpdatedAt ||
    tracked.commentsCount !== indexed.commentsCount ||
    tracked.reviewsCount !== indexed.reviewsCount ||
    tracked.threadsCount !== indexed.threadsCount ||
    tracked.threadCommentsCount !== indexed.threadCommentsCount ||
    tracked.isAuthored !== indexed.isAuthored ||
    tracked.state !== indexed.state ||
    tracked.title !== indexed.title
  );
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      if (current !== undefined) {
        await worker(current);
      }
    }
  });
  await Promise.all(workers);
}

export async function createCommentFeedRuntime(options: {
  databasePath: string;
  client?: CommentFeedGithubClient;
  syncIntervalMs?: number;
  now?: () => Date;
}) {
  const db = await CommentFeedDatabase.open(options.databasePath);
  const client = options.client ?? createCommentFeedGithubClient();
  const syncIntervalMs = options.syncIntervalMs ?? DEFAULT_SYNC_INTERVAL_MS;
  const now = options.now ?? (() => new Date());

  let closed = false;
  let lastSyncMs = 0;
  let syncedAt: string | null = db.getMeta("last_synced_at");
  let syncError: string | null = null;
  let inFlight: Promise<void> | undefined;

  async function runSync(forceAllOpen: boolean): Promise<void> {
    if (closed) return;
    const startedAt = now();
    const cutoff = subtractBusinessDays(startedAt, CLOSED_PR_BUSINESS_DAYS);
    const cutoffIso = cutoff.toISOString();
    const isInitialSeed = db.getMeta("seeded_at") === null;

    try {
      const index = await client.fetchAuthoredPrIndex(cutoff);
      if (closed) return;

      const trackedMap = db.getTrackedPrs();
      const dirtyPrs = index.prs.filter(
        (pr) => (forceAllOpen && pr.state === "OPEN") || isPrDirty(pr, trackedMap.get(pr.prUrl)),
      );
      const nowIso = now().toISOString();

      await runWithConcurrency(dirtyPrs, DETAIL_CONCURRENCY, async (pr) => {
        if (closed) return;
        const items = await client.fetchPrCommentItems(pr, index.viewerLogin);
        if (closed) return;
        db.upsertItems(items, { initialReadAt: isInitialSeed ? nowIso : null });
        db.updatePrMetadata(pr.prUrl, pr.title, pr.state);
        db.upsertTrackedPr({
          ...pr,
          lastSyncedAt: nowIso,
        });
      });

      if (closed) return;
      db.pruneClosedPrsBefore(cutoffIso);
      if (isInitialSeed) {
        db.setMeta("seeded_at", nowIso);
      }
      db.setMeta("viewer_login", index.viewerLogin);
      db.setMeta("last_synced_at", nowIso);
      syncedAt = nowIso;
      syncError = null;
      lastSyncMs = now().getTime();
    } catch (error) {
      syncError = error instanceof Error ? error.message : "Could not sync GitHub comments.";
      lastSyncMs = now().getTime();
    }
  }

  function sync(options: { force?: boolean } = {}): Promise<void> {
    if (closed) return Promise.resolve();
    if (!options.force && now().getTime() - lastSyncMs < syncIntervalMs && syncedAt !== null) {
      return Promise.resolve();
    }
    if (!inFlight) {
      inFlight = runSync(Boolean(options.force)).finally(() => {
        inFlight = undefined;
      });
    }
    return inFlight;
  }

  function maybeBackgroundSync(): void {
    if (closed) return;
    if (now().getTime() - lastSyncMs >= syncIntervalMs || syncedAt === null) {
      void sync({ force: false });
    }
  }

  return {
    async list(query: CommentFeedQueryOptions = {}): Promise<CommentFeedListResult> {
      if (syncedAt === null && !inFlight) {
        await sync({ force: true });
      } else {
        maybeBackgroundSync();
      }
      const data = db.list(query);
      return {
        ...data,
        syncedAt,
        syncError,
      };
    },
    unreadCount(options: { hideBots?: boolean } = {}): {
      unreadCount: number;
      syncedAt: string | null;
    } {
      maybeBackgroundSync();
      return {
        unreadCount: db.unreadCount(options),
        syncedAt,
      };
    },
    async refresh(): Promise<CommentFeedListResult> {
      await sync({ force: true });
      const data = db.list();
      return {
        ...data,
        syncedAt,
        syncError,
      };
    },
    markRead(ids: string[]) {
      return { updated: db.markRead(ids) };
    },
    markUnread(ids: string[]) {
      return { updated: db.markUnread(ids) };
    },
    markPrRead(prUrl: string) {
      return { updated: db.markPrRead(prUrl) };
    },
    markAllRead() {
      return { updated: db.markAllRead() };
    },
    handleOutboxSynced(operation: GithubOutboxOperation) {
      if (closed) return;
      const action = operation.command.action;
      if (action.kind === "reply" && action.target.source === "remote") {
        db.markCommentReadByGithubId(action.target.id);
      } else if (action.kind === "resolve-thread" && action.target.source === "remote") {
        db.markThreadRead(action.target.nodeId);
      }
    },
    sync,
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

let current: Awaited<ReturnType<typeof createCommentFeedRuntime>> | undefined;

export function getCommentFeedRuntime() {
  if (!current) {
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Comment feed is not running" });
  }
  return current;
}

export function getOptionalCommentFeedRuntime() {
  return current;
}

export async function startCommentFeedRuntime() {
  if (current) return;
  current = await createCommentFeedRuntime({
    databasePath:
      process.env.BETTER_REVIEW_COMMENT_FEED_DATABASE ??
      path.join(STORE_BASE_DIR, "comment-feed", "feed.sqlite"),
  });
}

export function stopCommentFeedRuntime() {
  const instance = current;
  current = undefined;
  instance?.close();
}
