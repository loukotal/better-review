import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type {
  CommentFeedItem,
  CommentFeedKind,
  CommentFeedPrState,
  CommentFeedReviewState,
} from "@better-review/shared";

export interface TrackedPrRecord {
  prUrl: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: CommentFeedPrState;
  repository: string;
  isAuthored: boolean;
  closedAt: string | null;
  mergedAt: string | null;
  githubUpdatedAt: string;
  commentsCount: number;
  reviewsCount: number;
  threadsCount: number;
  threadCommentsCount: number;
  lastSyncedAt: string;
}

export interface CommentFeedUpsertItem {
  id: string;
  prUrl: string;
  prNumber: number;
  prTitle: string;
  prState: CommentFeedPrState;
  repository: string;
  kind: CommentFeedKind;
  githubId: number | null;
  nodeId: string;
  threadId: string | null;
  threadResolved: boolean | null;
  isReply: boolean;
  reviewState: CommentFeedReviewState | null;
  authorLogin: string;
  authorAvatarUrl: string | null;
  isBot: boolean;
  body: string;
  filePath: string | null;
  line: number | null;
  side: "LEFT" | "RIGHT" | null;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface CommentFeedQueryOptions {
  unreadOnly?: boolean;
  hideBots?: boolean;
  unresolvedOnly?: boolean;
  repository?: string;
  prUrl?: string;
  limit?: number;
}

interface FeedItemRow {
  id: string;
  pr_url: string;
  pr_number: number;
  pr_title: string;
  pr_state: CommentFeedPrState;
  repository: string;
  kind: CommentFeedKind;
  github_id: number | null;
  node_id: string;
  thread_id: string | null;
  thread_resolved: number | null;
  is_reply: number;
  review_state: CommentFeedReviewState | null;
  author_login: string;
  author_avatar_url: string | null;
  is_bot: number;
  body: string;
  file_path: string | null;
  line: number | null;
  side: "LEFT" | "RIGHT" | null;
  html_url: string;
  created_at: string;
  updated_at: string;
  read_at: string | null;
}

interface TrackedPrRow {
  pr_url: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: CommentFeedPrState;
  repository: string;
  is_authored: number;
  closed_at: string | null;
  merged_at: string | null;
  github_updated_at: string;
  comments_count: number;
  reviews_count: number;
  threads_count: number;
  thread_comments_count: number;
  last_synced_at: string;
}

function rowToItem(row: FeedItemRow): CommentFeedItem {
  return {
    id: row.id,
    prUrl: row.pr_url,
    prNumber: row.pr_number,
    prTitle: row.pr_title,
    prState: row.pr_state,
    repository: row.repository,
    kind: row.kind,
    githubId: row.github_id,
    nodeId: row.node_id,
    threadId: row.thread_id,
    threadResolved: row.thread_resolved === null ? null : row.thread_resolved === 1,
    isReply: row.is_reply === 1,
    reviewState: row.review_state,
    authorLogin: row.author_login,
    authorAvatarUrl: row.author_avatar_url,
    isBot: row.is_bot === 1,
    body: row.body,
    filePath: row.file_path,
    line: row.line,
    side: row.side,
    htmlUrl: row.html_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    readAt: row.read_at,
  };
}

function rowToTrackedPr(row: TrackedPrRow): TrackedPrRecord {
  return {
    prUrl: row.pr_url,
    owner: row.owner,
    repo: row.repo,
    number: row.number,
    title: row.title,
    state: row.state,
    repository: row.repository,
    isAuthored: row.is_authored === 1,
    closedAt: row.closed_at,
    mergedAt: row.merged_at,
    githubUpdatedAt: row.github_updated_at,
    commentsCount: row.comments_count,
    reviewsCount: row.reviews_count,
    threadsCount: row.threads_count,
    threadCommentsCount: row.thread_comments_count,
    lastSyncedAt: row.last_synced_at,
  };
}

export class CommentFeedDatabase {
  private constructor(private readonly db: DatabaseSync) {}

