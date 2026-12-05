import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { serve, type ServerType } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Effect } from "effect";
import { Hono, type Context } from "hono";
import { compress } from "hono/compress";

import { isGitHubAssetId } from "@better-review/shared/github-asset";

import { ReviewSessionService } from "./agent-sessions";
import { createAppUpdateChecker } from "./app-update";
import { createAppUpdateControl } from "./app-update-control";
import { createRequireApiAuth, readDevTokenFile, type RequireApiAuth } from "./auth";
import { startCommentFeedRuntime, stopCommentFeedRuntime } from "./comment-feed/runtime";
import { corsMiddleware, getCorsHeaders, withCors } from "./cors";
import { GhService } from "./gh/gh";
import { credential } from "./gh/pr-detail-http";
import { createGithubOutboxAdapter } from "./github-outbox/github";
import { startGithubOutboxRuntime, stopGithubOutboxRuntime } from "./github-outbox/runtime";
import { PrCheckoutService } from "./pr-checkout";
import { logRoutes, startStallChecker } from "./request-log";
import { createReviewApp, startReviewRuntime, stopReviewRuntime } from "./review/runtime";
import { runtime } from "./runtime";
import { createSessionRoutes } from "./session-routes";
import { PrContextService, PrListCacheService } from "./state";
import { serveStatic } from "./static";
import { createContext } from "./trpc/context";
import { appRouter } from "./trpc/routers";

// =============================================================================
// Static File Serving (Production)
// =============================================================================

const isProduction = process.env.NODE_ENV === "production";
const currentDir = fileURLToPath(new URL(".", import.meta.url));
const staticDir = path.resolve(currentDir, "../../web/dist");
const repoRoot = path.resolve(currentDir, "../../..");
const devTokenFile = path.join(repoRoot, ".better-review-api-token");
const checkAppUpdate = createAppUpdateChecker(repoRoot);

const apiToken = process.env.BETTER_REVIEW_API_TOKEN?.trim() || readDevTokenFile(devTokenFile);
const apiAuthDisabled = process.env.BETTER_REVIEW_DISABLE_API_AUTH === "1";
const instanceId = randomUUID();
const appUpdateControl = createAppUpdateControl({
  instanceId,
  apiToken,
  authDisabled: apiAuthDisabled,
  supervisorUrl: process.env.BETTER_REVIEW_SUPERVISOR_URL,
  supervisorToken: process.env.BETTER_REVIEW_SUPERVISOR_TOKEN,
  checkStatus: checkAppUpdate,
});

if (!apiToken && !apiAuthDisabled) {
  throw new Error(
    "BETTER_REVIEW_API_TOKEN is required. Run `pnpm dev` to create a dev token file, or set BETTER_REVIEW_DISABLE_API_AUTH=1 only for temporary local development.",
  );
}

if (isProduction) {
  console.log(`[static] Production mode enabled, serving from: ${staticDir}`);
}

const requireApiAuth: RequireApiAuth = createRequireApiAuth({ apiToken, apiAuthDisabled });

type FetchHandler = (req: Request) => Response | Promise<Response>;

function runHandler(handler: FetchHandler) {
  return (c: Context) => handler(c.req.raw);
}

function registerRoutes(app: Hono, routes: Record<string, unknown>): void {
  for (const [pattern, route] of Object.entries(routes)) {
    if (typeof route === "function") {
      app.all(pattern, runHandler(route as FetchHandler));
      continue;
    }

    if (route && typeof route === "object") {
      for (const [method, fn] of Object.entries(route as Record<string, unknown>)) {
        if (typeof fn === "function") {
          app.on(method, pattern, runHandler(fn as FetchHandler));
        }
      }
      app.all(pattern, () => new Response("Method Not Allowed", { status: 405 }));
    }
  }
}

