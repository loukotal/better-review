import { createGithubDispatch } from "./github/dispatch";
import { createGithubReads } from "./github/reads";
import { createGithubReconciliation } from "./github/reconcile";
import { createGithubTransport, defaultToken } from "./github/transport";
import type { GithubOutboxAdapter } from "./types";

export interface GithubOutboxAdapterOptions {
  /** Defaults to global fetch. All requests are to https://api.github.com. */
  fetch?: typeof globalThis.fetch;
  /** Defaults to Date.now; used only for safe retry timestamps. */
  now?: () => number;
  /** Read current credentials once per top-level call; pin them only for that call. */
  token?: () => Promise<string>;
  /** Defaults to process.env. GH_TOKEN takes precedence over GITHUB_TOKEN, then gh auth token. */
  env?: NodeJS.ProcessEnv;
  /** Bounds each request including reading its body, even if fetch ignores AbortSignal. */
  timeoutMs?: number;
  /** Exhaustion returns conflict, never absence. Defaults to 1000 pages. */
  maxPages?: number;
}

/** Direct HTTP adapter. Never logs credentials, persists tokens, or invokes CLI mutations. */
export function createGithubOutboxAdapter(
  options: GithubOutboxAdapterOptions = {},
): GithubOutboxAdapter {
  const fetcher = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxPages = options.maxPages ?? 1000;
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    !Number.isSafeInteger(maxPages) ||
    maxPages < 1
  )
    throw new Error("Invalid GitHub adapter limits.");
  const getToken = options.token ?? (() => defaultToken(options.env ?? process.env, timeoutMs));

  const { bound, request, pages, graphql } = createGithubTransport({
    fetcher,
    now,
    timeoutMs,
    maxPages,
    getToken,
  });
  const reads = createGithubReads({ request, graphql }, maxPages);
  const { identity } = reads;
  const dispatch = createGithubDispatch({ request, graphql }, reads);
  const { reconcile, verifyApplied } = createGithubReconciliation({ request, pages }, reads);

  return {
    identity: (options) => bound(identity, options?.signal),
    dispatch: (operation, options) =>
      bound(() => dispatch(operation), options?.signal, options?.beforeMutation),
    reconcile: (operation, options) => bound(() => reconcile(operation), options?.signal),
    verifyApplied: (operation, candidate, options) =>
      bound(() => verifyApplied(operation, candidate), options?.signal),
  };
}
