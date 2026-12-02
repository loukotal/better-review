import { z } from "zod";

import type { CommentFeedPrState, CommentFeedReviewState } from "@better-review/shared";

import {
  createPrDetailHttp,
  credential,
  parsePrDetailUrl,
  type PrDetailHttpOptions,
} from "../gh/pr-detail-http";
import { formatUtcDate } from "./business-days";
import type { CommentFeedUpsertItem } from "./database";

export interface IndexedAuthoredPr {
  prUrl: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: CommentFeedPrState;
  repository: string;
  isAuthored: boolean;
  closedAt: string | null;
  mergedAt: string | null;
  githubUpdatedAt: string;
  commentsCount: number;
  reviewsCount: number;
  threadsCount: number;
  threadCommentsCount: number;
}

export interface AuthoredPrIndexResult {
  viewerLogin: string;
  prs: IndexedAuthoredPr[];
}

export interface CommentFeedGithubClient {
  fetchAuthoredPrIndex(cutoff: Date): Promise<AuthoredPrIndexResult>;
  fetchPrCommentItems(pr: IndexedAuthoredPr, viewerLogin: string): Promise<CommentFeedUpsertItem[]>;
}

const actorSchema = z
  .object({
    __typename: z.string().optional(),
    login: z.string(),
    avatarUrl: z.string().nullable().optional(),
  })
  .nullable();

const indexedPrNodeSchema = z.object({
  url: z.string(),
  number: z.number(),
  title: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  updatedAt: z.string(),
  closedAt: z.string().nullable(),
  mergedAt: z.string().nullable(),
  repository: z.object({
    nameWithOwner: z.string(),
  }),
  comments: z.object({ totalCount: z.number() }),
  reviews: z.object({ totalCount: z.number() }),
  reviewThreads: z.object({
    totalCount: z.number(),
    nodes: z.array(
      z
        .object({
          comments: z.object({ totalCount: z.number() }),
        })
        .nullable(),
    ),
  }),
});

const indexResponseSchema = z.object({
  data: z
    .object({
      viewer: z.object({ login: z.string() }),
      open: z.object({ nodes: z.array(indexedPrNodeSchema.nullable()) }),
      recentClosed: z.object({ nodes: z.array(indexedPrNodeSchema.nullable()) }),
      participatedOpen: z.object({ nodes: z.array(indexedPrNodeSchema.nullable()) }),
      participatedClosed: z.object({ nodes: z.array(indexedPrNodeSchema.nullable()) }),
    })
    .optional(),
  errors: z.array(z.unknown()).optional(),
});

const issueCommentNodeSchema = z.object({
  id: z.string(),
  databaseId: z.number().nullable(),
  body: z.string(),
  url: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  author: actorSchema,
});

const reviewNodeSchema = z.object({
  id: z.string(),
  databaseId: z.number().nullable(),
  state: z.enum(["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED", "PENDING"]),
  body: z.string(),
  url: z.string(),
  submittedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  author: actorSchema,
});

const threadCommentNodeSchema = z.object({
  id: z.string(),
  databaseId: z.number().nullable(),
  body: z.string(),
  url: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  author: actorSchema,
});

const reviewThreadNodeSchema = z.object({
  id: z.string(),
  isResolved: z.boolean(),
  path: z.string(),
  line: z.number().nullable(),
  originalLine: z.number().nullable(),
  diffSide: z.enum(["LEFT", "RIGHT"]).nullable(),
  comments: z.object({
    nodes: z.array(threadCommentNodeSchema.nullable()),
  }),
});

const prDetailCommentsResponseSchema = z.object({
  data: z
    .object({
      repository: z
        .object({
          pullRequest: z
            .object({
              comments: z.object({ nodes: z.array(issueCommentNodeSchema.nullable()) }),
              reviews: z.object({ nodes: z.array(reviewNodeSchema.nullable()) }),
              reviewThreads: z.object({ nodes: z.array(reviewThreadNodeSchema.nullable()) }),
            })
            .nullable(),
        })
        .nullable(),
    })
    .optional(),
  errors: z.array(z.unknown()).optional(),
});

function isBotActor(actor: { __typename?: string; login: string }): boolean {
  return actor.__typename === "Bot" || actor.login.endsWith("[bot]");
}

