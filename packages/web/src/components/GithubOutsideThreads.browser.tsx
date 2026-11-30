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
  const { check, result } = createAssertions(3000);
  const comments = [
    remote(1, "Open question", { threadId: "T1" }),
    remote(2, "Answer", { threadId: "T1", in_reply_to_id: 1 }),
    remote(3, "Settled", { threadId: "T2", line: null, original_line: 3 }),
  ];
  const threads: GithubThreadView[] = [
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
      resolved: true,
    },
  ];
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => (
      <GithubOutsideThreads
        comments={comments}
        allComments={comments}
        threads={threads}
        operations={[]}
        scope={scope}
        onSource={() => {}}
      />
    ),
    host,
  );
  try {
    const groups = [...host.querySelectorAll<HTMLDetailsElement>("[data-github-outside-thread]")];
    check(groups.length === 2, `Expected 2 threads, got ${groups.length}`);
    const [open, resolved] = groups;
    check(open!.open && !resolved!.open, "Resolved thread is not collapsed after the open one");
    check(
      open!.querySelectorAll("[data-github-comment-key]").length === 2,
      "Reply is not grouped under its comment",
    );
    check(
      open!.querySelector("summary")!.textContent!.includes("src/a.ts:9"),
      "Thread lacks file and line",
    );
    check(!!resolved!.querySelector("summary [data-thread-resolved]"), "Resolved state not shown");
    const buttons = (key: string) =>
      [
        ...open!.querySelector(`[data-github-comment-key="${key}"]`)!.querySelectorAll("button"),
      ].map((button) => button.textContent?.trim());
    check(buttons("remote:review-comment:1").includes("Resolve"), "Thread root lacks Resolve");
    check(!buttons("remote:review-comment:2").includes("Resolve"), "Reply repeats thread actions");
    return result();
  } finally {
    dispose();
    host.remove();
  }
}
