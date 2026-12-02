import type { FileDiffMetadata } from "@pierre/diffs";
import { useParams } from "@solidjs/router";
import { createMemo, createSignal, For, onMount, onCleanup, createEffect, Show } from "solid-js";

import type {
  ReviewSessionDiffVariant,
  ReviewSessionAnnotation,
  ReviewSessionResult,
} from "@better-review/shared";

import { AgentReviewContext } from "../components/AgentReviewContext";
import { AppHeader } from "../components/AppHeader";
import { CompactTools } from "../components/CompactTools";
import { Badge, Button, Select, Dialog, LoadingState, Alert } from "../design-system";
import { SettingsPanel } from "../diff/SettingsPanel";
import {
  DiffViewer,
  getFileElementId,
  type DiffCommentDraft,
  type DiffSettings,
} from "../DiffViewer";
import { FileTreePanel } from "../FileTreePanel";
import { applyDiffAccent, loadDiffSettings, saveDiffSettings } from "../lib/diff-settings";
import { parseMarkdown } from "../lib/markdown";
import { getReviewedFiles, toggleReviewedFile } from "../lib/query";
import { renderInlineAnnotations } from "../lib/review-annotation-dom";
import { startReviewPresence } from "../lib/review-presence";
import { uiTheme } from "../lib/theme";
import { annotationInlineCommentId, appendAnnotationReply } from "../review-annotations";
import {
  createAnnotationId,
  fetchJson,
  isEditableTarget,
  statusVariant,
} from "./agent-review/agent-review-helpers";
import { AnnotationsPanel } from "./agent-review/AnnotationsPanel";
import { SelectionNoteComposer } from "./agent-review/SelectionNoteComposer";
import { SessionDetailsPopover } from "./agent-review/SessionDetailsPopover";
import { SubmitBar } from "./agent-review/SubmitBar";
import { useAgentReviewPanels } from "./agent-review/useAgentReviewPanels";
import { useSelectionComposer } from "./agent-review/useSelectionComposer";
import { useSessionResources } from "./agent-review/useSessionResources";

