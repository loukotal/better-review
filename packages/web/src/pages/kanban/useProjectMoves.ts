import { createEffect, createSignal, type Accessor, type Setter } from "solid-js";

import type { ProjectBoard, ProjectBoardItem } from "@better-review/shared";

import { api, queryClient, queryKeys } from "../../lib/query";
import { isRateLimitError, type QueuedMove } from "./kanban-helpers";

/**
 * Project item moves: optimistic board update, direct move, and the
 * quota-exhaustion queue that drains one move at a time.
 *
 * Must be called synchronously inside the Kanban page component. The queue
 * signal itself is owned by the page because the quota query (created earlier)
 * polls faster while moves are pending.
 */
export function useProjectMoves(options: {
  owner: Accessor<string>;
  selectedProjectNumber: Accessor<number | null>;
  boardItemQuery: Accessor<string | undefined>;
  hasGraphqlQuota: Accessor<boolean>;
  pendingMoves: Accessor<QueuedMove[]>;
  setPendingMoves: Setter<QueuedMove[]>;
  setError: Setter<string | null>;
  setDragOverColumn: Setter<string | null>;
  refetchQuota: () => unknown;
}) {
  const {
    owner,
    selectedProjectNumber,
    boardItemQuery,
    hasGraphqlQuota,
    pendingMoves,
    setPendingMoves,
    setError,
    setDragOverColumn,
  } = options;
  const [movingItemId, setMovingItemId] = createSignal<string | null>(null);
  const [isFlushingQueue, setIsFlushingQueue] = createSignal(false);

  const enqueueMove = (move: QueuedMove) => {
    setPendingMoves((current) => {
      const withoutSameItem = current.filter((queued) => queued.itemId !== move.itemId);
      return [...withoutSameItem, move];
    });
  };

  const flushOneQueuedMove = async () => {
    if (isFlushingQueue()) return;
    if (!hasGraphqlQuota()) return;

    const next = pendingMoves()[0];
    if (!next) return;

    setIsFlushingQueue(true);
    setMovingItemId(next.itemId);

    try {
      await api.moveProjectItem(
        next.owner,
        next.number,
        next.itemId,
        next.statusOptionId,
        next.projectId,
        next.statusFieldId,
      );
      setPendingMoves((current) => current.slice(1));
      setError(null);
    } catch (err) {
      if (isRateLimitError(err)) {
        setError("GraphQL quota exhausted. Pending moves will auto-apply after reset.");
      } else {
        setPendingMoves((current) => current.slice(1));
        setError(err instanceof Error ? err.message : "Failed to apply queued move");
      }
    } finally {
      setMovingItemId(null);
      setIsFlushingQueue(false);
      void options.refetchQuota();
    }
  };

  createEffect(() => {
    if (pendingMoves().length === 0) return;
    if (!hasGraphqlQuota()) return;
    if (isFlushingQueue()) return;
    void flushOneQueuedMove();
  });

  const moveItem = async (item: ProjectBoardItem, targetStatusOptionId: string | null) => {
    const number = selectedProjectNumber();
    if (!number) return;

    const boardKey = queryKeys.projects.board(owner(), number, boardItemQuery());
    const currentBoard = queryClient.getQueryData<ProjectBoard>(boardKey);

    if (currentBoard) {
      const sourceColumn = currentBoard.columns.find((column) =>
        column.items.some((candidate) => candidate.id === item.id),
      );
      if (sourceColumn?.id === targetStatusOptionId) {
        setDragOverColumn(null);
        return;
      }
    }

    setError(null);
    setMovingItemId(item.id);

    const previousBoard = queryClient.getQueryData<ProjectBoard>(boardKey) ?? null;

    if (previousBoard) {
      const targetColumn =
        previousBoard.columns.find((column) => column.id === targetStatusOptionId) ?? null;

      queryClient.setQueryData<ProjectBoard>(boardKey, (board) => {
        if (!board) return board;

        const optimisticItem: ProjectBoardItem = {
          ...item,
          status: targetStatusOptionId === null ? null : (targetColumn?.name ?? item.status),
        };

        const nextColumns = board.columns.map((column) => ({
          ...column,
          items: column.items.filter((candidate) => candidate.id !== item.id),
        }));

        const targetIndex = nextColumns.findIndex((column) => column.id === targetStatusOptionId);
        if (targetIndex >= 0) {
          const target = nextColumns[targetIndex];
          nextColumns[targetIndex] = {
            ...target,
            items: [optimisticItem, ...target.items],
          };
        }

        return {
          ...board,
          columns: nextColumns,
        };
      });
    }

    const movePayload: QueuedMove = {
      owner: owner(),
      number,
      itemId: item.id,
      statusOptionId: targetStatusOptionId,
      projectId: currentBoard?.project.id,
      statusFieldId: currentBoard?.statusField?.id,
    };

    if (!hasGraphqlQuota()) {
      enqueueMove(movePayload);
      setError("GraphQL quota exhausted. Move queued and will auto-apply after reset.");
      setMovingItemId(null);
      setDragOverColumn(null);
      return;
    }

    try {
      await api.moveProjectItem(
        movePayload.owner,
        movePayload.number,
        movePayload.itemId,
        movePayload.statusOptionId,
        movePayload.projectId,
        movePayload.statusFieldId,
      );

      setError(null);
      setMovingItemId(null);
      setDragOverColumn(null);
      void options.refetchQuota();
    } catch (err) {
      if (isRateLimitError(err)) {
        enqueueMove(movePayload);
        setError("GraphQL quota exhausted. Move queued and will auto-apply after reset.");
      } else {
        if (previousBoard) {
          queryClient.setQueryData(boardKey, previousBoard);
        }
        setError(err instanceof Error ? err.message : "Failed to move item");
      }
      setMovingItemId(null);
      setDragOverColumn(null);
    }
  };

  return { movingItemId, moveItem };
}