  static async open(path: string): Promise<CommentFeedDatabase> {
    if (path !== ":memory:") {
      await mkdir(dirname(path), { recursive: true });
    }
    const db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number })
      .user_version;
    if (version > 2) {
      db.close();
      throw new Error("Unsupported future comment feed schema");
    }
    if (version === 0) {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE tracked_prs (
          pr_url TEXT PRIMARY KEY,
          owner TEXT NOT NULL,
          repo TEXT NOT NULL,
          number INTEGER NOT NULL,
          title TEXT NOT NULL,
          state TEXT NOT NULL,
          repository TEXT NOT NULL,
          is_authored INTEGER NOT NULL DEFAULT 1,
          closed_at TEXT,
          merged_at TEXT,
          github_updated_at TEXT NOT NULL,
          comments_count INTEGER NOT NULL,
          reviews_count INTEGER NOT NULL,
          threads_count INTEGER NOT NULL,
          thread_comments_count INTEGER NOT NULL DEFAULT 0,
          last_synced_at TEXT NOT NULL
        );
        CREATE TABLE feed_items (
          id TEXT PRIMARY KEY,
          pr_url TEXT NOT NULL,
          pr_number INTEGER NOT NULL,
          pr_title TEXT NOT NULL,
          pr_state TEXT NOT NULL,
          repository TEXT NOT NULL,
          kind TEXT NOT NULL,
          github_id INTEGER,
          node_id TEXT NOT NULL,
          thread_id TEXT,
          thread_resolved INTEGER,
          is_reply INTEGER NOT NULL DEFAULT 0,
          review_state TEXT,
          author_login TEXT NOT NULL,
          author_avatar_url TEXT,
          is_bot INTEGER NOT NULL DEFAULT 0,
          body TEXT NOT NULL,
          file_path TEXT,
          line INTEGER,
          side TEXT,
          html_url TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          read_at TEXT
        );
        CREATE TABLE feed_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE INDEX feed_items_created_idx ON feed_items(created_at DESC);
        CREATE INDEX feed_items_pr_idx ON feed_items(pr_url);
        CREATE INDEX feed_items_unread_idx ON feed_items(read_at, is_bot);
        CREATE INDEX feed_items_thread_idx ON feed_items(thread_id);
        CREATE INDEX feed_items_github_id_idx ON feed_items(github_id);
        PRAGMA user_version=2;
        COMMIT;`);
    } else if (version === 1) {
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE tracked_prs ADD COLUMN is_authored INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE tracked_prs ADD COLUMN thread_comments_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE feed_items ADD COLUMN is_reply INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version=2;
        COMMIT;`);
    }
    return new CommentFeedDatabase(db);
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM feed_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO feed_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  getTrackedPrs(): Map<string, TrackedPrRecord> {
    const rows = this.db.prepare("SELECT * FROM tracked_prs").all() as unknown as TrackedPrRow[];
    const map = new Map<string, TrackedPrRecord>();
    for (const row of rows) {
      map.set(row.pr_url, rowToTrackedPr(row));
    }
    return map;
  }

  upsertTrackedPr(pr: TrackedPrRecord): void {
    this.db
      .prepare(
        `INSERT INTO tracked_prs (
          pr_url, owner, repo, number, title, state, repository, is_authored, closed_at, merged_at,
          github_updated_at, comments_count, reviews_count, threads_count, thread_comments_count, last_synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(pr_url) DO UPDATE SET
          title = excluded.title,
          state = excluded.state,
          is_authored = excluded.is_authored,
          closed_at = excluded.closed_at,
          merged_at = excluded.merged_at,
          github_updated_at = excluded.github_updated_at,
          comments_count = excluded.comments_count,
          reviews_count = excluded.reviews_count,
          threads_count = excluded.threads_count,
          thread_comments_count = excluded.thread_comments_count,
          last_synced_at = excluded.last_synced_at`,
      )
      .run(
        pr.prUrl,
        pr.owner,
        pr.repo,
        pr.number,
        pr.title,
        pr.state,
        pr.repository,
        pr.isAuthored ? 1 : 0,
        pr.closedAt,
        pr.mergedAt,
        pr.githubUpdatedAt,
        pr.commentsCount,
        pr.reviewsCount,
        pr.threadsCount,
        pr.threadCommentsCount,
        pr.lastSyncedAt,
      );
  }

  updatePrMetadata(prUrl: string, title: string, state: CommentFeedPrState): void {
    this.db
      .prepare("UPDATE feed_items SET pr_title = ?, pr_state = ? WHERE pr_url = ?")
      .run(title, state, prUrl);
  }

  upsertItems(items: CommentFeedUpsertItem[], options: { initialReadAt: string | null }): void {
    if (items.length === 0) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stmt = this.db.prepare(
        `INSERT INTO feed_items (
          id, pr_url, pr_number, pr_title, pr_state, repository, kind,
          github_id, node_id, thread_id, thread_resolved, is_reply, review_state,
          author_login, author_avatar_url, is_bot, body, file_path, line, side,
          html_url, created_at, updated_at, read_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          pr_title = excluded.pr_title,
          pr_state = excluded.pr_state,
          thread_resolved = excluded.thread_resolved,
          is_reply = excluded.is_reply,
          review_state = excluded.review_state,
          author_avatar_url = excluded.author_avatar_url,
          body = excluded.body,
          file_path = excluded.file_path,
          line = excluded.line,
          side = excluded.side,
          updated_at = excluded.updated_at`,
      );
      for (const item of items) {
        stmt.run(
          item.id,
          item.prUrl,
          item.prNumber,
          item.prTitle,
          item.prState,
          item.repository,
          item.kind,
          item.githubId,
          item.nodeId,
          item.threadId,
          item.threadResolved === null ? null : item.threadResolved ? 1 : 0,
          item.isReply ? 1 : 0,
          item.reviewState,
          item.authorLogin,
          item.authorAvatarUrl,
          item.isBot ? 1 : 0,
          item.body,
          item.filePath,
          item.line,
          item.side,
          item.htmlUrl,
          item.createdAt,
          item.updatedAt,
          options.initialReadAt,
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  pruneClosedPrsBefore(cutoffIso: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stale = this.db
        .prepare(
          `SELECT pr_url FROM tracked_prs
           WHERE state != 'OPEN' AND COALESCE(merged_at, closed_at) IS NOT NULL
             AND COALESCE(merged_at, closed_at) < ?`,
        )
        .all(cutoffIso) as Array<{ pr_url: string }>;
      if (stale.length > 0) {
        const deleteTracked = this.db.prepare("DELETE FROM tracked_prs WHERE pr_url = ?");
        const deleteItems = this.db.prepare("DELETE FROM feed_items WHERE pr_url = ?");
        for (const row of stale) {
          deleteTracked.run(row.pr_url);
          deleteItems.run(row.pr_url);
        }
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  list(options: CommentFeedQueryOptions = {}): {
    items: CommentFeedItem[];
    totalCount: number;
    unreadCount: number;
    repositories: string[];
  } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options.unreadOnly) {
      clauses.push("read_at IS NULL");
    }
    if (options.hideBots) {
      clauses.push("is_bot = 0");
    }
    if (options.unresolvedOnly) {
      clauses.push("(thread_resolved IS NULL OR thread_resolved = 0)");
    }
    if (options.repository) {
      clauses.push("repository = ?");
      params.push(options.repository);
    }
    if (options.prUrl) {
      clauses.push("pr_url = ?");
      params.push(options.prUrl);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(`SELECT * FROM feed_items ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as unknown as FeedItemRow[];
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM feed_items ${where}`)
      .get(...params) as { count: number };
    const unreadCount = this.unreadCount({ hideBots: options.hideBots });
    const repoRows = this.db
      .prepare("SELECT DISTINCT repository FROM feed_items ORDER BY repository ASC")
      .all() as Array<{ repository: string }>;
    return {
      items: rows.map(rowToItem),
      totalCount: totalRow.count,
      unreadCount,
      repositories: repoRows.map((r) => r.repository),
    };
  }

  unreadCount(options: { hideBots?: boolean } = {}): number {
    const sql = options.hideBots
      ? "SELECT COUNT(*) AS count FROM feed_items WHERE read_at IS NULL AND is_bot = 0"
      : "SELECT COUNT(*) AS count FROM feed_items WHERE read_at IS NULL";
    const row = this.db.prepare(sql).get() as { count: number };
    return row.count;
  }

  markRead(ids: string[], readAt = new Date().toISOString()): number {
    if (ids.length === 0) return 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stmt = this.db.prepare(
        "UPDATE feed_items SET read_at = COALESCE(read_at, ?) WHERE id = ?",
      );
      let updated = 0;
      for (const id of ids) {
        const result = stmt.run(readAt, id);
        updated += Number(result.changes);
      }
      this.db.exec("COMMIT");
      return updated;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  markUnread(ids: string[]): number {
    if (ids.length === 0) return 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stmt = this.db.prepare("UPDATE feed_items SET read_at = NULL WHERE id = ?");
      let updated = 0;
      for (const id of ids) {
        const result = stmt.run(id);
        updated += Number(result.changes);
      }
      this.db.exec("COMMIT");
      return updated;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  markPrRead(prUrl: string, readAt = new Date().toISOString()): number {
    const result = this.db
      .prepare("UPDATE feed_items SET read_at = COALESCE(read_at, ?) WHERE pr_url = ?")
      .run(readAt, prUrl);
    return Number(result.changes);
  }

  markAllRead(readAt = new Date().toISOString()): number {
    const result = this.db
      .prepare("UPDATE feed_items SET read_at = ? WHERE read_at IS NULL")
      .run(readAt);
    return Number(result.changes);
  }

  markThreadRead(threadId: string, readAt = new Date().toISOString()): number {
    const result = this.db
      .prepare("UPDATE feed_items SET read_at = COALESCE(read_at, ?) WHERE thread_id = ?")
      .run(readAt, threadId);
    return Number(result.changes);
  }

  markCommentReadByGithubId(githubId: number, readAt = new Date().toISOString()): number {
    const row = this.db
      .prepare("SELECT thread_id FROM feed_items WHERE github_id = ? LIMIT 1")
      .get(githubId) as { thread_id: string | null } | undefined;
    if (row?.thread_id) {
      return this.markThreadRead(row.thread_id, readAt);
    }
    const result = this.db
      .prepare("UPDATE feed_items SET read_at = COALESCE(read_at, ?) WHERE github_id = ?")
      .run(readAt, githubId);
    return Number(result.changes);
  }

  close(): void {
    this.db.close();
  }
}
