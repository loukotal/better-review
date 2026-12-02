import type { FileDiffMetadata } from "@pierre/diffs";
import { persistQueryClient } from "@tanstack/query-persist-client-core";
import { QueryClient } from "@tanstack/solid-query";
import { get, set, del, createStore } from "idb-keyval";

import type {
  PrCommit,
  PRComment,
  PrStatus,
  PrDetail,
  CiStatus,
  SearchedPr,
  IssueComment,
  ProjectSummary,
  ProjectBoard,
  ProjectGraphqlRateLimit,
} from "@better-review/shared";

import type { Annotation } from "../utils/parseReviewTokens";
import { annotationDismissalKey, reconcileAnnotationDismissals } from "./annotation-dismissals";
import { fetchWithApiAuth } from "./apiAuth";
import { getFileRevision } from "./file-revision";
import {
  acceptGithubCommentRead,
  acceptGithubDetailRead,
  beginGithubCommentRead,
  seedGithubCommentRead,
} from "./github-comment-views";
import { queueGithubWrite } from "./github-writes";
import { loadStoredReviewOrder, saveStoredReviewOrder } from "./review-order-store";
import { trpc } from "./trpc";

// Create a dedicated IndexedDB store for query cache
const queryStore = createStore("better-review-query", "cache");
const CACHE_KEY = "tanstack-query-cache";

/** Hide only the adapter-owned terminal marker, never arbitrary HTML comments. */
export function cleanGithubCommentBody(body: string): string {
  return body.replace(
    /(?:\n\n)?<!-- better-review:op:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12} -->$/i,
    "",
  );
}
function cleanComment<T extends { body: string }>(comment: T): T {
  return { ...comment, body: cleanGithubCommentBody(comment.body) };
}

// Create QueryClient with sensible defaults
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Keep data fresh for 5 minutes
      staleTime: 5 * 60 * 1000,
      // Cache for 24 hours
      gcTime: 24 * 60 * 60 * 1000,
      // Retry failed requests 2 times
      retry: 2,
      // Don't refetch on window focus (can be annoying for code review)
      refetchOnWindowFocus: false,
    },
  },
});

// Set up persistence to IndexedDB
export function restoreCache(): void {
  persistQueryClient({
    queryClient,
    persister: {
      persistClient: async (client) => {
        await set(CACHE_KEY, client, queryStore);
      },
      restoreClient: async () => {
        return await get(CACHE_KEY, queryStore);
      },
      removeClient: async () => {
        await del(CACHE_KEY, queryStore);
      },
    },
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
  });
}

/** Refresh the server cache as well as the UI; invalidation alone can return old server data. */
export async function refreshPrListAfterReview(): Promise<void> {
  await refreshPrList({ afterWrite: true });
}

type PrListRead = Awaited<ReturnType<typeof api.refreshPrList>>;
let listReadGeneration = 0;
/** Fence a pre-write hard read immediately, even while its follow-up is batched. */
export function fencePrListAfterReview(): void {
  listReadGeneration++;
  void queryClient.cancelQueries({ queryKey: queryKeys.prs.list }).catch(() => {});
}
let listRefreshFlight: { promise: Promise<PrListRead>; followup?: Promise<PrListRead> } | undefined;
function startPrListRefresh(): Promise<PrListRead> {
  const generation = ++listReadGeneration;
  const promise = (async () => {
    await queryClient.cancelQueries({ queryKey: queryKeys.prs.list });
    try {
      const fresh = await api.refreshPrList();
      return generation === listReadGeneration
        ? (queryClient.setQueryData<PrListRead>(queryKeys.prs.list, fresh) ?? fresh)
        : fresh;
    } catch (cause) {
      if (generation === listReadGeneration)
        await queryClient.invalidateQueries({ queryKey: queryKeys.prs.list, refetchType: "none" });
      throw cause;
    }
  })();
  const flight = { promise, followup: undefined as Promise<PrListRead> | undefined };
  listRefreshFlight = flight;
  const settled = () => {
    if (listRefreshFlight === flight && !flight.followup) listRefreshFlight = undefined;
  };
  void promise.then(settled, settled);
  return promise;
}
export function refreshPrList(options: { afterWrite?: boolean } = {}): Promise<PrListRead> {
  const flight = listRefreshFlight;
  if (!flight) return startPrListRefresh();
  if (options.afterWrite && !flight.followup) {
    listReadGeneration++;
    flight.followup = flight.promise.then(startPrListRefresh, startPrListRefresh);
  }
  return flight.followup ?? flight.promise;
}

