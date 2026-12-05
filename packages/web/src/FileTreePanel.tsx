import type { FileDiffMetadata } from "@pierre/diffs";
import { createSignal, createMemo, For, Show } from "solid-js";

import { TextInput } from "./design-system";
import { CheckIcon } from "./icons/check-icon";
import { CircleIcon } from "./icons/circle-icon";
import { ListOrderIcon } from "./icons/list-order-icon";
import { hasDiffChanges, getFileDiffStats, getTotalDiffStats } from "./lib/diff-stats";

interface FileTreePanelProps {
  files: FileDiffMetadata[];
  onFileSelect: (fileName: string) => void;
  reviewOrder?: string[] | null;
  readFiles?: Set<string>;
  onToggleRead?: (fileName: string) => void;
}

interface TreeNode {
  name: string;
  path: string;
  isFolder: boolean;
  children: TreeNode[];
  file?: FileDiffMetadata;
}

function buildTree(files: FileDiffMetadata[]): TreeNode[] {
  const root: TreeNode[] = [];
  const childrenMaps = new WeakMap<TreeNode[], Map<string, TreeNode>>();
  const getLevelMap = (level: TreeNode[]) => {
    let map = childrenMaps.get(level);
    if (!map) {
      map = new Map();
      childrenMaps.set(level, map);
    }
    return map;
  };

  for (const file of files) {
    const parts = file.name.split("/");
    let currentLevel = root;
    let currentPath = "";

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      currentPath = currentPath ? `${currentPath}/${part}` : part;

      const levelMap = getLevelMap(currentLevel);
      let existing = levelMap.get(part);

      if (!existing) {
        existing = {
          name: part,
          path: currentPath,
          isFolder: !isLast,
          children: [],
          file: isLast ? file : undefined,
        };
        currentLevel.push(existing);
        levelMap.set(part, existing);
      }

      if (!isLast) {
        currentLevel = existing.children;
      }
    }
  }

  // Sort: folders first, then alphabetically
  const sortNodes = (nodes: TreeNode[]): TreeNode[] => {
    return nodes
      .map((n) => ({ ...n, children: sortNodes(n.children) }))
      .sort((a, b) => {
        if (a.isFolder && !b.isFolder) return -1;
        if (!a.isFolder && b.isFolder) return 1;
        return a.name.localeCompare(b.name);
      });
  };

  return sortNodes(root);
}

function getMatchingPaths(files: FileDiffMetadata[], query: string): Set<string> {
  const matches = new Set<string>();
  const lowerQuery = query.toLowerCase();

  for (const file of files) {
    if (file.name.toLowerCase().includes(lowerQuery)) {
      // Add the file path and all its ancestor paths
      const parts = file.name.split("/");
      let path = "";
      for (const part of parts) {
        path = path ? `${path}/${part}` : part;
        matches.add(path);
      }
    }
  }

  return matches;
}

function DiffStatBadge(props: { file: FileDiffMetadata }) {
  const stats = createMemo(() => getFileDiffStats(props.file));
  return (
    <Show when={hasDiffChanges(stats())}>
      <span class="flex items-center gap-1 font-mono text-[0.625rem] leading-none tabular-nums shrink-0">
        <span class="text-success">+{stats().additions}</span>
        <span class="text-error">−{stats().deletions}</span>
      </span>
    </Show>
  );
}

function FileStatusIndicator(props: { type: FileDiffMetadata["type"] }) {
  const indicator = () => {
    switch (props.type) {
      case "new":
        return { char: "+", class: "text-success" };
      case "deleted":
        return { char: "−", class: "text-error" };
      default:
        return { char: "~", class: "text-accent" };
    }
  };

  return <span class={`text-base w-3 text-center ${indicator().class}`}>{indicator().char}</span>;
}

function TreeNodeView(props: {
  node: TreeNode;
  depth: number;
  expandedFolders: Set<string>;
  onToggleFolder: (path: string) => void;
  onFileSelect: (fileName: string) => void;
  matchingPaths: Set<string> | null;
  readFiles?: Set<string>;
  onToggleRead?: (fileName: string) => void;
}) {
  const isExpanded = () => props.expandedFolders.has(props.node.path);
  const isVisible = () => !props.matchingPaths || props.matchingPaths.has(props.node.path);
  const isRead = () => props.readFiles?.has(props.node.file?.name ?? "") ?? false;

  return (
    <Show when={isVisible()}>
      <div>
        {props.node.isFolder ? (
          <>
            <button
              type="button"
              onClick={() => props.onToggleFolder(props.node.path)}
              class="w-full flex items-center gap-1 px-2 py-0.5 hover:bg-bg-elevated text-left text-xs group transition-colors"
              style={{ "padding-left": `${props.depth * 10 + 8}px` }}
            >
              <span
                class="text-text-faint text-[0.5625rem] transition-transform w-3 text-center"
                classList={{ "rotate-90": isExpanded() }}
              >
                ▶
              </span>
              <span class="text-text-faint group-hover:text-text-muted truncate font-mono">
                {props.node.name}
              </span>
            </button>
            <Show when={isExpanded()}>
              <For each={props.node.children}>
                {(child) => (
                  <TreeNodeView
                    node={child}
                    depth={props.depth + 1}
                    expandedFolders={props.expandedFolders}
                    onToggleFolder={props.onToggleFolder}
                    onFileSelect={props.onFileSelect}
                    matchingPaths={props.matchingPaths}
                    readFiles={props.readFiles}
                    onToggleRead={props.onToggleRead}
                  />
                )}
              </For>
            </Show>
          </>
        ) : (
          <div class="flex items-stretch hover:bg-bg-elevated group transition-colors">
            <button
              type="button"
              onClick={() => props.onFileSelect(props.node.file!.name)}
              class="min-w-0 flex-1 flex items-center gap-1.5 px-2 py-0.5 text-left text-xs"
              style={{ "padding-left": `${props.depth * 10 + 8}px` }}
              classList={{ "opacity-60": isRead() }}
            >
              <FileStatusIndicator type={props.node.file!.type} />
              <span
                class="flex-1 truncate font-mono"
                classList={{
                  "text-text-muted group-hover:text-text": !isRead(),
                  "text-text-faint": isRead(),
                }}
              >
                {props.node.name}
              </span>
              <DiffStatBadge file={props.node.file!} />
            </button>
            <Show when={props.onToggleRead}>
              <button
                type="button"
                role="checkbox"
                aria-checked={isRead()}
                aria-label={`Viewed ${props.node.name}`}
                onClick={() => props.onToggleRead?.(props.node.file!.name)}
                class="flex w-7 shrink-0 items-center justify-center text-text-faint opacity-50 hover:text-text hover:opacity-100 group-hover:opacity-100"
                classList={{ "!opacity-100": isRead() }}
                title={isRead() ? "Mark as unread" : "Mark as viewed"}
              >
                <Show when={isRead()} fallback={<CircleIcon size={12} />}>
                  <CheckIcon size={12} class="text-success" />
                </Show>
              </button>
            </Show>
          </div>
        )}
      </div>
    </Show>
  );
}