function createApp(routes: Record<string, unknown>): Hono {
  const app = new Hono();

  // Review streaming is mounted as a Hono sub-app rather than through createRoutes, so CORS
  // must run at the parent-app boundary to cover its streaming endpoints too.
  app.use("*", corsMiddleware);
  const compressMiddleware = compress();
  app.use("*", async (context, next) => {
    const pathname = context.req.path;
    const accept = context.req.header("accept") ?? "";
    if (pathname.startsWith("/api/review") || accept.includes("text/event-stream")) {
      await next();
      return;
    }
    return compressMiddleware(context, next);
  });
  app.use("/api/review/*", async (context, next) => {
    const authError = requireApiAuth(context.req.raw);
    if (authError) return authError;
    await next();
  });
  registerRoutes(app, routes);
  app.route("/api/review", createReviewApp());

  app.notFound((c) => {
    if (isProduction) {
      return serveStatic(staticDir, new URL(c.req.raw.url).pathname);
    }

    return new Response("Not Found", { status: 404 });
  });

  app.onError((error) => {
    console.error("[server] Request failed:", error);
    return new Response("Internal Server Error", { status: 500 });
  });

  return app;
}

async function startServer(app: Hono, hostname: string, port: number): Promise<ServerType> {
  const server = await new Promise<ServerType>((resolve, reject) => {
    let didListen = false;
    let server: ServerType;

    const onError = (error: Error) => {
      if (didListen) {
        console.error("[server] Server error:", error);
        return;
      }

      reject(error);
    };

    server = serve(
      {
        fetch: app.fetch,
        hostname,
        port,
      },
      () => {
        didListen = true;
        server.off("error", onError);
        resolve(server);
      },
    );

    server.once("error", onError);
  });

  if ("keepAliveTimeout" in server) {
    server.keepAliveTimeout = 255_000;
  }
  if ("requestTimeout" in server) {
    server.requestTimeout = 255_000;
  }

  return server;
}

const stallChecker = startStallChecker();

// =============================================================================
// Route Handlers
// =============================================================================

type RouteServices = {
  gh: GhService;
  prContext: PrContextService;
  reviewSessions: ReviewSessionService;
};

const createRoutes = ({ gh, prContext, reviewSessions }: RouteServices) => ({
  // Proxy for GitHub assets (images/videos in PR descriptions)
  // This bypasses CORS/ORB issues by fetching through the server with auth
  "/api/github-asset/*": {
    GET: async (req: Request) => {
      const url = new URL(req.url);
      // Extract the asset ID from the path: /api/github-asset/{asset-id}
      const assetId = url.pathname.replace("/api/github-asset/", "");

      if (!assetId || !isGitHubAssetId(assetId)) {
        return new Response("Invalid asset ID", { status: 400 });
      }

      const githubUrl = `https://github.com/user-attachments/assets/${assetId}`;

      try {
        const token = await credential({});

        const response = await fetch(githubUrl, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "*/*",
          },
          redirect: "follow",
        });

        if (!response.ok) {
          return new Response(`Failed to fetch asset: ${response.status}`, {
            status: response.status,
          });
        }

        // Forward the response with proper content-type
        const contentType = response.headers.get("content-type") || "application/octet-stream";
        const body = await response.arrayBuffer();

        return new Response(body, {
          headers: {
            "Content-Type": contentType,
            "Cache-Control": "private, max-age=31536000, immutable",
          },
        });
      } catch (error) {
        console.error("Failed to proxy GitHub asset:", error);
        return new Response("Failed to fetch asset", { status: 500 });
      }
    },
  },

  // tRPC endpoint
  "/api/trpc": (req: Request) => {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: getCorsHeaders(req) });
    }

    return fetchRequestHandler({
      endpoint: "/api/trpc",
      req,
      router: appRouter,
      createContext,
    }).then((response) => withCors(req, response));
  },

  // tRPC procedure path endpoint
  "/api/trpc/*": (req: Request) => {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: getCorsHeaders(req) });
    }

    return fetchRequestHandler({
      endpoint: "/api/trpc",
      req,
      router: appRouter,
      createContext,
    }).then((response) => withCors(req, response));
  },

  "/api/sessions/healthcheck": {
    GET: () => Response.json({ ok: true, instanceId }),
  },

  "/api/app/update-status": {
    GET: async () =>
      Response.json({ ...(await checkAppUpdate()), oneClickUpdate: appUpdateControl.supported }),
  },

  "/api/app/update-job": {
    GET: async () => {
      try {
        return Response.json(await appUpdateControl.status(), {
          headers: { "Cache-Control": "no-store" },
        });
      } catch {
        return Response.json({ error: "Restart supervisor unavailable" }, { status: 503 });
      }
    },
    POST: (req: Request) => appUpdateControl.start(req),
  },

  ...createSessionRoutes({ gh, prContext, reviewSessions, runtime }),
});

