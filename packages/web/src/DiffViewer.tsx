import { SVGSpriteSheet, Virtualizer, type FileDiffMetadata } from "@pierre/diffs";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import { replaceEqualDeep } from "@tanstack/solid-query";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
} from "solid-js";

import { TextInput } from "./design-system";
import { FileDiffView } from "./diff/FileDiffView";
import type { DiffSettings, PRComment } from "./diff/types";
import type { SelectedSource } from "./lib/ask-ai-selection";
import { DEFAULT_SEARCH_MATCH_LIMIT, searchDiffFiles } from "./lib/diff-search";
import type { FindingCommentRequest } from "./lib/finding-comment";
import {
  groupGithubDiffViewsByFile,
  type GithubDiffComment,
  type GithubDiscussionLocation,
} from "./lib/github-comment-views";
import type { BrowserGithubOperation } from "./lib/github-outbox";
import type { GithubCommentView, GithubThreadView } from "./lib/github-outbox-projection";
import { parsePatchFilesCached } from "./lib/parse-patch-cache";
import type { SelectionBubbleAnchor } from "./lib/selection-bubble";
import type { Annotation } from "./utils/parseReviewTokens";

// Re-export types for convenience
export type { DiffSettings, PRComment } from "./diff/types";
export { DEFAULT_DIFF_SETTINGS } from "./diff/types";

// Helper to create a consistent file ID for scroll targeting
export function getFileElementId(fileName: string): string {
  return `file-${encodeURIComponent(fileName)}`;
}

export interface DiffCommentDraft {
  draftKey?: string;
  expectedHeadSha?: string;
  replacesOperationId?: string;
  filePath: string;
  line: number;
  side: "LEFT" | "RIGHT";
  body: string;
  startLine?: number;
  endLine?: number;
}

interface Props {
  githubComments?: GithubCommentView[];
  allGithubComments?: GithubCommentView[];
  githubOutsideCommentsByFile?: Map<string, GithubCommentView[]>;
  onOutsideThreadSource?: (location: GithubDiscussionLocation) => void;
  githubThreads?: GithubThreadView[];
  githubOperations?: BrowserGithubOperation[];
  findingComment?: FindingCommentRequest | null;
  commentHeadSha?: string | null;
  canStartInlineComment?: () => boolean;
  commentToMove?: { operationId: string; body: string };
  onAskAi?: (selection: SelectedSource, anchor: SelectionBubbleAnchor) => void;
  askEditorOpen?: boolean;
  selectionScope?: string;
  selectionClearToken?: number;
  commitScope?: boolean;
  rawDiff: string;
  parsedFiles?: FileDiffMetadata[];
  comments: PRComment[];
  aiAnnotations?: Annotation[];
  loadingComments?: boolean;
  onAddComment: (draft: DiffCommentDraft) => Promise<unknown>;
  onReplyToComment: (commentId: number, body: string, draftKey?: string) => Promise<unknown>;
  onEditComment: (
    commentId: number,
    body: string,
    draftKey?: string,
    expectedBody?: string,
  ) => Promise<unknown>;
  onDeleteComment: (commentId: number) => Promise<unknown>;
  onResolveThread?: (threadId: string, resolved: boolean) => Promise<unknown>;
  onDismissAiAnnotation?: (annotationId: string) => void;
  onCreateFindingComment?: (annotation: Annotation) => void;
  onAskAboutAnnotation?: (annotation: Annotation) => void;
  onCommentDraftChange?: (filePath: string, hasDraft: boolean) => void;
  settings: DiffSettings;
  onFilesLoaded?: (files: FileDiffMetadata[]) => void;
  fileOrder?: string[] | null;
  highlightedLine?: { file: string; line: number; side?: "LEFT" | "RIGHT" } | null;
  repoOwner?: string | null;
  repoName?: string | null;
  readFiles?: Set<string>;
  onToggleRead?: (fileName: string) => void;
  /** Session ID for fetching full file contents from local repo context when available */
  sessionId?: string | null;
  /** Current diff variant ID for local/manual session expansion */
  variantId?: string | null;
  /** PR URL fallback for fetching full file contents (expand unchanged lines) */
  prUrl?: string | null;
  /** Scroll container used by the line virtualizer. */
  scrollContainer?: HTMLElement;
  onSearchNavigate?: (fileName: string, line?: number, side?: "LEFT" | "RIGHT") => void;
  /** Reading diffs are source-derived navigation aids, not commentable patches. */
  readOnly?: boolean;
}

let sharedWorkerPool: WorkerPoolManager | undefined;

