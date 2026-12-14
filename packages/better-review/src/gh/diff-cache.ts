import { Effect } from "effect";

import type { PrCommit } from "@better-review/shared";

import { GhError } from "./errors";
import type { GhServiceApi } from "./gh";

export interface PrRevision {
  headSha: string;
  baseSha: string;
  headRef: string;
  baseRef: string;
}

type DiffSource = Pick<GhServiceApi, "getPrRevision" | "getDiff" | "listCommits">;

interface Patch {
  diff: string;
  commits?: readonly PrCommit[];
}

interface ReviewDiff extends Patch {
  revision: PrRevision | null;
  comparisonBaseSha: string | null;
}

const fullSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

// Effect callers own their wait, not the underlying gh process shared with other readers.
function singleFlight<T>() {
  const pending = new Map<string, Promise<T>>();
  return (key: string, load: Effect.Effect<T, GhError>) =>
    Effect.tryPromise({
      try: () => {
        const existing = pending.get(key);
        if (existing) return existing;
        const request = Effect.runPromise(load).finally(() => pending.delete(key));
        pending.set(key, request);
        return request;
      },
      catch: (cause) =>
        cause instanceof GhError ? cause : new GhError({ command: "readDiff", cause }),
    });
}

/** Process-local LRU. The byte limit estimates retained text and commit metadata, not active reads. */
export class DiffCache {
  private entries = new Map<string, { patch: Patch; bytes: number; expires: number }>();
  private bytes = 0;
  private initialRevision = singleFlight<PrRevision>();
  private pendingReview = singleFlight<ReviewDiff>();
  private pendingPatch = singleFlight<string>();

  constructor(
    private maxBytes = 32 * 1024 * 1024,
    private maxEntries = 128,
    private ttlMs = 5 * 60_000,
  ) {}

  private get(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    if (Date.now() >= entry.expires) {
      this.bytes -= entry.bytes;
      return;
    }
    this.entries.set(key, entry);
    return entry.patch;
  }

  private put(key: string, patch: Patch) {
    const commits = patch.commits;
    const bytes =
      2 * (key.length + patch.diff.length) +
      128 +
      (commits ? 2 * JSON.stringify(commits).length + commits.length * 256 : 0);
    if (bytes > this.maxBytes) return;
    this.bytes -= this.entries.get(key)?.bytes ?? 0;
    this.entries.delete(key);
    this.entries.set(key, { patch, bytes, expires: Date.now() + this.ttlMs });
    this.bytes += bytes;
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)!.bytes;
      this.entries.delete(oldest);
    }
  }

  commit(
    params: { owner: string; repo: string; sha: string },
    fetch: Effect.Effect<string, GhError>,
  ) {
    if (!fullSha.test(params.sha)) return fetch;
    const key = JSON.stringify(["commit", params.owner, params.repo, params.sha]).toLowerCase();
    return Effect.suspend(() => {
      const hit = this.get(key);
      if (hit) return Effect.succeed(hit.diff);
      return this.pendingPatch(
        key,
        fetch.pipe(Effect.tap((diff) => Effect.sync(() => this.put(key, { diff })))),
      );
    });
  }

  review(gh: DiffSource, url: string, options: { includeCommits?: boolean } = {}) {
    // Only opening checks may join one another. Even a warm hit must check GitHub.
    return this.initialRevision(url, gh.getPrRevision(url, true)).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((before) => this.atRevision(gh, url, before, options.includeCommits)),
    );
  }

  /** The caller must supply a fresh server-side revision, never a client-provided SHA. */
  atRevision(
    gh: DiffSource,
    url: string,
    before: PrRevision | null,
    includeCommits = false,
  ): Effect.Effect<ReviewDiff, GhError> {
    const key = JSON.stringify(["pr", url, before?.headSha, before?.baseSha]);
    const reusable = before && fullSha.test(before.headSha) && fullSha.test(before.baseSha);
    const hit = reusable ? this.get(key) : undefined;
    if (before && hit && (!includeCommits || hit.commits)) {
      return Effect.succeed({ ...hit, revision: before, comparisonBaseSha: before.baseSha });
    }
    return this.pendingReview(
      JSON.stringify([key, includeCommits]),
      Effect.gen({ self: this }, function* () {
        const [diff, commits] = yield* Effect.all(
          [
            hit ? Effect.succeed(hit.diff) : this.pendingPatch(key, gh.getDiff(url)),
            includeCommits
              ? gh.listCommits(url).pipe(
                  Effect.tapError((error) =>
                    Effect.logError("[pr.core] listCommits failed", error.message),
                  ),
                  Effect.orElseSucceed(() => undefined),
                )
              : Effect.succeed(undefined),
          ],
          { concurrency: "unbounded" },
        );
        // Start a separate check after all pages arrive, including the oversized PR fallback.
        const after = yield* gh.getPrRevision(url, true).pipe(Effect.orElseSucceed(() => null));
        const revision =
          before && after && before.headSha === after.headSha && before.baseSha === after.baseSha
            ? after
            : null;
        if (revision && reusable) {
          this.put(key, { diff, commits: commits ?? this.get(key)?.commits });
        }
        return { diff, commits, revision, comparisonBaseSha: after?.baseSha ?? null };
      }),
    );
  }
}

export const diffCache = new DiffCache();
