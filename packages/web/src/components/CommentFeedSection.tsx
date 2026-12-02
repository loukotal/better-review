import { A, useLocation } from "@solidjs/router";
import { useQuery } from "@tanstack/solid-query";
import { Component, For, Show, createMemo, createSignal } from "solid-js";

import type { CommentFeedItem } from "@better-review/shared";

import { Alert, Badge, Button, EmptyState, LoadingState, Select } from "../design-system";
import { ExternalLinkIcon } from "../icons/external-link-icon";
import { SpinnerIcon } from "../icons/spinner-icon";
import { commentFeedSettings, setCommentFeedSettings } from "../lib/comment-feed-settings";
import { prListLinkState, prPageHref } from "../lib/pr-navigation";
import { prefetchPr, queryClient } from "../lib/query";
import { trpc } from "../lib/trpc";

export const COMMENT_FEED_QUERY_PREFIX = ["comment-feed"] as const;

const PREVIEW_MAX_GROUPS = 5;
const DEFAULT_VISIBLE_COMMENTS_PER_PR = 3;

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 0) return "now";
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

function summarizeBody(body: string): string {
  const compact = body.replace(/\s+/g, " ").trim();
  return compact || "(no text)";
}

function shortFile(filePath: string | null, line: number | null): string | null {
  if (!filePath) return null;
  const name = filePath.split("/").pop() ?? filePath;
  return line ? `${name}:${line}` : name;
}

function shortRepo(repository: string, prNumber: number): string {
  const name = repository.split("/").pop() ?? repository;
  return `${name}#${prNumber}`;
}

function reviewBadge(
  item: CommentFeedItem,
): { text: string; variant: "success" | "danger" } | null {
  if (item.kind !== "review") return null;
  if (item.reviewState === "APPROVED") return { text: "approved", variant: "success" };
  if (item.reviewState === "CHANGES_REQUESTED")
    return { text: "changes requested", variant: "danger" };
  return null;
}

function itemHref(item: CommentFeedItem, returnTo: string): string {
  if (item.kind === "review_comment" && item.filePath) {
    return prPageHref(item.prUrl, {
      tab: "changes",
      returnTo,
      file: item.filePath,
      line: item.line,
      side: item.side,
    });
  }
  return prPageHref(item.prUrl, { tab: "overview", returnTo });
}

interface CommentFeedSectionProps {
  mode: "preview" | "full";
  returnTo: string;
}

