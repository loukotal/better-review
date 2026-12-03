import { replaceEqualDeep } from "@tanstack/solid-query";
import { createSignal } from "solid-js";

import {
  isGithubActor,
  type GithubActor,
  type GithubPrScope,
  type GithubWriteAction,
} from "@better-review/shared";

import { configureGithubEditorService } from "./github-editor-service";
import { createGithubOutbox, type GithubRecoveryUpdate } from "./github-outbox";
import { createIndexedDbGithubJournal } from "./github-outbox-journal";
import { githubPrScope } from "./github-pr-scope";
import { getGithubSyncTimeoutMs } from "./github-queue-settings";
import { trpc } from "./trpc";

const IDENTITY_KEY = "better-review-github-actor-v1";
let actor: GithubActor | undefined;
try {
  const value: unknown = JSON.parse(localStorage.getItem(IDENTITY_KEY) ?? "null");
  if (isGithubActor(value)) actor = value;
} catch {
  /* Unknown identity blocks submission, never guesses by login. */
}

const [currentGithubActor, setCurrentGithubActor] = createSignal(actor);
export { currentGithubActor };

export { githubPrScope };

export const githubJournal = createIndexedDbGithubJournal();
export const githubWrites = createGithubOutbox({
  journal: githubJournal,
  now: () => Date.now(),
  transport: {
    enqueue: (command, cycle) =>
      trpc.githubOutbox.enqueue.mutate(cycle ? { command, cycle } : command),
    snapshot: (scope) => trpc.githubOutbox.snapshot.query(scope),
    listPending: () => trpc.githubOutbox.pending.query(),
    control: (control) => trpc.githubOutbox.control.mutate(control),
    batchControl: (control) => trpc.githubOutbox.batchControl.mutate(control),
    heartbeat: async (value) => {
      await trpc.githubOutbox.heartbeat.mutate(value);
    },
  },
});
githubWrites.setQueueTimeoutMs(getGithubSyncTimeoutMs());
configureGithubEditorService(githubJournal, githubPrScope, githubWrites.beginSaving);

export async function refreshGithubActor() {
  // A failed connection retains the previously known stable identity. A successful
  // unknown result clears it. Admission/dispatch still check backend/live identity.
  const result = await trpc.githubOutbox.identity.query();
  actor = result.actor ?? undefined;
  setCurrentGithubActor(actor);
  try {
    if (actor) localStorage.setItem(IDENTITY_KEY, JSON.stringify(actor));
    else localStorage.removeItem(IDENTITY_KEY);
  } catch {
    /* Current-session identity remains usable without localStorage. */
  }
}

type QueueMessage =
  | { kind: "request"; pendingScopes: GithubPrScope[] }
  | { kind: "queue"; update: GithubRecoveryUpdate }
  | { kind: "identity"; actor: GithubActor | undefined };

export function startGithubQueuePolling() {
  const start = (
    onUpdate?: (update: GithubRecoveryUpdate) => void,
    onActor?: (value: GithubActor | undefined) => void,
  ) => {
    let active = true;
    const refresh = () => {
      void refreshGithubActor()
        .then(() => {
          if (active) onActor?.(actor);
        })
        .catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 5 * 60_000);
    const stop = githubWrites.startRecovery(onUpdate);
    return () => {
      active = false;
      stop();
      clearInterval(timer);
    };
  };
  if (!navigator.locks || typeof BroadcastChannel === "undefined") return start();

  const channel = new BroadcastChannel("better-review-github-queue");
  const lifecycle = new AbortController();
  let reading: AbortController | undefined;
  let stopPolling: (() => void) | undefined;
  let latestQueue: GithubRecoveryUpdate | undefined;
  let latestActor: Extract<QueueMessage, { kind: "identity" }> | undefined;
  let release!: () => void;
  const untilStopped = new Promise<void>((resolve) => {
    release = resolve;
  });
  const send = (message: QueueMessage) => channel.postMessage(message);
  channel.onmessage = ({ data }: MessageEvent<QueueMessage>) => {
    if (data.kind === "request") {
      // The returning tab may know about work that has since left the pending list.
      githubWrites.requestRecoveryScopes(data.pendingScopes);
      if (latestQueue) send({ kind: "queue", update: latestQueue });
      if (latestActor) send(latestActor);
    } else if (!stopPolling && data.kind === "identity") {
      actor = data.actor;
      setCurrentGithubActor(actor);
    } else if (!stopPolling && data.kind === "queue") {
      reading?.abort();
      reading = new AbortController();
      void githubWrites.applyRecoveryUpdate(data.update, reading.signal).catch(() => {});
    }
  };
  send({
    kind: "request",
    pendingScopes: githubWrites
      .getStates()
      .filter((state) => state.pendingCount)
      .map((state) => state.scope),
  });
  void navigator.locks
    .request("better-review-github:queue-poller", { signal: lifecycle.signal }, async () => {
      if (lifecycle.signal.aborted) return;
      reading?.abort();
      stopPolling = start(
        (update) => {
          const next = replaceEqualDeep(latestQueue, update);
          if (!next || next === latestQueue) return;
          latestQueue = next;
          send({ kind: "queue", update: next });
        },
        (value) => {
          latestActor = { kind: "identity", actor: value };
          send(latestActor);
        },
      );
      await untilStopped;
    })
    .catch(() => {
      if (!lifecycle.signal.aborted) stopPolling = start();
    });
  return () => {
    lifecycle.abort();
    reading?.abort();
    stopPolling?.();
    release();
    channel.close();
  };
}

/** Resolves after IndexedDB commit, not GitHub HTTP. Never returns a fabricated remote comment. */
export function queueGithubWrite(
  url: string,
  action: GithubWriteAction,
  draftKey?: string,
  dependencies?: string[],
) {
  githubWrites.setQueueTimeoutMs(getGithubSyncTimeoutMs());
  if (!actor)
    return Promise.reject(
      new Error(
        "GitHub account is not known yet. Run gh auth login for github.com, then check your account and save again. Your editor draft is retained; this write has not been queued.",
      ),
    );
  return githubWrites.submit({
    scope: githubPrScope(url),
    actor,
    action,
    draftKey,
    dependencies: dependencies
      ? [
          ...new Set([
            ...dependencies,
            ...("target" in action && action.target.source === "local"
              ? [action.target.operationId]
              : []),
          ]),
        ]
      : undefined,
  });
}
