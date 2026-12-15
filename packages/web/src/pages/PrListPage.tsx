import { A, useSearchParams, useLocation } from "@solidjs/router";
import { useQuery } from "@tanstack/solid-query";
import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";

import type { AutomaticReviewStatus } from "@better-review/shared";

import { AppHeader } from "../components/AppHeader";
import { COMMENT_FEED_QUERY_PREFIX, CommentFeedSection } from "../components/CommentFeedSection";
import { GithubSyncStatus, githubSyncState } from "../components/GithubSyncStatus";
import { PrListSummary } from "../components/PrListSummary";
import { useGithubQueue } from "../context/GithubQueueContext";
import {
  Alert,
  Button,
  EmptyState,
  LoadingState,
  SegmentedControl,
  Select,
} from "../design-system";
import { InfoIcon } from "../icons/info-icon";
import { ListLayoutIcon } from "../icons/list-layout-icon";
import { SpinnerIcon } from "../icons/spinner-icon";
import { commentFeedSettings } from "../lib/comment-feed-settings";
import { githubConfirmationState } from "../lib/github-comment-views";
import {
  currentGithubActor,
  githubPrScope,
  githubWrites,
  queueGithubWrite,
} from "../lib/github-writes";
import { modelIntent, resolveReviewModelSelection } from "../lib/model-selection";
import { loadPrListLayout, savePrListLayout, type PrListLayout } from "../lib/pr-list-layout";
import {
  prPageHref,
  prListReturnPath,
  prListLinkState,
  rememberPrListScroll,
} from "../lib/pr-navigation";
import { planReadyForReview } from "../lib/pr-ready-for-review";
import {
  queryKeys,
  api,
  prefetchPr,
  prefetchCiStatuses,
  queryClient,
  refreshPrDetail,
  refreshPrList,
  type SearchedPr,
  type CiStatus,
} from "../lib/query";
import { reviewFreshness } from "../lib/review-freshness";
import { trpc } from "../lib/trpc";

// CI status indicator component (used when status is already loaded)
const CiStatusBadgeInner: Component<{ status: CiStatus }> = (props) => {
  const statusColor = () => {
    const { state } = props.status;
    if (state === "SUCCESS") return "text-success";
    if (state === "FAILURE" || state === "ERROR") return "text-error";
    if (state === "PENDING" || state === "EXPECTED") return "text-warning";
    return "text-text-faint";
  };

  const statusIcon = () => {
    const { state } = props.status;
    if (state === "SUCCESS") return "✓";
    if (state === "FAILURE" || state === "ERROR") return "✗";
    if (state === "PENDING" || state === "EXPECTED") return "◷";
    return "○";
  };

  return (
    <span
      class={statusColor()}
      title={`CI: ${props.status.passed}/${props.status.total} passed`}
      aria-label={`CI: ${props.status.passed}/${props.status.total} passed`}
    >
      {statusIcon()}
    </span>
  );
};

// CI status badge - reads from cache (populated by batch fetch)
const CiStatusBadge: Component<{ prUrl: string; ciStatuses: Record<string, CiStatus | null> }> = (
  props,
) => {
  const status = () => props.ciStatuses[props.prUrl];

  return <Show when={status()}>{(s) => <CiStatusBadgeInner status={s()} />}</Show>;
};

