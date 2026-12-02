import { readFile } from "node:fs/promises";

import { Effect } from "effect";

import type { ReviewSessionAnnotation } from "@better-review/shared";

import type { ReviewSessionService } from "./agent-sessions";
import { runCommand } from "./command";
import type { GhService } from "./gh/gh";
import { manualSourceResponse } from "./manual-source-route";
import { getErrorMessage } from "./response";
import type { runtime as appRuntime } from "./runtime";
import type { PrContextService } from "./state";

// =============================================================================
// Agent Session Routes (/api/sessions, /api/sessions/*)
// =============================================================================

export type SessionRouteServices = {
  gh: GhService;
  prContext: PrContextService;
  reviewSessions: ReviewSessionService;
  runtime: Pick<typeof appRuntime, "runPromise">;
};

export const createSessionRoutes = ({
  gh,
  prContext,
  reviewSessions,
  runtime,
}: SessionRouteServices) => ({
  "/api/sessions": {
    GET: async (req: Request) => {
      try {
        const scope = new URL(req.url).searchParams.get("scope") ?? undefined;
        const sessions = await runtime.runPromise(reviewSessions.listSessions(scope));
        return Response.json({ sessions });
      } catch (error) {
        return Response.json({ error: getErrorMessage(error) }, { status: 500 });
      }
    },
    POST: async (req: Request) => {
      try {
        const body = (await req.json()) as {
          mode?: "plan" | "message" | "diff";
          origin?: string;
          title?: string;
          cwd?: string;
          repoRoot?: string;
          branch?: string | null;
          payload?:
            | { kind: "markdown"; content: string }
            | { kind: "message"; content: string }
            | {
                kind: "diff";
                rawPatch: string;
                label?: string;
                selectedVariantId?: string;
                variants?: Array<{
                  id: string;
                  label: string;
                  description?: string;
                  baseRef?: string;
                  commit?: { sha: string; message: string };
                  commits?: Array<{ sha: string; message: string }>;
                  rawPatch: string;
                }>;
              };
          returnChannel?: { type: "stdout" | "http"; endpoint?: string };
        };

        if (!body.mode || !body.title || !body.payload) {
          return Response.json({ error: "Missing mode, title, or payload" }, { status: 400 });
        }

        const session = await runtime.runPromise(
          reviewSessions.createSession({
            mode: body.mode,
            origin: body.origin ?? "manual",
            title: body.title,
            cwd: body.cwd,
            repoRoot: body.repoRoot,
            branch: body.branch,
            payload: body.payload,
            returnChannel: body.returnChannel,
          }),
        );

        return Response.json(session, { status: 201 });
      } catch (error) {
        return Response.json({ error: getErrorMessage(error) }, { status: 500 });
      }
    },
  },

  "/api/sessions/*": {
    GET: async (req: Request) => {
      try {
        const url = new URL(req.url);
        const parts = url.pathname.split("/").filter(Boolean);
        const sessionId = parts[2];
        const resource = parts[3];

        if (!sessionId) {
          return Response.json({ error: "Missing sessionId" }, { status: 400 });
        }

        if (resource === "result") {
          const result = await runtime.runPromise(reviewSessions.getResult(sessionId));
          if (!result) {
            return new Response(null, { status: 204 });
          }
          return Response.json(result);
        }

        if (resource === "commits") {
          const session = await runtime.runPromise(reviewSessions.getSession(sessionId));
          if (!session) {
            return Response.json({ error: "Session not found" }, { status: 404 });
          }

          const repoRoot = session.repoRoot ?? session.cwd;
          if (!repoRoot) {
            return Response.json({ error: "Session has no repoRoot/cwd" }, { status: 400 });
          }

          const { stdout, stderr, exitCode } = await runCommand("git", [
            "-C",
            repoRoot,
            "log",
            "--max-count=100",
            "--pretty=format:%H%x00%h%x00%s",
          ]);
          if (exitCode !== 0) {
            return Response.json({ error: stderr || "Failed to list commits" }, { status: 500 });
          }

          return Response.json({
            commits: stdout
              .split("\n")
              .filter(Boolean)
              .map((line) => {
                const [sha, shortSha, subject] = line.split("\0");
                return { sha, shortSha, subject };
              }),
          });
        }

        if (resource === "diff") {
          const baseSha = url.searchParams.get("baseSha");
          const session = await runtime.runPromise(reviewSessions.getSession(sessionId));
          if (!session) {
            return Response.json({ error: "Session not found" }, { status: 404 });
          }

          const repoRoot = session.repoRoot ?? session.cwd;
          if (!repoRoot || !baseSha || !/^[0-9a-fA-F]{7,40}$/.test(baseSha)) {
            return Response.json({ error: "Missing or invalid baseSha" }, { status: 400 });
          }

          const head = await runCommand("git", ["-C", repoRoot, "rev-parse", "HEAD"]);
          if (head.exitCode !== 0) {
            return Response.json(
              { error: head.stderr || "Failed to resolve HEAD" },
              { status: 500 },
            );
          }
          const headSha = head.stdout.trim();

          const diff = await runCommand("git", ["-C", repoRoot, "diff", baseSha, headSha]);
          if (diff.exitCode !== 0) {
            return Response.json({ error: diff.stderr || "Failed to build diff" }, { status: 500 });
          }

          return Response.json({ rawPatch: diff.stdout, headSha });
        }

        if (resource === "file-content") {
          return manualSourceResponse(url.searchParams, sessionId, {
            session: (id) => runtime.runPromise(reviewSessions.getSession(id)),
            prUrl: (id) => runtime.runPromise(prContext.getPrUrlBySessionId(id)),
            sessionScope: (id) => runtime.runPromise(prContext.getSessionScope(id)),
            git: (args) => runCommand("git", args),
            readFile: (absolutePath) => readFile(absolutePath, "utf8"),
            prRefs: (prUrl) =>
              runtime.runPromise(
                Effect.all([gh.getBaseSha(prUrl), gh.getHeadSha(prUrl)], { concurrency: 2 }),
              ),
            prInfo: (prUrl) => runtime.runPromise(gh.getPrInfo(prUrl)),
            remoteContent: (input) => runtime.runPromise(gh.getFileContent(input)),
          });
        }

        if (resource) {
          return Response.json({ error: "Not found" }, { status: 404 });
        }

        const session = await runtime.runPromise(reviewSessions.getSession(sessionId));
        if (!session) {
          return Response.json({ error: "Session not found" }, { status: 404 });
        }

        const prUrl = await runtime.runPromise(prContext.getPrUrlBySessionId(sessionId));

        return Response.json({
          ...session,
          prUrl,
        });
      } catch (error) {
        return Response.json({ error: getErrorMessage(error) }, { status: 500 });
      }
    },

    POST: async (req: Request) => {
      try {
        const url = new URL(req.url);
        const parts = url.pathname.split("/").filter(Boolean);
        const sessionId = parts[2];
        const resource = parts[3];

        if (!sessionId || (resource !== "result" && resource !== "presence")) {
          return Response.json({ error: "Not found" }, { status: 404 });
        }

        const session = await runtime.runPromise(reviewSessions.getSession(sessionId));
        if (!session) {
          return Response.json({ error: "Session not found" }, { status: 404 });
        }

        if (resource === "presence") {
          const body = (await req.json()) as { viewerId?: unknown; active?: unknown };
          if (
            typeof body.viewerId !== "string" ||
            !/^[a-zA-Z0-9-]{1,80}$/.test(body.viewerId) ||
            typeof body.active !== "boolean"
          ) {
            return Response.json({ error: "Invalid review presence" }, { status: 400 });
          }
          await runtime.runPromise(
            reviewSessions.updatePresence(sessionId, body.viewerId, body.active),
          );
          return Response.json({ ok: true });
        }

        const body = (await req.json()) as {
          approved?: boolean;
          feedback?: string;
          annotations?: ReviewSessionAnnotation[];
        };

        if (typeof body.approved !== "boolean") {
          return Response.json({ error: "Missing approved boolean" }, { status: 400 });
        }

        const result = await runtime.runPromise(
          reviewSessions.submitResult(sessionId, {
            mode: session.mode,
            approved: body.approved,
            feedback: body.feedback ?? "",
            annotations: body.annotations ?? [],
          }),
        );

        return Response.json(result, { status: 201 });
      } catch (error) {
        return Response.json({ error: getErrorMessage(error) }, { status: 500 });
      }
    },
  },
});
