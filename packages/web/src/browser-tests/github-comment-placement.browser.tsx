import { githubCommentOnHead, remoteCommentDetails } from "../lib/github-comment-views";
import type { GithubCommentView } from "../lib/github-outbox-projection";
import { createAssertions } from "./assertions";

const posted = (raw?: Record<string, unknown>): GithubCommentView => ({
  key: "local:review-comment:op",
  operationIds: ["op"],
  pending: false,
  ref: { source: "local", kind: "review-comment", operationId: "op" },
  body: "body",
  deleted: false,
  raw,
});

export function testGithubCommentPlacementAndThreadIdentityInBrowser() {
  const { check, result } = createAssertions(1000);
  const location = { expectedHeadSha: "old" };
  check(
    githubCommentOnHead(posted({ line: 142 }), location, "new"),
    "Posted comment left its line after a later push",
  );
  check(
    !githubCommentOnHead(posted({ line: null, original_line: 42 }), location, "new"),
    "Outdated comment pinned to its old line number",
  );
  check(!githubCommentOnHead(posted(), location, "new"), "Unposted comment moved to a new head");
  check(githubCommentOnHead(posted(), location, "old"), "Unposted comment hidden on its own head");
  const view: GithubCommentView = {
    ...posted({ threadId: "PRRT_1" }),
    confirmed: {
      kind: "review-comment",
      id: 1,
      url: "https://github.com/o/r/pull/1#discussion_r1",
      body: "body",
      author: { id: 1, login: "me" },
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      location: {
        path: "a.ts",
        side: "RIGHT",
        line: 1,
        originalLine: 1,
        commitSha: "a".repeat(40),
      },
    },
  };
  check(
    remoteCommentDetails(view).threadId === "PRRT_1",
    "Own comment without a discovered thread lost GitHub's thread identity",
  );
  return result();
}
