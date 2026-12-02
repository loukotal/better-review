import { Show } from "solid-js";

import type { IssueComment, PrDetail, PrInfo } from "@better-review/shared";

import type { OutboxOperations, PrMetadata } from "../hooks/usePrApproval";
import { ExternalLinkIcon } from "../icons/external-link-icon";
import type { projectGithubComments } from "../lib/github-comment-views";
import type { PrTab } from "../lib/pr-navigation";
import type { PrExtrasData } from "../lib/query";
import { ApproveButton } from "./ApproveButton";
import { PrChecks } from "./PrChecks";
import { PrCommentsPanel } from "./PrCommentsPanel";
import { PrDraftControl } from "./PrDraftControl";
import { PrMergePanel } from "./PrMergePanel";
import { PrOverview, type PrDiscussionLocation } from "./PrOverview";
import { PrReviewActions } from "./PrReviewActions";

/** The Overview and Checks tabs of a loaded pull request (everything except Changes). */
export function PrDetailsTab(props: {
  activeTab: PrTab;
  prUrl: string;
  loadedPrUrl: string | null;
  prInfo: PrInfo | null;
  detail?: PrDetail;
  detailView?: PrDetail;
  detailMetadata?: PrMetadata;
  displayMetadata?: PrMetadata;
  detailHead?: string;
  detailError?: string;
  detailStaleNotice?: string;
  mergeDetail?: PrDetail;
  refreshingDetail: boolean;
  onRefreshDetail: () => Promise<unknown>;
  onMergeChanged: () => Promise<void>;
  githubView?: ReturnType<typeof projectGithubComments>;
  operations: OutboxOperations;
  onSource: (location: PrDiscussionLocation) => void;
  loadingComments: boolean;
  commentsUnavailable: boolean;
  reviewThreads?: PrExtrasData["reviewThreads"];
  issueComments: IssueComment[];
  issueCommentsUnavailable: boolean;
  onAddIssueComment: (body: string, draftKey?: string) => Promise<void>;
  onEditIssueComment: (
    commentId: number,
    body: string,
    draftKey?: string,
    expectedBody?: string,
  ) => Promise<void>;
  onDeleteIssueComment: (commentId: number) => Promise<void>;
  canOfferApprove: boolean;
  overviewApproval: { operations: OutboxOperations; state?: "pending" | "synced" };
}) {
  return (
    <main class="min-h-0 flex-1 overflow-y-auto p-3 sm:p-5">
      <div class="mx-auto max-w-5xl space-y-6">
        <Show when={props.detailError && props.activeTab !== "checks"}>
          <p role="alert">{props.detailError}</p>
        </Show>
        <Show
          when={props.detailStaleNotice && !props.detailError && props.activeTab === "overview"}
        >
          <p role="status" class="text-sm text-text-muted">
            Showing previous results for unavailable sections: {props.detailStaleNotice}
          </p>
        </Show>
        <Show when={props.activeTab === "checks" && props.displayMetadata}>
          {(metadata) => (
            <header class="space-y-1">
              <p class="text-xs text-text-muted">
                {props.prInfo?.owner}/{props.prInfo?.repo} · #{metadata().number}
              </p>
              <h1 class="break-words text-lg font-semibold tracking-tight">{metadata().title}</h1>
            </header>
          )}
        </Show>
        <Show
          when={props.activeTab === "overview"}
          fallback={
            <PrChecks
              checks={props.detailView?.checks}
              refreshing={props.refreshingDetail}
              loadError={props.detailError ?? props.detailStaleNotice}
              onRefresh={() => void props.onRefreshDetail().catch(() => {})}
            />
          }
        >
          <PrOverview
            detail={props.detailView}
            url={props.loadedPrUrl!}
            githubView={props.githubView}
            operations={props.operations}
            onSource={props.onSource}
            discussionsState={
              props.loadingComments
                ? "loading"
                : props.commentsUnavailable
                  ? "unavailable"
                  : "available"
            }
            threadEvidence={props.reviewThreads}
          />
          <PrCommentsPanel
            embedded
            prUrl={props.loadedPrUrl}
            githubView={props.githubView}
            comments={props.issueComments}
            loading={props.loadingComments}
            unavailable={props.issueCommentsUnavailable}
            repoOwner={props.prInfo?.owner}
            repoName={props.prInfo?.repo}
            onAddComment={props.onAddIssueComment}
            onEditComment={props.onEditIssueComment}
            onDeleteComment={props.onDeleteIssueComment}
          />
          <div class="flex flex-wrap items-start gap-3">
            <PrDraftControl
              placement="overview"
              url={props.loadedPrUrl!}
              detail={props.detail}
              canSubmit={!props.detailError && props.loadedPrUrl === props.prUrl}
              operations={props.operations}
            />
            <a
              href={props.loadedPrUrl!}
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
              aria-label="Open on GitHub"
            >
              Open on GitHub <ExternalLinkIcon size={12} />
            </a>
            <Show when={props.canOfferApprove}>
              <ApproveButton
                expectedHeadSha={props.detailHead}
                canSubmit={!props.detailError && props.detailMetadata?.state === "OPEN"}
                approvalOperations={props.overviewApproval.operations}
                approvalState={props.overviewApproval.state}
              />
            </Show>
            <PrReviewActions
              url={props.loadedPrUrl!}
              headSha={props.detailHead}
              canSubmit={!props.detailError && props.detailMetadata?.state === "OPEN"}
            />
          </div>
          <Show when={props.mergeDetail}>
            {(value) => (
              <PrMergePanel
                detail={value()}
                pendingComments={
                  props.operations.filter(
                    (item) => item.status !== "synced" && item.status !== "cancelled",
                  ).length
                }
                onChanged={props.onMergeChanged}
              />
            )}
          </Show>
        </Show>
      </div>
    </main>
  );
}
