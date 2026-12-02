import { createMemo, createSignal, type Accessor } from "solid-js";

import { type PrCommit, type ReviewMode } from "../diff/types";
import { api, queryClient, queryKeys } from "../lib/query";

/**
 * Full-PR vs single-commit review: the commit list, the selected commit, its diff loading and
 * commit navigation. Navigation goes through the URL (`updatePrParams`); the URL effect in the
 * owning component applies it back to this state.
 */
export function useCommitMode(options: {
  prUrl: Accessor<string>;
  loadedPrUrl: Accessor<string | null>;
  /** The full PR diff, shown when not in commit mode. */
  diff: Accessor<string | null>;
  updatePrParams: (params: Record<string, string | undefined>, replace?: boolean) => void;
}) {
  const { prUrl, loadedPrUrl, diff, updatePrParams } = options;

  // Commit mode state
  const [reviewMode, setReviewMode] = createSignal<ReviewMode>("full");
  const [commits, setCommits] = createSignal<PrCommit[]>([]);
  const [currentCommitIndex, setCurrentCommitIndex] = createSignal(0);
  const [commitDiff, setCommitDiff] = createSignal<string | null>(null);
  const [loadingCommits, setLoadingCommits] = createSignal(false);

  // Active diff based on review mode
  const activeDiff = createMemo(() => {
    return reviewMode() === "full" ? diff() : commitDiff();
  });

  const currentCommitSha = createMemo(() =>
    reviewMode() === "commit" ? (commits()[currentCommitIndex()]?.sha ?? null) : null,
  );

  // Load commit diff using TanStack Query (auto-cached)
  let commitDiffRequest = 0;
  /** Supersede any in-flight commit diff load so its result is ignored. */
  const invalidateCommitDiffRequest = () => {
    ++commitDiffRequest;
  };
  const loadCommitDiff = async (sha: string) => {
    const url = loadedPrUrl();
    if (!url) return;
    const request = ++commitDiffRequest;

    setLoadingCommits(true);
    setCommitDiff(null);
    try {
      const diff = await queryClient.fetchQuery({
        queryKey: queryKeys.pr.commitDiff(url, sha),
        queryFn: () => api.fetchCommitDiff(url, sha),
      });
      if (
        request === commitDiffRequest &&
        prUrl() === url &&
        loadedPrUrl() === url &&
        currentCommitSha() === sha
      )
        setCommitDiff(diff);
    } catch (err) {
      console.error("Failed to load commit diff:", err);
    } finally {
      if (request === commitDiffRequest) setLoadingCommits(false);
    }
  };

  // Navigate to next commit
  const goToNextCommit = () => {
    const idx = currentCommitIndex();
    const c = commits();
    if (idx < c.length - 1) {
      selectCommit(idx + 1);
    }
  };

  // Navigate to previous commit
  const goToPrevCommit = () => {
    const idx = currentCommitIndex();
    if (idx > 0) {
      selectCommit(idx - 1);
    }
  };

  // Select specific commit
  const selectCommit = (index: number) => {
    const c = commits();
    if (index >= 0 && index < c.length) {
      updatePrParams({ mode: "commit", commit: c[index].sha.slice(0, 7) });
    }
  };

  // Handle mode change
  const handleModeChange = (mode: ReviewMode) => {
    if (mode === "commit") {
      selectCommit(Math.min(currentCommitIndex(), commits().length - 1));
    } else {
      updatePrParams({ mode: undefined, commit: undefined });
    }
  };

  return {
    reviewMode,
    setReviewMode,
    commits,
    setCommits,
    currentCommitIndex,
    setCurrentCommitIndex,
    commitDiff,
    setCommitDiff,
    loadingCommits,
    setLoadingCommits,
    activeDiff,
    currentCommitSha,
    invalidateCommitDiffRequest,
    loadCommitDiff,
    goToNextCommit,
    goToPrevCommit,
    selectCommit,
    handleModeChange,
  };
}
