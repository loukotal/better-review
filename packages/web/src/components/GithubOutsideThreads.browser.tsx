import { createSignal } from "solid-js";
import { render } from "solid-js/web";

import { createAssertions } from "../browser-tests/assertions";
import type { GithubCommentView, GithubThreadView } from "../lib/github-outbox-projection";
import { GithubOutsideThreads } from "./GithubOutsideThreads";

const scope = {
  host: "github.com" as const,
  owner: "fixture",
  repo: "fixture",
  number: 1,
  url: "https://github.com/fixture/fixture/pull/1",
};
const remote = (
  id: number,
  body: string,
  extra: Record<string, unknown> = {},
): GithubCommentView => ({
  key: `remote:review-comment:${id}`,
  operationIds: [],
  pending: false,
  ref: { source: "remote", kind: "review-comment", id },
  body,
  deleted: false,
  raw: {
    id,
    body,
    path: "src/a.ts",
    line: null,
    original_line: 9,
    side: "RIGHT",
    original_commit_id: "a".repeat(40),
    user: { login: id === 2 ? "author" : "reviewer", avatar_url: "" },
    created_at: "2026-01-01T00:00:00Z",
    html_url: `${scope.url}#discussion_r${id}`,
    ...extra,
  },
});

export function testOutsidePatchThreadsGroupRepliesAndCollapseResolvedInBrowser() {
  localStorage.removeItem("better-review:outside-thread-read:v1");
  const { check, result } = createAssertions(3000);
  const initialComments = [
    remote(1, "Open question", { threadId: "T1", line: 9 }),
    remote(2, "Answer", { threadId: "T1", line: 9, in_reply_to_id: 1 }),
    remote(
      3,
      "**<sub><sub>![P1](https://img.shields.io/badge/P1-orange)</sub></sub> Outdated finding**",
      {
        threadId: "T2",
        line: null,
        original_line: 12,
      },
    ),
    remote(4, "Settled", { threadId: "T3", line: null, original_line: 3 }),
  ];
  const initialThreads: GithubThreadView[] = [
    {
      key: "t1",
      operationIds: [],
      pending: false,
      ref: { source: "remote", kind: "thread", nodeId: "T1" },
      resolved: false,
    },
    {
      key: "t2",
      operationIds: [],
      pending: false,
      ref: { source: "remote", kind: "thread", nodeId: "T2" },
      resolved: false,
    },
    {
      key: "t3",
      operationIds: [],
      pending: false,
      ref: { source: "remote", kind: "thread", nodeId: "T3" },
      resolved: true,
    },
  ];
  const [comments, setComments] = createSignal(initialComments);
  const [threads, setThreads] = createSignal(initialThreads);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => (
      <GithubOutsideThreads
        comments={comments()}
        allComments={comments()}
        threads={threads()}
        operations={[]}
        scope={scope}
        onSource={() => {}}
      />
    ),
    host,
  );
  try {
    const outer = host.querySelector<HTMLDetailsElement>("[data-github-outside-threads]");
    check(!!outer && outer.open, "Outside-patch section should be open by default when unread");
    const groups = () => [
      ...host.querySelectorAll<HTMLDetailsElement>("[data-github-outside-thread]"),
    ];
    check(groups().length === 3, `Expected 3 threads, got ${groups().length}`);
    const [active, outdated, resolved] = groups();
    check(active!.open, "Non-outdated unresolved thread should be open by default");
    check(outdated!.open, "Unread outdated thread should be open by default");
    check(!resolved!.open, "Resolved thread should be collapsed by default");
    check(
      active!.querySelectorAll("[data-github-comment-key]").length === 2,
      "Reply is not grouped under its comment",
    );
    check(
      active!.querySelector("summary")!.textContent!.includes("src/a.ts:9"),
      "Thread lacks file and line",
    );
    check(
      outdated!.querySelector("summary")!.textContent!.includes("Outdated finding") &&
        !outdated!.querySelector("summary")!.textContent!.includes("<sub>"),
      "Outdated thread summary should show clean preview text",
    );
    check(!!resolved!.querySelector("summary [data-thread-resolved]"), "Resolved state not shown");

    // Toggle resolved thread open and active thread closed, then simulate polls replacing objects.
    resolved!.querySelector("summary")!.click();
    active!.querySelector("summary")!.click();
    check(resolved!.open, "Clicking resolved thread summary should open it");
    check(!active!.open, "Clicking open thread summary should collapse it");

    for (let i = 0; i < 3; i++) {
      setComments(comments().map((c) => ({ ...c })));
      setThreads(threads().map((t) => ({ ...t })));
    }
    check(resolved!.open, "Manually opened thread must stay open across polls");
    check(!active!.open, "Manually collapsed thread must stay collapsed across polls");

    const buttons = (key: string) =>
      [
        ...active!.querySelector(`[data-github-comment-key="${key}"]`)!.querySelectorAll("button"),
      ].map((button) => button.textContent?.trim());
    check(buttons("remote:review-comment:1").includes("Resolve"), "Thread root lacks Resolve");
    check(!buttons("remote:review-comment:2").includes("Resolve"), "Reply repeats thread actions");
    return result();
  } finally {
    dispose();
    host.remove();
    localStorage.removeItem("better-review:outside-thread-read:v1");
  }
}

