import type { RequireApiAuth } from "./auth";

// =============================================================================
// Request Logging
// =============================================================================

const activeRequests = new Map<string, { method: string; path: string; start: number }>();
let requestCounter = 0;

function formatRequestPath(url: URL): string {
  const redacted = new URL(url);
  if (redacted.searchParams.has("connectionParams")) {
    redacted.searchParams.set("connectionParams", "[redacted]");
  }
  return redacted.pathname + redacted.search;
}

const VERBOSE_REQUEST_LOGS = process.env.BETTER_REVIEW_VERBOSE_LOGS === "1";
const QUIET_POLL_PATHS = new Set([
  "/api/sessions/healthcheck",
  "/api/trpc/githubOutbox.pending",
  "/api/trpc/githubOutbox.identity",
  "/api/trpc/githubOutbox.heartbeat",
  "/api/trpc/githubOutbox.snapshot",
  "/api/trpc/prReview.automaticStatuses",
  "/api/trpc/commentFeed.unreadCount",
  "/api/trpc/reviewPresence.heartbeat",
]);

// Note: besides logging, the wrapper also enforces API auth before running the handler.
function loggedHandler<T extends (req: Request) => Response | Promise<Response>>(
  handler: T,
  requireApiAuth: RequireApiAuth,
): T {
  return ((req: Request) => {
    const id = String(++requestCounter);
    const url = new URL(req.url);
    const method = req.method;
    const path = formatRequestPath(url);
    const start = Date.now();
    const quietPendingResultPoll =
      method === "GET" && /^\/api\/sessions\/[^/]+\/result(?:\?|$)/.test(path);
    const quietRoutinePoll = !VERBOSE_REQUEST_LOGS && QUIET_POLL_PATHS.has(url.pathname);

    if (!quietPendingResultPoll) {
      activeRequests.set(id, { method, path, start });
      if (VERBOSE_REQUEST_LOGS) {
        console.log(`[req] --> ${method} ${path} (id=${id})`);
      }
    }

    const cleanup = (status: number) => {
      activeRequests.delete(id);
      if (quietPendingResultPoll && status === 204) return;
      const duration = Date.now() - start;
      if (quietRoutinePoll && status < 400 && duration < 500) return;
      console.log(`[req] ${method} ${path} ${status} ${duration}ms`);
    };

    try {
      const authError = requireApiAuth(req);
      if (authError) {
        cleanup(authError.status);
        return authError;
      }

      const result = handler(req);
      if (result instanceof Promise) {
        return result.then(
          (res) => {
            cleanup(res.status);
            return res;
          },
          (err) => {
            cleanup(500);
            throw err;
          },
        );
      }
      cleanup(result.status);
      return result;
    } catch (err) {
      cleanup(500);
      throw err;
    }
  }) as T;
}

/** Wrap all handlers in a routes object with request logging */
export function logRoutes<T extends Record<string, unknown>>(
  routes: T,
  requireApiAuth: RequireApiAuth,
): T {
  const wrapped: Record<string, unknown> = {};
  for (const [pattern, handler] of Object.entries(routes)) {
    if (typeof handler === "function") {
      wrapped[pattern] = loggedHandler(
        handler as (req: Request) => Response | Promise<Response>,
        requireApiAuth,
      );
    } else if (typeof handler === "object" && handler !== null) {
      // Route with method handlers: { GET: fn, POST: fn, ... }
      const methods: Record<string, unknown> = {};
      for (const [method, fn] of Object.entries(handler as Record<string, unknown>)) {
        if (typeof fn === "function") {
          methods[method] = loggedHandler(
            fn as (req: Request) => Response | Promise<Response>,
            requireApiAuth,
          );
        } else {
          methods[method] = fn;
        }
      }
      wrapped[pattern] = methods;
    } else {
      wrapped[pattern] = handler;
    }
  }
  return wrapped as T;
}

// Periodically log requests that have been running for too long
const STALL_CHECK_INTERVAL = 10_000; // 10s
const STALL_THRESHOLD = 15_000; // 15s

/** Starts the stalled-request logger. The server entry calls this once at startup. */
export function startStallChecker(): ReturnType<typeof setInterval> {
  const stallChecker = setInterval(() => {
    const now = Date.now();
    for (const [id, { method, path, start }] of activeRequests) {
      const elapsed = now - start;
      if (elapsed > STALL_THRESHOLD) {
        console.warn(
          `[req] STALLED: ${method} ${path} has been running for ${elapsed}ms (id=${id})`,
        );
      }
    }
  }, STALL_CHECK_INTERVAL);

  // Ensure the interval doesn't prevent process exit
  stallChecker.unref();
  return stallChecker;
}
