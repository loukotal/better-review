import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { tsImport } from "tsx/esm/api";

const { createGithubOutbox } = await tsImport(
  "../packages/better-review/src/github-outbox/outbox.ts",
  import.meta.url,
);
const { createGithubOutboxAdapter } = await tsImport(
  "../packages/better-review/src/github-outbox/github.ts",
  import.meta.url,
);

/** Shared fake GitHub state and production HTTP adapter; no outbound network. */
export function createBrowserGithubActionsFixture() {
  const actor = { id: 42, login: "browser-fixture" };
  const scope = {
    host: "github.com",
    owner: "browser-fixture",
    repo: "isolated",
    number: 1,
    url: "https://github.com/browser-fixture/isolated/pull/1",
  };
  const calls = [];
  let clock;
  let resolved = false;
  let deleted = false;
  let failDelete = false;
  let failEdit = false;
  let loseApprovalResponse = false;
  let loseAppliedApprovalResponse = false;
  let releaseReviewRead;
  let reviewReadGate;
  let rejectApproval = false;
  let releaseApproval;
  let approvalGate;
  let createdIssue;
  let createdReview;
  let approval;
  let appliedApprovalWithoutAck;
  let head = "a".repeat(40);
  let history = [head];
  const comment = {
    id: 20,
    node_id: "comment-node-not-thread",
    body: "action fixture body\n\n<!-- better-review:op:11111111-1111-4111-8111-111111111111 -->",
    user: actor,
    html_url: `${scope.url}#discussion_r20`,
    pull_request_url: "https://api.github.com/repos/browser-fixture/isolated/pulls/1",
    path: "src/example.ts",
    line: 9,
    original_line: 9,
    side: "RIGHT",
    commit_id: "a".repeat(40),
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  const adapter = createGithubOutboxAdapter({
    token: async () => "fixture-token",
    fetch: async (input, init = {}) => {
      const url = new URL(String(input));
      if (url.origin !== "https://api.github.com") throw new Error("Unexpected origin");
      const method = init.method ?? "GET";
      const payload = init.body ? JSON.parse(String(init.body)) : undefined;
      const headers = new Headers(init.headers);
      calls.push({
        path: url.pathname,
        method,
        payload,
        headers: {
          accept: headers.get("accept"),
          contentType: headers.get("content-type"),
          apiVersion: headers.get("x-github-api-version"),
          ifMatch: headers.get("if-match"),
        },
      });
      // GitHub does not support conditional requests for unsafe methods.
      // Real comment GETs return weak ETags; never silently accept this PATCH header.
      if (method === "PATCH" && headers.has("if-match"))
        return Response.json({ message: "Conditional request is not supported" }, { status: 400 });
      if (method === "PATCH" && failEdit)
        return Response.json({ message: "private-response-must-not-escape" }, { status: 422 });
      if (url.pathname === "/user") return Response.json(actor);
      if (url.pathname === "/repos/browser-fixture/isolated/pulls/1" && method === "GET")
        return Response.json({ head: { sha: head } });
      const compare = url.pathname.match(
        /^\/repos\/browser-fixture\/isolated\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/,
      );
      if (compare && method === "GET")
        return Response.json({ status: history.includes(compare[1]) ? "ahead" : "diverged" });
      if (url.pathname === "/repos/browser-fixture/isolated/pulls/1/reviews" && method === "POST") {
        if (approvalGate) await approvalGate;
        if (rejectApproval)
          return Response.json(
            { message: "Fixture rejects the captured approval" },
            { status: 422 },
          );
        if (loseApprovalResponse) {
          loseApprovalResponse = false;
          throw new TypeError("Fixture lost delivery acknowledgement");
        }
        approval = {
          id: calls.filter((call) => call.method === "POST" && call.path.endsWith("/reviews"))
            .length,
          user: actor,
          body: payload.body,
          state: "APPROVED",
          commit_id: payload.commit_id,
          html_url: `${scope.url}#pullrequestreview-fixture`,
        };
        if (loseAppliedApprovalResponse) {
          loseAppliedApprovalResponse = false;
          appliedApprovalWithoutAck = approval;
          throw new TypeError("Fixture applied approval but lost its response");
        }
        return Response.json(approval, { status: 201 });
      }
      if (url.pathname === "/repos/browser-fixture/isolated/pulls/1/reviews" && method === "GET") {
        if (reviewReadGate) await reviewReadGate;
        return Response.json(appliedApprovalWithoutAck ? [appliedApprovalWithoutAck] : []);
      }
      if (
        url.pathname === "/repos/browser-fixture/isolated/pulls/1/comments" &&
        method === "POST"
      ) {
        // Like GitHub, a comment on an older commit reports the head as commit_id and keeps
        // the posted commit and line in original_*.
        createdReview = {
          ...comment,
          id: 21,
          body: payload.body,
          html_url: `${scope.url}#discussion_r21`,
          path: payload.path,
          side: payload.side,
          line: payload.line,
          original_line: payload.line,
          commit_id: head,
          original_commit_id: payload.commit_id,
        };
        return Response.json(createdReview, { status: 201 });
      }
      if (url.pathname === "/repos/browser-fixture/isolated/pulls/comments/21" && createdReview) {
        if (method === "PATCH") createdReview.body = payload.body;
        return Response.json(createdReview, { headers: { etag: 'W/"local-review-version"' } });
      }
      if (
        url.pathname === "/repos/browser-fixture/isolated/issues/1/comments" &&
        method === "POST"
      ) {
        createdIssue = {
          ...comment,
          id: 30,
          body: payload.body,
          html_url: `${scope.url}#issuecomment-30`,
          issue_url: "https://api.github.com/repos/browser-fixture/isolated/issues/1",
        };
        return Response.json(createdIssue, { status: 201 });
      }
      if (url.pathname === "/repos/browser-fixture/isolated/issues/comments/30") {
        if (method === "PATCH" && createdIssue) {
          createdIssue.body = payload.body;
          return Response.json(createdIssue);
        }
        if (method === "DELETE") {
          createdIssue = undefined;
          return new Response(null, { status: 204 });
        }
        return createdIssue
          ? Response.json(createdIssue, { headers: { etag: 'W/"issue-version"' } })
          : Response.json({}, { status: 404 });
      }
      if (url.pathname === "/repos/browser-fixture/isolated/pulls/comments/20") {
        if (method === "PATCH" && !deleted) {
          comment.body = payload.body;
          return Response.json(comment);
        }
        if (method === "DELETE") {
          if (failDelete)
            return Response.json({ message: "Delete fixture denied" }, { status: 403 });
          deleted = true;
          return new Response(null, { status: 204 });
        }
        return deleted
          ? Response.json({}, { status: 404 })
          : Response.json(comment, { headers: { etag: 'W/"review-version"' } });
      }
      if (url.pathname === "/graphql") {
        const query = payload.query;
        if (query.includes("mutation")) {
          if (payload.variables.id !== "actual-thread") throw new Error("Wrong thread identity");
          resolved = !query.includes("unresolveReviewThread");
          const field = resolved ? "resolveReviewThread" : "unresolveReviewThread";
          return Response.json({
            data: { [field]: { thread: { id: "actual-thread", isResolved: resolved } } },
          });
        }
        return Response.json({
          data: {
            node: {
              id: "actual-thread",
              isResolved: resolved,
              pullRequest: { number: 1, repository: { nameWithOwner: "browser-fixture/isolated" } },
            },
          },
        });
      }
      throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
    },
  });
  return {
    actor,
    scope,
    adapter,
    now: () => clock ?? Date.now(),
    async invoke({ kind, input }) {
      if (kind === "clock") {
        clock = Number(input);
        return clock;
      }
      if (kind === "state") return { resolved, deleted, calls, approval, head };
      if (kind === "push") {
        head = input.sha;
        history = input.history ?? (input.rebase ? [head] : [...history, head]);
        return head;
      }
      if (kind === "fail-delete") {
        failDelete = !!input;
        return;
      }
      if (kind === "fail-edit") {
        failEdit = !!input;
        return;
      }
      if (kind === "lose-approval-response") {
        loseApprovalResponse = !!input;
        return;
      }
      if (kind === "lose-applied-approval-response") {
        loseAppliedApprovalResponse = true;
        return;
      }
      if (kind === "hold-review-read") {
        reviewReadGate = new Promise((resolve) => {
          releaseReviewRead = resolve;
        });
        return;
      }
      if (kind === "release-review-read") {
        releaseReviewRead?.();
        reviewReadGate = undefined;
        return;
      }
      if (kind === "reject-approval") {
        rejectApproval = !!input;
        return;
      }
      if (kind === "hold-approval") {
        approvalGate = new Promise((resolve) => {
          releaseApproval = resolve;
        });
        return;
      }
      if (kind === "release-approval") {
        releaseApproval?.();
        approvalGate = undefined;
        return;
      }
      throw new Error(`Unknown fixture action ${kind}`);
    },
    async close() {
      releaseApproval?.();
      releaseReviewRead?.();
    },
  };
}

/** Existing exposed-function fixtures keep their direct worker transport. */
export async function createBrowserGithubActions() {
  const directory = await mkdtemp(join(tmpdir(), "better-review-browser-actions-"));
  const fixture = createBrowserGithubActionsFixture();
  const box = await createGithubOutbox({
    databasePath: join(directory, "outbox.sqlite"),
    adapter: fixture.adapter,
    getCachedActor: () => fixture.actor,
    pollMs: 10,
    now: fixture.now,
  });
  return {
    async invoke(request) {
      const { kind, input } = request;
      if (kind === "enqueue")
        return input && typeof input === "object" && "command" in input
          ? box.enqueue(input.command, input.cycle)
          : box.enqueue(input);
      if (kind === "snapshot") return box.snapshot(fixture.scope);
      if (kind === "pending") return box.listPending();
      if (kind === "heartbeat") return box.heartbeat(input);
      if (kind === "control") return box.control(input);
      if (kind === "batch-control") return box.batchControl(input);
      return fixture.invoke(request);
    },
    async close() {
      await fixture.close();
      await box.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