function getSharedWorkerPool(options: {
  theme: DiffSettings["theme"];
  lineDiffType: DiffSettings["lineDiffType"];
}): WorkerPoolManager {
  if (!sharedWorkerPool) {
    sharedWorkerPool = new WorkerPoolManager(
      {
        workerFactory: () =>
          new Worker(new URL("./diff/highlight-worker.ts", import.meta.url), { type: "module" }),
        poolSize: Math.min(4, Math.max(1, (navigator.hardwareConcurrency ?? 2) - 1)),
      },
      options,
    );
  } else {
    void sharedWorkerPool.setRenderOptions(options);
  }
  return sharedWorkerPool;
}

export function DiffViewer(props: Props) {
  const [phone, setPhone] = createSignal(window.matchMedia("(max-width: 639px)").matches);
  onMount(() => {
    const media = window.matchMedia("(max-width: 639px)");
    const update = () => setPhone(media.matches);
    media.addEventListener("change", update);
    onCleanup(() => media.removeEventListener("change", update));
  });
  // Preserve desktop preferences. Two code columns are unreadable on a phone.
  const displaySettings = createMemo(() =>
    phone()
      ? { ...props.settings, diffStyle: "unified" as const, overflow: "wrap" as const }
      : props.settings,
  );
  let viewerRef: HTMLDivElement | undefined;
  let searchInputRef: HTMLInputElement | undefined;
  let toolbarRef: HTMLDivElement | undefined;
  let disposed = false;
  const virtualizer = new Virtualizer();
  const workerPool = getSharedWorkerPool({
    theme: props.settings.theme,
    lineDiffType: props.settings.lineDiffType,
  });
  createEffect(
    on(
      () => [props.settings.theme, props.settings.lineDiffType] as const,
      ([theme, lineDiffType]) => {
        void workerPool.setRenderOptions({ theme, lineDiffType });
      },
      { defer: true },
    ),
  );
  const [searchQuery, setSearchQuery] = createSignal("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = createSignal("");
  const [selectedMatch, setSelectedMatch] = createSignal(-1);
  const [toolbarHeight, setToolbarHeight] = createSignal(0);

  let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const query = searchQuery();
    clearTimeout(searchDebounceTimer);
    if (!query.trim()) {
      setDebouncedSearchQuery("");
      return;
    }
    searchDebounceTimer = setTimeout(() => {
      setDebouncedSearchQuery(query);
    }, 120);
  });

  onMount(() => {
    virtualizer.setup(props.scrollContainer ?? document, viewerRef);

    const toolbar = toolbarRef;
    if (!toolbar) return;
    const measure = () => setToolbarHeight(toolbar.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    onCleanup(() => observer.disconnect());
  });

  onCleanup(() => {
    disposed = true;
    clearTimeout(searchDebounceTimer);
    virtualizer.cleanUp();
  });

  // Parse files from diff
  const parsedFiles = createMemo(() => {
    const allFiles = props.parsedFiles ?? parsePatchFilesCached(props.rawDiff);
    // Notify parent about files when they change
    props.onFilesLoaded?.(allFiles);
    return allFiles;
  });

  // Order files according to fileOrder if provided
  const files = createMemo(() => {
    const order = props.fileOrder;
    const allFiles = parsedFiles();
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

  createEffect(
    on(
      files,
      () => {
        // Moving keyed files preserves editors but does not resize the viewer.
        // Wait for DOM movement and the caller's scroll-anchor restoration, then
        // refresh retained virtual offsets and the viewport before the next paint.
        queueMicrotask(() =>
          queueMicrotask(() => {
            if (!disposed) virtualizer.refresh();
          }),
        );
      },
      { defer: true },
    ),
  );

  const commentsByFile = createMemo(() => {
    const map = new Map<string, PRComment[]>();
    for (const c of props.comments) {
      const list = map.get(c.path);
      if (list) list.push(c);
      else map.set(c.path, [c]);
    }
    return map;
  });

  const aiAnnotationsByFile = createMemo(() => {
    const map = new Map<string, Annotation[]>();
    const list = props.aiAnnotations ?? [];
    for (const a of list) {
      const existing = map.get(a.file);
      if (existing) existing.push(a);
      else map.set(a.file, [a]);
    }
    return map;
  });

  const githubDiffByFile = createMemo(() =>
    groupGithubDiffViewsByFile(
      props.commitScope ? [] : props.githubComments,
      props.githubThreads,
      props.githubOperations,
      props.commentHeadSha,
    ),
  );

  const searchMatches = createMemo(() => searchDiffFiles(files(), debouncedSearchQuery()));

  createEffect(() => {
    debouncedSearchQuery();
    setSelectedMatch(-1);
  });

  const firstVisibleSearchMatch = (matches: ReturnType<typeof searchMatches>) => {
    const scrollContainer = props.scrollContainer;
    if (!scrollContainer) return 0;

    const matchesByFile = new Map<
      string,
      Array<{ match: (typeof matches)[number]; index: number }>
    >();
    for (let index = 0; index < matches.length; index++) {
      const match = matches[index]!;
      const list = matchesByFile.get(match.fileName);
      if (list) list.push({ match, index });
      else matchesByFile.set(match.fileName, [{ match, index }]);
    }

    const scrollBounds = scrollContainer.getBoundingClientRect();
    for (const file of files()) {
      const fileMatches = matchesByFile.get(file.name);
      if (!fileMatches || fileMatches.length === 0) continue;

      const fileElement = document.getElementById(getFileElementId(file.name));
      if (!fileElement || fileElement.getBoundingClientRect().bottom <= scrollBounds.top) continue;

      const diffContainer = fileElement.querySelector("diffs-container");
      const visibleLine = Array.from(
        diffContainer?.shadowRoot?.querySelectorAll<HTMLElement>("[data-line]") ?? [],
      ).find((line) => line.getBoundingClientRect().bottom > scrollBounds.top);
      const lineNumber = Number.parseInt(visibleLine?.dataset.line ?? "", 10);
      return (
        fileMatches.find(
          ({ match }) =>
            match.line === undefined || Number.isNaN(lineNumber) || match.line >= lineNumber,
        )?.index ?? fileMatches[0]!.index
      );
    }

    return 0;
  };

  const selectSearchMatch = (index: number) => {
    if (debouncedSearchQuery() !== searchQuery()) {
      clearTimeout(searchDebounceTimer);
      setDebouncedSearchQuery(searchQuery());
    }
    const matches = searchMatches();
    if (matches.length === 0) return;

    const nextIndex =
      selectedMatch() === -1
        ? firstVisibleSearchMatch(matches)
        : (index + matches.length) % matches.length;
    setSelectedMatch(nextIndex);
    const match = matches[nextIndex];
    props.onSearchNavigate?.(match.fileName, match.line, match.side);
  };

  const activeSearchResult = createMemo(() => searchMatches()[selectedMatch()]);

  const activeSearchMatch = createMemo(() => {
    const match = activeSearchResult();
    return match?.line === undefined
      ? undefined
      : { line: match.line, side: match.side!, query: debouncedSearchQuery() };
  });

  onMount(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (viewerRef?.closest("[inert]")) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        searchInputRef?.focus();
        searchInputRef?.select();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    onCleanup(() => window.removeEventListener("keydown", handleKeyDown));
  });

  return (
    <div
      ref={(element) => {
        viewerRef = element;
      }}
      class="pt-3"
      style={{ "--diff-toolbar-height": `${toolbarHeight()}px` }}
    >
      <div innerHTML={SVGSpriteSheet} style="display:none" />

      <div
        ref={(element) => {
          toolbarRef = element;
        }}
        class="sticky top-0 z-20 -mt-3 mb-3 flex flex-wrap items-center gap-2 border-b border-border bg-bg-surface py-1 px-2"
      >
        <div class="w-52 max-w-full shrink-0">
          <TextInput
            size="sm"
            ref={(element) => {
              searchInputRef = element;
            }}
            type="search"
            value={searchQuery()}
            onInput={(event) => setSearchQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                selectSearchMatch(selectedMatch() + (event.shiftKey ? -1 : 1));
              }
            }}
            placeholder="Search diff..."
            aria-label="Search diff"
            class="font-mono"
          />
        </div>
        <Show when={searchQuery().trim()}>
          <span class="text-xs text-text-faint">
            {searchMatches().length === 0
              ? "No matches"
              : selectedMatch() === -1
                ? `${searchMatches().length}${searchMatches().length >= DEFAULT_SEARCH_MATCH_LIMIT ? "+" : ""} matches`
                : `${selectedMatch() + 1} of ${searchMatches().length}${searchMatches().length >= DEFAULT_SEARCH_MATCH_LIMIT ? "+" : ""}`}
          </span>
          <Show when={searchMatches().length > 0}>
            <button
              type="button"
              onClick={() => selectSearchMatch(selectedMatch() - 1)}
              class="px-1.5 py-0.5 border border-border text-xs text-text-muted hover:text-text hover:bg-bg-elevated"
              aria-label="Previous search result"
            >
              Prev
            </button>
            <button
              type="button"
              onClick={() => selectSearchMatch(selectedMatch() + 1)}
              class="px-1.5 py-0.5 border border-border text-xs text-text-muted hover:text-text hover:bg-bg-elevated"
              aria-label="Next search result"
            >
              Next
            </button>
          </Show>
        </Show>
      </div>

      <Show when={props.loadingComments}>
        <div class="mb-3 px-2.5 py-1.5 border border-accent/35 bg-accent/10">
          <div class="flex items-center gap-2 text-accent text-sm">
            <span class="inline-block animate-pulse">●</span>
            <span>Loading comments</span>
          </div>
        </div>
      </Show>

      {/* File count header */}
      <div class="mb-3 text-sm text-text-muted">
        {files().length} file{files().length !== 1 ? "s" : ""} changed
      </div>

      <div class="diff-viewer flex flex-col gap-3">
        <For each={files()}>
          {(file, index) => {
            const highlightLine = () => {
              const hl = props.highlightedLine;
              if (hl && hl.file === file.name) {
                return { line: hl.line, side: hl.side };
              }
              return undefined;
            };
            // Keep unchanged cards idle on polls. Undefined enables legacy comments.
            const fileGithubComments = createMemo<GithubDiffComment[] | undefined>((previous) =>
              props.githubComments === undefined
                ? undefined
                : replaceEqualDeep(
                    previous,
                    githubDiffByFile().commentsByFile.get(file.name) ?? [],
                  ),
            );
            const fileGithubThreads = createMemo<GithubThreadView[] | undefined>((previous) =>
              props.githubThreads === undefined
                ? undefined
                : replaceEqualDeep(previous, githubDiffByFile().threadsByFile.get(file.name) ?? []),
            );
            const fileGithubOutsideComments = createMemo<GithubCommentView[] | undefined>(
              (previous) => {
                const next = props.githubOutsideCommentsByFile?.get(file.name);
                return next ? replaceEqualDeep(previous, next) : undefined;
              },
            );
            const fileComments = createMemo<PRComment[]>((previous) =>
              replaceEqualDeep(previous, commentsByFile().get(file.name) ?? []),
            );
            const fileAiAnnotations = createMemo<Annotation[]>((previous) =>
              replaceEqualDeep(previous, aiAnnotationsByFile().get(file.name) ?? []),
            );
            const fileSearchMatch = () =>
              activeSearchResult()?.fileName === file.name ? activeSearchMatch() : undefined;

            return (
              <div
                id={getFileElementId(file.name)}
                class="transition-[outline,box-shadow]"
                style={{ "scroll-margin-top": "var(--diff-toolbar-height, 3rem)" }}
                classList={{
                  "outline-2 outline-offset-2 outline-yellow-400 shadow-[0_0_0_3px_rgb(250_204_21_/_20%)]":
                    activeSearchResult()?.fileName === file.name &&
                    activeSearchResult()?.line === undefined,
                }}
              >
                <FileDiffView
                  githubOperations={props.githubOperations}
                  githubComments={fileGithubComments()}
                  githubThreads={fileGithubThreads()}
                  githubOutsideComments={fileGithubOutsideComments()}
                  allGithubComments={props.allGithubComments ?? props.githubComments}
                  allGithubThreads={props.githubThreads}
                  onOutsideThreadSource={props.onOutsideThreadSource}
                  findingComment={
                    props.findingComment?.filePath === file.name ? props.findingComment : undefined
                  }
                  commentHeadSha={props.commentHeadSha}
                  canStartInlineComment={props.canStartInlineComment}
                  commentToMove={props.commentToMove}
                  onAskAi={props.onAskAi}
                  askEditorOpen={props.askEditorOpen}
                  selectionScope={props.selectionScope}
                  selectionClearToken={props.selectionClearToken}
                  commitScope={props.commitScope}
                  workerPool={workerPool}
                  file={file}
                  comments={fileComments()}
                  aiAnnotations={fileAiAnnotations()}
                  onAddComment={(draft) =>
                    props.onAddComment({
                      ...draft,
                      filePath: file.name,
                    })
                  }
                  onReplyToComment={props.onReplyToComment}
                  onEditComment={props.onEditComment}
                  onDeleteComment={props.onDeleteComment}
                  onResolveThread={props.onResolveThread}
                  onDismissAiAnnotation={props.onDismissAiAnnotation}
                  onCreateFindingComment={props.onCreateFindingComment}
                  onAskAboutAnnotation={props.onAskAboutAnnotation}
                  onCommentDraftChange={(hasDraft) =>
                    props.onCommentDraftChange?.(file.name, hasDraft)
                  }
                  settings={displaySettings()}
                  highlightedLine={highlightLine()}
                  repoOwner={props.repoOwner}
                  repoName={props.repoName}
                  isRead={props.readFiles?.has(file.name)}
                  onToggleRead={
                    props.onToggleRead ? () => props.onToggleRead!(file.name) : undefined
                  }
                  sessionId={props.sessionId}
                  variantId={props.variantId}
                  prUrl={props.prUrl}
                  virtualizer={virtualizer}
                  scrollContainer={props.scrollContainer}
                  activeSearchMatch={fileSearchMatch()}
                  lazyMount={index() >= 2}
                  readOnly={props.readOnly}
                />
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
