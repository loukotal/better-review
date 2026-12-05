import { A, useSearchParams } from "@solidjs/router";
import { useQuery } from "@tanstack/solid-query";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  type Component,
} from "solid-js";

import { ReviewSettings } from "../components/ReviewSettings";
import { ThemeToggle } from "../components/ThemeToggle";
import { Badge, Button, Select, TextInput } from "../design-system";
import { SpinnerIcon } from "../icons/spinner-icon";
import { parseMarkdown } from "../lib/markdown";
import { api, queryClient, queryKeys } from "../lib/query";
import { ItemDetailPanel } from "./kanban/ItemDetailPanel";
import {
  formatResetAt,
  parseRepositoryContext,
  type KanbanCardStyle,
  type QueuedMove,
} from "./kanban/kanban-helpers";
import { KanbanCard } from "./kanban/KanbanCard";
import { useProjectMoves } from "./kanban/useProjectMoves";

const KanbanPage: Component = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const ownerFromUrl = () => {
    const raw = searchParams.owner;
    if (typeof raw === "string" && raw.trim().length > 0) {
      return raw.trim();
    }
    return "@me";
  };

  const [ownerInput, setOwnerInput] = createSignal(ownerFromUrl());
  const [owner, setOwner] = createSignal(ownerFromUrl());
  const [selectedProjectNumber, setSelectedProjectNumber] = createSignal<number | null>(null);
  const [dragOverColumn, setDragOverColumn] = createSignal<string | null>(null);
  const [selectedRepo, setSelectedRepo] = createSignal("");
  const [selectedAssignee, setSelectedAssignee] = createSignal("");
  const [targetWeekFilter, setTargetWeekFilter] = createSignal<"all" | "lte-next">("all");
  const [cardStyle, setCardStyle] = createSignal<KanbanCardStyle>("readable");
  const [showFilters, setShowFilters] = createSignal(false);
  const [selectedItemId, setSelectedItemId] = createSignal<string | null>(null);
  const [pendingMoves, setPendingMoves] = createSignal<QueuedMove[]>([]);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(() => {
    const nextOwner = ownerFromUrl();
    if (nextOwner === owner()) return;

    setOwner(nextOwner);
    setOwnerInput(nextOwner);
    setSelectedProjectNumber(null);
    setSelectedRepo("");
    setSelectedAssignee("");
    setSelectedItemId(null);
    setPendingMoves([]);
    setError(null);
  });

  const projectsQuery = useQuery(() => ({
    queryKey: queryKeys.projects.list(owner()),
    queryFn: ({ signal }) => api.fetchProjects(owner(), signal),
    retry: false,
  }));

  const projectsError = createMemo(() => {
    const queryError = projectsQuery.error;
    if (!queryError) return null;
    return queryError instanceof Error ? queryError.message : String(queryError);
  });

  const quotaQuery = useQuery(() => ({
    queryKey: queryKeys.projects.rateLimit,
    queryFn: ({ signal }) => api.fetchProjectsGraphqlRateLimit(signal),
    refetchInterval: pendingMoves().length > 0 ? 5000 : 15000,
    refetchIntervalInBackground: false,
  }));

  createEffect(() => {
    const projects = projectsQuery.data ?? [];
    if (projects.length === 0) {
      setSelectedProjectNumber(null);
      return;
    }

    const current = selectedProjectNumber();
    if (current !== null && projects.some((project) => project.number === current)) {
      return;
    }

    const firstOpen = projects.find((project) => !project.closed);
    setSelectedProjectNumber(firstOpen?.number ?? projects[0].number);
  });

  const selectedProject = createMemo(() => {
    const number = selectedProjectNumber();
    return (projectsQuery.data ?? []).find((project) => project.number === number) ?? null;
  });

  const boardItemQuery = createMemo(() =>
    targetWeekFilter() === "lte-next" ? "target-week:<=@next" : undefined,
  );

  const boardQuery = useQuery(() => ({
    enabled: selectedProjectNumber() !== null,
    queryKey: queryKeys.projects.board(owner(), selectedProjectNumber() ?? -1, boardItemQuery()),
    queryFn: ({ signal }) =>
      api.fetchProjectBoard(owner(), selectedProjectNumber()!, signal, boardItemQuery()),
  }));

  const repoOptions = createMemo(() => {
    const board = boardQuery.data;
    if (!board) return [] as string[];

    const repos = new Set<string>();
    for (const column of board.columns) {
      for (const item of column.items) {
        if (item.content?.repository) {
          repos.add(item.content.repository);
        }
      }
    }

    return [...repos].sort();
  });

  const assigneeOptions = createMemo(() => {
    const board = boardQuery.data;
    if (!board) return [] as string[];

    const assignees = new Set<string>();
    for (const column of board.columns) {
      for (const item of column.items) {
        for (const assignee of item.assignees ?? []) {
          assignees.add(assignee);
        }
      }
    }

    return [...assignees].sort((a, b) => a.localeCompare(b));
  });

  createEffect(() => {
    const current = selectedRepo();
    if (!current) return;
    const repos = repoOptions();
    if (!repos.includes(current)) {
      setSelectedRepo("");
    }
  });

  createEffect(() => {
    const current = selectedAssignee();
    if (!current) return;
    const assignees = assigneeOptions();
    if (!assignees.includes(current)) {
      setSelectedAssignee("");
    }
  });

  const visibleColumns = createMemo(() => {
    const board = boardQuery.data;
    if (!board) return [];

    const repo = selectedRepo();
    const assignee = selectedAssignee();

    return board.columns.map((column) => ({
      ...column,
      items: column.items.filter((item) => {
        if (repo && item.content?.repository !== repo) return false;
        if (assignee && !(item.assignees ?? []).includes(assignee)) return false;
        return true;
      }),
    }));
  });

  const hasActiveSecondaryFilters = createMemo(
    () =>
      selectedRepo().length > 0 ||
      selectedAssignee().length > 0 ||
      targetWeekFilter() !== "all" ||
      cardStyle() !== "readable" ||
      pendingMoves().length > 0,
  );

  const allBoardItems = createMemo(
    () => boardQuery.data?.columns.flatMap((column) => column.items) ?? [],
  );

  const selectedItem = createMemo(() => {
    const itemId = selectedItemId();
    if (!itemId) return null;
    return allBoardItems().find((item) => item.id === itemId) ?? null;
  });

  const selectedItemBodyHtml = createMemo(() => {
    const item = selectedItem();
    const body = item?.content?.body?.trim();
    if (!body) return "";

    const context = parseRepositoryContext(item?.content?.repository);
    return parseMarkdown(body, context);
  });

  createEffect(() => {
    const itemId = selectedItemId();
    if (!itemId) return;
    if (!selectedItem()) {
      setSelectedItemId(null);
    }
  });

  const cardStyleConfig = createMemo(() => {
    const style = cardStyle();
    if (style === "compact") {
      return {
        cardVariant: "subtle" as const,
        padding: "sm" as const,
        rootClass: "space-y-1.5",
        headerClass: "",
        titleClass: "text-[0.8125rem] leading-snug",
        metaClass: "text-[0.6875rem] text-text-faint flex items-center gap-1.5 flex-wrap",
        footerClass: "",
      };
    }

    if (style === "split") {
      return {
        cardVariant: "outline" as const,
        padding: "md" as const,
        rootClass: "space-y-2",
        headerClass: "pb-2 border-b border-border/70",
        titleClass: "text-sm leading-snug",
        metaClass: "text-xs text-text-faint flex items-center gap-2 flex-wrap",
        footerClass: "pt-2 border-t border-border/70",
      };
    }

    return {
      cardVariant: "raised" as const,
      padding: "md" as const,
      rootClass: "space-y-2.5",
      headerClass: "",
      titleClass: "text-sm font-medium leading-snug",
      metaClass: "text-xs text-text-faint flex items-center gap-2 flex-wrap",
      footerClass: "",
    };
  });

  const refreshBoard = async () => {
    const number = selectedProjectNumber();
    if (number === null) return;
    await queryClient.invalidateQueries({
      queryKey: queryKeys.projects.board(owner(), number, boardItemQuery()),
    });
  };

  const graphqlRemaining = createMemo(() => quotaQuery.data?.remaining ?? null);
  const graphqlResetLabel = createMemo(() => formatResetAt(quotaQuery.data?.resetAt));
  const hasGraphqlQuota = createMemo(() => {
    const remaining = graphqlRemaining();
    return remaining === null ? true : remaining > 0;
  });

  const { movingItemId, moveItem } = useProjectMoves({
    owner,
    selectedProjectNumber,
    boardItemQuery,
    hasGraphqlQuota,
    pendingMoves,
    setPendingMoves,
    setError,
    setDragOverColumn,
    refetchQuota: () => quotaQuery.refetch(),
  });

  const handleDrop = async (columnId: string | null, event: DragEvent) => {
    event.preventDefault();
    const raw = event.dataTransfer?.getData("application/x-better-review-project-item");
    if (!raw) return;

    let payload: { itemId: string } | null = null;
    try {
      payload = JSON.parse(raw) as { itemId: string };
    } catch {
      payload = null;
    }
    if (!payload) return;

    const board = boardQuery.data;
    if (!board) return;

    const allItems = board.columns.flatMap((column) => column.items);
    const item = allItems.find((candidate) => candidate.id === payload.itemId);
    if (!item) return;

    await moveItem(item, columnId);
  };

  const handleOwnerSubmit = async () => {
    const nextOwner = ownerInput().trim() || "@me";
    setOwner(nextOwner);
    setSearchParams({ owner: nextOwner });
    setSelectedProjectNumber(null);
    setSelectedRepo("");
    setSelectedAssignee("");
    setSelectedItemId(null);
    setPendingMoves([]);
    setError(null);
  };

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!selectedItemId()) return;
      setSelectedItemId(null);
    };

    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });

  return (
    <div class="h-screen bg-bg text-text flex flex-col overflow-hidden">
      <header class="border-b border-border bg-bg-surface flex-shrink-0">
        <div class="px-6 py-4 space-y-3">
          <div class="flex items-center justify-between gap-4">
            <A href="/" class="flex items-center gap-2 hover:opacity-80 transition-opacity">
              <span class="text-accent text-base">●</span>
              <h1 class="text-base text-text">better-review kanban</h1>
            </A>
            <div class="flex items-center gap-4 text-sm">
              <A href="/review" class="text-text-faint hover:text-text transition-colors">
                Review
              </A>
              <ThemeToggle />
              <ReviewSettings />
            </div>
          </div>

          <div class="flex items-center gap-2 flex-wrap">
            <div class="w-44">
              <TextInput
                value={ownerInput()}
                onInput={(e) => setOwnerInput(e.currentTarget.value)}
                placeholder="@me or org"
                size="sm"
                class="font-mono"
              />
            </div>
            <Button variant="secondary" size="sm" onClick={handleOwnerSubmit}>
              Load owner
            </Button>

            <Show
              when={(projectsQuery.data ?? []).length > 0}
              fallback={
                <span class="text-sm text-text-faint">
                  No projects yet. Create one with <code>gh project create --owner @me</code>
                </span>
              }
            >
              <Select
                compact
                value={selectedProjectNumber() ?? ""}
                onChange={(e) => {
                  setSelectedProjectNumber(Number(e.currentTarget.value));
                  setSelectedRepo("");
                  setSelectedAssignee("");
                  setSelectedItemId(null);
                  setPendingMoves([]);
                }}
                class="min-w-[320px]"
              >
                <For each={projectsQuery.data ?? []}>
                  {(project) => (
                    <option value={project.number}>
                      #{project.number} {project.title}
                      {project.closed ? " (closed)" : ""}
                    </option>
                  )}
                </For>
              </Select>
            </Show>
            <Button variant="secondary" size="sm" onClick={refreshBoard}>
              Refresh board
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowFilters(!showFilters())}
              class={hasActiveSecondaryFilters() ? "border-accent/50 text-accent" : undefined}
            >
              {showFilters() ? "Hide filters" : "Filters"}
            </Button>
          </div>

          <Show when={selectedProject()}>
            {(project) => (
              <div class="flex items-center gap-2 text-sm text-text-faint">
                <Badge variant={project().closed ? "warning" : "accent"}>
                  {project().closed ? "Closed" : "Open"}
                </Badge>
                <span>{project().owner.login}</span>
                <span>•</span>
                <a
                  href={project().url}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-accent hover:underline"
                >
                  open on GitHub
                </a>
              </div>
            )}
          </Show>

          <Show when={showFilters() || hasActiveSecondaryFilters()}>
            <div class="border border-border bg-bg px-3 py-3 space-y-3">
              <div class="flex items-center gap-2 flex-wrap">
                <Select
                  compact
                  value={selectedRepo()}
                  onChange={(e) => setSelectedRepo(e.currentTarget.value)}
                  class="min-w-[260px]"
                  disabled={!boardQuery.data}
                >
                  <option value="">All repos</option>
                  <For each={repoOptions()}>{(repo) => <option value={repo}>{repo}</option>}</For>
                </Select>

                <Select
                  compact
                  value={selectedAssignee()}
                  onChange={(e) => setSelectedAssignee(e.currentTarget.value)}
                  class="min-w-[190px]"
                  disabled={!boardQuery.data}
                >
                  <option value="">All assignees</option>
                  <For each={assigneeOptions()}>
                    {(assignee) => <option value={assignee}>@{assignee}</option>}
                  </For>
                </Select>

                <Select
                  compact
                  value={targetWeekFilter()}
                  onChange={(e) => setTargetWeekFilter(e.currentTarget.value as "all" | "lte-next")}
                  class="min-w-[160px]"
                  disabled={!selectedProjectNumber()}
                >
                  <option value="all">Target week: All</option>
                  <option value="lte-next">Target week: &lt;=@next</option>
                </Select>

                <Select
                  compact
                  value={cardStyle()}
                  onChange={(e) => setCardStyle(e.currentTarget.value as KanbanCardStyle)}
                  class="min-w-[220px]"
                >
                  <option value="readable">Card style: Readable</option>
                  <option value="compact">Card style: Compact</option>
                  <option value="split">Card style: Split</option>
                </Select>

                <Button variant="secondary" size="sm" onClick={() => projectsQuery.refetch()}>
                  Refresh projects
                </Button>
              </div>

              <Show when={quotaQuery.data}>
                {(quota) => (
                  <div class="text-xs text-text-faint flex items-center gap-2 flex-wrap">
                    <span>
                      GraphQL: <span class="text-text">{quota().remaining}</span> / {quota().limit}
                    </span>
                    <Show when={graphqlResetLabel()}>
                      {(label) => (
                        <span>
                          reset ~ <span class="text-text">{label()}</span>
                        </span>
                      )}
                    </Show>
                    <Show when={pendingMoves().length > 0}>
                      <Badge variant="warning">{pendingMoves().length} queued move(s)</Badge>
                    </Show>
                  </div>
                )}
              </Show>

              <Show when={boardQuery.data?.statusField}>
                {(statusField) => (
                  <p class="text-xs text-text-faint">
                    Drag cards between columns. Field:{" "}
                    <span class="text-text">{statusField().name}</span>
                    <Show when={selectedRepo()}>
                      {(repo) => (
                        <>
                          {" "}
                          • repo: <span class="text-text font-mono">{repo()}</span>
                        </>
                      )}
                    </Show>
                    <Show when={selectedAssignee()}>
                      {(assignee) => (
                        <>
                          {" "}
                          • assignee: <span class="text-text font-mono">@{assignee()}</span>
                        </>
                      )}
                    </Show>
                    <Show when={targetWeekFilter() === "lte-next"}>
                      <>
                        {" "}
                        • target-week: <span class="text-text">&lt;=@next</span>
                      </>
                    </Show>
                  </p>
                )}
              </Show>
            </div>
          </Show>

          <Show when={error()}>
            <div class="px-3 py-2 border border-error/50 bg-diff-remove-bg text-error text-sm">
              {error()}
            </div>
          </Show>

          <Show when={projectsError()}>
            {(message) => (
              <div class="px-3 py-2 border border-error/50 bg-diff-remove-bg text-error text-sm">
                {message()}
              </div>
            )}
          </Show>
        </div>
      </header>

      <main class="flex-1 min-h-0 flex">
        <div class="flex-1 h-full overflow-auto p-4">
          <Show
            when={!boardQuery.isPending}
            fallback={
              <div class="h-full flex items-center justify-center gap-2 text-text-faint">
                <SpinnerIcon size={16} class="animate-spin" />
                Loading board...
              </div>
            }
          >
            <Show
              when={boardQuery.data}
              fallback={
                <div class="text-text-faint text-sm">Pick a project to load its board.</div>
              }
            >
              {(_board) => (
                <div class="h-full flex gap-4 overflow-x-auto pb-2">
                  <For each={visibleColumns()}>
                    {(column) => (
                      <section
                        class={`w-[320px] min-w-[320px] h-full border border-border bg-bg flex flex-col ${
                          dragOverColumn() === (column.id ?? "none") ? "border-accent" : ""
                        }`}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragOverColumn(column.id ?? "none");
                        }}
                        onDragLeave={() => setDragOverColumn(null)}
                        onDrop={(e) => handleDrop(column.id, e)}
                      >
                        <header class="px-3 py-2 border-b border-border flex items-center justify-between">
                          <h2 class="text-sm text-text">{column.name}</h2>
                          <Badge variant="neutral">{column.items.length}</Badge>
                        </header>

                        <div class="p-2 space-y-2 overflow-y-auto min-h-[120px]">
                          <Show
                            when={column.items.length > 0}
                            fallback={
                              <div class="p-3 border border-dashed border-border text-xs text-text-faint">
                                Drop cards here
                              </div>
                            }
                          >
                            <For each={column.items}>
                              {(item) => (
                                <KanbanCard
                                  item={item}
                                  styleConfig={cardStyleConfig()}
                                  moving={movingItemId() === item.id}
                                  selected={selectedItemId() === item.id}
                                  onSelect={() => setSelectedItemId(item.id)}
                                />
                              )}
                            </For>
                          </Show>
                        </div>
                      </section>
                    )}
                  </For>
                </div>
              )}
            </Show>
          </Show>
        </div>

        <Show when={selectedItem()}>
          {(item) => (
            <ItemDetailPanel
              item={item()}
              bodyHtml={selectedItemBodyHtml()}
              statusOptions={boardQuery.data?.statusField?.options ?? []}
              moving={movingItemId() === item().id}
              onClose={() => setSelectedItemId(null)}
              onMove={moveItem}
            />
          )}
        </Show>
      </main>
    </div>
  );
};

export default KanbanPage;
