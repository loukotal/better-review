import { batch, createMemo, createSignal, type Accessor } from "solid-js";

import type { ReviewMode } from "../diff/types";
import { api, type ReadingDiffResult } from "../lib/query";

/**
 * Reading-view ("reading diff") results, loading and errors, keyed by the displayed scope
 * (full PR at a revision, or a single commit).
 */
export function useReadingDiff(options: {
  loadedPrUrl: Accessor<string | null>;
  currentCommitSha: Accessor<string | null>;
  diffRevision: Accessor<{ headSha?: string | null; comparisonBaseSha?: string | null }>;
  reviewMode: Accessor<ReviewMode>;
  activeDiff: Accessor<string | null>;
}) {
  const { loadedPrUrl, currentCommitSha, diffRevision, reviewMode, activeDiff } = options;

  const [readingDiffs, setReadingDiffs] = createSignal(new Map<string, ReadingDiffResult>());
  const [readingDiffLoadingKeys, setReadingDiffLoadingKeys] = createSignal(new Set<string>());
  const [readingDiffErrors, setReadingDiffErrors] = createSignal(new Map<string, string>());

  /** Forget every reading diff, e.g. when switching PRs. */
  const resetReadingDiffs = () =>
    batch(() => {
      setReadingDiffs(new Map());
      setReadingDiffLoadingKeys(new Set<string>());
      setReadingDiffErrors(new Map());
    });

  const readingDiffScopeKey = createMemo(() => {
    const url = loadedPrUrl();
    if (!url) return null;
    const sha = currentCommitSha();
    const revision = diffRevision();
    return sha
      ? `${url}#${sha}`
      : `${url}#full:${revision.headSha ?? ""}:${revision.comparisonBaseSha ?? ""}`;
  });

  const currentReadingDiff = createMemo(() => {
    const key = readingDiffScopeKey();
    return key ? (readingDiffs().get(key) ?? null) : null;
  });

  const readingDiffLoading = createMemo(() => {
    const key = readingDiffScopeKey();
    return key ? readingDiffLoadingKeys().has(key) : false;
  });

  const readingDiffError = createMemo(() => {
    const key = readingDiffScopeKey();
    return key ? (readingDiffErrors().get(key) ?? null) : null;
  });

  const readingDiffScopeLabel = createMemo(() =>
    reviewMode() === "commit" ? "selected commit" : "full pull request",
  );

  const generateReadingDiff = async (force = false) => {
    const url = loadedPrUrl();
    const key = readingDiffScopeKey();
    if (!url || !key || !activeDiff() || readingDiffLoadingKeys().has(key)) return;

    setReadingDiffLoadingKeys((current) => new Set(current).add(key));
    setReadingDiffErrors((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });

    try {
      const result = await api.generateReadingDiff(url, currentCommitSha() ?? undefined, force);
      setReadingDiffs((current) => new Map(current).set(key, result));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to generate reading diff";
      setReadingDiffErrors((current) => new Map(current).set(key, message));
    } finally {
      setReadingDiffLoadingKeys((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  return {
    currentReadingDiff,
    readingDiffLoading,
    readingDiffError,
    readingDiffScopeLabel,
    resetReadingDiffs,
    generateReadingDiff,
  };
}
