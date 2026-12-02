import {
  DEFAULT_GITHUB_QUEUE_TIMEOUT_MS,
  githubUnpostableRoots,
  type GithubOutboxCommand,
  type GithubOutboxOperation,
  type GithubPrScope,
} from "@better-review/shared";

import { createGithubDependencyGraph } from "./github-outbox-dependencies";
import { isGithubAdmissionRetryable, type GithubAdmission } from "./github-outbox-journal";

export interface BrowserGithubOperation {
  /** Durable admission aliases that produced this canonical operation. */
  submittedOperationIds?: readonly string[];
  command: GithubOutboxCommand;
  backendOwned: boolean;
  status: GithubOutboxOperation["status"] | "local-pending";
  operation?: GithubOutboxOperation;
  draftKey?: string;
  admissionError?: string;
  admissionRetryAt?: string;
  admissionRetryable?: boolean;
  admissionTimedOut?: boolean;
  admissionDeadlineAt?: string;
  /** Earlier FIFO barrier or explicit prerequisite requiring attention. */
  blockedByOperationId?: string;
  /** Parked without discarding saved content or blocking independent writes. */
  unpostable?: "head-changed" | "dependency";
}

export interface BrowserGithubState {
  scope: GithubPrScope;
  revision: number;
  operations: BrowserGithubOperation[];
  pendingCount: number;
  busy: boolean;
  /** Browser-only work before durable acknowledgement. Never a backend operation. */
  pendingSaving: number;
  error?: string;
}

/** Mutable per-PR cache owned by a single `createGithubOutbox` instance. */
export interface GithubOutboxScopeState {
  scope: GithubPrScope;
  revision: number;
  operations: Map<string, GithubOutboxOperation>;
  admissions: GithubAdmission[];
  pendingSaving: number;
  error?: string;
}

/** Local queue deadline for a saved admission. `now` is only consulted as a last resort. */
export function githubAdmissionDeadline(entry: GithubAdmission, now: () => number): number {
  return Date.parse(
    entry.admissionDeadlineAt ??
      entry.command.queueDeadlineAt ??
      new Date(
        (entry.admittedAt ? Date.parse(entry.admittedAt) : now()) +
          (entry.command.queueTimeoutMs ?? DEFAULT_GITHUB_QUEUE_TIMEOUT_MS),
      ).toISOString(),
  );
}

/**
 * Pure projection of one scope's cached operations and journal admissions into
 * the UI-facing state. Reads `value` and `clearHeldIds` without mutating them.
 */
