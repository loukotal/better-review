import { createMemo, createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";

import type { GithubPrScope, GithubWriteAction } from "@better-review/shared";

import { Badge, Button, MessageForm, Textarea } from "../design-system";
import { remoteCommentDetails } from "../lib/github-comment-views";
import { createGithubEditorDraft } from "../lib/github-editor-draft";
import type { BrowserGithubOperation } from "../lib/github-outbox";
import type { GithubCommentView, GithubThreadView } from "../lib/github-outbox-projection";
import { queueGithubWrite, refreshGithubActor } from "../lib/github-writes";
import { parseMarkdown } from "../lib/markdown";
import { GithubSyncStatus, githubSyncState } from "./GithubSyncStatus";

/** View-model wrapper: a local ref never masquerades as a GitHub numeric comment ID. */
export function createGithubCommentUiState() {
  const [mode, setMode] = createSignal<"edit" | "reply">();
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string>();
  return { mode, setMode, saving, setSaving, error, setError };
}
export function GithubCommentCard(props: {
  uiState?: ReturnType<typeof createGithubCommentUiState>;
  comment: GithubCommentView;
  displayBody?: string;
  scope: GithubPrScope;
  operations: BrowserGithubOperation[];
  thread?: GithubThreadView;
  /** Inside a thread group: no own frame. Replies leave Reply/Resolve to the thread root. */
  embedded?: boolean;
  threadActions?: boolean;
}) {
  // Polls replace comment objects even when the Markdown is unchanged.
  const displayBody = createMemo(() => props.displayBody ?? props.comment.body);
  const details = createMemo(() => remoteCommentDetails(props.comment));
  const { mode, setMode, saving, setSaving, error, setError } =
    props.uiState ?? createGithubCommentUiState();
  const editDraft = createGithubEditorDraft({
    slot: () => `${props.scope.url}:${props.comment.key}:edit`,
    url: () => props.scope.url,
    lazy: true,
  });
  const replyDraft = createGithubEditorDraft({
    slot: () => `${props.scope.url}:${props.comment.key}:reply`,
    url: () => props.scope.url,
    lazy: true,
  });
  const activeDraft = () => (mode() === "edit" ? editDraft : replyDraft);
  let editor: HTMLTextAreaElement | undefined;
  const dependencies = () =>
    [...new Set([...props.comment.operationIds, ...(props.thread?.operationIds ?? [])])].filter(
      (id) =>
        props.operations.some(
          (item) => item.command.operationId === id && item.status !== "cancelled",
        ),
    );
  const ref = () => props.comment.localRef ?? props.comment.ref;
  const commentOperations = () =>
    props.operations.filter(
      (item) =>
        props.comment.operationIds.includes(item.command.operationId) ||
        !!props.thread?.operationIds.includes(item.command.operationId),
    );
  const syncState = () => {
    const state = githubSyncState(commentOperations());
    if (saving()) return "saving-local";
    if (!props.comment.pending && !props.thread?.pending) return undefined;
    return state ?? "local-pending";
  };
  const submit = async (action: GithubWriteAction) => {
    if (saving()) return;
    const input = mode() ? editor : undefined;
    const selection =
      input && ([input.selectionStart, input.selectionEnd, input.selectionDirection] as const);
    let failed = false;
    setSaving(true);
    setError(undefined);
    try {
      if ("body" in action) {
        await activeDraft().submit((text, key, context) =>
          queueGithubWrite(
            props.scope.url,
            action.kind === "edit-comment"
              ? {
                  ...action,
                  body: text.trim(),
                  expectedBody: context.expectedBody ?? action.expectedBody,
                }
              : reply(text.trim(), context),
            key,
            dependencies(),
          ),
        );
      } else await queueGithubWrite(props.scope.url, action, undefined, dependencies());
      setMode(undefined);
    } catch (cause) {
      failed = true;
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not save changes. Your draft is retained; try saving again.",
      );
    } finally {
      setSaving(false);
      if (failed && input && selection) {
        queueMicrotask(() => {
          if (!input.isConnected) return;
          input.focus({ preventScroll: true });
          input.setSelectionRange(...selection);
        });
      }
    }
  };
  const reply = (text: string, context = replyDraft.context()): GithubWriteAction => {
    const target = ref();
    if (target.kind === "review-comment")
      return { kind: "reply", target: { ...target, kind: "review-comment" }, body: text };
    const quoted = (context.quotedBody ?? props.displayBody ?? props.comment.body)
      .split("\n")
      .slice(0, 3)
      .map((line) => `> ${line}`)
      .join("\n");
    return {
      kind: "issue-comment",
      body: `${quoted}\n\n@${context.replyLogin ?? details().login} ${text}`,
    };
  };
  return (
    <article
      data-github-comment-key={props.comment.key}
      data-comment-deleted={props.comment.deleted ? "true" : undefined}
      class={props.embedded ? "py-2" : "bg-bg-elevated border border-border p-3"}
    >
      <div data-comment-header class="flex items-center gap-2 mb-1 text-sm">
        <Show when={details().avatar}>
          <img src={details().avatar} alt="" class="w-4 h-4 rounded-sm" />
        </Show>
        <span class="text-text">{details().login}</span>
        <Show
          when={details().url}
          fallback={
            <span data-comment-date class="text-text-faint">
              {details().createdAt ? new Date(details().createdAt!).toLocaleDateString() : "Local"}
            </span>
          }
        >
          <a
            data-comment-date
            href={details().url}
            target="_blank"
            rel="noreferrer"
            class="text-text-faint"
          >
            {details().createdAt ? new Date(details().createdAt!).toLocaleDateString() : "GitHub"}
          </a>
        </Show>
        <Show
          when={props.thread?.resolved && !props.embedded && details().inReplyToId === undefined}
        >
          <Badge data-thread-resolved>Resolved</Badge>
        </Show>
        <Show when={syncState()}>
          {(status) => (
            <GithubSyncStatus
              status={status()}
              iconOnly
              scope={props.scope}
              operations={commentOperations()}
            />
          )}
        </Show>
      </div>
      <Show
        when={!props.comment.deleted}
        fallback={
          <>
            <Show
              when={props.comment.pending}
              fallback={<p class="text-sm text-text-muted">Comment deleted</p>}
            >
              <div role="img" aria-label="Deletion pending" class="flex items-center gap-1">
                <span aria-hidden="true" class="inline-flex items-center gap-1">
                  <For each={[0, 1, 2]}>
                    {() => (
                      <GithubSyncStatus
                        status={syncState() ?? "local-pending"}
                        iconOnly
                        operations={commentOperations()}
                      />
                    )}
                  </For>
                </span>
              </div>
            </Show>
            <details>
              <summary>Recover deleted content</summary>
              <pre class="whitespace-pre-wrap">{props.comment.body}</pre>
            </details>
            <Show when={editDraft.body() || replyDraft.body()}>
              <details>
                <summary>Recover unsent editor draft</summary>
                <pre class="whitespace-pre-wrap">{editDraft.body() || replyDraft.body()}</pre>
              </details>
            </Show>
          </>
        }
      >
        <Show when={mode() !== "edit"}>
          <div
            data-comment-body
            class="typeset text-sm text-text-muted"
            innerHTML={parseMarkdown(displayBody(), {
              owner: props.scope.owner,
              repo: props.scope.repo,
            })}
          />
        </Show>
        <Show
          when={!mode()}
          fallback={
            <MessageForm
              aria-label={mode() === "edit" ? "Edit comment" : "Reply to comment"}
              onSubmit={() =>
                submit(
                  mode() === "edit"
                    ? {
                        kind: "edit-comment",
                        target: ref(),
                        body: activeDraft().body().trim(),
                        expectedBody: editDraft.context().expectedBody ?? props.comment.body,
                      }
                    : reply(activeDraft().body().trim()),
                )
              }
            >
              <Textarea
                ref={(element) => {
                  editor = element;
                }}
                aria-label="Comment"
                autofocus
                value={activeDraft().body()}
                onInput={(event) => activeDraft().setBody(event.currentTarget.value)}
                disabled={saving() || !activeDraft().ready()}
              />
              <Button
                type="submit"
                size="sm"
                class="min-w-14"
                aria-label={
                  saving() ? (mode() === "edit" ? "Saving comment" : "Sending reply") : undefined
                }
                disabled={!activeDraft().body().trim() || saving() || !activeDraft().ready()}
              >
                <Show when={saving()} fallback={mode() === "edit" ? "Save" : "Reply"}>
                  <GithubSyncStatus status="saving-local" iconOnly />
                </Show>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setMode(undefined)}
                disabled={saving()}
              >
                Cancel
              </Button>
            </MessageForm>
          }
        >
          <div class="flex gap-2 mt-2">
            <Show when={props.threadActions !== false}>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void replyDraft.open({
                    body: "",
                    context: {
                      quotedBody: props.displayBody ?? props.comment.body,
                      replyLogin: details().login,
                    },
                  });
                  setMode("reply");
                }}
              >
                Reply
              </Button>
            </Show>
            <Show when={details().canEdit}>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void editDraft.open({
                    body: props.comment.body,
                    context: { expectedBody: props.comment.body },
                  });
                  setMode("edit");
                }}
              >
                Edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={saving()}
                onClick={() => {
                  if (confirm("Queue deletion? Content remains recoverable until confirmed."))
                    void submit({
                      kind: "delete-comment",
                      target: ref(),
                      expectedBody: props.comment.body,
                    });
                }}
              >
                Delete
              </Button>
            </Show>
            <Show when={props.thread && props.threadActions !== false}>
              <Button
                size="sm"
                variant="ghost"
                disabled={saving()}
                onClick={() => {
                  const thread = props.thread;
                  if (thread)
                    void submit({
                      kind: thread.resolved ? "unresolve-thread" : "resolve-thread",
                      target: thread.ref,
                    });
                }}
              >
                {props.thread?.resolved ? "Unresolve" : "Resolve"}
              </Button>
            </Show>
          </div>
        </Show>
      </Show>
      <Show when={error() || editDraft.error() || replyDraft.error()}>
        <p role="alert" class="text-error text-sm">
          {error() ?? editDraft.error() ?? replyDraft.error()}
        </p>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            void refreshGithubActor()
              .then(() => setError("Account checked. Your draft is retained; choose Save again."))
              .catch(() =>
                setError(
                  "Cannot reach the local backend. Keep your draft and check gh auth login when it reconnects.",
                ),
              );
          }}
        >
          Check GitHub account
        </Button>
      </Show>
    </article>
  );
}
export function renderGithubCommentCard(
  container: HTMLElement,
  props: Parameters<typeof GithubCommentCard>[0],
) {
  return render(() => <GithubCommentCard {...props} />, container);
}