export const CommentFeedSection: Component<CommentFeedSectionProps> = (props) => {
  const location = useLocation();
  const [unreadOnly, setUnreadOnly] = createSignal(true);
  const [unresolvedOnly, setUnresolvedOnly] = createSignal(false);
  const [repoFilter, setRepoFilter] = createSignal("");
  const [groupByPr, setGroupByPr] = createSignal(true);
  const [expandedPrs, setExpandedPrs] = createSignal<Set<string>>(new Set());
  const [refreshing, setRefreshing] = createSignal(false);
  const [mutating, setMutating] = createSignal(false);

  const hideBots = () => commentFeedSettings().hideBots;
  const limit = () => (props.mode === "preview" ? 50 : 200);

  const feedQuery = useQuery(() => ({
    queryKey: [
      ...COMMENT_FEED_QUERY_PREFIX,
      "list",
      {
        mode: props.mode,
        unreadOnly: unreadOnly(),
        hideBots: hideBots(),
        unresolvedOnly: unresolvedOnly(),
        repository: repoFilter() || undefined,
        limit: limit(),
      },
    ],
    queryFn: () =>
      trpc.commentFeed.list.query({
        unreadOnly: unreadOnly(),
        hideBots: hideBots(),
        unresolvedOnly: unresolvedOnly(),
        repository: repoFilter() || undefined,
        limit: limit(),
      }),
    staleTime: 15_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  }));

  const items = () => feedQuery.data?.items ?? [];
  const unreadCount = () => feedQuery.data?.unreadCount ?? 0;
  const totalCount = () => feedQuery.data?.totalCount ?? 0;
  const repositories = () => feedQuery.data?.repositories ?? [];

  const groupedByPr = createMemo(() => {
    const groups = new Map<
      string,
      {
        prUrl: string;
        prNumber: number;
        prTitle: string;
        prState: CommentFeedItem["prState"];
        repository: string;
        items: CommentFeedItem[];
      }
    >();
    for (const item of items()) {
      let group = groups.get(item.prUrl);
      if (!group) {
        group = {
          prUrl: item.prUrl,
          prNumber: item.prNumber,
          prTitle: item.prTitle,
          prState: item.prState,
          repository: item.repository,
          items: [],
        };
        groups.set(item.prUrl, group);
      }
      group.items.push(item);
    }
    return [...groups.values()];
  });

  const invalidateFeed = async () => {
    await queryClient.invalidateQueries({ queryKey: [...COMMENT_FEED_QUERY_PREFIX] });
  };

  const handleRefresh = async () => {
    if (refreshing()) return;
    setRefreshing(true);
    try {
      await trpc.commentFeed.refresh.mutate();
      await invalidateFeed();
    } finally {
      setRefreshing(false);
    }
  };

  const handleMarkRead = async (ids: string[]) => {
    if (ids.length === 0) return;
    await trpc.commentFeed.markRead.mutate({ ids });
    await invalidateFeed();
  };

  const handleMarkUnread = async (ids: string[]) => {
    if (ids.length === 0) return;
    await trpc.commentFeed.markUnread.mutate({ ids });
    await invalidateFeed();
  };

  const handleMarkPrRead = async (prUrl: string) => {
    setMutating(true);
    try {
      await trpc.commentFeed.markPrRead.mutate({ prUrl });
      await invalidateFeed();
    } finally {
      setMutating(false);
    }
  };

  const handleMarkAllRead = async () => {
    setMutating(true);
    try {
      await trpc.commentFeed.markAllRead.mutate();
      await invalidateFeed();
    } finally {
      setMutating(false);
    }
  };

  const toggleExpandPr = (prUrl: string) => {
    setExpandedPrs((prev) => {
      const next = new Set(prev);
      if (next.has(prUrl)) next.delete(prUrl);
      else next.add(prUrl);
      return next;
    });
  };

  const renderGroupedComment = (item: CommentFeedItem) => {
    const isUnread = item.readAt === null;
    const status = reviewBadge(item);
    const loc = shortFile(item.filePath, item.line);
    return (
      <div class="group/row flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-bg-surface">
        <span
          class={`size-1.5 shrink-0 rounded-full ${isUnread ? "bg-accent" : "bg-transparent"}`}
          aria-hidden="true"
        />
        <A
          href={itemHref(item, props.returnTo)}
          state={prListLinkState(props.returnTo, location.state)}
          class="flex min-w-0 flex-1 items-baseline gap-2"
          onMouseDown={() => prefetchPr(item.prUrl)}
          onClick={() => {
            if (isUnread) void handleMarkRead([item.id]);
          }}
        >
          <span class="shrink-0 font-medium text-text-muted">{item.authorLogin}</span>
          <Show when={status}>{(s) => <Badge variant={s().variant}>{s().text}</Badge>}</Show>
          <Show when={loc}>
            {(label) => (
              <span
                class="hidden max-w-44 shrink-0 truncate font-mono text-[11px] text-text-faint sm:inline"
                title={
                  item.filePath ? `${item.filePath}${item.line ? `:${item.line}` : ""}` : undefined
                }
              >
                {label()}
              </span>
            )}
          </Show>
          <span class="min-w-0 flex-1 truncate text-text-muted group-hover/row:text-text">
            {summarizeBody(item.body)}
          </span>
        </A>
        <Show when={item.threadResolved}>
          <span class="shrink-0 text-[11px] text-text-faint">resolved</span>
        </Show>
        <span class="shrink-0 font-mono text-[11px] text-text-faint" title={item.createdAt}>
          {formatRelativeTime(item.createdAt)}
        </span>
        <div class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100">
          <button
            type="button"
            class="rounded px-1.5 py-0.5 text-[11px] text-text-faint hover:bg-bg-elevated hover:text-text"
            onClick={() =>
              isUnread ? void handleMarkRead([item.id]) : void handleMarkUnread([item.id])
            }
          >
            {isUnread ? "Read" : "Unread"}
          </button>
          <a
            href={item.htmlUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open comment on GitHub"
            title="Open on GitHub"
            class="inline-flex size-5 items-center justify-center rounded text-text-faint hover:bg-bg-elevated hover:text-text"
          >
            <ExternalLinkIcon size={12} />
          </a>
        </div>
      </div>
    );
  };

  const renderFlatRow = (item: CommentFeedItem) => {
    const isUnread = item.readAt === null;
    const status = reviewBadge(item);
    const loc = shortFile(item.filePath, item.line);
    return (
      <div class="group/row flex items-center gap-2.5 border-b border-border px-2 py-2 hover:bg-bg-surface">
        <span
          class={`size-1.5 shrink-0 rounded-full ${isUnread ? "bg-accent" : "bg-transparent"}`}
          aria-hidden="true"
        />
        <A
          href={itemHref(item, props.returnTo)}
          state={prListLinkState(props.returnTo, location.state)}
          class="min-w-0 flex-1"
          onMouseDown={() => prefetchPr(item.prUrl)}
          onClick={() => {
            if (isUnread) void handleMarkRead([item.id]);
          }}
        >
          <div class="flex min-w-0 items-baseline gap-2">
            <span class="truncate text-sm font-medium text-text group-hover/row:text-accent">
              {item.prTitle}
            </span>
            <span class="shrink-0 font-mono text-xs text-text-faint" title={item.repository}>
              {shortRepo(item.repository, item.prNumber)}
            </span>
            <Show when={item.prState !== "OPEN"}>
              <Badge variant={item.prState === "MERGED" ? "merged" : "neutral"}>
                {item.prState.toLowerCase()}
              </Badge>
            </Show>
            <Show when={status}>{(s) => <Badge variant={s().variant}>{s().text}</Badge>}</Show>
          </div>
          <div class="mt-0.5 flex min-w-0 items-baseline gap-2 text-xs text-text-muted">
            <span class="shrink-0 font-medium">{item.authorLogin}</span>
            <Show when={loc}>
              {(label) => (
                <span class="hidden max-w-44 shrink-0 truncate font-mono text-[11px] text-text-faint sm:inline">
                  {label()}
                </span>
              )}
            </Show>
            <span class="min-w-0 flex-1 truncate">{summarizeBody(item.body)}</span>
          </div>
        </A>
        <span class="shrink-0 font-mono text-xs text-text-faint" title={item.createdAt}>
          {formatRelativeTime(item.createdAt)}
        </span>
        <div class="flex shrink-0 items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100">
          <button
            type="button"
            class="rounded px-1.5 py-0.5 text-xs text-text-faint hover:bg-bg-elevated hover:text-text"
            onClick={() =>
              isUnread ? void handleMarkRead([item.id]) : void handleMarkUnread([item.id])
            }
          >
            {isUnread ? "Read" : "Unread"}
          </button>
          <a
            href={item.htmlUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open comment on GitHub"
            title="Open on GitHub"
            class="inline-flex size-6 items-center justify-center rounded text-text-faint hover:bg-bg-elevated hover:text-text"
          >
            <ExternalLinkIcon size={12} />
          </a>
        </div>
      </div>
    );
  };

  return (
    <section aria-label="PR Comments Feed" class={props.mode === "preview" ? "mt-8" : ""}>
      <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div class="flex min-w-0 items-baseline gap-2.5">
          {props.mode === "full" ? (
            <h1 class="text-lg font-semibold tracking-tight text-text">PR Comments</h1>
          ) : (
            <h2 class="text-lg font-semibold tracking-tight text-text">PR Comments</h2>
          )}
          <Show when={!feedQuery.isPending}>
            <span class="font-mono text-xs text-text-faint">
              {unreadCount() > 0 ? `${unreadCount()} unread` : totalCount()}
            </span>
          </Show>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Show when={props.mode === "full" && feedQuery.data?.syncedAt}>
            {(syncedAt) => (
              <span class="hidden text-xs text-text-faint sm:inline">
                Synced {formatRelativeTime(syncedAt())}
              </span>
            )}
          </Show>
          <Show when={unreadCount() > 0}>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={mutating()}
              onClick={() => void handleMarkAllRead()}
            >
              Mark all read
            </Button>
          </Show>
          <Show when={props.mode === "full"}>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={refreshing() || feedQuery.isFetching}
              onClick={() => void handleRefresh()}
            >
              <Show when={refreshing() || feedQuery.isFetching}>
                <SpinnerIcon size={12} class="animate-spin" />
              </Show>
              {refreshing() || feedQuery.isFetching ? "Syncing" : "Refresh"}
            </Button>
          </Show>
          <Show when={props.mode === "preview"}>
            <A href="/feed" class="px-2 py-1 text-xs text-text-muted hover:text-text">
              View all →
            </A>
          </Show>
        </div>
      </div>

      <div class="mb-3 flex flex-wrap items-center justify-between gap-2 border-y border-border py-1">
        <div
          class="flex flex-wrap items-center gap-1 text-sm"
          role="group"
          aria-label="Filter comments"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={unreadOnly()}
            onClick={() => setUnreadOnly((v) => !v)}
            class={`font-medium ${
              unreadOnly()
                ? "bg-bg-elevated text-text"
                : "text-text-muted hover:text-text hover:bg-bg-surface"
            }`}
          >
            Unread
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={hideBots()}
            onClick={() => setCommentFeedSettings({ hideBots: !hideBots() })}
            class={`font-medium ${
              hideBots()
                ? "bg-bg-elevated text-text"
                : "text-text-muted hover:text-text hover:bg-bg-surface"
            }`}
          >
            Hide bots
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={groupByPr()}
            onClick={() => setGroupByPr((v) => !v)}
            class={`font-medium ${
              groupByPr()
                ? "bg-bg-elevated text-text"
                : "text-text-muted hover:text-text hover:bg-bg-surface"
            }`}
          >
            By PR
          </Button>
          <Show when={props.mode === "full"}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={unresolvedOnly()}
              onClick={() => setUnresolvedOnly((v) => !v)}
              class={`font-medium ${
                unresolvedOnly()
                  ? "bg-bg-elevated text-text"
                  : "text-text-muted hover:text-text hover:bg-bg-surface"
              }`}
            >
              Unresolved
            </Button>
          </Show>
        </div>
        <Show when={props.mode === "full" && repositories().length > 1}>
          <Select
            aria-label="Filter comments by repository"
            compact
            value={repoFilter()}
            onChange={(e) => setRepoFilter(e.currentTarget.value)}
            class={
              repoFilter()
                ? "w-44 border-accent text-accent"
                : "w-44 text-text-muted hover:border-text-faint"
            }
          >
            <option value="">All repos</option>
            <For each={repositories()}>{(repo) => <option value={repo}>{repo}</option>}</For>
          </Select>
        </Show>
      </div>

      <Show when={feedQuery.isPending && !feedQuery.data}>
        <LoadingState label="Syncing PR comments…" />
      </Show>

      <Show when={feedQuery.isError || feedQuery.data?.syncError}>
        <Alert
          intent="danger"
          title="Could not sync PR comments"
          actions={
            <Button
              type="button"
              size="sm"
              disabled={refreshing()}
              onClick={() => void handleRefresh()}
            >
              Try again
            </Button>
          }
        >
          {feedQuery.data?.syncError ?? feedQuery.error?.message ?? "Please try again."}
        </Alert>
      </Show>

      <Show
        when={
          feedQuery.isSuccess &&
          items().length === 0 &&
          !(feedQuery.isPending || feedQuery.isFetching)
        }
      >
        <EmptyState
          title={unreadOnly() ? "All caught up" : "No comments yet"}
          description={
            unreadOnly()
              ? "No unread comments. Turn off Unread to view older activity."
              : "Comments on your PRs and replies to your threads appear here."
          }
        />
      </Show>

      <Show when={items().length > 0}>
        <Show
          when={groupByPr()}
          fallback={
            <div class="border-t border-border">
              <For each={props.mode === "preview" ? items().slice(0, 10) : items()}>
                {(item) => renderFlatRow(item)}
              </For>
            </div>
          }
        >
          <div class="border-t border-border">
            <For
              each={
                props.mode === "preview"
                  ? groupedByPr().slice(0, PREVIEW_MAX_GROUPS)
                  : groupedByPr()
              }
            >
              {(group) => {
                const groupUnread = () => group.items.filter((item) => item.readAt === null).length;
                const latestAt = () => group.items[0]?.createdAt;
                const isExpanded = () => expandedPrs().has(group.prUrl);
                const visibleItems = () =>
                  isExpanded()
                    ? group.items
                    : group.items.slice(0, DEFAULT_VISIBLE_COMMENTS_PER_PR);
                const hiddenCount = () => Math.max(0, group.items.length - visibleItems().length);

                return (
                  <div class="group/pr border-b border-border py-2.5">
                    <div class="flex items-center justify-between gap-2 px-2">
                      <div class="flex min-w-0 items-baseline gap-2">
                        <A
                          href={prPageHref(group.prUrl, {
                            tab: group.items.some((item) => item.kind === "review_comment")
                              ? "changes"
                              : "overview",
                            returnTo: props.returnTo,
                          })}
                          state={prListLinkState(props.returnTo, location.state)}
                          class="truncate text-sm font-medium text-text hover:text-accent"
                          onMouseDown={() => prefetchPr(group.prUrl)}
                          onClick={() => {
                            if (groupUnread() > 0) void handleMarkPrRead(group.prUrl);
                          }}
                        >
                          {group.prTitle}
                        </A>
                        <span
                          class="shrink-0 font-mono text-xs text-text-faint"
                          title={group.repository}
                        >
                          {shortRepo(group.repository, group.prNumber)}
                        </span>
                        <Show when={group.prState !== "OPEN"}>
                          <Badge variant={group.prState === "MERGED" ? "merged" : "neutral"}>
                            {group.prState.toLowerCase()}
                          </Badge>
                        </Show>
                      </div>
                      <div class="flex shrink-0 items-center gap-2 text-xs">
                        <Show when={groupUnread() > 0}>
                          <button
                            type="button"
                            disabled={mutating()}
                            class="rounded px-1.5 py-0.5 text-text-faint opacity-0 transition-opacity hover:bg-bg-elevated hover:text-text focus:opacity-100 group-hover/pr:opacity-100"
                            onClick={() => void handleMarkPrRead(group.prUrl)}
                          >
                            Mark read
                          </button>
                        </Show>
                        <span class="font-mono text-text-muted">
                          {groupUnread() > 0 ? groupUnread() : group.items.length}
                        </span>
                        <Show when={latestAt()}>
                          {(ts) => (
                            <span class="w-8 text-right font-mono text-text-faint">
                              {formatRelativeTime(ts())}
                            </span>
                          )}
                        </Show>
                      </div>
                    </div>

                    <div class="mt-1 pl-2">
                      <For each={visibleItems()}>{(item) => renderGroupedComment(item)}</For>
                      <Show when={hiddenCount() > 0 || isExpanded()}>
                        <button
                          type="button"
                          class="mt-0.5 px-2 py-0.5 text-xs text-text-faint hover:text-text"
                          onClick={() => toggleExpandPr(group.prUrl)}
                        >
                          {isExpanded() ? "Show fewer" : `+${hiddenCount()} more`}
                        </button>
                      </Show>
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>

        <Show
          when={
            props.mode === "preview" &&
            (groupByPr() ? groupedByPr().length > PREVIEW_MAX_GROUPS : totalCount() > 10)
          }
        >
          <div class="mt-2 text-right">
            <A href="/feed" class="text-xs text-text-muted hover:text-text">
              View all {totalCount()} comments ({groupedByPr().length} PRs) →
            </A>
          </div>
        </Show>
      </Show>
    </section>
  );
};