// Re-export types from shared
export type { IssueComment };

// Query key factories for type-safe keys
export const queryKeys = {
  pr: {
    all: ["pr"] as const,
    detail: (url: string) => ["pr", "detail", url] as const,
    core: (url: string) => ["pr", "core", url] as const,
    extras: (url: string) => ["pr", "extras", url] as const,
    diff: (url: string) => ["pr", "diff", url] as const,
    info: (url: string) => ["pr", "info", url] as const,
    commits: (url: string) => ["pr", "commits", url] as const,
    commitDiff: (url: string, sha: string) => ["pr", "commitDiff", url, sha] as const,
    readingDiff: (url: string, sha?: string) => ["pr", "readingDiff", url, sha ?? "full"] as const,
    commitDiffsBatch: (url: string) => ["pr", "commitDiffsBatch", url] as const,
    comments: (url: string) => ["pr", "comments", url] as const,
    issueComments: (url: string) => ["pr", "issueComments", url] as const,
    status: (url: string) => ["pr", "status", url] as const,
    ciStatus: (url: string) => ["pr", "ci-status", url] as const,
    ciStatusBatch: (urls: string[]) =>
      ["pr", "ci-status-batch", urls.toSorted().join(",")] as const,
    fileContent: (url: string, path: string) => ["pr", "fileContent", url, path] as const,
  },
  prs: {
    list: ["prs", "list"] as const,
  },
  session: {
    fileContent: (sessionId: string, path: string, variantId?: string | null) =>
      ["session", "fileContent", sessionId, path, variantId ?? "default"] as const,
  },
  projects: {
    list: (owner: string) => ["projects", "list", owner] as const,
    board: (owner: string, number: number, itemQuery?: string) =>
      ["projects", "board", owner, number, itemQuery ?? ""] as const,
    rateLimit: ["projects", "rateLimit"] as const,
  },
  user: {
    current: ["user", "current"] as const,
  },
  // Local client-only state (persisted via IndexedDB with rest of query cache)
  local: {
    reviewedFiles: (scope: string) => ["local", "reviewedFiles", scope] as const,
    reviewOrder: (prUrl: string) => ["local", "reviewOrder", prUrl] as const,
    annotations: (prUrl: string) => ["local", "annotations", prUrl] as const,
    annotationDismissals: (prUrl: string) => ["local", "annotationDismissals", prUrl] as const,
  },
};

