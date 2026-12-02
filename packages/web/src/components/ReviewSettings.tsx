import { createSignal, Show } from "solid-js";

import { useGithubQueue } from "../context/GithubQueueContext";
import { Popover, Select } from "../design-system";
import { GearIcon } from "../icons/gear-icon";
import { commentFeedSettings, setCommentFeedSettings } from "../lib/comment-feed-settings";
import { getGithubSyncTimeoutMs, setGithubSyncTimeoutMs } from "../lib/github-queue-settings";
import { githubWrites } from "../lib/github-writes";
import { setUiDisplay, UI_ZOOM_LEVELS, uiDisplay, type UiZoom } from "../lib/ui-display";

export function ReviewSettings(
  props: {
    automaticOrder?: boolean;
    onAutomaticOrderChange?: (enabled: boolean) => void;
  } = {},
) {
  const [timeout, setTimeout] = createSignal(getGithubSyncTimeoutMs());
  const queue = useGithubQueue();
  return (
    <Popover label="Review settings" trigger={<GearIcon size={16} />}>
      <div class="space-y-4">
        <label class="block text-sm">
          <span class="mb-1 block">GitHub sync timeout</span>
          <Select
            aria-label="GitHub sync timeout"
            disabled={!!queue?.batchBusy?.()}
            value={String(timeout())}
            onChange={(event) => {
              const value = Number(event.currentTarget.value);
              setGithubSyncTimeoutMs(value);
              githubWrites.setQueueTimeoutMs(value);
              setTimeout(value);
            }}
          >
            {[5, 15, 30, 60].map((minutes) => (
              <option value={String(minutes * 60_000)}>{minutes} minutes</option>
            ))}
          </Select>
          <span class="mt-1 block text-xs text-text-muted">
            Applies to new actions and retries.
          </span>
        </label>
        <label class="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            class="mt-1 accent-accent"
            name="compact-ui"
            checked={uiDisplay().density === "compact"}
            onChange={(event) =>
              setUiDisplay({ density: event.currentTarget.checked ? "compact" : "comfortable" })
            }
          />
          <span>
            Compact UI
            <span class="mt-1 block text-xs text-text-muted">
              Tighter spacing and code rows. Saved in this browser.
            </span>
          </span>
        </label>
        <label class="block text-sm">
          <span class="mb-1 block">Zoom</span>
          <Select
            aria-label="Zoom"
            value={String(uiDisplay().zoom)}
            onChange={(event) =>
              setUiDisplay({ zoom: Number(event.currentTarget.value) as UiZoom })
            }
          >
            {UI_ZOOM_LEVELS.map((zoom) => (
              <option value={String(zoom)}>{zoom === 100 ? "100% (default)" : `${zoom}%`}</option>
            ))}
          </Select>
        </label>
        <label class="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            class="mt-1 accent-accent"
            name="show-comment-feed-on-reviews"
            checked={commentFeedSettings().showOnReviewsPage}
            onChange={(event) =>
              setCommentFeedSettings({ showOnReviewsPage: event.currentTarget.checked })
            }
          />
          <span>
            Show PR comment feed on Reviews page
            <span class="mt-1 block text-xs text-text-muted">
              Display incoming comments on your PRs below the Reviews list. Feed remains available
              in the top navigation.
            </span>
          </span>
        </label>
        <Show when={props.onAutomaticOrderChange}>
          <label class="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              class="mt-1 accent-accent"
              name="automatic-review-order"
              checked={props.automaticOrder}
              onChange={(event) => props.onAutomaticOrderChange?.(event.currentTarget.checked)}
            />
            <span>
              Automatically apply AI review order
              <span class="mt-1 block text-xs text-text-muted">
                Use the latest completed AI order, also after new commits. You can still reorder
                files manually.
              </span>
            </span>
          </label>
        </Show>
      </div>
    </Popover>
  );
}
