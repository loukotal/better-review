import { type Accessor, createMemo, createResource, createSignal } from "solid-js";

import type { ReviewSession, ReviewSessionResult } from "@better-review/shared";

import { fetchWithApiAuth } from "../../lib/apiAuth";
import {
  fetchJson,
  type ReviewSessionWithContext,
  type SessionCommit,
  type SessionDiffResponse,
} from "./agent-review-helpers";

/**
 * Server resources for one agent review session: the session itself, its
 * submitted result, commit list, optional commit-range diff and the history of
 * sessions sharing the same review scope.
 *
 * Must be called synchronously inside the page component so the resources are
 * owned by it.
 */
export function useSessionResources(options: {
  sessionId: Accessor<string>;
  /** Bumped after submitting to re-run the result fetch. */
  resultVersion: Accessor<number>;
  rangeBaseSha: Accessor<string | null>;
}) {
  const { sessionId, resultVersion, rangeBaseSha } = options;

  const [sessionLoadError, setSessionLoadError] = createSignal<string | null>(null);
  const [session, { refetch: refetchSession }] = createResource(async () => {
    setSessionLoadError(null);
    try {
      return await fetchJson<ReviewSessionWithContext>(
        `/api/sessions/${encodeURIComponent(sessionId())}`,
      );
    } catch (error) {
      setSessionLoadError(error instanceof Error ? error.message : "Unable to load this session.");
      return undefined;
    }
  });

  const [result, { refetch: refetchResult }] = createResource(
    () => resultVersion(),
    async () => {
      const response = await fetchWithApiAuth(
        `/api/sessions/${encodeURIComponent(sessionId())}/result`,
      );
      if (response.status === 204 || response.status === 404) return null;
      if (!response.ok) {
        throw new Error(await response.text());
      }
      return (await response.json()) as ReviewSessionResult;
    },
  );

  const [commits] = createResource(
    () => (session()?.payload.kind === "diff" ? sessionId() : null),
    async (sessionId) => {
      if (!sessionId) return [];
      const response = await fetchWithApiAuth(
        `/api/sessions/${encodeURIComponent(sessionId)}/commits`,
      );
      if (!response.ok) return [];
      const body = (await response.json()) as { commits: SessionCommit[] };
      return body.commits;
    },
  );

  const [rangeDiff] = createResource(rangeBaseSha, async (baseSha) => {
    const url = new URL(
      `/api/sessions/${encodeURIComponent(sessionId())}/diff`,
      window.location.origin,
    );
    url.searchParams.set("baseSha", baseSha);
    return fetchJson<SessionDiffResponse>(url.toString());
  });

  const sessionPrUrl = createMemo(() => session()?.prUrl ?? null);
  const reviewScope = createMemo(
    () => session()?.repoRoot ?? session()?.cwd ?? sessionPrUrl() ?? "unknown-session",
  );
  const [sessionHistory] = createResource(
    () => (session() ? reviewScope() : null),
    async (scope) => {
      const url = new URL("/api/sessions", window.location.origin);
      url.searchParams.set("scope", scope);
      const response = await fetchJson<{ sessions: ReviewSession[] }>(url.toString());
      return response.sessions;
    },
  );

  return {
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
  };
}