// API fetch functions using tRPC
export const api = {
  async fetchDiff(url: string, _signal?: AbortSignal): Promise<string> {
    const result = await trpc.pr.diff.query({ url });
    return result.diff;
  },

  async fetchInfo(
    url: string,
    _signal?: AbortSignal,
  ): Promise<{ owner: string; repo: string; number: string } | null> {
    const result = await trpc.pr.info.query({ url });
    if (result.owner && result.repo && result.number) {
      return { owner: result.owner, repo: result.repo, number: result.number };
    }
    return null;
  },

  async fetchCommits(url: string, _signal?: AbortSignal): Promise<PrCommit[]> {
    const result = await trpc.pr.commits.query({ url });
    return [...(result.commits ?? [])];
  },

  async fetchCommitDiff(url: string, sha: string, _signal?: AbortSignal): Promise<string> {
    const result = await trpc.pr.commitDiff.query({ url, sha });
    return result.diff;
  },

  async generateReadingDiff(url: string, sha?: string, force = false) {
    return await trpc.pr.readingDiff.mutate({ url, sha, force });
  },

  async fetchComments(url: string, _signal?: AbortSignal): Promise<PRComment[]> {
    const result = await trpc.pr.comments.query({ url });
    return [...(result.comments ?? [])].map(cleanComment);
  },

  async fetchIssueComments(url: string, _signal?: AbortSignal): Promise<IssueComment[]> {
    const result = await trpc.pr.issueComments.query({ url });
    return ([...(result.comments ?? [])] as IssueComment[]).map(cleanComment);
  },

  async addIssueComment(prUrl: string, body: string) {
    return await queueGithubWrite(prUrl, { kind: "issue-comment", body });
  },

  async fetchStatus(url: string, _signal?: AbortSignal): Promise<PrStatus> {
    const result = await trpc.pr.status.query({ url });
    return result;
  },

  async fetchPrList(
    _signal?: AbortSignal,
  ): Promise<{ prs: SearchedPr[]; fetchedAt: number | null }> {
    const result = await trpc.prs.list.query();
    return {
      prs: [...(result.prs ?? [])],
      fetchedAt: (result as { fetchedAt?: number }).fetchedAt ?? null,
    };
  },

  /** Hard refresh — bypasses backend cache, waits for fresh GitHub data */
  async refreshPrList(): Promise<{ prs: SearchedPr[]; fetchedAt: number | null }> {
    const result = await trpc.prs.refresh.mutate();
    return {
      prs: [...(result.prs ?? [])],
      fetchedAt: (result as { fetchedAt?: number }).fetchedAt ?? null,
    };
  },

  async fetchProjects(owner: string, _signal?: AbortSignal): Promise<ProjectSummary[]> {
    const result = await trpc.projects.list.query({ owner });
    return [...(result.projects ?? [])];
  },

  async fetchProjectBoard(
    owner: string,
    number: number,
    _signal?: AbortSignal,
    itemQuery?: string,
  ): Promise<ProjectBoard> {
    return await trpc.projects.board.query({ owner, number, itemQuery });
  },

  async moveProjectItem(
    owner: string,
    number: number,
    itemId: string,
    statusOptionId: string | null,
    projectId?: string,
    statusFieldId?: string,
  ): Promise<void> {
    await trpc.projects.moveItem.mutate({
      owner,
      number,
      itemId,
      statusOptionId,
      projectId,
      statusFieldId,
    });
  },

  async fetchProjectsGraphqlRateLimit(_signal?: AbortSignal): Promise<ProjectGraphqlRateLimit> {
    const result = await trpc.projects.rateLimit.query();
    return result.graphql;
  },

  async fetchPrCiStatus(prUrl: string, _signal?: AbortSignal): Promise<CiStatus | null> {
    const result = await trpc.prs.ciStatus.query({ url: prUrl });
    return result.ciStatus ?? null;
  },

  async fetchCiStatusBatch(
    urls: string[],
    _signal?: AbortSignal,
  ): Promise<Record<string, CiStatus | null>> {
    const result = await trpc.prs.ciStatusBatch.query({ urls });
    return result.statuses ?? {};
  },

  async fetchCommitDiffsBatch(
    url: string,
    _signal?: AbortSignal,
  ): Promise<Record<string, string | null>> {
    const result = await trpc.pr.commitDiffsBatch.query({ url });
    return result.diffs ?? {};
  },

  async fetchFileContent(
    url: string,
    path: string,
    prevPath?: string,
  ): Promise<{
    oldContent: string | null;
    newContent: string | null;
    baseSha?: string;
    headSha?: string;
  }> {
    return await trpc.pr.fileContent.query({ url, path, prevPath });
  },

  async fetchSessionFileContent(
    sessionId: string,
    path: string,
    prevPath?: string,
    variantId?: string | null,
  ): Promise<{ oldContent: string | null; newContent: string | null }> {
    const url = new URL(
      `/api/sessions/${encodeURIComponent(sessionId)}/file-content`,
      window.location.origin,
    );
    url.searchParams.set("path", path);
    if (prevPath) {
      url.searchParams.set("prevPath", prevPath);
    }
    if (variantId) {
      url.searchParams.set("variantId", variantId);
    }

    const response = await fetchWithApiAuth(url.toString());
    if (!response.ok) {
      throw new Error(await response.text());
    }

    return (await response.json()) as { oldContent: string | null; newContent: string | null };
  },

  async fetchCurrentUser(_signal?: AbortSignal): Promise<string | null> {
    const result = await trpc.user.current.query();
    return result.login ?? null;
  },

  async fetchPrCore(url: string, signal?: AbortSignal): Promise<PrCoreData> {
    const result = await trpc.pr.core.query({ url }, { signal });
    return {
      diff: result.diff,
      info: result.info,
      commits: [...result.commits],
      headSha: result.headSha,
      comparisonBaseSha: result.comparisonBaseSha,
    };
  },

  async fetchPrExtras(url: string, _signal?: AbortSignal): Promise<PrExtrasData> {
    const token = beginGithubCommentRead(url);
    const result = await trpc.pr.extras.query({ url });
    const data = {
      comments: result.comments ? [...result.comments].map(cleanComment) : null,
      issueComments: result.issueComments
        ? ([...result.issueComments] as IssueComment[]).map(cleanComment)
        : null,
      status: result.status,
      reviewThreads: result.reviewThreads,
    };
    acceptGithubCommentRead(token, data);
    return data;
  },
};

