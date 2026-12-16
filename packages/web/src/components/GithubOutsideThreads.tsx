import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import type { GithubPrScope } from "@better-review/shared";

import { Badge, Button } from "../design-system";
import {
  githubDiscussionLocation,
  githubThreadForComment,
  groupGithubReviewComments,
  remoteCommentDetails,
  type GithubDiscussionLocation,
} from "../lib/github-comment-views";
import type { BrowserGithubOperation } from "../lib/github-outbox";
import type { GithubCommentView, GithubThreadView } from "../lib/github-outbox-projection";
import {
  isOutsideThreadRead,
  setOutsideThreadRead,
  subscribeOutsideThreadRead,
  threadReadFingerprint,
} from "../lib/outside-thread-read";
import { GithubCommentCard } from "./GithubCommentCard";

function threadPreviewText(body: string): string {
  return body
    .replace(/<!--(?:(?!-->)[\s\S])*-->/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/[*_~`#>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Review threads the displayed patch cannot place on a line, either attached to their file or grouped above the diff. */
export function GithubOutsideThreads(props: {
  comments: GithubCommentView[];
  allComments: GithubCommentView[];
  threads: GithubThreadView[];
  operations: BrowserGithubOperation[];
  scope: GithubPrScope;
  onSource: (location: GithubDiscussionLocation) => void;
  variant?: "top" | "file";
}) {
  const [readVersion, setReadVersion] = createSignal(0);
  onCleanup(subscribeOutsideThreadRead(() => setReadVersion((value) => value + 1)));
  const [manualOpen, setManualOpen] = createSignal<Record<string, boolean>>({});
  const [outerManualOpen, setOuterManualOpen] = createSignal<boolean | undefined>(undefined);

  const groups = createMemo(() => {
    readVersion();
    return groupGithubReviewComments(props.comments, props.operations)
      .map((group) => {
        const fingerprint = threadReadFingerprint(group.comments);
        const thread = githubThreadForComment(
          group.root,
          props.threads,
          props.operations,
          props.allComments,
        );
        const read =
          !thread?.resolved && isOutsideThreadRead(props.scope.url, group.root.key, fingerprint);
        return {
          ...group,
          author: remoteCommentDetails(group.root).login,
          preview: threadPreviewText(group.root.body),
          fingerprint,
          read,
          location: githubDiscussionLocation(group.root, props.operations, props.allComments),
          thread,
        };
      })
      .sort(
        (a, b) =>
          Number(!!a.thread?.resolved) - Number(!!b.thread?.resolved) ||
          Number(a.read) - Number(b.read) ||
          (a.location?.path ?? "").localeCompare(b.location?.path ?? "") ||
          (a.location?.line ?? 0) - (b.location?.line ?? 0),
      );
  });

  const unreadUnresolvedCount = createMemo(
    () => groups().filter((item) => !item.thread?.resolved && !item.read).length,
  );
  const unresolvedCount = createMemo(
    () => groups().filter((item) => !item.thread?.resolved).length,
  );
  const outdatedCount = createMemo(
    () => groups().filter((item) => item.location?.historical).length,
  );
  const isFileVariant = () => props.variant === "file";
  const group = (key: string) => groups().find((item) => item.root.key === key)!;
  const comment = (key: string) => props.comments.find((item) => item.key === key)!;

  const isThreadOpen = (key: string) => {
    const override = manualOpen()[key];
    if (override !== undefined) return override;
    const item = group(key);
    return !item.thread?.resolved && !item.read;
  };

  const toggleThread = (key: string) => {
    const next = !isThreadOpen(key);
    setManualOpen((current) => ({ ...current, [key]: next }));
  };

  const toggleRead = (key: string) => {
    const item = group(key);
    const nextRead = !item.read;
    setOutsideThreadRead(props.scope.url, key, nextRead ? item.fingerprint : null);
    setManualOpen((current) => {
      if (!(key in current)) return current;
      const copy = { ...current };
      delete copy[key];
      return copy;
    });
  };

  const isOuterOpen = () => outerManualOpen() ?? unreadUnresolvedCount() > 0;
  const toggleOuter = () => setOuterManualOpen(!isOuterOpen());

  const threadList = () => (
    <For each={groups().map((item) => item.root.key)}>
      {(key) => (
        <details
          data-github-outside-thread={key}
          open={isThreadOpen(key)}
          class={
            isFileVariant()
              ? "group/thread border-b border-border bg-bg-elevated/40 last:border-b-0"
              : "group/thread rounded border border-border bg-bg-surface"
          }
        >
          <summary
            onClick={(event) => {
              event.preventDefault();
              toggleThread(key);
            }}
            class="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 text-xs select-none hover:bg-bg-elevated/60"
          >
            <span
              aria-hidden="true"
              class="shrink-0 text-text-muted transition-transform group-open/thread:rotate-90"
            >
              ▸
            </span>
            <Show
              when={group(key).location}
              fallback={<span class="shrink-0 text-text-muted">Location unavailable</span>}
            >
              {(location) => (
                <Button
                  size="xs"
                  variant="ghost"
                  class={
                    isFileVariant() ? "shrink-0 font-mono" : "max-w-72 shrink-0 truncate font-mono"
                  }
                  title={`Show ${location().path}:${location().line}`}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    props.onSource(location());
                  }}
                >
                  {isFileVariant()
                    ? `Line ${location().line}`
                    : `${location().path}:${location().line}`}
                </Button>
              )}
            </Show>
            <span class="shrink-0 font-medium text-text">{group(key).author}</span>
            <Show when={group(key).preview}>
              <span class="min-w-0 flex-1 truncate text-text-muted">{group(key).preview}</span>
            </Show>
            <span class="ml-auto flex shrink-0 items-center gap-1.5">
              <Show when={group(key).location?.historical}>
                <Badge>Outdated</Badge>
              </Show>
              <Show when={group(key).thread?.resolved}>
                <Badge data-thread-resolved>Resolved</Badge>
              </Show>
              <Show when={group(key).read}>
                <Badge data-thread-read>Read</Badge>
              </Show>
              <span class="text-text-muted">
                {group(key).comments.length === 1
                  ? "1 comment"
                  : `${group(key).comments.length} comments`}
              </span>
              <Show when={!group(key).thread?.resolved}>
                <Button
                  size="xs"
                  variant="ghost"
                  data-thread-read-toggle
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    toggleRead(key);
                  }}
                >
                  {group(key).read ? "Unread" : "Mark read"}
                </Button>
              </Show>
            </span>
          </summary>
          <div class="divide-y divide-border border-t border-border bg-bg-surface px-3">
            <For each={group(key).comments.map((item) => item.key)}>
              {(commentKey) => (
                <div class={commentKey === key ? "" : "ml-4 border-l border-border pl-3"}>
                  <GithubCommentCard
                    embedded
                    threadActions={commentKey === key}
                    comment={comment(commentKey)}
                    scope={props.scope}
                    operations={props.operations}
                    thread={group(key).thread}
                  />
                </div>
              )}
            </For>
          </div>
        </details>
      )}
    </For>
  );

  return (
    <Show
      when={!isFileVariant()}
      fallback={
        <section
          aria-label="Outdated review comments on this file"
          data-file-outside-threads
          class="border-x border-border"
        >
          {threadList()}
        </section>
      }
    >
      <section aria-label="Review comments outside displayed patch" class="mb-3">
        <details
          data-github-outside-threads
          open={isOuterOpen()}
          class="group/outside rounded border border-border bg-bg-elevated"
        >
          <summary
            onClick={(event) => {
              event.preventDefault();
              toggleOuter();
            }}
            class="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 text-xs select-none hover:bg-bg-surface/60"
          >
            <span
              aria-hidden="true"
              class="text-text-muted transition-transform group-open/outside:rotate-90"
            >
              ▸
            </span>
            <span class="font-medium text-text">Outside-patch comments ({groups().length})</span>
            <Show when={unresolvedCount() > 0}>
              <Badge>{unresolvedCount()} unresolved</Badge>
            </Show>
            <Show when={outdatedCount() > 0}>
              <Badge>{outdatedCount()} outdated</Badge>
            </Show>
            <Show when={unresolvedCount() === 0 && groups().length > 0}>
              <Badge data-all-resolved>All resolved</Badge>
            </Show>
          </summary>
          <div class="space-y-1.5 border-t border-border p-2">{threadList()}</div>
        </details>
      </section>
    </Show>
  );
}
