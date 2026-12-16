import { type FileDiffMetadata } from "@pierre/diffs";
import { useSearchParams, useLocation } from "@solidjs/router";
import {
  type Component,
  createSignal,
  createEffect,
  createMemo,
  Show,
  onCleanup,
  on,
  batch,
  untrack,
} from "solid-js";

import { type GithubWriteAction, type PrInfo, type ResolvedSource } from "@better-review/shared";

import { ChatPanel } from "./ChatPanel";
import { AnchoredSelectionEditor } from "./components/AnchoredSelectionEditor";
import { AppHeader } from "./components/AppHeader";
import { ChangesPlaceholder } from "./components/ChangesPlaceholder";
import { ChangesStatusBar } from "./components/ChangesStatusBar";
import { CommitNavigator } from "./components/CommitNavigator";
import { type DiffViewMode } from "./components/DiffViewToggle";
import { FocusModeBar } from "./components/FocusModeBar";
import { GithubOutsideThreads } from "./components/GithubOutsideThreads";
import { InlineFindingComment } from "./components/InlineFindingComment";
import { InlineSourceView } from "./components/InlineSourceView";
import { MoveSavedComments } from "./components/MoveSavedComments";
import { PanelToggles } from "./components/PanelToggles";
import { PrDetailsTab } from "./components/PrDetailsTab";
import { type PrDiscussionLocation } from "./components/PrOverview";
import { PrSwitcher } from "./components/PrSwitcher";
import { PrTabsNav } from "./components/PrTabsNav";
import { ReadingDiffEmpty, ReadingDiffSummary } from "./components/ReadingDiffState";
import { ReviewSettings } from "./components/ReviewSettings";
import { StaleDiffDialog } from "./components/StaleDiffDialog";
import { PrProvider, usePrContext } from "./context/PrContext";
import { Button } from "./design-system";
import { type PrCommit } from "./diff/types";
import {
  DiffViewer,
  getFileElementId,
  type DiffCommentDraft,
  type DiffSettings,
} from "./DiffViewer";
import { FileTreePanel } from "./FileTreePanel";
import { useCommitMode } from "./hooks/useCommitMode";
import { useGithubCommentActions } from "./hooks/useGithubCommentActions";
import { usePanelLayout } from "./hooks/usePanelLayout";
import { usePrApproval } from "./hooks/usePrApproval";
import { usePrQueue } from "./hooks/usePrQueue";
import { useReadingDiff } from "./hooks/useReadingDiff";
import { useReviewFocusRestore } from "./hooks/useReviewFocusRestore";
import { useStaleDiff } from "./hooks/useStaleDiff";
import { type SelectedSource, type SelectionChatController } from "./lib/ask-ai-selection";
import { createAutomaticReviewOrder } from "./lib/automatic-review-order";
import { applyDiffAccent, loadDiffSettings, saveDiffSettings } from "./lib/diff-settings";
import { describePrLoadError, type PrLoadError } from "./lib/errors";
import {
  projectGithubComments,
  subscribeGithubComments,
  githubCommentOnHead,
  githubCommentLocation,
  githubLocationInPatch,
} from "./lib/github-comment-views";
import type { GithubCommentView } from "./lib/github-outbox-projection";
import { githubPrScope, githubWrites, queueGithubWrite } from "./lib/github-writes";
import { parsePatchFilesCached } from "./lib/parse-patch-cache";
import {
  resolvePrTab,
  prListReturnPath,
  prListBackSteps,
  advancePrLinkState,
  prQueryChanges,
  type PrTab,
} from "./lib/pr-navigation";
import { createPrReadState } from "./lib/pr-read-state";
import { preserveReviewPosition } from "./lib/preserve-review-position";
import {
  queryClient,
  fetchPrCore,
  prReadQueryAdapter,
  getReviewedFiles,
  toggleReviewedFile,
  getReviewOrder,
  setReviewOrder as querySetReviewOrder,
  dismissTranscriptAnnotation,
  reconcileTranscriptAnnotations,
} from "./lib/query";
import { createReviewInteractions } from "./lib/review-interactions";
import type { SelectionBubbleAnchor } from "./lib/selection-bubble";
import { uiTheme } from "./lib/theme";
import { trpc } from "./lib/trpc";
import type { Annotation } from "./utils/parseReviewTokens";