export default function AgentReviewPage() {
  const params = useParams<{ sessionId: string }>();
  const [feedback, setFeedback] = createSignal("");
  const [settings, setSettings] = createSignal<DiffSettings>(loadDiffSettings());
  const [currentDiffVariantId, setCurrentDiffVariantId] = createSignal<string | null>(null);
  const [rangeBaseSha, setRangeBaseSha] = createSignal<string | null>(null);
  const [annotations, setAnnotations] = createSignal<ReviewSessionAnnotation[]>([]);
  const [annotationsHidden, setAnnotationsHidden] = createSignal(false);
  const [files, setFiles] = createSignal<FileDiffMetadata[]>([]);
  const [readFiles, setReadFiles] = createSignal<Set<string>>(new Set());
  const [submitting, setSubmitting] = createSignal(false);
  const [submitError, setSubmitError] = createSignal<string | null>(null);
  const [draftCommentFiles, setDraftCommentFiles] = createSignal<Set<string>>(new Set());
  const [pendingVerdict, setPendingVerdict] = createSignal<boolean | null>(null);
  const [resultVersion, setResultVersion] = createSignal(0);
  const [autoCloseCountdown, setAutoCloseCountdown] = createSignal<number | null>(null);
  const [highlightedLine, setHighlightedLine] = createSignal<{
    file: string;
    line: number;
    side?: "LEFT" | "RIGHT";
  } | null>(null);
  let contentRef: HTMLDivElement | undefined;
  let markdownRef: HTMLDivElement | undefined;
  let composerRef: HTMLElement | undefined;

  const {
    session,
    refetchSession,
    sessionLoadError,
    result,
    refetchResult,
    commits,
    rangeDiff,
    sessionPrUrl,
    reviewScope,
    sessionHistory,
  } = useSessionResources({
    sessionId: () => params.sessionId,
    resultVersion,
    rangeBaseSha,
  });

  const renderedContent = createMemo(() => {
    const value = session();
    if (!value || value.payload.kind === "diff") return "";
    return parseMarkdown(value.payload.content ?? "");
  });

  createEffect(() => {
    const html = renderedContent();
    const visibleAnnotations = annotationsHidden() ? [] : (result()?.annotations ?? annotations());
    const root = markdownRef;
    if (!root) return;
    renderInlineAnnotations(root, html, visibleAnnotations);
  });

  const isDiffSession = createMemo(() => session()?.payload.kind === "diff");

  createEffect(() => {
    saveDiffSettings(settings());
  });

  createEffect(() => {
    applyDiffAccent(settings().accentColor, uiTheme());
  });

  const {
    panelVisibility,
    setPanelVisibility,
    focusMode,
    compactPanels,
    showFilesPanel,
    showReviewPanel,
    togglePanel,
    toggleFocusMode,
  } = useAgentReviewPanels(isDiffSession);

  const availableDiffVariants = createMemo(() => {
    const value = session();
    if (!value || value.payload.kind !== "diff") return [];
    return value.payload.variants ?? [];
  });

  const selectedDiffVariant = createMemo<ReviewSessionDiffVariant | null>(() => {
    const value = session();
    if (!value || value.payload.kind !== "diff") return null;

    const variants = value.payload.variants ?? [];
    const selectedId = currentDiffVariantId() ?? value.payload.selectedVariantId;
    const selectedVariant = variants.find((variant) => variant.id === selectedId);

    if (selectedVariant) return selectedVariant;
    if (variants.length > 0) return variants[0] ?? null;

    return {
      id: "default",
      label: value.payload.label ?? "Diff",
      rawPatch: value.payload.rawPatch,
    };
  });

  const activeVariantId = createMemo(() => {
    const baseSha = rangeBaseSha();
    const diff = rangeDiff();
    if (baseSha && diff?.headSha) return `commit-range:${baseSha}:${diff.headSha}`;
    return currentDiffVariantId();
  });

  const diffRawPatch = createMemo(() => {
    const baseSha = rangeBaseSha();
    if (baseSha) return rangeDiff()?.rawPatch ?? "";
    return selectedDiffVariant()?.rawPatch ?? "";
  });

  const inlineReviewComments = createMemo(() =>
    annotations()
      .filter((annotation) => annotation.filePath && (annotation.line ?? annotation.endLine))
      .map((annotation) => ({
        id: annotationInlineCommentId(annotation.id),
        node_id: annotation.id,
        path: annotation.filePath!,
        line: annotation.line ?? annotation.endLine ?? null,
        original_line: annotation.line ?? annotation.endLine ?? null,
        side: annotation.side ?? "RIGHT",
        body: annotation.comment,
        html_url: `#${annotation.id}`,
        user: {
          login: "You",
          avatar_url:
            "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' fill='%23f59e0b'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-family='system-ui,sans-serif' font-size='14' font-weight='700' fill='%23120f0b'%3EY%3C/text%3E%3C/svg%3E",
        },
        created_at: new Date(annotation.createdAt).toISOString(),
        canEdit: !result(),
        in_reply_to_id: annotation.inReplyToId
          ? annotationInlineCommentId(annotation.inReplyToId)
          : undefined,
      })),
  );

  const findAnnotationByInlineCommentId = (commentId: number) =>
    annotations().find((annotation) => annotationInlineCommentId(annotation.id) === commentId);

  const replyToInlineAnnotation = async (commentId: number, body: string) => {
    setAnnotations((current) =>
      appendAnnotationReply(current, commentId, body, createAnnotationId),
    );
  };

  const editInlineAnnotationComment = async (commentId: number, body: string) => {
    const annotation = findAnnotationByInlineCommentId(commentId);
    if (!annotation) return;
    updateAnnotation(annotation.id, body);
  };

  const deleteInlineAnnotationComment = async (commentId: number) => {
    const annotation = findAnnotationByInlineCommentId(commentId);
    if (!annotation) return;
    removeAnnotation(annotation.id);
  };

  const handleFilesLoaded = (loadedFiles: FileDiffMetadata[]) => {
    setFiles(loadedFiles);
    setReadFiles(getReviewedFiles(reviewScope(), loadedFiles));
  };

  const toggleFileRead = (fileName: string) => {
    const file = files().find((entry) => entry.name === fileName);
    if (!file) return;
    toggleReviewedFile(reviewScope(), file);
    setReadFiles(getReviewedFiles(reviewScope(), files()));
  };

  createEffect(() => {
    const value = session();
    if (!value || value.payload.kind !== "diff") return;
    setCurrentDiffVariantId(
      value.payload.selectedVariantId ?? value.payload.variants?.[0]?.id ?? null,
    );
  });

  const scrollToFile = (fileName: string, line?: number, side?: "LEFT" | "RIGHT") => {
    const element = document.getElementById(getFileElementId(fileName));
    if (!element) return;

    element.scrollIntoView({ behavior: "instant", block: "start" });
    if (line) setHighlightedLine({ file: fileName, line, side });
  };

  const canSubmit = createMemo(() => !submitting() && !result());

  const composer = useSelectionComposer({
    markdownRoot: () => markdownRef,
    onAddAnnotation: (annotation) => setAnnotations((current) => [...current, annotation]),
  });
  const { draftQuote, composerOpen, dismissComposer, captureSelection, clearDraftSelection } =
    composer;

  const removeAnnotation = (annotationId: string) => {
    setAnnotations((current) =>
      current.filter(
        (annotation) => annotation.id !== annotationId && annotation.inReplyToId !== annotationId,
      ),
    );
  };

  const updateAnnotation = (annotationId: string, comment: string) => {
    setAnnotations((current) =>
      current.map((annotation) =>
        annotation.id === annotationId ? { ...annotation, comment } : annotation,
      ),
    );
  };

  const navigateToInlineAnnotation = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const annotationTarget = target.closest<HTMLElement>("[data-review-annotation-id]");
    const annotationId = annotationTarget?.dataset.reviewAnnotationId;
    if (!annotationId) return;
    document.getElementById(annotationId)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const addDiffAnnotation = async ({
    filePath,
    body,
    side,
    startLine,
    endLine,
  }: DiffCommentDraft) => {
    const rangeLabel =
      startLine && endLine && startLine !== endLine
        ? `${filePath}:${startLine}-${endLine}`
        : `${filePath}:${endLine ?? startLine ?? 1}`;

    setAnnotations((current) => [
      ...current,
      {
        id: createAnnotationId(rangeLabel, body.trim()),
        quote: rangeLabel,
        comment: body.trim(),
        createdAt: Date.now(),
        kind: startLine && endLine ? (startLine === endLine ? "selection" : "line-range") : "file",
        filePath,
        line: endLine ?? startLine,
        startLine,
        endLine,
        side,
      },
    ]);

    return { success: true };
  };

  const updateCommentDraft = (filePath: string, hasDraft: boolean) => {
    setDraftCommentFiles((current) => {
      const next = new Set(current);
      if (hasDraft) next.add(filePath);
      else next.delete(filePath);
      return next;
    });
  };

  const submit = async (approved: boolean) => {
    const activeSession = session();
    if (!activeSession || !canSubmit()) return;

    setSubmitting(true);
    setSubmitError(null);

    try {
      await fetchJson<ReviewSessionResult>(
        `/api/sessions/${encodeURIComponent(activeSession.id)}/result`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            approved,
            feedback: feedback().trim(),
            annotations: annotations(),
          }),
        },
      );

      await Promise.all([refetchSession(), refetchResult()]);
      setResultVersion((value) => value + 1);
      setAutoCloseCountdown(3);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Failed to submit review");
    } finally {
      setSubmitting(false);
    }
  };

  createEffect(() => {
    const activeSession = session();
    if (!activeSession || activeSession.status !== "pending") return;
    onCleanup(startReviewPresence(activeSession.id));
  });

  const requestSubmit = (approved: boolean) => {
    if (draftCommentFiles().size > 0) {
      setPendingVerdict(approved);
      return;
    }
    void submit(approved);
  };

  const confirmSubmit = () => {
    const approved = pendingVerdict();
    if (approved === null) return;
    setPendingVerdict(null);
    void submit(approved);
  };

  createEffect(() => {
    const countdown = autoCloseCountdown();
    if (countdown === null) return;

    if (countdown <= 0) {
      window.close();
      return;
    }

    const timer = setTimeout(() => setAutoCloseCountdown(countdown - 1), 1000);
    onCleanup(() => clearTimeout(timer));
  });

  const handlePointerDown = (event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (composerRef?.contains(target)) return;
    if (!composerOpen() && contentRef?.contains(target)) return;
    dismissComposer(false);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === "Escape" && pendingVerdict() !== null) {
      event.preventDefault();
      setPendingVerdict(null);
      return;
    }

    if (
      event.key.toLowerCase() === "f" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !isEditableTarget(event.target)
    ) {
      event.preventDefault();
      toggleFocusMode();
      return;
    }

    if (event.key === "Escape" && (composerOpen() || draftQuote())) {
      event.preventDefault();
      dismissComposer(true);
      return;
    }

    if (event.key === "Escape" && focusMode()) {
      event.preventDefault();
      toggleFocusMode();
    }
  };

  onMount(() => {
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", clearDraftSelection);
  });

  onCleanup(() => {
    document.removeEventListener("pointerdown", handlePointerDown);
    window.removeEventListener("keydown", handleKeyDown);
    window.removeEventListener("resize", clearDraftSelection);
  });

  return (
    <div class="min-h-screen bg-bg text-text">
      <Show
        when={session()}
        fallback={
          <>
            <AppHeader />
            <Show
              when={sessionLoadError()}
              fallback={<LoadingState label="Loading review session…" />}
            >
              {(message) => (
                <div class="mx-auto max-w-3xl px-4 py-8">
                  <Alert
                    intent="danger"
                    title="Could not load review session"
                    actions={
                      <Button type="button" size="sm" onClick={() => refetchSession()}>
                        Try again
                      </Button>
                    }
                  >
                    {message()}
                  </Alert>
                </div>
              )}
            </Show>
          </>
        }
      >
        {(loadedSession) => (
          <div class="app-viewport flex flex-col">
            <Show when={!focusMode()}>
              <AppHeader>
                <div class="flex flex-wrap items-center justify-between gap-1 sm:gap-3 border-t border-border px-2 py-1 sm:px-4 sm:py-3">
                  <div class="flex-1 min-w-0 space-y-1">
                    <div class="flex items-center gap-3 min-w-0">
                      <h1
                        class="text-sm font-medium text-text truncate"
                        title={loadedSession().title}
                      >
                        {loadedSession().title}
                      </h1>
                      <Badge variant={statusVariant(loadedSession().status)}>
                        {loadedSession().status}
                      </Badge>
                      <Badge variant="neutral">{loadedSession().mode}</Badge>
                    </div>
                    <AgentReviewContext
                      session={loadedSession()}
                      variant={selectedDiffVariant()}
                      hideDiffContext={Boolean(rangeBaseSha())}
                    />
                  </div>
                  <div class="flex flex-wrap items-center gap-1 sm:gap-3">
                    <div class="flex items-center gap-1 border-r border-border pr-3">
                      <Show when={isDiffSession()}>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          class={
                            panelVisibility().files ? "bg-bg-elevated text-text" : "text-text-muted"
                          }
                          aria-pressed={panelVisibility().files}
                          title="Toggle file panel"
                          onClick={() => togglePanel("files")}
                        >
                          Files
                        </Button>
                      </Show>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        class={
                          panelVisibility().review ? "bg-bg-elevated text-text" : "text-text-muted"
                        }
                        aria-pressed={panelVisibility().review}
                        title="Toggle review panel"
                        onClick={() => togglePanel("review")}
                      >
                        Review
                      </Button>
                    </div>
                    <CompactTools label="Session tools">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        title="Enter focus mode (F)"
                        onClick={toggleFocusMode}
                      >
                        Focus
                      </Button>
                      <SessionDetailsPopover
                        session={loadedSession()}
                        sessionHistory={sessionHistory()}
                        sessionId={params.sessionId}
                        rangeBaseSha={rangeBaseSha()}
                        selectedDiffVariant={selectedDiffVariant()}
                      />
                      <SettingsPanel settings={settings()} onChange={setSettings} />
                    </CompactTools>
                  </div>
                </div>
              </AppHeader>
            </Show>

            <Show when={focusMode()}>
              <div class="flex items-center justify-between px-3 py-1.5 bg-bg-surface border-b border-accent/30 flex-shrink-0">
                <div class="flex items-center gap-2">
                  <span class="text-xs text-text-muted font-medium">Focus mode</span>
                  <span class="hidden sm:inline text-xs text-text-faint">
                    Side panels hidden. Press Esc or F to exit.
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="text-accent hover:text-accent"
                  title="Exit focus mode (F or Esc)"
                  onClick={toggleFocusMode}
                >
                  Exit <span class="text-accent/60 ml-1 font-mono">F</span>
                </Button>
              </div>
            </Show>

            <Show when={isDiffSession()}>
              <div class="relative flex flex-1 min-h-0">
                <Show when={showFilesPanel()}>
                  <div
                    class={
                      compactPanels()
                        ? "absolute inset-y-0 left-0 z-30 border-r border-border bg-bg-surface"
                        : "shrink-0 border-r border-border"
                    }
                  >
                    <FileTreePanel
                      files={files()}
                      onFileSelect={(path) => {
                        scrollToFile(path);
                        if (compactPanels()) setPanelVisibility({ files: false, review: false });
                      }}
                      readFiles={readFiles()}
                      onToggleRead={toggleFileRead}
                    />
                  </div>
                </Show>

                <div class="flex-1 min-w-0 flex flex-col">
                  <Show when={availableDiffVariants().length > 0 || (commits()?.length ?? 0) > 0}>
                    <div class="border-b border-border px-2 py-1 sm:px-3 sm:py-2 bg-bg-surface shrink-0">
                      <CompactTools label="Compare">
                        <span class="hidden sm:inline text-xs text-text-muted">Compare</span>
                        <Show when={availableDiffVariants().length > 0}>
                          <Select
                            compact
                            aria-label="Diff source"
                            class="max-w-full sm:max-w-52"
                            value={currentDiffVariantId() ?? ""}
                            disabled={Boolean(rangeBaseSha())}
                            onInput={(event) => setCurrentDiffVariantId(event.currentTarget.value)}
                          >
                            <For each={availableDiffVariants()}>
                              {(variant) => <option value={variant.id}>{variant.label}</option>}
                            </For>
                          </Select>
                        </Show>
                        <Select
                          compact
                          value={rangeBaseSha() ?? ""}
                          aria-label="Comparison base"
                          class="min-w-0 w-full sm:w-64"
                          title="Review changes since this commit"
                          onInput={(event) =>
                            setRangeBaseSha(event.currentTarget.value.trim() || null)
                          }
                        >
                          <option value="">Review original diff</option>
                          <For each={commits() ?? []}>
                            {(commit) => (
                              <option value={commit.sha}>
                                Since {commit.shortSha} — {commit.subject}
                              </option>
                            )}
                          </For>
                        </Select>
                        <Show when={rangeDiff.loading}>
                          <span class="text-xs text-text-faint">Loading diff...</span>
                        </Show>
                      </CompactTools>
                    </div>
                  </Show>

                  <div class="flex-1 min-h-0 flex">
                    <div
                      ref={(element) => {
                        contentRef = element;
                      }}
                      class="flex-1 overflow-auto"
                    >
                      <DiffViewer
                        rawDiff={diffRawPatch()}
                        comments={annotationsHidden() ? [] : inlineReviewComments()}
                        settings={settings()}
                        onFilesLoaded={handleFilesLoaded}
                        onAddComment={addDiffAnnotation}
                        onReplyToComment={replyToInlineAnnotation}
                        onEditComment={editInlineAnnotationComment}
                        onDeleteComment={deleteInlineAnnotationComment}
                        onCommentDraftChange={updateCommentDraft}
                        sessionId={params.sessionId}
                        variantId={activeVariantId()}
                        prUrl={sessionPrUrl()}
                        scrollContainer={contentRef}
                        onSearchNavigate={scrollToFile}
                        highlightedLine={highlightedLine()}
                        readFiles={readFiles()}
                        onToggleRead={toggleFileRead}
                      />
                    </div>

                    <Show when={showReviewPanel()}>
                      <div
                        class={
                          compactPanels()
                            ? "absolute inset-y-0 right-0 z-30 w-72 max-w-full border-l border-border flex flex-col bg-bg-surface"
                            : "w-72 flex-shrink-0 border-l border-border flex flex-col bg-bg-surface"
                        }
                      >
                        <div class="flex-1 overflow-y-auto">
                          <AnnotationsPanel
                            annotations={annotations()}
                            result={result}
                            isDiffSession={true}
                            onRemove={removeAnnotation}
                            onUpdate={updateAnnotation}
                            annotationsHidden={annotationsHidden()}
                            onAnnotationsHiddenChange={setAnnotationsHidden}
                            onNavigate={(annotation) => {
                              if (annotation.filePath) scrollToFile(annotation.filePath);
                            }}
                          />
                        </div>
                        <div class="border-t border-border flex-shrink-0">
                          <SubmitBar
                            feedback={feedback()}
                            setFeedback={setFeedback}
                            submitting={submitting()}
                            submitError={submitError()}
                            canSubmit={canSubmit()}
                            result={result}
                            onSubmit={requestSubmit}
                            autoCloseCountdown={autoCloseCountdown()}
                          />
                        </div>
                      </div>
                    </Show>
                  </div>
                </div>
              </div>
            </Show>

            <Show when={!isDiffSession()}>
              <div class="relative flex flex-1 min-h-0">
                <div class="flex-1 min-w-0 overflow-auto">
                  <div
                    ref={(element) => {
                      contentRef = element;
                    }}
                    class="mx-auto max-w-4xl px-3 py-3 sm:px-6 sm:py-6"
                    onMouseUp={captureSelection}
                    onKeyUp={captureSelection}
                    onClick={navigateToInlineAnnotation}
                  >
                    <div
                      ref={(element) => {
                        markdownRef = element;
                      }}
                      class="agent-review-markdown typeset px-1 text-sm text-text [&_blockquote]:bg-accent/5 [&_blockquote]:py-2 [&_blockquote]:pr-4"
                    />
                  </div>
                </div>

                <Show when={showReviewPanel()}>
                  <div
                    class={`${compactPanels() ? "absolute inset-y-0 right-0 z-30 max-w-full" : "flex-shrink-0"} w-72 border-l border-border flex flex-col bg-bg-surface`}
                  >
                    <div class="flex-1 overflow-y-auto">
                      <AnnotationsPanel
                        annotations={annotations()}
                        result={result}
                        isDiffSession={false}
                        onRemove={removeAnnotation}
                        onUpdate={updateAnnotation}
                        annotationsHidden={annotationsHidden()}
                        onAnnotationsHiddenChange={setAnnotationsHidden}
                      />
                    </div>
                    <div class="border-t border-border flex-shrink-0">
                      <SubmitBar
                        feedback={feedback()}
                        setFeedback={setFeedback}
                        submitting={submitting()}
                        submitError={submitError()}
                        canSubmit={canSubmit()}
                        result={result}
                        onSubmit={requestSubmit}
                        autoCloseCountdown={autoCloseCountdown()}
                      />
                    </div>
                  </div>
                </Show>
              </div>
            </Show>
          </div>
        )}
      </Show>

      <Dialog
        open={pendingVerdict() !== null}
        onClose={() => setPendingVerdict(null)}
        title={`Discard unsent ${draftCommentFiles().size === 1 ? "comment" : "comments"}?`}
      >
        <div class="space-y-4">
          <p class="m-0 text-sm leading-6 text-text-muted">
            You have {draftCommentFiles().size} unsent inline{" "}
            {draftCommentFiles().size === 1 ? "comment" : "comments"}. Submitting this review will
            discard {draftCommentFiles().size === 1 ? "it" : "them"}.
          </p>
          <div class="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              autofocus
              onClick={() => setPendingVerdict(null)}
            >
              Keep editing
            </Button>
            <Button type="button" variant="danger" size="sm" onClick={confirmSubmit}>
              {pendingVerdict() ? "Approve anyway" : "Request changes anyway"}
            </Button>
          </div>
        </div>
      </Dialog>

      <SelectionNoteComposer
        composer={composer}
        isDiffSession={isDiffSession()}
        setComposerRef={(element) => {
          composerRef = element;
        }}
      />
    </div>
  );
}