export type ReadingDiffResult = Awaited<ReturnType<typeof api.generateReadingDiff>>;

export interface PrCoreData {
  headSha?: string | null;
  comparisonBaseSha?: string | null;
  diff: string;
  info: { owner: string; repo: string; number: string };
  commits: PrCommit[];
}

/** Parts that fail on their own are null, so callers keep whatever they already show. */
export interface PrExtrasData {
  comments: PRComment[] | null;
  issueComments: IssueComment[] | null;
  status: PrStatus | null;
  reviewThreads?: Awaited<ReturnType<typeof trpc.pr.extras.query>>["reviewThreads"];
}

const PR_LOAD_STALE_TIME = 5 * 60 * 1000;

// Populate the per-resource caches that components read.
function cachePrCore(url: string, data: PrCoreData): void {
  queryClient.setQueryData(queryKeys.pr.diff(url), data.diff);
  queryClient.setQueryData(queryKeys.pr.info(url), data.info);
  queryClient.setQueryData(queryKeys.pr.commits(url), data.commits);
}

function cachePrExtras(url: string, data: PrExtrasData): void {
  if (data.comments) queryClient.setQueryData(queryKeys.pr.comments(url), data.comments);
  if (data.issueComments) {
    queryClient.setQueryData(queryKeys.pr.issueComments(url), data.issueComments);
  }
  if (data.status) queryClient.setQueryData(queryKeys.pr.status(url), data.status);
}

// fetchQuery joins an in-flight request for the same PR, such as a prefetch.
export async function fetchPrCore(
  url: string,
  options: { refresh?: boolean } = {},
): Promise<PrCoreData> {
  const queryKey = queryKeys.pr.core(url);
  if (options.refresh) await queryClient.cancelQueries({ queryKey, exact: true });
  const data = await queryClient.fetchQuery({
    queryKey,
    queryFn: ({ signal }) => api.fetchPrCore(url, signal),
    staleTime: options.refresh ? 0 : PR_LOAD_STALE_TIME,
  });
  cachePrCore(url, data);
  return data;
}