// =============================================================================
// Main Application Effect
// =============================================================================

const main = Effect.gen(function* () {
  // Get services from the shared runtime
  const gh = yield* GhService;
  const prContext = yield* PrContextService;
  const prListCache = yield* PrListCacheService;
  const reviewSessions = yield* ReviewSessionService;
  const checkout = yield* PrCheckoutService;

  yield* Effect.tryPromise(() => startReviewRuntime());
  yield* Effect.addFinalizer(() => Effect.promise(stopReviewRuntime));
  yield* Effect.addFinalizer(() => Effect.promise(stopGithubOutboxRuntime));
  const startOutbox = Effect.tryPromise(() =>
    startGithubOutboxRuntime(createGithubOutboxAdapter()),
  ).pipe(
    Effect.as(false),
    Effect.catch((error) => {
      const cause = error.cause;
      if (cause && typeof cause === "object" && "code" in cause && cause.code === "ELOCKED")
        return Effect.succeed(true);
      return Effect.logError(
        "[github-outbox] Startup failed; GitHub writes are unavailable. Check the outbox database before restarting.",
        cause,
      ).pipe(Effect.as(false));
    }),
    Effect.uninterruptible,
  );
  if (yield* startOutbox) {
    yield* Effect.logWarning(
      "[github-outbox] Database ownership lock held; retrying in background.",
    );
    yield* Effect.gen(function* () {
      do {
        yield* Effect.sleep(2_000);
      } while (yield* startOutbox);
    }).pipe(Effect.forkScoped);
  }
  yield* Effect.tryPromise(() => startCommentFeedRuntime()).pipe(
    Effect.catch(() =>
      Effect.logError("[comment-feed] Startup failed; comment feed is unavailable."),
    ),
  );
  yield* Effect.addFinalizer(() => Effect.sync(stopCommentFeedRuntime));

  // Start the PR list background refresh loop (fetches every 15 min)
  yield* prListCache.backgroundLoop.pipe(
    Effect.catch((e) => Effect.log(`[pr-list-cache] Background loop exited: ${e}`)),
    Effect.forkScoped,
  );
  yield* checkout.backgroundCleanupLoop.pipe(
    Effect.catch((e) => Effect.log(`[worktree-cleanup] Background loop exited: ${e}`)),
    Effect.forkScoped,
  );

  const app = createApp(logRoutes(createRoutes({ gh, prContext, reviewSessions }), requireApiAuth));

  // Local-first: avoid exposing an API that can shell out to `gh` on the LAN by default.
  const host = process.env.API_HOST ?? "127.0.0.1";
  const server = yield* Effect.tryPromise(() =>
    startServer(app, host, Number(process.env.API_PORT ?? 3001)),
  );
  const address = server.address();
  const actualPort =
    typeof address === "object" && address ? address.port : (process.env.API_PORT ?? 3001);
  yield* Effect.log(`API server running at http://${host}:${actualPort}`);

  // Warm the same daily cache once at startup without delaying the server or scheduling a loop.
  yield* Effect.tryPromise(() => checkAppUpdate()).pipe(
    Effect.catch(() => Effect.void),
    Effect.forkScoped,
  );

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      console.log("[Shutdown] Stopping server...");
      clearInterval(stallChecker);
      server.close();
    }),
  );

  yield* Effect.never;
});

const shutdown = new AbortController();
const requestShutdown = () => shutdown.abort();
process.once("SIGINT", requestShutdown);
process.once("SIGTERM", requestShutdown);
try {
  await runtime.runPromise(Effect.scoped(main), { signal: shutdown.signal });
} catch (error) {
  if (!shutdown.signal.aborted) throw error;
} finally {
  process.removeListener("SIGINT", requestShutdown);
  process.removeListener("SIGTERM", requestShutdown);
  await runtime.dispose();
}
