import { render } from "solid-js/web";
import superjson from "superjson";

import type { ReviewSnapshot } from "@better-review/shared";

import { ChatPanel } from "../ChatPanel";
import { createAssertions } from "./assertions";
import { fixtureModel } from "./mount-app";

export async function testChatPanelStreamsAssistantTextLiveInBrowser() {
  const { check, wait, result } = createAssertions(5000);
  const originalFetch = window.fetch;
  const revision = "c".repeat(40);
  const sessionId = "live-stream";
  const encoder = new TextEncoder();
  let events!: ReadableStreamDefaultController<Uint8Array>;
  let version = 0;
  const push = (text: string, running: boolean) => {
    const snapshot: ReviewSnapshot = {
      sessionId,
      revision,
      running,
      compacting: false,
      settlements: [],
      messages: [
        {
          id: "user",
          role: "user",
          parts: [{ type: "text", text: "Review this" }],
          metadata: { timestamp: "2026-12-01T00:00:00Z", revision },
        },
        {
          id: "assistant",
          role: "assistant",
          parts: [{ type: "text", text }],
          metadata: { timestamp: "2026-12-01T00:00:00Z", revision },
        },
      ],
    };
    events.enqueue(
      encoder.encode(
        `event: snapshot\ndata: ${JSON.stringify({ version: ++version, snapshot })}\n\n`,
      ),
    );
  };
  const success = (value: unknown) =>
    Response.json({ result: { data: superjson.serialize(value) } });
  window.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      location.href,
    );
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/trpc/prReview.getOrCreateSession")
      return success({
        session: { id: sessionId },
        sessions: [],
        headSha: revision,
        sessionHeadSha: revision,
      });
    if (url.pathname === "/api/trpc/models.current")
      return success({ ...fixtureModel, selectionSource: "saved" });
    if (url.pathname === `/api/review/sessions/${sessionId}/events` && method === "GET")
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            events = controller;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    throw new Error(`Unexpected offline streaming request: ${method} ${url.pathname}`);
  };
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => (
      <ChatPanel
        prUrl="https://github.com/fixture/offline/pull/1"
        prNumber={1}
        repoOwner="fixture"
        repoName="offline"
        files={[]}
        theme="github-light"
        displayedHeadSha={revision}
      />
    ),
    host,
  );
  const text = () => host.textContent ?? "";
  try {
    await wait(() => !!events, "Review event stream was not opened");
    push("First streamed chunk.", true);
    await wait(() => text().includes("First streamed chunk."), "First delta was not rendered");
    const typeset = host.querySelector(".typeset");
    check(typeset, "Live answer did not render markdown");

    push("First streamed chunk. Second streamed chunk.", true);
    await wait(
      () => text().includes("Second streamed chunk."),
      "Second delta did not reach the live answer before the run settled",
    );
    check(text().includes("Writing review"), "Run settled before the second delta was checked");
    check(
      host.querySelector(".typeset") === typeset,
      "Live answer was torn down instead of updated in place",
    );

    push("First streamed chunk. Second streamed chunk. Third **bold** chunk.", true);
    await wait(
      () => host.querySelector(".typeset strong")?.textContent === "bold",
      "Third delta did not render its markdown live",
    );

    push("First streamed chunk. Second streamed chunk. Third **bold** chunk.", false);
    await wait(() => !text().includes("Writing review"), "Run did not settle");
    check(text().includes("Third bold chunk."), "Settled answer lost streamed text");
  } finally {
    dispose();
    host.remove();
    window.fetch = originalFetch;
  }
  return result();
}