export async function fetchPrExtras(url: string): Promise<PrExtrasData> {
  const data = await queryClient.fetchQuery({
    queryKey: queryKeys.pr.extras(url),
    queryFn: () => api.fetchPrExtras(url),
    staleTime: PR_LOAD_STALE_TIME,
  });
  const shared = queryClient.getQueryData<PrExtrasData>(queryKeys.pr.extras(url)) ?? data;
  cachePrExtras(url, shared);
  seedGithubCommentRead(url, shared);
  return shared;
}

export function getCachedPrExtras(url: string): PrExtrasData | undefined {
  const data = queryClient.getQueryData<PrExtrasData>(queryKeys.pr.extras(url));
  if (data) seedGithubCommentRead(url, data);
  return data;
}

/** A confirmed write supersedes any pre-write read, including its resource caches. */
export async function refreshPrExtras(url: string): Promise<PrExtrasData> {
  await Promise.all([
    queryClient.cancelQueries({ queryKey: queryKeys.pr.extras(url), exact: true }),
    queryClient.cancelQueries({ queryKey: queryKeys.pr.status(url), exact: true }),
  ]);
  const data = await queryClient.fetchQuery({
    queryKey: queryKeys.pr.extras(url),
    queryFn: () => api.fetchPrExtras(url),
    staleTime: 0,
  });
  const shared = queryClient.getQueryData<PrExtrasData>(queryKeys.pr.extras(url)) ?? data;
  cachePrExtras(url, shared);
  return shared;
}

export async function fetchPrDetail(url: string) {
  const data = await queryClient.fetchQuery({
    queryKey: queryKeys.pr.detail(url),
    queryFn: async ({ signal }) => {
      const token = beginGithubCommentRead(url);
      const data = await trpc.prDetail.get.query({ url }, { signal });
      if (!signal.aborted) acceptGithubDetailRead(token, data);
      return data;
    },
    staleTime: PR_LOAD_STALE_TIME,
  });
  return queryClient.getQueryData<PrDetail>(queryKeys.pr.detail(url)) ?? data;
}

const detailRefreshGenerations = new Map<string, number>();
type PrDetailData = Awaited<ReturnType<typeof trpc.prDetail.refresh.mutate>>;
interface DetailRefreshFlight {
  promise: Promise<PrDetailData>;
  followup?: Promise<PrDetailData>;
}
const detailRefreshFlights = new Map<string, DetailRefreshFlight>();

function startDetailRefresh(url: string): Promise<PrDetailData> {
  const generation = (detailRefreshGenerations.get(url) ?? 0) + 1;
  detailRefreshGenerations.set(url, generation);
  const promise = (async () => {
    await queryClient.cancelQueries({ queryKey: queryKeys.pr.detail(url), exact: true });
    const token = beginGithubCommentRead(url);
    const data = await trpc.prDetail.refresh.mutate({ url });
    if (detailRefreshGenerations.get(url) === generation) {
      acceptGithubDetailRead(token, data);
      return queryClient.setQueryData<PrDetailData>(queryKeys.pr.detail(url), data) ?? data;
    }
    return data;
  })();
  const flight: DetailRefreshFlight = { promise };
  detailRefreshFlights.set(url, flight);
  const settled = () => {
    if (detailRefreshFlights.get(url) === flight && !flight.followup)
      detailRefreshFlights.delete(url);
  };
  void promise.then(settled, settled);
  return promise;
}

/** Share ordinary reads. A confirmed write fences an older read and queues one fresh successor. */
export function refreshPrDetail(
  url: string,
  options: { afterWrite?: boolean } = {},
): Promise<PrDetailData> {
  const flight = detailRefreshFlights.get(url);
  if (!flight) return startDetailRefresh(url);
  if (options.afterWrite && !flight.followup) {
    detailRefreshGenerations.set(url, (detailRefreshGenerations.get(url) ?? 0) + 1);
    const next = () => startDetailRefresh(url);
    flight.followup = flight.promise.then(next, next);
  }
  return flight.followup ?? flight.promise;
}

