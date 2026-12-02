import type { FileDiffMetadata } from "@pierre/diffs";
import { A, useLocation, useSearchParams } from "@solidjs/router";
import { Show } from "solid-js";

import type { IssueComment, PrDetail, PrInfo, PrStatus } from "@better-review/shared";

import { Button } from "../design-system";
import { SettingsPanel } from "../diff/SettingsPanel";
import type { ReviewMode } from "../diff/types";
import type { DiffSettings } from "../DiffViewer";
import type { OutboxOperations } from "../hooks/usePrApproval";
import type { projectGithubComments } from "../lib/github-comment-views";
import { advancePrLinkState, prListReturnPath, prPageHref, type PrTab } from "../lib/pr-navigation";
import { ApproveButton } from "./ApproveButton";
import { CompactTools } from "./CompactTools";
import { DiffStatsBadge } from "./DiffStatsBadge";
import { DiffViewToggle, type DiffViewMode } from "./DiffViewToggle";
import { PrCommentsPanel } from "./PrCommentsPanel";
import { PrDraftControl } from "./PrDraftControl";
import { PrStatusBar } from "./PrStatusBar";
import { ReviewModeToggle } from "./ReviewModeToggle";

/**
 * The Changes tab's PR status bar (title, stats, review tools, approve/draft slot) and the
 * collapsible top-level conversation below it.
 */
export function ChangesStatusBar(props: {
  prUrl: string;
  loadedPrUrl: string | null;
  prInfo: PrInfo | null;
  prStatus: PrStatus | null;
  loadingStatus: boolean;
  onSelectTab: (tab: PrTab) => void;
  files: FileDiffMetadata[];
  onToggleFocusMode: () => void;
  reviewMode: ReviewMode;
  onModeChange: (mode: ReviewMode) => void;
  commitCount: number;
  loading: boolean;
  loadingCommits: boolean;
  diffViewMode: DiffViewMode;
  onDiffViewModeChange: (mode: DiffViewMode) => void;
  conversationOpen: boolean;
  onConversationOpenChange: (open: boolean) => void;
  githubView?: ReturnType<typeof projectGithubComments>;
  nextPr: { url: string; title: string } | null;
  settings: DiffSettings;
  onSettingsChange: (settings: DiffSettings) => void;
  reviewCommentsHidden: boolean;
  onToggleReviewCommentsHidden: () => void;
  aiAnnotationCount: number;
  draftInStatusSlot: boolean;
  canOfferApprove: boolean;
  reviewApproval: { operations: OutboxOperations; state?: "pending" | "synced" };
  expectedHeadSha?: string | null;
  detail?: PrDetail;
  detailError?: string;
  operations: OutboxOperations;
  issueComments: IssueComment[];
  loadingComments: boolean;
  onAddIssueComment: (body: string, draftKey?: string) => Promise<void>;
  onEditIssueComment: (
    commentId: number,
    body: string,
    draftKey?: string,
    expectedBody?: string,
  ) => Promise<void>;
  onDeleteIssueComment: (commentId: number) => Promise<void>;
}) {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  return (
    <>
      <div class="px-2 py-1 sm:px-4 sm:py-3 border-t border-border bg-bg flex flex-wrap items-center justify-between gap-x-3 gap-y-1 relative">
        {/* Phones give the PR title the full row; stats and tools wrap below. */}
        <div class="min-w-0 flex-[1_1_100%] sm:flex-1 sm:min-w-64">
          <PrStatusBar
            onOpenChecks={() => props.onSelectTab("checks")}
            status={props.prStatus}
            loading={props.loadingStatus}
            repoOwner={props.prInfo?.owner}
            repoName={props.prInfo?.repo}
          />
        </div>
        <DiffStatsBadge files={props.files} />
        <CompactTools>
          <Button variant="ghost" size="sm" class="sm:hidden" onClick={props.onToggleFocusMode}>
            Focus
          </Button>
          <ReviewModeToggle
            mode={props.reviewMode}
            onModeChange={props.onModeChange}
            commitCount={props.commitCount}
            disabled={props.loading}
          />
          <DiffViewToggle
            mode={props.diffViewMode}
            onModeChange={props.onDiffViewModeChange}
            disabled={props.loading || props.loadingCommits}
          />

          <Button
            variant="ghost"
            size="sm"
            aria-expanded={props.conversationOpen}
            aria-controls="pr-conversation"
            onClick={() => props.onConversationOpenChange(!props.conversationOpen)}
          >
            Conversation
            {props.githubView?.comments.filter(
              (comment) => comment.ref.kind === "issue-comment" && !comment.deleted,
            ).length
              ? ` (${props.githubView!.comments.filter((comment) => comment.ref.kind === "issue-comment" && !comment.deleted).length})`
              : ""}
          </Button>
          <Show when={props.nextPr}>
            {(next) => (
              <A
                href={prPageHref(next().url, {
                  returnTo: prListReturnPath(searchParams.returnTo),
                })}
                state={advancePrLinkState(location.state)}
                class="px-2 py-1 text-xs text-text-muted hover:text-text"
                title={`Next: ${next().title}`}
              >
                Next PR →
              </A>
            )}
          </Show>
          <SettingsPanel settings={props.settings} onChange={props.onSettingsChange}>
            <Button
              fullWidth
              variant="ghost"
              size="sm"
              aria-pressed={!props.reviewCommentsHidden}
              disabled={
                props.aiAnnotationCount === 0 &&
                !props.githubView?.comments.some((comment) => comment.ref.kind === "review-comment")
              }
              onClick={props.onToggleReviewCommentsHidden}
            >
              Inline comments
            </Button>
          </SettingsPanel>
          <Show
            when={props.draftInStatusSlot}
            fallback={
              <Show when={props.canOfferApprove}>
                <ApproveButton
                  approvalOperations={props.reviewApproval.operations}
                  expectedHeadSha={props.expectedHeadSha}
                  canSubmit={props.loadedPrUrl === props.prUrl}
                  approvalState={props.reviewApproval.state}
                />
              </Show>
            }
          >
            <PrDraftControl
              placement="status"
              url={props.loadedPrUrl!}
              detail={props.detail}
              canSubmit={!props.detailError && props.loadedPrUrl === props.prUrl}
              operations={props.operations}
            />
          </Show>
        </CompactTools>
      </div>
      {/* PR Comments (top-level conversation) */}
      <div id="pr-conversation" hidden={!props.conversationOpen}>
        <PrCommentsPanel
          embedded
          prUrl={props.loadedPrUrl}
          githubView={props.githubView}
          comments={props.issueComments}
          loading={props.loadingComments}
          repoOwner={props.prInfo?.owner}
          repoName={props.prInfo?.repo}
          onAddComment={props.onAddIssueComment}
          onEditComment={props.onEditIssueComment}
          onDeleteComment={props.onDeleteIssueComment}
        />
      </div>
    </>
  );
}
