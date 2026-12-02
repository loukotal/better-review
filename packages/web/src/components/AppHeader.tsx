import { A, useNavigate } from "@solidjs/router";
import { useQuery } from "@tanstack/solid-query";
import { Show, type JSX } from "solid-js";

import { Button } from "../design-system";
import { commentFeedSettings } from "../lib/comment-feed-settings";
import { trpc } from "../lib/trpc";
import { AppUpdateNotice } from "./AppUpdateNotice";
import { COMMENT_FEED_QUERY_PREFIX } from "./CommentFeedSection";
import { ReviewSettings } from "./ReviewSettings";
import { ThemeToggle } from "./ThemeToggle";

/** Shared application navigation; page tools live in the actions slot. */
export function AppHeader(props: {
  actions?: JSX.Element;
  children?: JSX.Element;
  constrained?: boolean | "wide";
  hideNavigation?: boolean;
  onOpenPr?: () => void;
  prSwitcherOpen?: boolean;
  backHref?: string;
  backSteps?: number;
  settings?: JSX.Element;
}) {
  const navigate = useNavigate();
  const unreadQuery = useQuery(() => ({
    queryKey: [...COMMENT_FEED_QUERY_PREFIX, "unreadCount", commentFeedSettings().hideBots],
    queryFn: () => trpc.commentFeed.unreadCount.query({ hideBots: commentFeedSettings().hideBots }),
    enabled: !props.hideNavigation,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    retry: false,
  }));
  const unreadCount = () => unreadQuery.data?.unreadCount ?? 0;
  return (
    <header class="app-header shrink-0 border-b border-border bg-bg-surface">
      <div
        class={`app-header-row flex min-h-12 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 py-1 sm:gap-x-4 sm:gap-y-2 sm:px-4 sm:py-2 ${props.constrained === "wide" ? "mx-auto max-w-[1600px]" : props.constrained ? "mx-auto max-w-6xl" : ""}`}
      >
        <div class="flex flex-wrap items-center gap-2">
          <Show when={props.backHref}>
            {(href) => (
              <A
                href={href()}
                replace
                onClick={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  const steps = props.backSteps;
                  if (steps && steps < window.history.length) {
                    event.preventDefault();
                    navigate(-steps);
                  }
                }}
                aria-label="Back to pull requests"
                class="mr-2 inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
              >
                <span aria-hidden="true">←</span>
                <span class="hidden sm:inline"> Back to pull requests</span>
              </A>
            )}
          </Show>
          <A
            href="/"
            aria-label="Better Review home"
            class="flex shrink-0 items-center gap-2.5 py-1"
          >
            <span class="size-2 bg-accent" aria-hidden="true" />
            <span class="font-mono text-sm font-semibold tracking-tight text-text">
              better-review
            </span>
          </A>
          <AppUpdateNotice />
        </div>
        <div class="app-header-tools flex flex-wrap items-center gap-1 sm:gap-3">
          <Show when={props.actions}>
            <div role="group" aria-label="Page tools" class="flex flex-wrap items-center gap-1">
              {props.actions}
            </div>
          </Show>
          <Show when={!props.hideNavigation}>
            <nav aria-label="Main navigation" class="flex items-center gap-1 text-xs">
              <A
                href="/"
                end
                activeClass="bg-bg-elevated text-text"
                inactiveClass="text-text-muted"
                class="rounded-md px-2 py-1.5 hover:text-text"
              >
                Reviews
              </A>

              <A
                href="/feed"
                activeClass="bg-bg-elevated text-text"
                inactiveClass="text-text-muted"
                class="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 hover:text-text"
              >
                <span>Comments</span>
                <Show when={unreadCount() > 0}>
                  <span
                    class="inline-flex min-w-4 items-center justify-center rounded-full bg-accent px-1 font-mono text-[10px] font-semibold leading-4 text-bg"
                    aria-label={`${unreadCount()} unread comments`}
                  >
                    {unreadCount() > 99 ? "99+" : unreadCount()}
                  </span>
                </Show>
              </A>

              <A
                href="/agent-review"
                activeClass="bg-bg-elevated text-text"
                inactiveClass="text-text-muted"
                class="rounded-md px-2 py-1.5 hover:text-text"
              >
                Agent reviews
              </A>

              <Show
                when={props.onOpenPr}
                fallback={
                  <A
                    href="/review"
                    activeClass="bg-bg-elevated text-text"
                    inactiveClass="text-text-muted"
                    class="rounded-md px-2 py-1.5 hover:text-text"
                  >
                    Open PR
                  </A>
                }
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={props.onOpenPr}
                  aria-expanded={props.prSwitcherOpen}
                  aria-controls="pr-switcher"
                >
                  Open PR
                </Button>
              </Show>
            </nav>
          </Show>
          <ThemeToggle />
          <Show when={props.settings} fallback={<ReviewSettings />}>
            {props.settings}
          </Show>
        </div>
      </div>
      {props.children}
    </header>
  );
}
