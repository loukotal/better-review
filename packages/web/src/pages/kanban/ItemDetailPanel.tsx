import { For, Show } from "solid-js";

import type { ProjectBoardItem } from "@better-review/shared";

import { Badge, Button, Card } from "../../design-system";
import { ExternalLinkIcon } from "../../icons/external-link-icon";
import {
  formatTargetWeekBadgeText,
  getStatusBadgeVariant,
  getTypeBadgeVariant,
} from "./kanban-helpers";

export function ItemDetailPanel(props: {
  item: ProjectBoardItem;
  bodyHtml: string;
  statusOptions: { id: string; name: string }[];
  moving: boolean;
  onClose: () => void;
  onMove: (item: ProjectBoardItem, targetStatusOptionId: string | null) => void;
}) {
  return (
    <aside class="w-[380px] h-full border-l border-border bg-bg-surface p-4 overflow-y-auto space-y-4">
      <div class="flex items-start justify-between gap-3">
        <div>
          <p class="text-xs text-text-muted font-medium">Item details</p>
          <h2 class="text-base text-text mt-1">{props.item.content?.title ?? "Untitled"}</h2>
        </div>
        <Button variant="ghost" size="xs" onClick={() => props.onClose()}>
          Close
        </Button>
      </div>

      <div class="flex items-center gap-2 flex-wrap">
        <Badge variant={getTypeBadgeVariant(props.item.content?.type)}>
          {props.item.content?.type ?? "Item"}
        </Badge>
        <Badge variant={getStatusBadgeVariant(props.item.status)}>
          {props.item.status ?? "No status"}
        </Badge>
        <Show when={props.item.targetWeek}>
          {(targetWeek) => (
            <Badge variant="accent">{formatTargetWeekBadgeText(targetWeek())}</Badge>
          )}
        </Show>
      </div>

      <Card padding="md" variant="subtle" class="space-y-3 bg-bg">
        <div class="text-xs text-text-faint">Assignees</div>
        <div class="flex items-center gap-1.5 flex-wrap">
          <Show
            when={(props.item.assignees?.length ?? 0) > 0}
            fallback={<span class="text-sm text-text-faint">Unassigned</span>}
          >
            <For each={props.item.assignees ?? []}>
              {(assignee) => <Badge variant="neutral">@{assignee}</Badge>}
            </For>
          </Show>
        </div>
      </Card>

      <Card padding="md" variant="subtle" class="space-y-3 bg-bg">
        <div class="text-xs text-text-faint">Metadata</div>
        <div class="space-y-1 text-sm text-text-faint">
          <Show when={props.item.content?.repository}>
            <div>
              Repository: <span class="text-text">{props.item.content?.repository}</span>
            </div>
          </Show>
          <Show when={props.item.content?.number}>
            <div>
              Number: <span class="text-text">#{props.item.content?.number}</span>
            </div>
          </Show>
          <Show when={props.item.targetWeek}>
            {(targetWeek) => (
              <div class="flex items-center gap-2">
                <Badge variant="accent">{formatTargetWeekBadgeText(targetWeek())}</Badge>
              </div>
            )}
          </Show>
          <div>
            Item ID: <span class="text-text break-all">{props.item.id}</span>
          </div>
        </div>
      </Card>

      <Card padding="md" variant="subtle" class="space-y-3 bg-bg">
        <div class="text-xs text-text-faint">Description</div>
        <Show
          when={props.bodyHtml.length > 0}
          fallback={<div class="text-sm text-text-faint">No description provided.</div>}
        >
          <div class="typeset text-sm text-text" innerHTML={props.bodyHtml} />
        </Show>
      </Card>

      <Card padding="md" variant="subtle" class="space-y-3 bg-bg">
        <div class="text-xs text-text-faint">Move item</div>
        <div class="flex items-center gap-1.5 flex-wrap">
          <For each={props.statusOptions}>
            {(option) => (
              <Button
                size="xs"
                variant={props.item.status === option.name ? "primary" : "secondary"}
                disabled={props.moving}
                onClick={() => props.onMove(props.item, option.id)}
              >
                {option.name}
              </Button>
            )}
          </For>
          <Button
            size="xs"
            variant={props.item.status === null ? "primary" : "secondary"}
            disabled={props.moving}
            onClick={() => props.onMove(props.item, null)}
          >
            No status
          </Button>
        </div>
      </Card>

      <Show when={props.item.content?.url}>
        <a
          href={props.item.content!.url!}
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-2 text-sm text-accent hover:underline"
        >
          <ExternalLinkIcon size={14} />
          Open on GitHub
        </a>
      </Show>
    </aside>
  );
}