const PrListPage: Component = () => {
  const [layout, setLayout] = createSignal<PrListLayout>(loadPrListLayout());
  const queue = useGithubQueue();
  const pendingFor = (url: string) =>
    queue
      ?.states()
      .find((state) => state.scope.url === url)
      ?.operations.filter(
        (item) =>
          !item.operation?.archivedAt && item.status !== "synced" && item.status !== "cancelled",
      ) ?? [];
  // Row "Ready for review": list rows carry no node id or capability, so each click
  // reads fresh PR detail and outbox state, then queues through the same verified
  // set-draft path as the PR page. The outbox re-verifies before writing.
  const [readyRequests, setReadyRequests] = createSignal<
    Readonly<Record<string, { busy: boolean; message?: string }>>
  >({});
  const readyRequest = (url: string) => readyRequests()[url];
  const setReadyRequest = (url: string, value?: { busy: boolean; message?: string }) =>
    setReadyRequests((previous) => {
      const next = { ...previous };
      if (value) next[url] = value;
      else delete next[url];
      return next;
    });
  const markReadyForReview = async (url: string) => {
    if (readyRequest(url)?.busy || pendingFor(url).length) return;
    setReadyRequest(url, { busy: true });
    try {
      const scope = githubPrScope(url);
      const [detail] = await Promise.all([refreshPrDetail(url), githubWrites.snapshot(scope)]);
      const actor = currentGithubActor();
      const plan = planReadyForReview({
        state: githubConfirmationState.draft({
          url,
          detail,
          actor,
          operations: githubWrites.getState(scope).operations,
        }),
        detail,
        actorKnown: !!actor,
      });
      if (plan.kind === "blocked")
        return setReadyRequest(url, { busy: false, message: plan.message });
      await queueGithubWrite(url, plan.action);
      setReadyRequest(url);
    } catch (cause) {
      setReadyRequest(url, {
        busy: false,
        message: cause instanceof Error ? cause.message : "Draft status could not be saved.",
      });
    }
  };
  // Use TanStack Query for PR list - automatically cached in IndexedDB
  // staleTime: 0 ensures we always fetch fresh data on mount while showing cached immediately
  // refetchInterval: refresh periodically while the tab is active
  const prsQuery = useQuery(() => ({
    queryKey: queryKeys.prs.list,
    queryFn: ({ signal }) => api.fetchPrList(signal),
    staleTime: 0,
    refetchInterval: 5 * 60 * 1000,
    refetchIntervalInBackground: false,
  }));

  // Convenience accessor: extract the PR list from the query result
  const prs = () => prsQuery.data?.prs ?? [];

  // If the backend returned stale cached data (fetchedAt older than 30s),
  // trigger an immediate hard refetch so fresh data arrives quickly.
  // The backend's getAndRefresh kicks off a background refresh, so the
  // second request should get fresh data.
  const STALE_THRESHOLD_MS = 30 * 1000;
  let staleRefetchDone = false;
  createEffect(() => {
    const data = prsQuery.data;
    if (!data?.fetchedAt || prsQuery.isFetching || staleRefetchDone) return;
    const age = Date.now() - data.fetchedAt;
    if (age > STALE_THRESHOLD_MS) {
      staleRefetchDone = true;
      prsQuery.refetch();
    }
  });

  // Auto-updating "last updated" display — ticks every 15s
  const [now, setNow] = createSignal(Date.now());
  const nowInterval = setInterval(() => setNow(Date.now()), 15_000);
  onCleanup(() => clearInterval(nowInterval));

  const lastUpdatedText = () => {
    const fetchedAt = prsQuery.data?.fetchedAt;
    if (!fetchedAt) return null;
    const ageMs = now() - fetchedAt;
    const seconds = Math.floor(ageMs / 1000);
    if (seconds < 10) return "just now";
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ago`;
  };

  // Hard refresh: bypasses backend cache, fetches live from GitHub
  const [hardRefreshing, setHardRefreshing] = createSignal(false);
  const hardRefresh = async () => {
    setHardRefreshing(true);
    try {
      const tasks: Promise<unknown>[] = [refreshPrList()];
      if (commentFeedSettings().showOnReviewsPage) {
        tasks.push(
          trpc.commentFeed.refresh
            .mutate()
            .then(() =>
              queryClient.invalidateQueries({ queryKey: [...COMMENT_FEED_QUERY_PREFIX] }),
            ),
        );
      }
      await Promise.allSettled(tasks);
    } catch (e) {
      console.error("Hard refresh failed:", e);
    } finally {
      setHardRefreshing(false);
    }
  };

  // CI statuses fetched via batch
  const [ciStatuses, setCiStatuses] = createSignal<Record<string, CiStatus | null>>({});

  // Prefetch on mousedown (user intent to click)
  const handleMouseDown = (prUrl: string) => {
    prefetchPr(prUrl);
  };

  // Filter state from URL params
  const [searchParams, setSearchParams] = useSearchParams();
  const showMyPrs = () => searchParams.mine === "1";
  const showDrafts = () => searchParams.drafts === "1";
  const showNeedsReview = () => searchParams.needsReview !== "0";
  const repoFilter = () => searchParams.repo ?? "";
  const authorFilter = () => [searchParams.author ?? ""].flat()[0] ?? "";
  const location = useLocation();
  const listReturnTo = () => prListReturnPath(`${location.pathname}${location.search}`);
  let listScroll: HTMLElement | undefined;
  let restoredPath: string | undefined;
  const rememberListPosition = () => {
    rememberPrListScroll(listReturnTo(), listScroll);
  };

  // Get unique repos from PR list
  const uniqueRepos = () => {
    const repos = prs().map((pr: SearchedPr) => pr.repository.nameWithOwner);
    return [...new Set(repos)].sort();
  };

  const uniqueAuthors = () => {
    const authors = new Set(prs().map((pr: SearchedPr) => pr.author.login));
    if (authorFilter()) authors.add(authorFilter());
    return [...authors].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  };

  // Filtered PR list
  const filteredPrs = createMemo(() => {
    let result = prs();

    if (showMyPrs()) {
      result = result.filter((pr: SearchedPr) => pr.isAuthor);
    }

    if (!showDrafts()) {
      result = result.filter((pr: SearchedPr) => !pr.isDraft);
    }

    if (showNeedsReview()) {
      result = result.filter(
        (pr: SearchedPr) =>
          pr.reviewRequested &&
          pr.myReviewState !== "APPROVED" &&
          pr.myReviewState !== "CHANGES_REQUESTED",
      );
    }

    if (repoFilter()) {
      result = result.filter((pr: SearchedPr) => pr.repository.nameWithOwner === repoFilter());
    }

    if (authorFilter()) {
      result = result.filter((pr: SearchedPr) => pr.author.login === authorFilter());
    }

    return result;
  });

  const reviewStatuses = useQuery(() => ({
    queryKey: ["automatic-review-statuses", filteredPrs().map((pr) => pr.url)],
    queryFn: () =>
      trpc.prReview.automaticStatuses.query({ prUrls: filteredPrs().map((pr) => pr.url) }),
    enabled: filteredPrs().length > 0,
    staleTime: 0,
    refetchIntervalInBackground: false,
    refetchInterval: (query) => {
      const data = query.state.data;
      const active = data
        ? Object.values(data).some((item) => item.state === "starting" || item.state === "running")
        : false;
      return active ? 3000 : 30000;
    },
  }));
  const [launching, setLaunching] = createSignal<Set<string>>(new Set());
  const [launchErrors, setLaunchErrors] = createSignal<Record<string, string>>({});
  const startReview = async (prUrl: string, rerun = false) => {
    const state = reviewStatuses.data?.[prUrl]?.state;
    if (launching().has(prUrl) || state === "starting" || state === "running") return;
    setLaunching((previous) => new Set(previous).add(prUrl));
    setLaunchErrors((previous) => {
      const next = { ...previous };
      delete next[prUrl];
      return next;
    });
    try {
      let simplifiedEnglish = false;
      try {
        simplifiedEnglish = localStorage.getItem("better-review:use-ste100") === "true";
      } catch {}
      const model = modelIntent(await resolveReviewModelSelection());
      await trpc.prReview.startAutomatic.mutate({ prUrl, simplifiedEnglish, rerun, model });
      await reviewStatuses.refetch();
    } catch (error) {
      setLaunchErrors((previous) => ({
        ...previous,
        [prUrl]: error instanceof Error ? error.message : "Could not start review",
      }));
    } finally {
      setLaunching((previous) => {
        const next = new Set(previous);
        next.delete(prUrl);
        return next;
      });
    }
  };
  const reviewStatus = (url: string): AutomaticReviewStatus | undefined =>
    launching().has(url)
      ? { state: "starting" }
      : launchErrors()[url]
        ? { state: "failed", error: launchErrors()[url] }
        : reviewStatuses.data?.[url];

  // Batch fetch CI statuses for all visible PRs (debounced)
  let ciStatusTimeout: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const prs = filteredPrs();
    if (prs.length > 0) {
      const urls = prs.map((pr) => pr.url);

      // Debounce to avoid rapid requests when filters change quickly
      clearTimeout(ciStatusTimeout);
      ciStatusTimeout = setTimeout(async () => {
        try {
          // Use prefetchCiStatuses which has caching logic to skip already-cached URLs
          await prefetchCiStatuses(urls);

          // Read from query cache and update local signal
          const statuses: Record<string, CiStatus | null> = {};
          for (const url of urls) {
            const cached = queryClient.getQueryData<CiStatus | null>(queryKeys.pr.ciStatus(url));
            if (cached !== undefined) {
              statuses[url] = cached;
            }
          }
          setCiStatuses((prev) => ({ ...prev, ...statuses }));
        } catch (e) {
          console.error("Failed to fetch CI statuses:", e);
        }
      }, 100);
    }

    onCleanup(() => clearTimeout(ciStatusTimeout));
  });

  createEffect(() => {
    const path = listReturnTo();
    const pending = prsQuery.isPending;
    const fetching = prsQuery.isFetching;
    filteredPrs();
    if (pending || restoredPath === path) return;
    let offset = 0;
    try {
      offset = Number(sessionStorage.getItem(`pr-list-scroll:${path}`) ?? 0);
    } catch {}
    if (!Number.isFinite(offset) || offset < 0) offset = 0;
    const frame = requestAnimationFrame(() => {
      if (!listScroll?.isConnected || listReturnTo() !== path) return;
      listScroll.scrollTop = offset;
      if (listScroll.scrollTop >= offset || !fetching) restoredPath = path;
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  return (
    <div class="h-screen bg-bg text-text flex flex-col">
      {/* Header */}
      <AppHeader constrained="wide" />

      {/* Content */}
      <main
        data-pr-list-scroll
        ref={(element) => {
          listScroll = element;
        }}
        class="flex-1 overflow-y-auto"
      >
        <div class="mx-auto max-w-[1600px] px-4 py-4">
          <div class="mb-3 flex items-center justify-between gap-4">
            <div class="flex min-w-0 items-baseline gap-2.5">
              <h1 class="text-lg font-semibold tracking-tight text-text">Reviews</h1>
              <Show when={!prsQuery.isPending}>
                <span class="font-mono text-xs text-text-faint">{filteredPrs().length}</span>
              </Show>
            </div>
            <div class="flex items-center gap-2 flex-shrink-0 whitespace-nowrap">
              <Show when={lastUpdatedText()}>
                <span class="hidden text-xs text-text-faint sm:inline">
                  Updated {lastUpdatedText()}
                </span>
              </Show>
              <Button
                onClick={hardRefresh}
                disabled={hardRefreshing() || prsQuery.isFetching}
                variant="secondary"
                size="xs"
              >
                <Show when={hardRefreshing() || prsQuery.isFetching}>
                  <SpinnerIcon size={12} class="animate-spin" />
                </Show>
                {hardRefreshing() || prsQuery.isFetching ? "Refreshing" : "Refresh"}
              </Button>
            </div>
          </div>

          <div class="mb-3 flex flex-wrap items-center justify-between gap-3 border-y border-border py-1">
            <div
              class="flex items-center gap-1 text-sm"
              role="group"
              aria-label="Filter pull requests"
            >
              <For
                each={[
                  {
                    label: "Needs review",
                    active: showNeedsReview,
                    toggle: () =>
                      setSearchParams({ needsReview: showNeedsReview() ? "0" : undefined }),
                  },
                  {
                    label: "Authored by me",
                    active: showMyPrs,
                    toggle: () => setSearchParams({ mine: showMyPrs() ? undefined : "1" }),
                  },
                  {
                    label: "Drafts",
                    active: showDrafts,
                    toggle: () => setSearchParams({ drafts: showDrafts() ? undefined : "1" }),
                  },
                ]}
              >
                {(filter) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    aria-pressed={filter.active()}
                    onClick={filter.toggle}
                    class={`font-medium ${
                      filter.active()
                        ? "bg-bg-elevated text-text"
                        : "text-text-muted hover:text-text hover:bg-bg-surface"
                    }`}
                  >
                    {filter.label}
                  </Button>
                )}
              </For>
            </div>
            <div class="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-2 sm:basis-auto sm:flex-none">
              <SegmentedControl
                label="Review list layout"
                value={layout()}
                options={[
                  {
                    value: "title-first",
                    title: "Title-first layout",
                    label: (
                      <>
                        <ListLayoutIcon layout="title-first" />
                        <span class="sr-only">Title-first</span>
                      </>
                    ),
                  },
                  {
                    value: "table",
                    title: "Table layout",
                    label: (
                      <>
                        <ListLayoutIcon layout="table" />
                        <span class="sr-only">Table</span>
                      </>
                    ),
                  },
                ]}
                onChange={(value) => {
                  setLayout(value);
                  savePrListLayout(value);
                }}
              />
              <Select
                id="repo-filter"
                aria-label="Filter by repository"
                compact
                value={repoFilter()}
                onChange={(e) => setSearchParams({ repo: e.currentTarget.value || undefined })}
                class={
                  repoFilter()
                    ? "w-40 min-w-0 max-w-full flex-1 border-accent text-accent sm:w-auto sm:flex-none"
                    : "w-40 min-w-0 max-w-full flex-1 text-text-muted hover:border-text-faint sm:w-auto sm:flex-none"
                }
              >
                <option value="">All repos</option>
                <For each={uniqueRepos()}>{(repo) => <option value={repo}>{repo}</option>}</For>
              </Select>
              <Select
                id="author-filter"
                aria-label="Filter by author"
                compact
                value={authorFilter()}
                onChange={(e) => setSearchParams({ author: e.currentTarget.value || undefined })}
                class={
                  authorFilter()
                    ? "w-40 min-w-0 max-w-full flex-1 border-accent text-accent sm:w-auto sm:flex-none"
                    : "w-40 min-w-0 max-w-full flex-1 text-text-muted hover:border-text-faint sm:w-auto sm:flex-none"
                }
              >
                <option value="">All authors</option>
                <For each={uniqueAuthors()}>
                  {(author) => <option value={author}>{author}</option>}
                </For>
              </Select>
            </div>
          </div>

          {/* Loading state */}
          <Show when={prsQuery.isPending && !prsQuery.data}>
            <LoadingState label="Loading pull requests…" />
          </Show>

          {/* Error state */}
          <Show when={prsQuery.isError}>
            <Alert
              intent="danger"
              title={
                prsQuery.data
                  ? "Could not refresh pull requests. Showing saved results."
                  : "Could not load pull requests"
              }
              actions={
                <Button
                  type="button"
                  size="sm"
                  onClick={() => prsQuery.refetch()}
                  disabled={prsQuery.isFetching}
                >
                  Try again
                </Button>
              }
            >
              {prsQuery.error?.message ?? "Please try again."}
            </Alert>
          </Show>

          {/* Empty state */}
          <Show
            when={
              prsQuery.isSuccess &&
              filteredPrs().length === 0 &&
              !(prsQuery.isPending || prsQuery.isFetching)
            }
          >
            <EmptyState
              title="No matching pull requests"
              description="Change or clear a filter to widen the queue."
            />
          </Show>

          {/* PR list */}
          <Show when={filteredPrs().length > 0}>
            <div class="border-t border-border">
              <For each={filteredPrs()}>
                {(pr) => (
                  <div
                    class="flex flex-wrap items-center gap-x-1 gap-y-1 border-b border-border pb-2 pl-1 pr-2 hover:bg-bg-surface sm:gap-x-2 sm:pb-0 sm:pl-0"
                    classList={{ "sm:flex-nowrap": !readyRequest(pr.url)?.message }}
                  >
                    <Show when={githubSyncState(pendingFor(pr.url))}>
                      {(status) => (
                        <GithubSyncStatus
                          status={status()}
                          operations={pendingFor(pr.url)}
                          iconOnly
                        />
                      )}
                    </Show>
                    <A
                      href={prPageHref(pr.url, { returnTo: listReturnTo() })}
                      state={prListLinkState(listReturnTo(), location.state)}
                      class="group block min-w-0 flex-1 basis-full transition-colors sm:basis-auto"
                      onMouseDown={() => handleMouseDown(pr.url)}
                      onClick={rememberListPosition}
                    >
                      <PrListSummary pr={pr} layout={layout()} />
                    </A>
                    <A
                      href={prPageHref(pr.url, { tab: "checks", returnTo: listReturnTo() })}
                      state={prListLinkState(listReturnTo(), location.state)}
                      aria-label={`View checks for PR ${pr.number}`}
                      title="View checks"
                      class="inline-flex size-7 shrink-0 items-center justify-center rounded font-mono text-xs hover:bg-bg-elevated focus-visible:outline focus-visible:outline-accent"
                      onMouseDown={() => handleMouseDown(pr.url)}
                      onClick={rememberListPosition}
                    >
                      <CiStatusBadge prUrl={pr.url} ciStatuses={ciStatuses()} />
                    </A>
                    <A
                      href={prPageHref(pr.url, { tab: "overview", returnTo: listReturnTo() })}
                      state={prListLinkState(listReturnTo(), location.state)}
                      aria-label="PR details"
                      title="PR details"
                      class="inline-flex size-7 shrink-0 items-center justify-center rounded text-text-muted hover:bg-bg-elevated hover:text-text focus-visible:outline focus-visible:outline-accent"
                      onMouseDown={() => handleMouseDown(pr.url)}
                      onClick={rememberListPosition}
                    >
                      <InfoIcon size={14} />
                    </A>
                    <Show when={pr.isAuthor && pr.isDraft && pendingFor(pr.url).length === 0}>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        class="shrink-0"
                        disabled={readyRequest(pr.url)?.busy}
                        aria-busy={readyRequest(pr.url)?.busy}
                        aria-label={`Mark PR ${pr.number} ready for review`}
                        title="Mark this draft ready for review on GitHub"
                        onClick={() => void markReadyForReview(pr.url)}
                      >
                        Ready for review
                      </Button>
                    </Show>
                    <div class="ml-auto w-32 shrink-0 whitespace-nowrap text-right sm:ml-0">
                      <Show
                        when={reviewStatus(pr.url)}
                        fallback={
                          <span
                            class="text-xs text-text-faint"
                            title={
                              reviewStatuses.isError
                                ? "Could not load review status"
                                : "Loading review status"
                            }
                          >
                            {reviewStatuses.isError ? "Unavailable" : "…"}
                          </span>
                        }
                      >
                        {(status) => (
                          <Show
                            when={status().state === "none" || status().state === "failed"}
                            fallback={
                              <span class="flex min-h-7 items-stretch overflow-hidden rounded-md border border-border bg-bg-surface">
                                <A
                                  class={`inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 px-2 text-xs transition-colors hover:bg-bg-elevated focus-visible:outline focus-visible:outline-accent ${status().state === "completed" ? reviewFreshness(status().headSha, pr.headRefOid).className : "text-text-muted"}`}
                                  title={
                                    status().state === "completed"
                                      ? reviewFreshness(status().headSha, pr.headRefOid).title
                                      : undefined
                                  }
                                  href={prPageHref(pr.url, {
                                    tab: "changes",
                                    showChat: true,
                                    sessionId: status().sessionId,
                                    returnTo: listReturnTo(),
                                  })}
                                  state={prListLinkState(listReturnTo(), location.state)}
                                  onClick={rememberListPosition}
                                >
                                  <Show when={status().state !== "completed"}>
                                    <SpinnerIcon size={12} class="animate-spin text-accent" />
                                  </Show>
                                  {status().state === "completed"
                                    ? "Review ready"
                                    : status().state === "starting"
                                      ? "Starting"
                                      : "Reviewing"}
                                </A>
                                <Show when={status().state === "completed"}>
                                  <button
                                    type="button"
                                    class="inline-flex w-7 shrink-0 items-center justify-center border-l border-border text-text-faint transition-colors hover:bg-bg-elevated hover:text-text focus-visible:outline focus-visible:outline-accent"
                                    aria-label={`Re-review PR ${pr.number}`}
                                    title="Re-review"
                                    onClick={() => void startReview(pr.url, true)}
                                  >
                                    <svg
                                      width="14"
                                      height="14"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="currentColor"
                                      stroke-width="2"
                                      aria-hidden="true"
                                    >
                                      <path d="M20 7v5h-5M20 12a8 8 0 1 0-2 5" />
                                    </svg>
                                  </button>
                                </Show>
                              </span>
                            }
                          >
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              fullWidth
                              onClick={() => void startReview(pr.url)}
                              title={status().error ?? "Start automatic review"}
                              aria-label={`${status().state === "failed" ? "Retry review" : "Review"} PR ${pr.number}`}
                            >
                              {status().state === "failed" ? "Retry review" : "Review"}
                            </Button>
                          </Show>
                        )}
                      </Show>
                    </div>
                    <Show when={readyRequest(pr.url)?.message}>
                      {(message) => (
                        <p
                          role="alert"
                          class="flex basis-full items-center gap-2 px-2 pb-2 text-xs text-danger"
                        >
                          <span class="min-w-0">{message()}</span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-label={`Dismiss message for PR ${pr.number}`}
                            onClick={() => setReadyRequest(pr.url)}
                          >
                            Dismiss
                          </Button>
                        </p>
                      )}
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={commentFeedSettings().showOnReviewsPage}>
            <CommentFeedSection mode="preview" returnTo={listReturnTo()} />
          </Show>
        </div>
      </main>
    </div>
  );
};

export default PrListPage;