function sameLogin(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function createCommentFeedGithubClient(
  options: PrDetailHttpOptions = {},
): CommentFeedGithubClient {
  async function graphql(query: string, variables: Record<string, unknown> = {}) {
    const token = await credential(options);
    const http = createPrDetailHttp(options, token);
    return http("/graphql", "POST", { query, variables });
  }

  return {
    async fetchAuthoredPrIndex(cutoff: Date): Promise<AuthoredPrIndexResult> {
      const cutoffDate = formatUtcDate(cutoff);
      const cutoffMs = cutoff.getTime();
      const prFields = `
        url
        number
        title
        state
        updatedAt
        closedAt
        mergedAt
        repository { nameWithOwner }
        comments { totalCount }
        reviews { totalCount }
        reviewThreads(last: 100) {
          totalCount
          nodes {
            comments { totalCount }
          }
        }
      `;
      const query = `
        query(
          $openQuery: String!
          $closedQuery: String!
          $participatedOpenQuery: String!
          $participatedClosedQuery: String!
        ) {
          viewer { login }
          open: search(query: $openQuery, type: ISSUE, first: 100) {
            nodes { ... on PullRequest { ${prFields} } }
          }
          recentClosed: search(query: $closedQuery, type: ISSUE, first: 100) {
            nodes { ... on PullRequest { ${prFields} } }
          }
          participatedOpen: search(query: $participatedOpenQuery, type: ISSUE, first: 50) {
            nodes { ... on PullRequest { ${prFields} } }
          }
          participatedClosed: search(query: $participatedClosedQuery, type: ISSUE, first: 50) {
            nodes { ... on PullRequest { ${prFields} } }
          }
        }
      `;
      const raw = indexResponseSchema.parse(
        await graphql(query, {
          openQuery: "is:pr is:open author:@me sort:updated-desc",
          closedQuery: `is:pr is:closed author:@me closed:>=${cutoffDate} sort:updated-desc`,
          participatedOpenQuery: "is:pr is:open commenter:@me -author:@me sort:updated-desc",
          participatedClosedQuery: `is:pr is:closed commenter:@me -author:@me closed:>=${cutoffDate} sort:updated-desc`,
        }),
      );
      if (raw.errors?.length || !raw.data) {
        throw new Error("GitHub comment feed index query failed.");
      }

      const seen = new Set<string>();
      const prs: IndexedAuthoredPr[] = [];
      const addNode = (
        node: z.infer<typeof indexedPrNodeSchema> | null,
        isAuthored: boolean,
        enforceCutoff: boolean,
      ) => {
        if (!node || seen.has(node.url)) return;
        if (enforceCutoff) {
          const closedRef = node.mergedAt ?? node.closedAt;
          if (!closedRef || Date.parse(closedRef) < cutoffMs) return;
        }
        let parsed: ReturnType<typeof parsePrDetailUrl>;
        try {
          parsed = parsePrDetailUrl(node.url);
        } catch {
          return;
        }
        seen.add(parsed.url);
        const threadCommentsCount = node.reviewThreads.nodes.reduce(
          (sum, thread) => sum + (thread?.comments.totalCount ?? 0),
          0,
        );
        prs.push({
          prUrl: parsed.url,
          owner: parsed.owner,
          repo: parsed.repo,
          number: node.number,
          title: node.title,
          state: node.state,
          repository: node.repository.nameWithOwner,
          isAuthored,
          closedAt: node.closedAt,
          mergedAt: node.mergedAt,
          githubUpdatedAt: node.updatedAt,
          commentsCount: node.comments.totalCount,
          reviewsCount: node.reviews.totalCount,
          threadsCount: node.reviewThreads.totalCount,
          threadCommentsCount,
        });
      };

      for (const node of raw.data.open.nodes) addNode(node, true, false);
      for (const node of raw.data.recentClosed.nodes) addNode(node, true, true);
      for (const node of raw.data.participatedOpen.nodes) addNode(node, false, false);
      for (const node of raw.data.participatedClosed.nodes) addNode(node, false, true);

      return { viewerLogin: raw.data.viewer.login, prs };
    },

    async fetchPrCommentItems(
      pr: IndexedAuthoredPr,
      viewerLogin: string,
    ): Promise<CommentFeedUpsertItem[]> {
      const query = `
        query($owner: String!, $repo: String!, $number: Int!) {
          repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
              comments(last: 100) {
                nodes {
                  id
                  databaseId
                  body
                  url
                  createdAt
                  updatedAt
                  author { __typename login avatarUrl }
                }
              }
              reviews(last: 100) {
                nodes {
                  id
                  databaseId
                  state
                  body
                  url
                  submittedAt
                  createdAt
                  updatedAt
                  author { __typename login avatarUrl }
                }
              }
              reviewThreads(last: 100) {
                nodes {
                  id
                  isResolved
                  path
                  line
                  originalLine
                  diffSide
                  comments(last: 50) {
                    nodes {
                      id
                      databaseId
                      body
                      url
                      createdAt
                      updatedAt
                      author { __typename login avatarUrl }
                    }
                  }
                }
              }
            }
          }
        }
      `;
      const raw = prDetailCommentsResponseSchema.parse(
        await graphql(query, { owner: pr.owner, repo: pr.repo, number: pr.number }),
      );
      if (raw.errors?.length || !raw.data?.repository?.pullRequest) {
        throw new Error(`GitHub comment feed detail query failed for ${pr.prUrl}.`);
      }

      const pullRequest = raw.data.repository.pullRequest;
      const items: CommentFeedUpsertItem[] = [];

      if (pr.isAuthored) {
        for (const comment of pullRequest.comments.nodes) {
          if (!comment || !comment.author || sameLogin(comment.author.login, viewerLogin)) continue;
          items.push({
            id: `issue:${comment.id}`,
            prUrl: pr.prUrl,
            prNumber: pr.number,
            prTitle: pr.title,
            prState: pr.state,
            repository: pr.repository,
            kind: "issue_comment",
            githubId: comment.databaseId,
            nodeId: comment.id,
            threadId: null,
            threadResolved: null,
            isReply: false,
            reviewState: null,
            authorLogin: comment.author.login,
            authorAvatarUrl: comment.author.avatarUrl ?? null,
            isBot: isBotActor(comment.author),
            body: comment.body,
            filePath: null,
            line: null,
            side: null,
            htmlUrl: comment.url,
            createdAt: comment.createdAt,
            updatedAt: comment.updatedAt,
          });
        }

        for (const review of pullRequest.reviews.nodes) {
          if (!review || !review.author || sameLogin(review.author.login, viewerLogin)) continue;
          if (review.state === "PENDING") continue;
          // Skip empty COMMENTED review wrappers created automatically for inline review comments.
          if (review.state === "COMMENTED" && review.body.trim().length === 0) continue;
          const createdAt = review.submittedAt ?? review.createdAt;
          items.push({
            id: `review:${review.id}`,
            prUrl: pr.prUrl,
            prNumber: pr.number,
            prTitle: pr.title,
            prState: pr.state,
            repository: pr.repository,
            kind: "review",
            githubId: review.databaseId,
            nodeId: review.id,
            threadId: null,
            threadResolved: null,
            isReply: false,
            reviewState: review.state as CommentFeedReviewState,
            authorLogin: review.author.login,
            authorAvatarUrl: review.author.avatarUrl ?? null,
            isBot: isBotActor(review.author),
            body: review.body,
            filePath: null,
            line: null,
            side: null,
            htmlUrl: review.url,
            createdAt,
            updatedAt: review.updatedAt,
          });
        }
      }

      for (const thread of pullRequest.reviewThreads.nodes) {
        if (!thread) continue;
        const comments = thread.comments.nodes.filter(
          (c): c is NonNullable<typeof c> => c !== null,
        );
        const viewerFirstIndex = comments.findIndex(
          (c) => c.author && sameLogin(c.author.login, viewerLogin),
        );
        // For PRs authored by others, only surface replies after the viewer participated in the thread.
        if (!pr.isAuthored && viewerFirstIndex === -1) continue;

        const line = thread.line ?? thread.originalLine ?? null;
        const side = thread.diffSide ?? "RIGHT";
        for (let i = 0; i < comments.length; i++) {
          const comment = comments[i];
          if (!comment.author || sameLogin(comment.author.login, viewerLogin)) continue;
          if (!pr.isAuthored && i <= viewerFirstIndex) continue;
          items.push({
            id: `review_comment:${comment.id}`,
            prUrl: pr.prUrl,
            prNumber: pr.number,
            prTitle: pr.title,
            prState: pr.state,
            repository: pr.repository,
            kind: "review_comment",
            githubId: comment.databaseId,
            nodeId: comment.id,
            threadId: thread.id,
            threadResolved: thread.isResolved,
            isReply: i > 0,
            reviewState: null,
            authorLogin: comment.author.login,
            authorAvatarUrl: comment.author.avatarUrl ?? null,
            isBot: isBotActor(comment.author),
            body: comment.body,
            filePath: thread.path,
            line,
            side,
            htmlUrl: comment.url,
            createdAt: comment.createdAt,
            updatedAt: comment.updatedAt,
          });
        }
      }

      return items;
    },
  };
}