/** Concrete selected-PR read adapter. Keys, fencing, and shared flights stay here. */
export const prReadQueryAdapter = {
  cachedDetail: (url: string) => queryClient.getQueryData<PrDetail>(queryKeys.pr.detail(url)),
  cachedExtras: getCachedPrExtras,
  fetchDetail: fetchPrDetail,
  fetchExtras: fetchPrExtras,
  refreshDetail: refreshPrDetail,
  refreshExtras: refreshPrExtras,
  refreshList: refreshPrListAfterReview,
  cancelOtherPrQueries: (url: string) =>
    queryClient.cancelQueries({
      predicate: (query) => query.queryKey[0] === "pr" && !query.queryKey.includes(url),
    }),
  cancelPrQueries: (url: string) =>
    queryClient.cancelQueries({
      predicate: (query) => query.queryKey[0] === "pr" && query.queryKey.includes(url),
    }),
  invalidatePrQueries: (url: string) =>
    queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] === "pr" && query.queryKey.includes(url),
      refetchType: "none",
    }),
  subscribe: (listener: (event: { url: string; resource: "detail" | "extras" }) => void) =>
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const key = event.query.queryKey;
      if (
        key[0] === "pr" &&
        typeof key[2] === "string" &&
        (key[1] === "detail" || key[1] === "extras")
      )
        listener({ url: key[2], resource: key[1] });
    }),
};

// Prefetch a full PR (user intent to open it)
export async function prefetchPr(url: string): Promise<void> {
  const results = await Promise.allSettled([fetchPrDetail(url), fetchPrExtras(url)]);
  for (const result of results) {
    if (result.status === "rejected") console.error("Failed to prefetch PR:", result.reason);
  }
}

// Prefetch CI statuses for multiple PRs using batch endpoint
export async function prefetchCiStatuses(urls: string[]): Promise<void> {
  if (urls.length === 0) return;

  // Filter out already cached URLs
  const uncachedUrls = urls.filter(
    (url) => queryClient.getQueryData(queryKeys.pr.ciStatus(url)) === undefined,
  );

  if (uncachedUrls.length === 0) return;

  try {
    const statuses = await api.fetchCiStatusBatch(uncachedUrls);

    // Populate individual query caches
    for (const [url, status] of Object.entries(statuses)) {
      queryClient.setQueryData(queryKeys.pr.ciStatus(url), status);
    }
  } catch (e) {
    console.error("Failed to prefetch CI statuses:", e);
  }
}

/**
 * Fetch file content with caching via queryClient.
 * Returns cached content if available, otherwise fetches from the server.
 * Used by FileDiffView to lazily load full file contents for expanding unchanged lines.
 */
export async function fetchFileContentCached(
  source: { sessionId?: string | null; prUrl?: string | null; variantId?: string | null },
  path: string,
  prevPath?: string,
): Promise<{
  oldContent: string | null;
  newContent: string | null;
  baseSha?: string;
  headSha?: string;
}> {
  const sessionId = source.sessionId ?? null;
  const prUrl = source.prUrl ?? null;
  const variantId = source.variantId ?? null;

  const key = sessionId
    ? queryKeys.session.fileContent(sessionId, path, variantId)
    : queryKeys.pr.fileContent(prUrl ?? "", path);

  // Check if already cached
  const existing = queryClient.getQueryData<{
    oldContent: string | null;
    newContent: string | null;
    baseSha?: string;
    headSha?: string;
  }>(key);
  if (existing) return existing;

  if (!sessionId && !prUrl) {
    throw new Error("Missing sessionId or prUrl for file content fetch");
  }

  // Fetch and cache
  const result = await queryClient.fetchQuery({
    queryKey: key,
    queryFn: () =>
      sessionId
        ? api.fetchSessionFileContent(sessionId, path, prevPath, variantId)
        : api.fetchFileContent(prUrl!, path, prevPath),
    staleTime: Infinity, // File content at a specific SHA never changes
  });

  return result;
}

// Re-export shared types for convenience
export type { CiStatus, SearchedPr, PrStatus, PrCommit, PRComment, ProjectSummary, ProjectBoard };