const AppContent: Component = () => {
  const { setPrUrl: setContextPrUrl } = usePrContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const updatePrParams = (params: Record<string, string | undefined>, replace = false) => {
    if (!prQueryChanges(location.search, params)) return;
    setSearchParams(params, {
      replace,
      state: replace ? location.state : advancePrLinkState(location.state),
    });
  };
  const activeTab = createMemo(() => resolvePrTab(searchParams));
  const changesActive = () => activeTab() === "changes";
  const {
    compactLayout,
    panelVisibility,
    setPanelVisibility,
    togglePanel,
    focusMode,
    toggleFocusMode,
  } = usePanelLayout({ changesActive, showChatRequested: () => searchParams.showChat === "1" });
  const [changesVisited, setChangesVisited] = createSignal(false);
  const [prUrl, setPrUrl] = createSignal("");
  const prReads = createPrReadState({ query: prReadQueryAdapter, requestedUrl: prUrl });
  const [prRead, setPrRead] = createSignal(prReads.getState());
  onCleanup(prReads.subscribe(() => setPrRead(prReads.getState())));
  onCleanup(() => prReads.dispose());
  const detail = createMemo(() => prRead().detail);
  const detailView = createMemo(() => prRead().displayDetail);
  const detailStaleNotice = createMemo(() => prRead().staleNotice);
  const displayMetadata = () => {
    const section = detailView()?.metadata;
    return section?.status === "available" ? section.data : undefined;
  };
  const detailError = createMemo(() => prRead().detailError);
  const mergeDetail = createMemo(() => prRead().mergeDetail);
  const refreshingDetail = createMemo(() => prRead().refreshingDetail);
  const [discussionSourceNotice, setDiscussionSourceNotice] = createSignal<string>();
  const commentsUnavailable = createMemo(() => prRead().commentsUnavailable);
  const issueCommentsUnavailable = createMemo(() => prRead().issueCommentsUnavailable);
  const reviewThreads = createMemo(() => prRead().reviewThreads);
  const detailMetadata = () => {
    const section = detail()?.metadata;
    return section?.status === "available" ? section.data : undefined;
  };
  const detailHead = () => detailMetadata()?.head.sha;
  const selectTab = (tab: PrTab) => {
    updatePrParams({ tab });
  };
  const { rememberReviewFocus, forgetReviewFocus, setChangesRoot } =
    useReviewFocusRestore(changesActive);
  const [switchingPr, setSwitchingPr] = createSignal(false);
  const [conversationOpen, setConversationOpen] = createSignal(false);
  const [loadedPrUrl, setLoadedPrUrl] = createSignal<string | null>(null);
  const [initialLoadTriggered, setInitialLoadTriggered] = createSignal(false);
  const [prInfo, setPrInfo] = createSignal<PrInfo | null>(null);
  const prStatus = createMemo(() => prRead().status);
  const loadingStatus = createMemo(() => prRead().loadingStatus);
  const [loading, setLoading] = createSignal(false);
  const loadingComments = createMemo(() => prRead().loadingComments);
  const [diff, setDiff] = createSignal<string | null>(null);
  const [diffViewMode, setDiffViewMode] = createSignal<DiffViewMode>("original");
  const [files, setFiles] = createSignal<FileDiffMetadata[]>([]);
  const comments = createMemo(() => prRead().comments);
  const [outboxVersion, setOutboxVersion] = createSignal(0);
  const unsubscribeOutbox = githubWrites.subscribe(() => setOutboxVersion((value) => value + 1));
  onCleanup(unsubscribeOutbox);
  onCleanup(subscribeGithubComments(() => setOutboxVersion((value) => value + 1)));
  const outboxOperations = createMemo(() => {
    outboxVersion();
    const url = loadedPrUrl();
    return url ? githubWrites.getState(githubPrScope(url)).operations : [];
  });
  const { canOfferApprove, draftInStatusSlot, approval } = usePrApproval({
    prUrl,
    loadedPrUrl,
    detailMetadata,
    displayMetadata,
    detailError,
    detailHead,
    changesActive,
    focusMode,
    outboxVersion,
    outboxOperations,
    prStatus,
  });
  const overviewApproval = createMemo(() => approval(detailHead()));
  const issueComments = createMemo(() => prRead().issueComments);
  const githubView = createMemo(() => {
    outboxVersion();
    const url = loadedPrUrl();
    return url ? projectGithubComments(url) : undefined;
  });
  const [error, setError] = createSignal<PrLoadError | null>(null);
  const [settings, setSettings] = createSignal<DiffSettings>(loadDiffSettings());

  // Review state
  const [reviewOrder, setReviewOrder] = createSignal<string[] | null>(null);
  const automaticOrderController = createAutomaticReviewOrder({
    apply: (order) => applyReviewOrder(order),
    context: () => automaticOrderContext(),
  });
  const [automaticOrderState, setAutomaticOrderState] = createSignal(
    automaticOrderController.getState(),
  );
  onCleanup(
    automaticOrderController.subscribe(() =>
      setAutomaticOrderState(automaticOrderController.getState()),
    ),
  );
  onCleanup(() => automaticOrderController.dispose());
  const automaticOrder = createMemo(() => automaticOrderState().enabled);
  const initialOrderPending = createMemo(() => automaticOrderState().initialPending);
  const [aiAnnotations, setAiAnnotations] = createSignal<Annotation[]>([]);
  const [reviewCommentsHidden, setReviewCommentsHidden] = createSignal(false);
  const [highlightedLine, setHighlightedLine] = createSignal<{
    file: string;
    line: number;
    side?: "LEFT" | "RIGHT";
  } | null>(null);
  const [readFiles, setReadFiles] = createSignal<Set<string>>(new Set());
  const [selectionController, setSelectionController] =
    createSignal<SelectionChatController | null>(null);
  const [diffRevision, setDiffRevision] = createSignal<{
    headSha?: string | null;
    comparisonBaseSha?: string | null;
  }>({});
  const {
    verifiedRejections,
    rejectedInlineComments,
    setRejectedDiff,
    staleDiff,
    canStartInlineComment,
    dismissedStaleDialog,
    setDismissedStaleDialog,
    refreshingDiff,
    setRefreshingDiff,
    diffRefreshError,
    setDiffRefreshError,
    movingSubmissions,
    movableComments,
    movingComment,
    movingCommentId,
    setMovingCommentId,
    setMovedCommentIds,
    moveCommentNotice,
    setMoveCommentNotice,
  } = useStaleDiff({ prUrl, loadedPrUrl, diffRevision, detailHead, outboxOperations });
  const reviewApproval = createMemo(() => approval(diffRevision().headSha));
  let diffScrollRef: HTMLDivElement | undefined;

  const [askAboutAnnotation, setAskAboutAnnotation] = createSignal<{ annotation: Annotation }>();
  const askAbout = (annotation: Annotation) => {
    if (focusMode()) toggleFocusMode();
    if (!panelVisibility().chat) togglePanel("chat");
    setAskAboutAnnotation({ annotation });
  };

  const {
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
  } = useCommitMode({ prUrl, loadedPrUrl, diff, updatePrParams });
  const outsideGithubComments = createMemo(() => {
    const fileOutside = new Map<string, GithubCommentView[]>();
    const topOutside: GithubCommentView[] = [];
    const viewComments = githubView()?.comments ?? [];
    const currentFiles = files();
    const filesByName = new Map(currentFiles.map((file) => [file.name, file]));
    const ops = outboxOperations();
    const nonInlineMode = reviewMode() === "commit" || diffViewMode() === "reading";

    for (const comment of viewComments) {
      if (comment.ref.kind !== "review-comment") continue;
      const location = githubCommentLocation(comment, ops, viewComments);
      const file = location ? filesByName.get(location.path) : undefined;
      const isInline =
        !nonInlineMode &&
        !!location &&
        !!file &&
        githubLocationInPatch(location, file) &&
        githubCommentOnHead(comment, location, diffRevision().headSha);
      if (isInline) continue;

      if (location && file) {
        const list = fileOutside.get(file.name);
        if (list) list.push(comment);
        else fileOutside.set(file.name, [comment]);
      } else {
        topOutside.push(comment);
      }
    }
    return { fileOutside, topOutside };
  });
  const unplacedGithubComments = () => outsideGithubComments().topOutside;
  const fileOutsideGithubComments = () =>
    reviewCommentsHidden() ? undefined : outsideGithubComments().fileOutside;

  // Session hydration needs paths before DiffViewer mounts. Reuse the same parsed files there.
  const parsedDiffFiles = createMemo(() => {
    const raw = activeDiff();
    return raw ? parsePatchFilesCached(raw) : [];
  });
  createEffect(() => {
    const parsed = parsedDiffFiles();
    setFiles(parsed);
    const url = loadedPrUrl();
    setReadFiles(url ? getReviewedFiles(url, parsed) : new Set<string>());
  });
  let selectionScopeVersion = 0;
  const selectionScope = createMemo(() => {
    const values = [
      prUrl(),
      loadedPrUrl(),
      reviewMode(),
      currentCommitSha(),
      activeDiff(),
      diffRevision(),
      loadingCommits(),
      switchingPr(),
    ];
    return `${++selectionScopeVersion}:${values[0]}`;
  });
  const interactions = createReviewInteractions(
    () => ({
      prUrl: prUrl(),
      loadedPrUrl: loadedPrUrl(),
      scope: selectionScope(),
      headSha: diffRevision().headSha,
      comparisonBaseSha: diffRevision().comparisonBaseSha,
      commitSha: currentCommitSha(),
      commitScope: reviewMode() === "commit",
      loading: !changesActive() || loading() || loadingCommits() || switchingPr(),
      files: files(),
    }),
    {
      canStartInlineComment,
      resolve: (target, range, signal) =>
        trpc.prReview.navigateSource.query(
          {
            sessionId: target.sessionId,
            path: target.lookup?.path ?? target.path,
            ref: target.lookup?.ref ?? target.ref,
            side: target.lookup?.side ?? target.side,
            line: target.line,
            range,
          },
          { signal },
        ),
      focus: (source) => focusResolvedSource(source),
    },
  );
  const {
    question: askSelection,
    findingComment,
    inlineFinding,
    notice: findingNotice,
    selectionClearToken,
    dismissSelection,
  } = interactions;
  const sourceTarget = interactions.source.target;
  onCleanup(interactions.source.close);
  createEffect(on(selectionScope, interactions.source.close, { defer: true }));
  const askAboutSource = (
    selection: SelectedSource,
    anchor: SelectionBubbleAnchor,
    revision?: string,
  ) => {
    interactions.selectSource(selection, anchor, revision);
  };

  const {
    currentReadingDiff,
    readingDiffLoading,
    readingDiffError,
    readingDiffScopeLabel,
    resetReadingDiffs,
    generateReadingDiff,
  } = useReadingDiff({ loadedPrUrl, currentCommitSha, diffRevision, reviewMode, activeDiff });

  // File names for the chat panel
  const fileNames = createMemo(() => files().map((f) => f.name));

  // Ordered files - respects reviewOrder when set
  const orderedFiles = createMemo(() => {
    const order = reviewOrder();
    const allFiles = files();
    if (!order || order.length === 0) return allFiles;

    const orderIndex = new Map<string, number>();
    for (let i = 0; i < order.length; i += 1) {
      if (!orderIndex.has(order[i])) orderIndex.set(order[i], i);
    }

    // Sort files by review order (files not in order go at the end)
    return [...allFiles].sort((a, b) => {
      const aIdx = orderIndex.get(a.name) ?? -1;
      const bIdx = orderIndex.get(b.name) ?? -1;
      if (aIdx === -1 && bIdx === -1) return 0;
      if (aIdx === -1) return 1;
      if (bIdx === -1) return -1;
      return aIdx - bIdx;
    });
  });

  // Scroll to file (and optionally line)
  const scrollToFile = (fileName: string, line?: number, side?: "LEFT" | "RIGHT") => {
    const elementId = getFileElementId(fileName);
    const element = document.getElementById(elementId);
    if (element) {
      element.scrollIntoView({ behavior: "instant", block: "start" });

      // If line is specified, highlight it
      if (line) {
        setHighlightedLine({ file: fileName, line, side });
        // Clear highlight after 3 seconds
        setTimeout(() => setHighlightedLine(null), 3000);
      }
    }
  };

  const focusResolvedSource = (source: Extract<ResolvedSource, { status: "found" }>) => {
    const container = document
      .getElementById(getFileElementId(source.path))
      ?.querySelector<HTMLElement>("diffs-container");
    const file = files().find((file) => file.name === source.path);
    const visible = file?.hunks.some(
      (hunk) =>
        source.line >= hunk.additionStart && source.line < hunk.additionStart + hunk.additionCount,
    );
    const expanded =
      container?.dataset.expandedHead === source.ref &&
      container.shadowRoot?.querySelector(
        `[data-additions] [data-line="${source.line}"], [data-unified] [data-line="${source.line}"]`,
      );
    // A viewed (collapsed) file has no rendered container; focusing a patch line expands it.
    if (!visible && !expanded) return false;
    scrollToFile(source.path, source.line, "RIGHT");
    return true;
  };
  createEffect(() => {
    const target = sourceTarget();
    if (!target) return;
    const scope = selectionScope();
    requestAnimationFrame(
      () =>
        scope === selectionScope() &&
        sourceTarget() === target &&
        diffScrollRef?.querySelector("[data-inline-source]")?.scrollIntoView({ block: "start" }),
    );
  });

  // Apply review order
  const applyReviewOrder = (order: string[]) => {
    preserveReviewPosition(diffScrollRef, () => setReviewOrder(order));
    const url = loadedPrUrl();
    if (url) {
      querySetReviewOrder(url, order);
    }
  };

  // An explicit apply starts reading from the new first file; automatic orders keep your place.
  const applyChosenReviewOrder = (order: string[]) => {
    setReviewOrder(order);
    const url = loadedPrUrl();
    if (url) querySetReviewOrder(url, order);
    diffScrollRef?.scrollTo({ top: 0 });
  };

  const automaticOrderContext = () => ({
    requestedUrl: prUrl(),
    loadedUrl: loadedPrUrl(),
    mode: reviewMode(),
    revision: reviewMode() === "commit" ? currentCommitSha() : (diffRevision().headSha ?? null),
    paths: fileNames(),
    loading: loading(),
    loadingCommits: loadingCommits(),
    switchingPr: switchingPr(),
  });
  createEffect(() => automaticOrderController.updateContext(automaticOrderContext()));

  // Toggle file read status
  const toggleFileRead = (fileName: string) => {
    const url = loadedPrUrl();
    const file = files().find((entry) => entry.name === fileName);
    if (!url || !file) return;
    toggleReviewedFile(url, file);
    setReadFiles(getReviewedFiles(url, files()));
  };

  // Dismiss an AI annotation
  const dismissAiAnnotation = (annotationId: string) => {
    const url = loadedPrUrl();
    if (url) {
      const annotation = aiAnnotations().find((annotation) => annotation.id === annotationId);
      if (annotation) dismissTranscriptAnnotation(url, annotation);
      setAiAnnotations(reconcileTranscriptAnnotations(url, aiAnnotations()));
    }
  };

  // The active transcript is authoritative, including an empty revision-filtered result.
  const addNewAiAnnotations = (annotations: Annotation[]) => {
    const url = loadedPrUrl();
    if (url) {
      setAiAnnotations(reconcileTranscriptAnnotations(url, annotations));
    }
  };

  const nextPr = usePrQueue(loadedPrUrl);

  // Same-route PR navigation must load the new PR rather than retain its predecessor's status.
  let routeLoadRequest = 0;
  onCleanup(() => routeLoadRequest++);
  createEffect(
    on(
      () => searchParams.prUrl,
      (urlPr) => {
        const request = ++routeLoadRequest;
        const prUrlValue = Array.isArray(urlPr) ? urlPr[0] : urlPr;
        if (prUrlValue && (!initialLoadTriggered() || prUrlValue !== prUrl())) {
          setPrUrl(prUrlValue);
          setInitialLoadTriggered(true);
          // Call loadPr directly instead of relying on form DOM element
          setTimeout(() => {
            if (request === routeLoadRequest && prUrl() === prUrlValue)
              void loadPr(new Event("submit"), true);
          }, 0);
        }
      },
    ),
  );

  // Load saved review state when PR changes
  createEffect(() => {
    const url = loadedPrUrl();
    if (url) {
      const syncSavedOrder = () => {
        const saved = getReviewOrder(url);
        const current = untrack(reviewOrder);
        if (
          saved === current ||
          (saved &&
            current &&
            saved.length === current.length &&
            saved.every((path, index) => path === current[index]))
        )
          return;
        preserveReviewPosition(diffScrollRef, () => setReviewOrder(saved));
      };
      // IndexedDB can hydrate after this PR mounts. Consumption is stored separately,
      // so ignoring that cache publication leaves patch order with no automatic replay.
      onCleanup(
        queryClient.getQueryCache().subscribe((event) => {
          const key = event.query.queryKey;
          if (
            key[0] === "local" &&
            key[1] === "reviewOrder" &&
            key[2] === url &&
            ((event.type === "added" && Array.isArray(event.query.state.data)) ||
              event.type === "removed" ||
              (event.type === "updated" && event.action.type === "success"))
          )
            syncSavedOrder();
        }),
      );
      syncSavedOrder();

      // Legacy PR-wide caches have no trustworthy active-session provenance.
      // ChatPanel republishes the active transcript rather than merging these records.
      setAiAnnotations([]);
    } else {
      setReviewOrder(null);
      setAiAnnotations([]);
    }
  });

  // URL is authoritative on entry and Back/Forward; hydration never writes history.
  createEffect(
    on(
      () =>
        [
          searchParams.mode,
          searchParams.commit,
          commits(),
          loadedPrUrl(),
          loading(),
          changesVisited(),
        ] as const,
      ([mode, commit, available, loaded, pending, visited]) => {
        if (!visited || pending || !loaded || loaded !== prUrl()) return;
        if (mode !== "commit" || !available.length) {
          setReviewMode("full");
          return;
        }
        const prefix = typeof commit === "string" ? commit : undefined;
        let index = prefix ? available.findIndex((entry) => entry.sha.startsWith(prefix)) : 0;
        if (index < 0) index = 0;
        const sha = available[index]!.sha;
        const changed = reviewMode() !== "commit" || currentCommitSha() !== sha;
        setCurrentCommitIndex(index);
        setReviewMode("commit");
        if (changed || (!commitDiff() && !loadingCommits())) void loadCommitDiff(sha);
      },
    ),
  );

  // Persist settings to localStorage when they change
  createEffect(() => {
    saveDiffSettings(settings());
  });

  // Update document title when PR is loaded
  createEffect(() => {
    const title = detailMetadata()?.title ?? prStatus()?.title;
    if (title) {
      document.title = `${title} - better-review`;
    } else {
      document.title = "better-review";
    }
  });

  createEffect(() => {
    applyDiffAccent(settings().accentColor, uiTheme());
  });

  let prLoadGeneration = 0;
  onCleanup(() => prLoadGeneration++);
  const loadPr = async (e: Event, fromRoute = false) => {
    e.preventDefault();
    if (!prUrl()) return;
    let scope: ReturnType<typeof githubPrScope>;
    try {
      const input = prUrl().trim();
      scope = githubPrScope(input.startsWith("github.com/") ? `https://${input}` : input);
    } catch {
      setError({
        title: "Invalid pull request URL",
        message: "Use https://github.com/owner/repo/pull/123.",
      });
      return;
    }
    const currentPrUrl = scope.url;
    setPrUrl(currentPrUrl);
    forgetReviewFocus();
    ++prLoadGeneration;
    batch(() => {
      setChangesVisited(false);
      automaticOrderController.cancelInitialLoad();
      setLoading(false);
      setError(null);
      setDiscussionSourceNotice(undefined);
      prReads.select(currentPrUrl);
      setDiff(null);
      setDiffRevision({});
      verifiedRejections.clear();
      setRejectedDiff(undefined);
      setDismissedStaleDialog(undefined);
      setRefreshingDiff(false);
      setDiffRefreshError(undefined);
      setMovingCommentId(undefined);
      setMoveCommentNotice(undefined);
      setReviewMode("full");
      setDiffViewMode("original");
      resetReadingDiffs();
      setCurrentCommitIndex(0);
      setCommitDiff(null);
      invalidateCommitDiffRequest();
      setLoadingCommits(false);
      setCommits([]);
      setPrInfo({ owner: scope.owner, repo: scope.repo, number: String(scope.number) });
      setLoadedPrUrl(currentPrUrl);
      setContextPrUrl(currentPrUrl);
      setSwitchingPr(false);
    });
    updatePrParams({ prUrl: currentPrUrl }, fromRoute);
  };

  const loadChanges = async () => {
    const currentPrUrl = loadedPrUrl();
    if (!currentPrUrl || changesVisited() || currentPrUrl !== prUrl()) return;
    const generation = prLoadGeneration;
    const isCurrentPr = () => generation === prLoadGeneration && prUrl() === currentPrUrl;
    batch(() => {
      setLoading(true);
      setChangesVisited(true);
      automaticOrderController.beginInitialLoad(currentPrUrl);
    });
    try {
      // Respects cache - only fetches if data is stale or missing
      const data = await fetchPrCore(currentPrUrl);
      if (!isCurrentPr()) return;

      setDiff(data.diff);
      setDiffRevision({ headSha: data.headSha, comparisonBaseSha: data.comparisonBaseSha });
      setLoadedPrUrl(currentPrUrl);
      setSwitchingPr(false);
      setContextPrUrl(currentPrUrl);
      setCommits(data.commits);
      if (data.info) {
        setPrInfo(data.info);
      }

      // Restore commit mode from URL params (commit is a SHA prefix)
      const urlMode = searchParams.mode;
      const urlCommitSha = searchParams.commit as string | undefined;
      if (urlMode === "commit" && data.commits.length > 0) {
        let idx = urlCommitSha
          ? data.commits.findIndex((c: PrCommit) => c.sha.startsWith(urlCommitSha))
          : 0;
        if (idx === -1) idx = 0;
        setCurrentCommitIndex(idx);
        setReviewMode("commit");
        void loadCommitDiff(data.commits[idx].sha);
      }
    } catch (err) {
      if (isCurrentPr()) {
        setError(describePrLoadError(err));
        automaticOrderController.cancelInitialLoad();
      }
    } finally {
      if (generation === prLoadGeneration) setLoading(false);
    }
  };

  createEffect(() => {
    if (changesActive() && loadedPrUrl() === prUrl() && !changesVisited()) void loadChanges();
  });

  const refreshDetail = () => prReads.refreshDetail();
  const refreshAfterMerge = () => prReads.refreshAfterMerge();
  const refreshDiff = async () => {
    const url = loadedPrUrl();
    if (!url || url !== prUrl() || refreshingDiff()) return;
    const generation = prLoadGeneration;
    const isCurrent = () => generation === prLoadGeneration && url === prUrl();
    setRefreshingDiff(true);
    setDiffRefreshError(undefined);
    try {
      const [core] = await Promise.all([fetchPrCore(url, { refresh: true }), refreshDetail()]);
      if (!isCurrent()) return;
      const latestHead = detailHead();
      if (
        !core.headSha ||
        (latestHead && latestHead !== core.headSha) ||
        (!latestHead && core.headSha === diffRevision().headSha)
      )
        throw new Error("Could not verify an updated diff. Try refreshing again.");

      for (const { command, revision } of rejectedInlineComments())
        verifiedRejections.set(command.operationId, revision);
      const selectedCommit = currentCommitSha();
      const commitIndex = selectedCommit
        ? core.commits.findIndex(({ sha }) => sha === selectedCommit)
        : -1;
      batch(() => {
        setDiff(core.diff);
        setDiffRevision({ headSha: core.headSha, comparisonBaseSha: core.comparisonBaseSha });
        setCommits(core.commits);
        if (core.info) setPrInfo(core.info);
        setDiffViewMode("original");
        setRejectedDiff(undefined);
        setDismissedStaleDialog(undefined);
        if (commitIndex >= 0) setCurrentCommitIndex(commitIndex);
        else if (selectedCommit) {
          invalidateCommitDiffRequest();
          setLoadingCommits(false);
          setCommitDiff(null);
          setReviewMode("full");
          updatePrParams({ mode: undefined, commit: undefined }, true);
        }
      });
    } catch (cause) {
      if (isCurrent())
        setDiffRefreshError(cause instanceof Error ? cause.message : "Could not refresh the diff.");
    } finally {
      if (generation === prLoadGeneration) setRefreshingDiff(false);
    }
  };

  const navigateOverviewSource = (location: PrDiscussionLocation) => {
    selectTab("changes");
    const generation = prLoadGeneration;
    const deadline = Date.now() + 15_000;
    const wait = () => {
      if (generation !== prLoadGeneration || !changesActive()) return;
      if (error() || Date.now() > deadline) {
        setDiscussionSourceNotice(
          "Source navigation unavailable. The original comment location is preserved in Overview.",
        );
        return;
      }
      if (loading() || !diff() || initialOrderPending()) {
        setTimeout(wait, 50);
        return;
      }
      const file = files().find((file) => file.name === location.path);
      if (
        !location.historical &&
        location.sourceRef === diffRevision().headSha &&
        reviewMode() === "full" &&
        file &&
        githubLocationInPatch(location, file)
      ) {
        setDiscussionSourceNotice(undefined);
        scrollToFile(location.path, location.line, location.side);
        return;
      }
      if (!location.sourceRef) {
        setDiscussionSourceNotice(
          `${location.path}:${location.line} (${location.side}): GitHub did not provide a trustworthy source revision. Open the original comment on GitHub; this location was not remapped to current HEAD.`,
        );
        return;
      }
      if (location.side === "LEFT") {
        setDiscussionSourceNotice(
          `${location.path}:${location.line} (LEFT): the comment records comparison head ${location.sourceRef}, not the immutable deleted-side source revision. Open its original GitHub location; this coordinate was not mapped onto HEAD.`,
        );
        return;
      }
      const sessionId = selectionController()?.currentSessionId();
      if (!sessionId) {
        setTimeout(wait, 50);
        return;
      }
      void interactions.openSource({
        sessionId,
        path: location.path,
        line: location.line,
        side: location.side,
        ref: location.sourceRef,
      });
    };
    setTimeout(wait, 0);
  };

  let handledDeepLinkKey: string | undefined;
  createEffect(() => {
    const file = typeof searchParams.file === "string" ? searchParams.file : undefined;
    if (!file || !changesActive() || loading() || !diff() || initialOrderPending()) return;
    const rawLine = typeof searchParams.line === "string" ? Number(searchParams.line) : undefined;
    const line = typeof rawLine === "number" && Number.isFinite(rawLine) ? rawLine : undefined;
    const side =
      searchParams.side === "LEFT" || searchParams.side === "RIGHT" ? searchParams.side : undefined;
    const key = `${loadedPrUrl()}|${file}|${line ?? ""}|${side ?? ""}`;
    if (handledDeepLinkKey === key) return;
    if (!files().some((entry) => entry.name === file)) return;
    handledDeepLinkKey = key;
    setTimeout(() => scrollToFile(file, line, side), 0);
  });

  const {
    writeScope,
    replyToComment,
    editComment,
    deleteComment,
    resolveThread,
    addIssueComment,
    editIssueComment,
    deleteIssueComment,
  } = useGithubCommentActions({ prUrl, loadedPrUrl, comments, issueComments });

  const startMovingComment = (operationId: string) => {
    setMoveCommentNotice(undefined);
    batch(() => {
      invalidateCommitDiffRequest();
      setLoadingCommits(false);
      setCommitDiff(null);
      setReviewMode("full");
      setDiffViewMode("original");
      updatePrParams({ mode: undefined, commit: undefined }, true);
      setMovingCommentId(operationId);
    });
  };

  const addComment = async (draft: DiffCommentDraft) => {
    const url = writeScope();
    const expectedHeadSha = draft.expectedHeadSha;
    if (!expectedHeadSha)
      throw new Error(
        "This comment has no verified viewed head. Reload its source; your draft is preserved.",
      );
    if (!canStartInlineComment() || expectedHeadSha !== diffRevision().headSha)
      throw new Error("This comment is on an outdated diff. Copy your text before refreshing.");
    const action: GithubWriteAction = {
      kind: "inline-comment",
      expectedHeadSha,
      body: draft.body,
      anchor: {
        path: draft.filePath,
        side: draft.side,
        line: draft.endLine ?? draft.line,
        ...(draft.startLine !== undefined && draft.startLine !== (draft.endLine ?? draft.line)
          ? { startLine: draft.startLine, startSide: draft.side }
          : {}),
      },
    };
    const replacementId = draft.replacesOperationId;
    if (!replacementId) {
      await queueGithubWrite(url, action, draft.draftKey);
      return;
    }

    const original = movingComment();
    if (original?.operationId !== replacementId || movingSubmissions.has(replacementId))
      throw new Error("This saved comment is no longer selected. Your draft is preserved.");
    const file = files().find(({ name }) => name === draft.filePath);
    if (
      reviewMode() !== "full" ||
      diffViewMode() !== "original" ||
      !file ||
      !githubLocationInPatch(action.anchor, file) ||
      !githubLocationInPatch({ ...action.anchor, line: draft.startLine ?? draft.line }, file)
    )
      throw new Error("Choose a line or range in the changed patch. Your draft is preserved.");

    const generation = prLoadGeneration;
    movingSubmissions.add(replacementId);
    try {
      await queueGithubWrite(url, action, draft.draftKey);
      setMovedCommentIds((ids) => new Set(ids).add(replacementId));
      setMovingCommentId((id) => (id === replacementId ? undefined : id));
      const scope = githubPrScope(url);
      const reportCancelFailure = () => {
        if (generation === prLoadGeneration && loadedPrUrl() === url)
          setMoveCommentNotice(
            "The replacement is saved. The original could not be cleared; check the GitHub queue before retrying it.",
          );
      };
      void githubWrites
        .control(scope, {
          kind: "cancel",
          requestId: crypto.randomUUID(),
          operationId: replacementId,
          expectedRevision: original.operation.revision,
        })
        .then((receipt) => {
          if (receipt.outcome === "rejected") reportCancelFailure();
        }, reportCancelFailure);
    } finally {
      movingSubmissions.delete(replacementId);
    }
  };

  return (
    <div class="app-viewport bg-bg text-text flex flex-col">
      {/* Header Bar - hidden in focus mode */}
      <Show when={!focusMode() || !changesActive()}>
        <AppHeader
          backHref={
            loadedPrUrl() || searchParams.prUrl
              ? prListReturnPath(searchParams.returnTo)
              : undefined
          }
          backSteps={prListBackSteps(location.state, prListReturnPath(searchParams.returnTo))}
          hideNavigation={!!loadedPrUrl()}
          onOpenPr={() => setSwitchingPr(!switchingPr())}
          prSwitcherOpen={switchingPr()}
          settings={
            <ReviewSettings
              automaticOrder={automaticOrder()}
              onAutomaticOrderChange={automaticOrderController.setEnabled}
            />
          }
          actions={
            <>
              <Show when={changesActive()}>
                <PanelToggles
                  panelVisibility={panelVisibility()}
                  onTogglePanel={togglePanel}
                  onToggleFocusMode={toggleFocusMode}
                />
              </Show>
            </>
          }
        >
          <PrSwitcher
            prUrl={prUrl()}
            onPrUrlInput={setPrUrl}
            loadedPrUrl={loadedPrUrl()}
            switchingPr={switchingPr()}
            loading={loading()}
            error={error()}
            onSubmit={loadPr}
            onCancel={() => {
              setPrUrl(loadedPrUrl()!);
              setSwitchingPr(false);
            }}
          />
          {/* PR Status Bar */}
          <Show when={loadedPrUrl() && changesActive()}>
            <ChangesStatusBar
              prUrl={prUrl()}
              loadedPrUrl={loadedPrUrl()}
              prInfo={prInfo()}
              prStatus={prStatus()}
              loadingStatus={loadingStatus()}
              onSelectTab={selectTab}
              files={files()}
              onToggleFocusMode={toggleFocusMode}
              reviewMode={reviewMode()}
              onModeChange={handleModeChange}
              commitCount={commits().length}
              loading={loading()}
              loadingCommits={loadingCommits()}
              diffViewMode={diffViewMode()}
              onDiffViewModeChange={setDiffViewMode}
              conversationOpen={conversationOpen()}
              onConversationOpenChange={setConversationOpen}
              githubView={githubView()}
              nextPr={nextPr()}
              settings={settings()}
              onSettingsChange={setSettings}
              reviewCommentsHidden={reviewCommentsHidden()}
              onToggleReviewCommentsHidden={() => setReviewCommentsHidden((hidden) => !hidden)}
              aiAnnotationCount={aiAnnotations().length}
              draftInStatusSlot={draftInStatusSlot()}
              canOfferApprove={canOfferApprove()}
              reviewApproval={reviewApproval()}
              expectedHeadSha={diffRevision().headSha}
              detail={detail()}
              detailError={detailError()}
              operations={outboxOperations()}
              issueComments={issueComments()}
              loadingComments={loadingComments()}
              onAddIssueComment={addIssueComment}
              onEditIssueComment={editIssueComment}
              onDeleteIssueComment={deleteIssueComment}
            />
          </Show>
        </AppHeader>
      </Show>

      <Show when={loadedPrUrl()}>
        <PrTabsNav
          activeTab={activeTab()}
          onSelectTab={selectTab}
          onPointerDown={rememberReviewFocus}
          draftInStatusSlot={draftInStatusSlot()}
          prUrl={prUrl()}
          loadedPrUrl={loadedPrUrl()}
          detail={detail()}
          detailError={detailError()}
          operations={outboxOperations()}
          refreshingDetail={refreshingDetail()}
          onRefreshDetail={refreshDetail}
        />
      </Show>

      {/* Focus mode exit bar */}
      <Show when={focusMode() && changesActive()}>
        <FocusModeBar onExit={toggleFocusMode} />
      </Show>

      {/* Main content */}
      <Show when={askSelection()} keyed>
        {(draft) => (
          <AnchoredSelectionEditor
            draft={draft}
            controller={selectionController()}
            scope={selectionScope()}
            sourceDialogOpen={false}
            inactive={!changesActive()}
            isCurrent={() =>
              changesActive() &&
              askSelection() === draft &&
              draft.selection.scope === selectionScope()
            }
            onDismiss={dismissSelection}
          />
        )}
      </Show>
      <Show when={loadedPrUrl() && !changesActive()}>
        <PrDetailsTab
          activeTab={activeTab()}
          prUrl={prUrl()}
          loadedPrUrl={loadedPrUrl()}
          prInfo={prInfo()}
          detail={detail()}
          detailView={detailView()}
          detailMetadata={detailMetadata()}
          displayMetadata={displayMetadata()}
          detailHead={detailHead()}
          detailError={detailError()}
          detailStaleNotice={detailStaleNotice()}
          mergeDetail={mergeDetail()}
          refreshingDetail={refreshingDetail()}
          onRefreshDetail={refreshDetail}
          onMergeChanged={refreshAfterMerge}
          githubView={githubView()}
          operations={outboxOperations()}
          onSource={navigateOverviewSource}
          loadingComments={loadingComments()}
          commentsUnavailable={commentsUnavailable()}
          reviewThreads={reviewThreads()}
          issueComments={issueComments()}
          issueCommentsUnavailable={issueCommentsUnavailable()}
          onAddIssueComment={addIssueComment}
          onEditIssueComment={editIssueComment}
          onDeleteIssueComment={deleteIssueComment}
          canOfferApprove={canOfferApprove()}
          overviewApproval={overviewApproval()}
        />
      </Show>
      <Show when={changesVisited() ? loadedPrUrl() : null} keyed>
        <div
          ref={setChangesRoot}
          class="relative flex min-w-0 flex-1 overflow-hidden"
          style={{ display: changesActive() ? undefined : "none" }}
          inert={!changesActive()}
          aria-hidden={!changesActive()}
        >
          {/* Chat panel (left) - hidden in focus mode */}
          <Show when={diff() !== null}>
            <ChatPanel
              hidden={!changesActive() || !panelVisibility().chat || focusMode()}
              changesActive={changesActive()}
              askAboutAnnotation={askAboutAnnotation()}
              selectionScope={selectionScope()}
              interactions={interactions}
              onSelectionController={setSelectionController}
              prUrl={loadedPrUrl()}
              initialSessionId={
                typeof searchParams.sessionId === "string" ? searchParams.sessionId : undefined
              }
              prNumber={prInfo()?.number ? parseInt(prInfo()!.number, 10) : null}
              repoOwner={prInfo()?.owner ?? null}
              repoName={prInfo()?.repo ?? null}
              files={fileNames()}
              displayedFiles={orderedFiles().map((file) => file.name)}
              reviewMode={reviewMode()}
              displayedHeadSha={diffRevision().headSha ?? null}
              commitSha={
                reviewMode() === "commit" ? (commits()[currentCommitIndex()]?.sha ?? null) : null
              }
              theme={settings().theme}
              aiAnnotations={aiAnnotations()}
              onApplyReviewOrder={applyChosenReviewOrder}
              onReviewOrderObservation={automaticOrderController.observe}
              initialReviewOrderReady={!automaticOrder() || (!loading() && !loadingCommits())}
              onAnnotationsReceived={addNewAiAnnotations}
            />
          </Show>

          {/* Center content */}
          <Show
            when={diff() && !initialOrderPending()}
            fallback={<ChangesPlaceholder loading={loading() || initialOrderPending()} />}
          >
            {/* Diff viewer (center) */}
            <div class="flex min-w-0 flex-1 flex-col overflow-y-auto">
              <Show when={staleDiff()}>
                <div
                  role="status"
                  class="flex items-center gap-2 border-b border-warning/40 p-3 text-sm"
                >
                  This diff is outdated. Refresh it before writing more inline comments.
                  <Button size="xs" onClick={() => setDismissedStaleDialog(undefined)}>
                    Refresh options
                  </Button>
                </div>
              </Show>
              <Show when={moveCommentNotice()}>
                {(notice) => (
                  <p role="alert" class="border-b border-warning/40 p-3 text-sm">
                    {notice()}
                  </p>
                )}
              </Show>
              <Show when={movableComments().length}>
                <MoveSavedComments
                  comments={movableComments()}
                  movingComment={movingComment()}
                  movingCommentId={movingCommentId()}
                  onCancelMove={() => setMovingCommentId(undefined)}
                  onStartMove={startMovingComment}
                />
              </Show>
              {/* Commit navigator (when in commit mode) */}
              <Show when={reviewMode() === "commit" && commits().length > 0}>
                <CommitNavigator
                  commits={commits()}
                  currentIndex={currentCommitIndex()}
                  onSelectCommit={selectCommit}
                  onPrev={goToPrevCommit}
                  onNext={goToNextCommit}
                  loading={loadingCommits()}
                />
              </Show>

              {/* Diff content */}
              <div
                ref={(element) => {
                  diffScrollRef = element;
                }}
                class={`flex-1 overflow-y-auto pb-3 ${focusMode() ? "px-1" : "px-2"}`}
              >
                <Show when={discussionSourceNotice()}>
                  <p role="alert" class="mb-3 border border-warning/40 p-3 text-sm">
                    {discussionSourceNotice()}
                  </p>
                </Show>
                <Show when={sourceTarget()} keyed>
                  {(target) => (
                    <InlineSourceView
                      target={target}
                      navigation={interactions.source}
                      onClose={interactions.source.close}
                      onChoose={(target) => void interactions.openSource(target)}
                      onResolved={focusResolvedSource}
                      onAskAi={askAboutSource}
                      askEditorOpen={!!askSelection()}
                    />
                  )}
                </Show>
                <Show
                  when={activeDiff()}
                  fallback={
                    <Show when={reviewMode() === "commit" && loadingCommits()}>
                      <div class="text-text-faint text-base">Loading commit diff...</div>
                    </Show>
                  }
                >
                  <Show when={diffViewMode() === "reading" && !currentReadingDiff()}>
                    <ReadingDiffEmpty
                      loading={readingDiffLoading()}
                      error={readingDiffError()}
                      scopeLabel={readingDiffScopeLabel()}
                      onGenerate={() => generateReadingDiff(false)}
                    />
                  </Show>
                  <Show when={diffViewMode() === "reading" && currentReadingDiff()}>
                    <ReadingDiffSummary
                      result={currentReadingDiff()!}
                      regenerating={readingDiffLoading()}
                      error={readingDiffError()}
                      onRegenerate={() => generateReadingDiff(true)}
                      onNavigateEvidence={scrollToFile}
                    />
                  </Show>
                  <Show when={findingNotice()}>
                    <div
                      data-finding-comment-notice
                      role="alert"
                      class="mb-3 rounded border border-warning/40 bg-bg-elevated p-3 text-sm"
                    >
                      {findingNotice()}{" "}
                      <Button type="button" size="xs" onClick={interactions.dismissNotice}>
                        Dismiss
                      </Button>
                    </div>
                  </Show>
                  <Show when={inlineFinding()} keyed>
                    {(entry) => (
                      <InlineFindingComment
                        entry={entry}
                        isCurrent={() => interactions.currentComment(entry.request)}
                        onCancel={() => interactions.finishComment(entry)}
                        onSubmit={async (body, draftKey) => {
                          interactions.assertCurrentComment(entry.request);
                          await addComment({
                            filePath: entry.request.filePath,
                            line: entry.request.line,
                            side: "RIGHT",
                            body,
                            expectedHeadSha: entry.request.expectedHeadSha,
                            draftKey,
                          });
                          interactions.finishComment(entry);
                        }}
                      />
                    )}
                  </Show>
                  <Show when={!reviewCommentsHidden() && unplacedGithubComments().length}>
                    <GithubOutsideThreads
                      comments={unplacedGithubComments()}
                      allComments={githubView()?.comments ?? []}
                      threads={githubView()?.threads ?? []}
                      operations={outboxOperations()}
                      scope={githubPrScope(loadedPrUrl()!)}
                      onSource={navigateOverviewSource}
                    />
                  </Show>
                  <DiffViewer
                    findingComment={findingComment()}
                    commentHeadSha={diffRevision().headSha}
                    canStartInlineComment={canStartInlineComment}
                    commentToMove={movingComment()}
                    githubOperations={outboxOperations()}
                    githubComments={
                      reviewCommentsHidden() || diffViewMode() === "reading"
                        ? []
                        : githubView()?.comments
                    }
                    allGithubComments={reviewCommentsHidden() ? [] : githubView()?.comments}
                    githubOutsideCommentsByFile={fileOutsideGithubComments()}
                    onOutsideThreadSource={navigateOverviewSource}
                    githubThreads={githubView()?.threads}
                    askEditorOpen={!!askSelection()}
                    commitScope={reviewMode() === "commit"}
                    onAskAi={askAboutSource}
                    selectionScope={selectionScope()}
                    selectionClearToken={selectionClearToken()}
                    rawDiff={activeDiff()!}
                    parsedFiles={files()}
                    comments={reviewCommentsHidden() ? [] : comments()}
                    aiAnnotations={reviewCommentsHidden() ? [] : aiAnnotations()}
                    onCreateFindingComment={(annotation) =>
                      interactions.prepareComment(
                        annotation,
                        annotation.origin?.sessionId ?? "",
                        annotation.origin?.revision,
                      )
                    }
                    loadingComments={!reviewCommentsHidden() && loadingComments()}
                    onAddComment={addComment}
                    onReplyToComment={replyToComment}
                    onEditComment={editComment}
                    onDeleteComment={deleteComment}
                    onResolveThread={resolveThread}
                    onDismissAiAnnotation={dismissAiAnnotation}
                    onAskAboutAnnotation={askAbout}
                    settings={settings()}
                    repoOwner={prInfo()?.owner}
                    repoName={prInfo()?.repo}
                    fileOrder={reviewOrder()}
                    highlightedLine={highlightedLine()}
                    readFiles={readFiles()}
                    onToggleRead={toggleFileRead}
                    prUrl={loadedPrUrl()}
                    scrollContainer={diffScrollRef}
                    onSearchNavigate={scrollToFile}
                  />
                </Show>
              </div>
            </div>

            {/* File tree panel (right) */}
            <Show when={panelVisibility().files}>
              <div id="file-tree-panel" class="file-tree-shell flex shrink-0">
                <FileTreePanel
                  files={orderedFiles()}
                  onFileSelect={(file) => {
                    scrollToFile(file);
                    if (compactLayout()) setPanelVisibility({ chat: false, files: false });
                  }}
                  reviewOrder={reviewOrder()}
                  readFiles={readFiles()}
                  onToggleRead={toggleFileRead}
                />
              </div>
            </Show>
          </Show>
        </div>
      </Show>
      <StaleDiffDialog
        open={changesActive() && !!staleDiff() && staleDiff() !== dismissedStaleDialog()}
        onDismiss={() => setDismissedStaleDialog(staleDiff())}
        refreshError={diffRefreshError()}
        refreshing={refreshingDiff()}
        onRefresh={() => void refreshDiff()}
      />
    </div>
  );
};

const App: Component = () => {
  return (
    <PrProvider>
      <AppContent />
    </PrProvider>
  );
};

export default App;