export function projectGithubScopeState(
  value: GithubOutboxScopeState,
  clearHeldIds: ReadonlySet<string>,
  now: () => number,
): BrowserGithubState {
  const localDeadline = (entry: GithubAdmission) => githubAdmissionDeadline(entry, now);
  const operations = new Map<string, BrowserGithubOperation>();
  for (const entry of value.admissions) {
    const id = entry.operation?.command.operationId ?? entry.command.operationId;
    const cached = value.operations.get(id);
    const operation =
      entry.operation && (!cached || entry.operation.revision > cached.revision)
        ? entry.operation
        : (cached ?? entry.operation);
    const timedOut =
      !entry.backendOwned &&
      (entry.admissionTimedOut ||
        ((!entry.admissionError || isGithubAdmissionRetryable(entry)) &&
          localDeadline(entry) <= now()));
    operations.set(id, {
      command: operation?.command ?? entry.command,
      backendOwned: entry.backendOwned,
      status: operation?.status ?? "local-pending",
      operation,
      draftKey: entry.draftKey,
      admissionError:
        !entry.backendOwned && clearHeldIds.has(entry.command.operationId)
          ? "Clear is awaiting acknowledgement. This saved intent is paused; retry Clear if needed."
          : timedOut
            ? "Queue time limit reached before admission was acknowledged. Work is retained; retry the same saved intent or clear it."
            : entry.admissionError,
      admissionRetryAt: entry.admissionRetryAt,
      admissionRetryable:
        !timedOut &&
        !clearHeldIds.has(entry.command.operationId) &&
        isGithubAdmissionRetryable(entry),
      admissionTimedOut: !!timedOut,
      admissionDeadlineAt: new Date(localDeadline(entry)).toISOString(),
    });
  }
  for (const operation of value.operations.values()) {
    const prior = operations.get(operation.command.operationId);
    if (prior?.operation && prior.operation.revision > operation.revision) continue;
    operations.set(operation.command.operationId, {
      ...prior,
      command: operation.command,
      operation,
      backendOwned: prior?.backendOwned ?? true,
      status: operation.status,
    });
  }
  const aliases = new Map(
    value.admissions
      .filter((entry) => entry.operation)
      .map((entry) => [entry.command.operationId, entry.operation!.command.operationId]),
  );
  for (const [submitted, canonical] of aliases) {
    const item = operations.get(canonical);
    if (item) item.submittedOperationIds = [...(item.submittedOperationIds ?? []), submitted];
  }
  const canonicalGraph = createGithubDependencyGraph([...operations.values()], now(), aliases);
  for (const item of operations.values()) {
    item.command = structuredClone(item.command);
    item.command.dependencies = [
      ...new Set(item.command.dependencies.map(canonicalGraph.canonicalId)),
    ];
    if ("target" in item.command.action && item.command.action.target.source === "local")
      item.command.action.target.operationId = canonicalGraph.canonicalId(
        item.command.action.target.operationId,
      );
  }
  const list = [...operations.values()].sort(
    (a, b) =>
      (a.operation?.sequence ?? Number.MAX_SAFE_INTEGER) -
      (b.operation?.sequence ?? Number.MAX_SAFE_INTEGER),
  );
  const unpostable = githubUnpostableRoots(
    list.flatMap((item) => (item.operation ? [item.operation] : [])),
  );
  for (const item of list) {
    const root = unpostable.get(item.command.operationId);
    if (!root || ["synced", "cancelled"].includes(item.status)) continue;
    item.unpostable = root === item.command.operationId ? "head-changed" : "dependency";
    if (root !== item.command.operationId) item.blockedByOperationId = root;
  }
  const first = list.find(
    (item) =>
      item.backendOwned &&
      !item.unpostable &&
      !item.operation?.archivedAt &&
      !["synced", "cancelled"].includes(item.status),
  );
  const needsAttention =
    first &&
    (first.status === "uncertain" ||
      (first.status === "retry-failed" &&
        !(
          first.operation?.retryMode === "automatic" &&
          first.operation.error?.retryable &&
          first.operation.nextAttemptAt
        )));
  if (needsAttention)
    for (const item of list)
      if (item.backendOwned && !item.unpostable && item.status === "queued" && item !== first)
        item.blockedByOperationId = first.command.operationId;
  const graph = createGithubDependencyGraph(list, now(), aliases);
  for (const item of list) {
    if (item.status !== "local-pending") continue;
    const blocker = graph.blocker(item.command.operationId);
    if (blocker && blocker.kind !== "waiting") {
      if (blocker.operationId !== item.command.operationId || blocker.kind === "cycle")
        item.blockedByOperationId = blocker.operationId;
      if (unpostable.has(blocker.operationId)) item.unpostable = "dependency";
      if (blocker.kind === "cycle")
        item.admissionError = "Cyclic local GitHub dependency; saved work needs attention.";
    }
  }
  // Keep parked comments visible, after the work that can still progress.
  list.sort((a, b) => Number(!!a.unpostable) - Number(!!b.unpostable));
  return structuredClone({
    scope: value.scope,
    revision: value.revision,
    operations: list,
    pendingCount: list.filter(
      (item) =>
        !item.operation?.archivedAt && item.status !== "synced" && item.status !== "cancelled",
    ).length,
    busy:
      value.pendingSaving > 0 ||
      list.some(
        (item) =>
          (!item.admissionError || item.admissionRetryable) &&
          !item.blockedByOperationId &&
          !item.operation?.archivedAt &&
          !item.operation?.timedOutAt &&
          !item.admissionTimedOut &&
          (["local-pending", "queued", "inflight"].includes(item.status) ||
            (item.status === "retry-failed" &&
              item.operation?.retryMode === "automatic" &&
              item.operation.error?.retryable &&
              !!item.operation.nextAttemptAt)),
      ),
    pendingSaving: value.pendingSaving,
    error: value.error,
  });
}
