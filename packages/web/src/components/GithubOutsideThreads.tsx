import { createMemo, For, Show } from "solid-js";

import type { GithubPrScope } from "@better-review/shared";

import { Badge, Button } from "../design-system";
import {
  githubDiscussionLocation,
  githubThreadForComment,
  groupGithubReviewComments,
  type GithubDiscussionLocation,
} from "../lib/github-comment-views";
import type { BrowserGithubOperation } from "../lib/github-outbox";
import type { GithubCommentView, GithubThreadView } from "../lib/github-outbox-projection";
import { GithubCommentCard } from "./GithubCommentCard";

/** Review threads the displayed patch cannot place, grouped like GitHub's conversation view. */
export function GithubOutsideThreads(props: {
  comments: GithubCommentView[];
  allComments: GithubCommentView[];
  threads: GithubThreadView[];
  operations: BrowserGithubOperation[];
  scope: GithubPrScope;
  onSource: (location: GithubDiscussionLocation) => void;
}) {
  const groups = createMemo(() =>
    groupGithubReviewComments(props.comments, props.operations)
      .map((group) => ({
        ...group,
        location: githubDiscussionLocation(group.root, props.operations, props.allComments),
        thread: githubThreadForComment(
          group.root,
          props.threads,
          props.operations,
          props.allComments,
        ),
      }))
      .sort(
        (a, b) =>
          Number(!!a.thread?.resolved) - Number(!!b.thread?.resolved) ||
          (a.location?.path ?? "").localeCompare(b.location?.path ?? "") ||
          (a.location?.line ?? 0) - (b.location?.line ?? 0),
      ),
  );
  const group = (key: string) => groups().find((item) => item.root.key === key)!;
  const comment = (key: string) => props.comments.find((item) => item.key === key)!;
  return (
    <section aria-label="Review comments outside displayed patch" class="mb-3 space-y-2">
      <h3 class="text-sm text-text-muted">
        Review comments outside the displayed patch ({groups().length})
      </h3>
      <For each={groups().map((item) => item.root.key)}>
        {(key) => (
          <details
            data-github-outside-thread={key}
            open={!group(key).thread?.resolved}
            class="group border border-border bg-bg-elevated"
          >
            <summary class="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 text-xs">
              <span
                aria-hidden="true"
                class="text-text-muted transition-transform group-open:rotate-90"
              >
                ▸
              </span>
              <Show
                when={group(key).location}
                fallback={<span class="text-text-muted">Location unavailable</span>}
              >
                {(location) => (
                  <Button
                    size="xs"
                    variant="ghost"
                    class="font-mono"
                    title="Show this code"
                    onClick={(event) => {
                      event.preventDefault();
                      props.onSource(location());
                    }}
                  >
                    {location().path}:{location().line}
                  </Button>
                )}
              </Show>
              <Show when={group(key).location?.historical}>
                <Badge>Outdated</Badge>
              </Show>
              <Show when={group(key).thread?.resolved}>
                <Badge data-thread-resolved>Resolved</Badge>
              </Show>
              <span class="text-text-muted">
                {group(key).comments.length === 1
                  ? "1 comment"
                  : `${group(key).comments.length} comments`}
              </span>
            </summary>
            <div class="divide-y divide-border border-t border-border px-3">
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
    </section>
  );
}