// ============================================================================
// Local State Helpers (persisted via IndexedDB with query cache)
// ============================================================================

type ReviewedFiles = Record<string, string>;

/** Return only files whose currently displayed patch was previously reviewed. */
export function getReviewedFiles(scope: string, files: FileDiffMetadata[]): Set<string> {
  const reviewed =
    queryClient.getQueryData<ReviewedFiles>(queryKeys.local.reviewedFiles(scope)) ?? {};
  return new Set(
    files.filter((file) => reviewed[file.name] === getFileRevision(file)).map((file) => file.name),
  );
}

export function toggleReviewedFile(scope: string, file: FileDiffMetadata): void {
  const reviewed = {
    ...queryClient.getQueryData<ReviewedFiles>(queryKeys.local.reviewedFiles(scope)),
  };
  const revision = getFileRevision(file);
  if (reviewed[file.name] === revision) {
    delete reviewed[file.name];
  } else {
    reviewed[file.name] = revision;
  }
  queryClient.setQueryData(queryKeys.local.reviewedFiles(scope), reviewed);
}

/**
 * Get the review order for a PR
 */
export function getReviewOrder(prUrl: string): string[] | null {
  return (
    loadStoredReviewOrder(prUrl) ??
    queryClient.getQueryData<string[]>(queryKeys.local.reviewOrder(prUrl)) ??
    null
  );
}

/**
 * Set the review order for a PR
 */
export function setReviewOrder(prUrl: string, order: string[]): void {
  saveStoredReviewOrder(prUrl, order);
  queryClient.setQueryData(queryKeys.local.reviewOrder(prUrl), order);
}

/**
 * Get the annotations for a PR
 */
export function getAnnotations(prUrl: string): Annotation[] {
  return queryClient.getQueryData<Annotation[]>(queryKeys.local.annotations(prUrl)) ?? [];
}

/**
 * Set the annotations for a PR
 */
export function setAnnotations(prUrl: string, annotations: Annotation[]): void {
  queryClient.setQueryData(queryKeys.local.annotations(prUrl), annotations);
}

/** Persist tombstones separately: an empty transcript must clear the list, not dismissals. */
export function dismissTranscriptAnnotation(prUrl: string, annotation: Annotation): void {
  const queryKey = queryKeys.local.annotationDismissals(prUrl);
  const key = annotationDismissalKey(annotation);
  queryClient.setQueryData<string[]>(queryKey, (previous = []) =>
    previous.includes(key) ? previous : [...previous, key],
  );
}

export function reconcileTranscriptAnnotations(
  prUrl: string,
  annotations: Annotation[],
): Annotation[] {
  const dismissed =
    queryClient.getQueryData<string[]>(queryKeys.local.annotationDismissals(prUrl)) ?? [];
  const visible = reconcileAnnotationDismissals(annotations, dismissed);
  setAnnotations(prUrl, visible);
  return visible;
}

/**
 * Add annotations to a PR (merges with existing, avoiding duplicates by id)
 */
export function addAnnotations(prUrl: string, newAnnotations: Annotation[]): Annotation[] {
  const current = getAnnotations(prUrl);
  const existingIds = new Set(current.map((a) => a.id));
  const toAdd = newAnnotations.filter((a) => !existingIds.has(a.id));
  const merged = [...current, ...toAdd];
  setAnnotations(prUrl, merged);
  return merged;
}

/**
 * Remove an annotation from a PR by id
 */
export function removeAnnotation(prUrl: string, annotationId: string): Annotation[] {
  const current = getAnnotations(prUrl);
  const filtered = current.filter((a) => a.id !== annotationId);
  setAnnotations(prUrl, filtered);
  return filtered;
}

/**
 * Get annotations for a specific file
 */
export function getAnnotationsForFile(prUrl: string, fileName: string): Annotation[] {
  return getAnnotations(prUrl).filter((a) => a.file === fileName);
}
