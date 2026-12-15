import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";

import { error, Failure, invalid, object, type Json } from "./evidence";

export function defaultToken(env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (token) return Promise.resolve(token);
  return new Promise((resolve, reject) => {
    execFile(
      "gh",
      ["auth", "token", "--hostname", "github.com"],
      { env, timeout: timeoutMs, maxBuffer: 64 * 1024 },
      (cause, stdout) => {
        if (cause || !stdout.trim())
          reject(new Failure(error("auth", "GitHub credentials are unavailable.")));
        else resolve(stdout.trim());
      },
    );
  });
}

export interface GithubTransportOptions {
  fetcher: typeof globalThis.fetch;
  now: () => number;
  timeoutMs: number;
  maxPages: number;
  getToken: () => Promise<string>;
}

/** Credential pinning, the single HTTP request path, REST pagination and GraphQL. */
export function createGithubTransport({
  fetcher,
  now,
  timeoutMs,
  maxPages,
  getToken,
}: GithubTransportOptions) {
  // Concurrent account refreshes must not change credentials halfway through an operation.
  const credentials = new AsyncLocalStorage<{
    token?: string;
    invalid?: boolean;
    signal?: AbortSignal;
    beforeMutation?: () => void;
  }>();
  const bound = <T>(
    run: () => Promise<T>,
    signal?: AbortSignal,
    beforeMutation?: () => void,
  ): Promise<T> => credentials.run({ signal, beforeMutation }, run);

  async function request(
    path: string,
    method = "GET",
    payload?: unknown,
    extra: Record<string, string> = {},
  ) {
    // No API-provided next link, user URL, or redirect can receive credentials.
    if (!path.startsWith("/") || path.startsWith("//") || /[\\?#]/.test(path.split("?")[0]!))
      throw invalid();
    const snapshot = credentials.getStore();
    if (!snapshot || snapshot.invalid)
      throw new Failure(error("auth", "GitHub credentials are unavailable."));
    const controller = new AbortController();
    const signal = snapshot.signal
      ? AbortSignal.any([controller.signal, snapshot.signal])
      : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let sent = false;
    let validationFailure: Failure | undefined;
    const cancelled = () =>
      validationFailure ??
      new Failure(
        error("network", "GitHub request was cancelled or timed out.", true),
        sent && method !== "GET",
      );
    try {
      return await Promise.race([
        (async () => {
          if (signal.aborted) throw cancelled();
          if (!snapshot.token) {
            const token = await getToken();
            if (!token || /[\r\n]/.test(token))
              throw new Failure(error("auth", "GitHub credentials are unavailable."));
            snapshot.token = token;
          }
          // This check is adjacent to fetch: a held preflight/mock ignoring abort must never
          // let an expired worker send a mutation after ownership has been lost.
          if (method !== "GET") snapshot.beforeMutation?.();
          if (signal.aborted) throw cancelled();
          sent = true;
          const response = await fetcher(`https://api.github.com${path}`, {
            method,
            redirect: "error",
            signal,
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${snapshot.token}`,
              "X-GitHub-Api-Version": "2022-11-28",
              "Content-Type": "application/json",
              ...extra,
            },
            ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
          });
          if (!response.ok) {
            if (response.status === 401) snapshot.invalid = true;
            const retryAfter = response.headers.get("retry-after");
            const reset = response.headers.get("x-ratelimit-reset");
            const limited =
              response.status === 429 ||
              (response.status === 403 &&
                (response.headers.get("x-ratelimit-remaining") === "0" || retryAfter !== null));
            const code = limited
              ? "rate-limit"
              : response.status === 401
                ? "auth"
                : response.status === 403
                  ? "permission"
                  : response.status === 409 || response.status === 412
                    ? "conflict"
                    : response.status >= 500
                      ? "unavailable"
                      : "invalid";
            const diagnostic = error(
              code,
              limited
                ? "GitHub rate limit reached."
                : response.status === 401
                  ? "GitHub authentication failed."
                  : response.status === 403
                    ? "GitHub access was denied."
                    : "GitHub rejected the request.",
              limited || response.status >= 500,
            );
            diagnostic.httpStatus = response.status;
            if (
              response.status === 422 &&
              method === "POST" &&
              /\/pulls\/\d+\/(?:comments|reviews)$/.test(path)
            ) {
              validationFailure = new Failure(diagnostic, false, 422);
              const details: unknown = await response.json().catch(() => null);
              if (
                object(details) &&
                Array.isArray(details.errors) &&
                details.errors.some(
                  (entry: unknown) =>
                    object(entry) &&
                    entry.resource === "PullRequestReview" &&
                    entry.code === "custom" &&
                    entry.field === "user_id" &&
                    entry.message === "user_id can only have one pending review per pull request",
                )
              ) {
                throw new Failure(
                  {
                    ...diagnostic,
                    code: "pending-review",
                    message: "Finish your pending GitHub review before retrying.",
                  },
                  false,
                  422,
                );
              }
            }
            if (limited) {
              const delay =
                retryAfter !== null && /^\d+(\.\d+)?$/.test(retryAfter)
                  ? now() + Number(retryAfter) * 1000
                  : retryAfter !== null
                    ? Date.parse(retryAfter)
                    : Number(reset) * 1000;
              if (Number.isFinite(delay) && delay > 0)
                diagnostic.retryAt = new Date(Math.max(now(), delay)).toISOString();
            }
            throw new Failure(
              diagnostic,
              method !== "GET" && (response.status >= 500 || response.status === 408),
              response.status,
            );
          }
          if (response.status === 202 || (method === "DELETE" && response.status !== 204))
            throw new Failure(
              error("unavailable", "GitHub has not confirmed completion.", true),
              method !== "GET",
            );
          if (response.status === 204)
            return {
              data: null as unknown,
              etag: response.headers.get("etag"),
              link: response.headers.get("link"),
            };
          try {
            return {
              data: JSON.parse(await response.text()) as unknown,
              etag: response.headers.get("etag"),
              link: response.headers.get("link"),
            };
          } catch {
            throw new Failure(
              error("unavailable", "GitHub returned an unreadable response.", true),
              method !== "GET",
            );
          }
        })(),
        new Promise<never>((_, reject) => {
          onAbort = () => reject(cancelled());
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
          timer = setTimeout(() => controller.abort(), timeoutMs);
        }),
      ]);
    } catch (cause) {
      if (cause instanceof Failure) throw cause;
      throw new Failure(
        error(
          sent ? "network" : "auth",
          sent ? "GitHub request failed." : "GitHub credentials are unavailable.",
          sent,
        ),
        sent && method !== "GET",
      );
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  async function pages(path: string): Promise<Json[]> {
    const all: Json[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const { data, link } = await request(`${path}?per_page=100&page=${page}`);
      if (!Array.isArray(data) || !data.every(object)) throw invalid();
      all.push(...data);
      if (!link?.match(/rel="next"/)) {
        // A full page without Link may be an incomplete proxy response; request the next page.
        if (data.length < 100) return all;
      }
    }
    throw new Failure(error("unavailable", "GitHub pagination could not be completed.", true));
  }

  async function graphql(query: string, variables: Json, mutation = false) {
    // GraphQL reads also use POST, but a failed read never implies an uncertain write.
    try {
      const { data } = await request("/graphql", "POST", { query, variables });
      if (!object(data) || data.errors !== undefined || !object(data.data))
        throw new Failure(
          error("unavailable", "GitHub GraphQL evidence is incomplete.", true),
          mutation,
        );
      return data.data;
    } catch (cause) {
      if (!mutation && cause instanceof Failure)
        throw new Failure(cause.error, false, cause.status);
      throw cause;
    }
  }

  return { bound, request, pages, graphql };
}

export type GithubTransport = ReturnType<typeof createGithubTransport>;
