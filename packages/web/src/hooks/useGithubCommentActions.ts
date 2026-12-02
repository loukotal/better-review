import type { Accessor } from "solid-js";

import type { IssueComment, PRComment } from "@better-review/shared";

import { queueGithubWrite } from "../lib/github-writes";

/**
 * Reply / edit / delete / resolve handlers for remote review comments, threads and issue
 * comments. Each one queues a GitHub write scoped to the loaded PR.
 */
export function useGithubCommentActions(options: {
  prUrl: Accessor<string>;
  loadedPrUrl: Accessor<string | null>;
  comments: Accessor<PRComment[]>;
  issueComments: Accessor<IssueComment[]>;
}) {
  const { prUrl, loadedPrUrl, comments, issueComments } = options;

  const writeScope = () => {
    const url = loadedPrUrl();
    if (!url || url !== prUrl())
      throw new Error("Wait for the selected PR to load. Your draft is preserved.");
    return url;
  };

  const replyToComment = async (commentId: number, body: string, draftKey?: string) => {
    await queueGithubWrite(
      writeScope(),
      {
        kind: "reply",
        target: { source: "remote", kind: "review-comment", id: commentId },
        body,
      },
      draftKey,
    );
  };
  const editComment = async (
    commentId: number,
    body: string,
    draftKey?: string,
    expectedBody?: string,
  ) => {
    const target = comments().find((c) => c.id === commentId);
    if (!target) throw new Error("Comment not loaded. Your draft is preserved.");
    await queueGithubWrite(
      writeScope(),
      {
        kind: "edit-comment",
        target: { source: "remote", kind: "review-comment", id: commentId },
        expectedBody: expectedBody ?? target.body,
        body,
      },
      draftKey,
    );
  };
  const deleteComment = async (commentId: number) => {
    const target = comments().find((c) => c.id === commentId);
    if (!target) throw new Error("Comment not loaded.");
    await queueGithubWrite(writeScope(), {
      kind: "delete-comment",
      target: { source: "remote", kind: "review-comment", id: commentId },
      expectedBody: target.body,
    });
  };
  const resolveThread = async (threadId: string, resolved: boolean) => {
    await queueGithubWrite(writeScope(), {
      kind: resolved ? "resolve-thread" : "unresolve-thread",
      target: { source: "remote", kind: "thread", nodeId: threadId },
    });
  };
  const addIssueComment = async (body: string, draftKey?: string) => {
    await queueGithubWrite(writeScope(), { kind: "issue-comment", body }, draftKey);
  };
  const editIssueComment = async (
    commentId: number,
    body: string,
    draftKey?: string,
    expectedBody?: string,
  ) => {
    const target = issueComments().find((c) => c.id === commentId);
    if (!target) throw new Error("Comment not loaded. Your draft is preserved.");
    await queueGithubWrite(
      writeScope(),
      {
        kind: "edit-comment",
        target: { source: "remote", kind: "issue-comment", id: commentId },
        expectedBody: expectedBody ?? target.body,
        body,
      },
      draftKey,
    );
  };
  const deleteIssueComment = async (commentId: number) => {
    const target = issueComments().find((c) => c.id === commentId);
    if (!target) throw new Error("Comment not loaded.");
    await queueGithubWrite(writeScope(), {
      kind: "delete-comment",
      target: { source: "remote", kind: "issue-comment", id: commentId },
      expectedBody: target.body,
    });
  };

  return {
    writeScope,
    replyToComment,
    editComment,
    deleteComment,
    resolveThread,
    addIssueComment,
    editIssueComment,
    deleteIssueComment,
  };
}
