import { createMemo, createSignal, onMount, type Accessor } from "solid-js";

import { trpc } from "../lib/trpc";

interface QueuedPr {
  url: string;
  title: string;
  repository: { nameWithOwner: string };
}

/** The open-PR queue (fetched once on mount) and the PR after the loaded one, for "Next PR". */
export function usePrQueue(loadedPrUrl: Accessor<string | null>) {
  const [prQueue, setPrQueue] = createSignal<QueuedPr[]>([]);

  // Find the next PR in the queue
  const nextPr = createMemo(() => {
    const queue = prQueue();
    const current = loadedPrUrl();
    if (!current || queue.length === 0) return null;

    const currentIndex = queue.findIndex((pr) => pr.url === current);
    if (currentIndex === -1) {
      // Current PR not in queue, return first in queue
      return queue[0];
    }
    // Return next PR, or null if at end
    return queue[currentIndex + 1] ?? null;
  });

  // Fetch PR queue on mount
  onMount(async () => {
    try {
      const data = await trpc.prs.list.query();
      if (data.prs) {
        setPrQueue(
          data.prs.map(
            (pr: { url: string; title: string; repository: { nameWithOwner: string } }) => ({
              url: pr.url,
              title: pr.title,
              repository: pr.repository,
            }),
          ),
        );
      }
    } catch {
      // Silently fail - queue is optional
    }
  });

  return nextPr;
}