export function testFileScopedOutsideThreadsMarkReadAndResurfaceInBrowser() {
  localStorage.removeItem("better-review:outside-thread-read:v1");
  const { check, result } = createAssertions(3000);
  const [comments, setComments] = createSignal<GithubCommentView[]>([
    remote(1, "Outdated note on file", { threadId: "T1", line: null, original_line: 42 }),
  ]);
  const [threads, setThreads] = createSignal<GithubThreadView[]>([
    {
      key: "t1",
      operationIds: [],
      pending: false,
      ref: { source: "remote", kind: "thread", nodeId: "T1" },
      resolved: false,
    },
  ]);
  const host = document.createElement("div");
  document.body.append(host);
  const mount = () =>
    render(
      () => (
        <GithubOutsideThreads
          variant="file"
          comments={comments()}
          allComments={comments()}
          threads={threads()}
          operations={[]}
          scope={scope}
          onSource={() => {}}
        />
      ),
      host,
    );
  let dispose = mount();
  try {
    check(
      !host.querySelector("[data-github-outside-threads]"),
      "File variant should not hide threads behind an outer collapsed bar",
    );
    const thread = () => host.querySelector<HTMLDetailsElement>("[data-github-outside-thread]")!;
    check(thread().open, "Unread outdated file thread should be open by default");
    const summary = thread().querySelector("summary")!.textContent ?? "";
    check(summary.includes("Line 42"), "File variant should show compact Line N label");
    check(!summary.includes("src/a.ts:42"), "File variant should not repeat file path");
    check(summary.includes("Outdated note on file"), "File variant should show preview text");

    // Mark read -> collapses and persists across polls and remount.
    thread().querySelector<HTMLButtonElement>("[data-thread-read-toggle]")!.click();
    check(!thread().open, "Marking thread read should collapse it");
    check(!!thread().querySelector("[data-thread-read]"), "Read badge should appear");

    setComments(comments().map((c) => ({ ...c })));
    setThreads(threads().map((t) => ({ ...t })));
    check(!thread().open, "Read thread should remain collapsed after poll");

    dispose();
    dispose = mount();
    check(!thread().open, "Read thread should stay collapsed after remount");

    // New reply arrives -> resurfaces as unread and open.
    setComments([
      ...comments(),
      remote(2, "Follow-up reply", {
        threadId: "T1",
        line: null,
        original_line: 42,
        in_reply_to_id: 1,
      }),
    ]);
    check(thread().open, "New reply should resurface a read thread as open");
    check(!thread().querySelector("[data-thread-read]"), "Read badge should clear on new reply");
    return result();
  } finally {
    dispose();
    host.remove();
    localStorage.removeItem("better-review:outside-thread-read:v1");
  }
}