// Collect all folder paths from the tree
function getAllFolderPaths(nodes: TreeNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.isFolder) {
      paths.push(node.path);
      paths.push(...getAllFolderPaths(node.children));
    }
  }
  return paths;
}

export function FileTreePanel(props: FileTreePanelProps) {
  const [searchQuery, setSearchQuery] = createSignal("");
  const [manuallyCollapsed, setManuallyCollapsed] = createSignal<Set<string>>(new Set());

  const tree = createMemo(() => buildTree(props.files));

  const totals = createMemo(() => getTotalDiffStats(props.files));

  const matchingPaths = createMemo(() => {
    const query = searchQuery().trim();
    if (!query) return null;
    return getMatchingPaths(props.files, query);
  });

  const allFolderPaths = createMemo(() => getAllFolderPaths(tree()));

  // All folders expanded by default, minus manually collapsed ones
  // When searching, force expand all matching folders
  const effectiveExpandedFolders = createMemo(() => {
    const matching = matchingPaths();

    if (matching) {
      // When searching, expand all folders that are in the matching paths
      const expanded = new Set<string>();
      for (const path of matching) {
        const parts = path.split("/");
        let parentPath = "";
        for (let i = 0; i < parts.length - 1; i++) {
          parentPath = parentPath ? `${parentPath}/${parts[i]}` : parts[i];
          expanded.add(parentPath);
        }
      }
      return expanded;
    }

    // Default: all folders expanded, minus manually collapsed
    const collapsed = manuallyCollapsed();
    const expanded = new Set<string>();
    for (const folder of allFolderPaths()) {
      if (!collapsed.has(folder)) {
        expanded.add(folder);
      }
    }
    return expanded;
  });

  const toggleFolder = (path: string) => {
    // Only allow manual toggle when not searching
    if (matchingPaths()) return;

    setManuallyCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  return (
    <div class="h-full w-[220px] shrink-0 border-l border-border flex flex-col bg-bg-surface">
      {/* Panel Header */}
      <div class="px-2 py-2 border-b border-border">
        <TextInput
          size="sm"
          aria-label="Filter changed files"
          type="search"
          value={searchQuery()}
          onInput={(e) => setSearchQuery(e.currentTarget.value)}
          placeholder="Filter files…"
          class="w-full px-2 py-1 bg-bg border border-border text-xs text-text placeholder:text-text-faint hover:border-text-faint focus:border-accent font-mono"
        />
      </div>

      {/* AI Order indicator */}
      <Show when={props.reviewOrder && props.reviewOrder.length > 0}>
        <div class="px-2 py-1.5 border-b border-accent/30 bg-accent/5">
          <div class="flex items-center gap-1.5 text-base text-accent">
            <ListOrderIcon size={10} />
            <span>AI review order applied</span>
          </div>
        </div>
      </Show>

      {/* File Tree */}
      <div class="flex-1 overflow-y-auto py-1">
        <For each={tree()}>
          {(node) => (
            <TreeNodeView
              node={node}
              depth={0}
              expandedFolders={effectiveExpandedFolders()}
              onToggleFolder={toggleFolder}
              onFileSelect={props.onFileSelect}
              matchingPaths={matchingPaths()}
              readFiles={props.readFiles}
              onToggleRead={props.onToggleRead}
            />
          )}
        </For>
      </div>

      {/* Footer Stats */}
      <div class="px-3 py-1.5 border-t border-border text-xs text-text-faint flex items-center justify-between gap-2">
        <span class="shrink-0">
          {props.files.length} file{props.files.length !== 1 ? "s" : ""}
        </span>
        <span class="flex items-center gap-2 min-w-0">
          <Show when={hasDiffChanges(totals())}>
            <span class="font-mono tabular-nums whitespace-nowrap">
              <span class="text-success">+{totals().additions}</span>{" "}
              <span class="text-error">−{totals().deletions}</span>
            </span>
          </Show>
          <Show when={props.readFiles && props.readFiles.size > 0}>
            <span class="text-success whitespace-nowrap">
              {props.readFiles!.size}/{props.files.length} read
            </span>
          </Show>
        </span>
      </div>
    </div>
  );
}
