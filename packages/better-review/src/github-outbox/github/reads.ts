import type {
  GithubActor,
  GithubCommentKind,
  GithubOutboxOperation,
  GithubRemoteResult,
} from "@better-review/shared";

import type { GithubOutboxAdapter } from "../types";
import type { Ctx } from "./context";
import { actorMatches, belongs, stageResult, targetPath } from "./decode";
import { clean, error, Failure, invalid, object, positive, text, type Json } from "./evidence";
import type { GithubTransport } from "./transport";

/** Remote evidence reads shared by dispatch and reconciliation. */
export function createGithubReads(
  { request, graphql }: Pick<GithubTransport, "request" | "graphql">,
  maxPages: number,
) {
  async function identity(): ReturnType<GithubOutboxAdapter["identity"]> {
    try {
      const { data } = await request("/user");
      if (!object(data) || !positive(data.id) || !text(data.login) || !data.login) throw invalid();
      return { outcome: "known", actor: { id: data.id, login: data.login } };
    } catch (cause) {
      return {
        outcome: "unavailable",
        error:
          cause instanceof Failure
            ? cause.error
            : error("identity-unknown", "GitHub identity is unavailable.", true),
      };
    }
  }

  async function verify(actor: GithubActor) {
    const current = await identity();
    if (current.outcome === "unavailable") throw new Failure(current.error);
    if (current.actor.id !== actor.id)
      throw new Failure(error("identity-mismatch", "The active GitHub account has changed."));
  }
  async function head(ctx: Ctx, expected: string) {
    const { data } = await request(ctx.pr);
    if (!object(data) || !object(data.head) || !text(data.head.sha)) throw invalid();
    if (data.head.sha !== expected)
      throw new Failure(error("head-changed", "The pull request head has changed."));
  }
  /** Inline comments stay on the commit they were written against, like GitHub's own
   * outdated comments. A rebase or force push drops that commit, so it cannot be used. */
  async function reviewedCommit(ctx: Ctx, reviewed: string) {
    const { data } = await request(ctx.pr);
    if (!object(data) || !object(data.head) || !text(data.head.sha)) throw invalid();
    if (data.head.sha === reviewed) return;
    let comparison: Json;
    try {
      const response = await request(`${ctx.base}/compare/${reviewed}...${data.head.sha}`);
      if (!object(response.data)) throw invalid();
      comparison = response.data;
    } catch (cause) {
      if (cause instanceof Failure && cause.status === 404)
        throw new Failure(
          error("head-changed", "The reviewed commit is no longer in the pull request."),
        );
      throw cause;
    }
    if (comparison.status !== "ahead")
      throw new Failure(
        error("head-changed", "The reviewed commit is no longer in the pull request."),
      );
  }

  async function target(ctx: Ctx, kind: GithubCommentKind, id: number, own = true) {
    const response = await request(targetPath(ctx, kind, id));
    if (!object(response.data) || response.data.id !== id || !belongs(response.data, kind, ctx))
      throw new Failure(
        error("target-changed", "The comment does not belong to this pull request."),
      );
    if (own && !actorMatches(response.data, ctx))
      throw new Failure(error("permission", "The comment belongs to another GitHub account."));
    if (!text(response.data.body)) throw invalid();
    return { ...response, data: response.data, body: clean(response.data.body) };
  }
  async function replyRoot(ctx: Ctx, id: number): Promise<Json> {
    let current = (await target(ctx, "review-comment", id, false)).data;
    const seen = new Set<number>([id]);
    for (let depth = 0; depth < maxPages; depth++) {
      if (current.in_reply_to_id === undefined || current.in_reply_to_id === null) return current;
      if (!positive(current.in_reply_to_id) || seen.has(current.in_reply_to_id)) throw invalid();
      const root = (await target(ctx, "review-comment", current.in_reply_to_id, false)).data;
      if (root.path !== current.path || root.commit_id !== current.commit_id)
        throw new Failure(
          error("target-changed", "The reply parent has conflicting location evidence."),
        );
      seen.add(current.in_reply_to_id);
      current = root;
    }
    throw new Failure(error("unavailable", "The reply parent could not be verified.", true));
  }

  async function thread(ctx: Ctx, nodeId: string) {
    const data = await graphql(
      `
        query ($id: ID!) {
          node(id: $id) {
            ... on PullRequestReviewThread {
              id
              isResolved
              pullRequest {
                number
                repository {
                  nameWithOwner
                }
              }
            }
          }
        }
      `,
      { id: nodeId },
    );
    const node = data.node;
    if (
      !object(node) ||
      node.id !== nodeId ||
      typeof node.isResolved !== "boolean" ||
      !object(node.pullRequest) ||
      node.pullRequest.number !== ctx.command.scope.number ||
      !object(node.pullRequest.repository) ||
      !text(node.pullRequest.repository.nameWithOwner) ||
      node.pullRequest.repository.nameWithOwner.toLowerCase() !==
        `${ctx.command.scope.owner}/${ctx.command.scope.repo}`
    )
      throw new Failure(
        error("target-changed", "The thread does not belong to this pull request."),
      );
    return { kind: "thread" as const, nodeId, resolved: node.isResolved };
  }

  async function stage(ctx: Ctx) {
    const data = await graphql(
      `
        query ($owner: String!, $repo: String!, $number: Int!) {
          viewer {
            databaseId
          }
          repository(owner: $owner, name: $repo) {
            viewerPermission
            pullRequest(number: $number) {
              id
              url
              state
              isDraft
              viewerCanUpdate
              viewerDidAuthor
            }
          }
        }
      `,
      {
        owner: ctx.command.scope.owner,
        repo: ctx.command.scope.repo,
        number: ctx.command.scope.number,
      },
    );
    if (!object(data.viewer) || data.viewer.databaseId !== ctx.command.expectedActor.id)
      throw new Failure(error("identity-mismatch", "The active GitHub account has changed."));
    if (!object(data.repository)) throw invalid();
    const node = data.repository.pullRequest;
    const result = stageResult(ctx, node);
    if (
      !object(node) ||
      node.viewerCanUpdate !== true ||
      !(
        node.viewerDidAuthor === true ||
        ["WRITE", "MAINTAIN", "ADMIN"].includes(String(data.repository.viewerPermission))
      )
    )
      throw new Failure(
        error("permission", "GitHub has not verified permission to change draft status."),
      );
    return result;
  }

  async function enrich(
    result: GithubRemoteResult,
    ctx: Ctx,
    operation: GithubOutboxOperation,
  ): Promise<GithubRemoteResult> {
    if (result.kind !== "review-comment" || operation.status !== "synced") return result;
    try {
      let cursor: string | null = null;
      for (let page = 0; page < maxPages; page++) {
        const data = await graphql(
          `
            query ($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
              repository(owner: $owner, name: $repo) {
                pullRequest(number: $number) {
                  reviewThreads(first: 100, after: $cursor) {
                    nodes {
                      id
                      comments(first: 100) {
                        nodes {
                          databaseId
                        }
                        pageInfo {
                          hasNextPage
                          endCursor
                        }
                      }
                    }
                    pageInfo {
                      hasNextPage
                      endCursor
                    }
                  }
                }
              }
            }
          `,
          {
            owner: ctx.command.scope.owner,
            repo: ctx.command.scope.repo,
            number: ctx.command.scope.number,
            cursor,
          },
        );
        const repository = data.repository;
        if (
          !object(repository) ||
          !object(repository.pullRequest) ||
          !object(repository.pullRequest.reviewThreads)
        )
          return result;
        const threads = repository.pullRequest.reviewThreads;
        if (!Array.isArray(threads.nodes) || !object(threads.pageInfo)) return result;
        for (const node of threads.nodes) {
          if (!object(node) || !text(node.id) || !object(node.comments)) continue;
          let comments = node.comments;
          for (let commentPage = 0; commentPage < maxPages; commentPage++) {
            if (!Array.isArray(comments.nodes) || !object(comments.pageInfo)) break;
            if (comments.nodes.some((item) => object(item) && item.databaseId === result.id))
              return { ...result, threadId: node.id };
            if (comments.pageInfo.hasNextPage !== true || !text(comments.pageInfo.endCursor)) break;
            const more = await graphql(
              `
                query ($id: ID!, $cursor: String!) {
                  node(id: $id) {
                    ... on PullRequestReviewThread {
                      comments(first: 100, after: $cursor) {
                        nodes {
                          databaseId
                        }
                        pageInfo {
                          hasNextPage
                          endCursor
                        }
                      }
                    }
                  }
                }
              `,
              { id: node.id, cursor: comments.pageInfo.endCursor },
            );
            if (!object(more.node) || !object(more.node.comments)) break;
            comments = more.node.comments;
          }
        }
        if (threads.pageInfo.hasNextPage !== true || !text(threads.pageInfo.endCursor))
          return result;
        cursor = threads.pageInfo.endCursor;
      }
    } catch {
      /* Enrichment cannot invalidate a confirmed creation. */
    }
    return result;
  }

  return { identity, verify, head, reviewedCommit, target, replyRoot, thread, stage, enrich };
}

export type GithubReads = ReturnType<typeof createGithubReads>;
