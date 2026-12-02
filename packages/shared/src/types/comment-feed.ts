export type CommentFeedKind = "review_comment" | "issue_comment" | "review";

export type CommentFeedPrState = "OPEN" | "CLOSED" | "MERGED";

export type CommentFeedReviewState =
  | "APPROVED"
  | "CHANGES_REQUESTED"
  | "COMMENTED"
  | "DISMISSED"
  | "PENDING";

export interface CommentFeedItem {
  id: string;
  prUrl: string;
  prNumber: number;
  prTitle: string;
  prState: CommentFeedPrState;
  repository: string;
  kind: CommentFeedKind;
  githubId: number | null;
  nodeId: string;
  threadId: string | null;
  threadResolved: boolean | null;
  isReply: boolean;
  reviewState: CommentFeedReviewState | null;
  authorLogin: string;
  authorAvatarUrl: string | null;
  isBot: boolean;
  body: string;
  filePath: string | null;
  line: number | null;
  side: "LEFT" | "RIGHT" | null;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
  readAt: string | null;
}

export interface CommentFeedListResult {
  items: CommentFeedItem[];
  unreadCount: number;
  totalCount: number;
  syncedAt: string | null;
  syncError: string | null;
  repositories: string[];
}
