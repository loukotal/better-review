import { For, Show } from "solid-js";

import type { ProjectBoardItem } from "@better-review/shared";

import { Badge, Card } from "../../design-system";
import { CheckIcon } from "../../icons/check-icon";
import { CircleIcon } from "../../icons/circle-icon";
import { ExternalLinkIcon } from "../../icons/external-link-icon";
import { SpinnerIcon } from "../../icons/spinner-icon";
import {
  formatTargetWeekBadgeText,
  getStatusBadgeVariant,
  getTypeBadgeVariant,
  isDoneStatus,
  statusIconClass,
} from "./kanban-helpers";

export interface KanbanCardStyleConfig {
  cardVariant: "subtle" | "outline" | "raised";
  padding: "sm" | "md";
  rootClass: string;
  headerClass: string;
  titleClass: string;
  metaClass: string;
  footerClass: string;
}

export function KanbanCard(props: {
  item: ProjectBoardItem;
  styleConfig: KanbanCardStyleConfig;
  moving: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <Card
      draggable={!props.moving}
      onClick={() => props.onSelect()}
      onDragStart={(e) => {
        e.dataTransfer?.setData(
          "application/x-better-review-project-item",
          JSON.stringify({ itemId: props.item.id }),
        );
        e.dataTransfer!.effectAllowed = "move";
      }}
      variant={props.styleConfig.cardVariant}
      padding={props.styleConfig.padding}
      interactive
      class={`text-sm group cursor-grab active:cursor-grabbing bg-bg-surface ${
        props.styleConfig.rootClass
      } ${props.moving ? "opacity-50" : ""} ${props.selected ? "border-accent" : ""}`}
    >
      <div class={`flex items-center justify-between gap-2 ${props.styleConfig.headerClass}`}>
        <div class="flex items-center gap-2 flex-wrap">
          <Show
            when={isDoneStatus(props.item.status)}
            fallback={<CircleIcon size={12} class={statusIconClass(props.item.status)} />}
          >
            <CheckIcon size={12} class={statusIconClass(props.item.status)} />
          </Show>
          <Badge variant={getTypeBadgeVariant(props.item.content?.type)}>
            {props.item.content?.type ?? "Item"}
          </Badge>
          <Badge variant={getStatusBadgeVariant(props.item.status)}>
            {props.item.status ?? "No status"}
          </Badge>
        </div>

        <div class="flex items-center gap-1">
          <Show when={props.moving}>
            <SpinnerIcon size={12} class="animate-spin text-accent" />
          </Show>
          <Show when={props.item.content?.url}>
            <a
              href={props.item.content!.url!}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              class="inline-flex items-center justify-center text-text-faint hover:text-accent transition-colors"
              aria-label="Open item on GitHub"
              title="Open on GitHub"
            >
              <ExternalLinkIcon size={13} />
            </a>
          </Show>
        </div>
      </div>

      <div class={props.styleConfig.titleClass}>{props.item.content?.title ?? "Untitled"}</div>

      <div class={props.styleConfig.metaClass}>
        <Show when={props.item.content?.repository}>
          <span>{props.item.content?.repository}</span>
        </Show>
        <Show when={props.item.content?.number}>
          <span>#{props.item.content?.number}</span>
        </Show>
      </div>

      <div class={`flex items-center gap-1.5 flex-wrap ${props.styleConfig.footerClass}`}>
        <Show when={props.item.targetWeek}>
          {(targetWeek) => (
            <Badge variant="accent" class="text-[0.6875rem]" title="Target week">
              {formatTargetWeekBadgeText(targetWeek())}
            </Badge>
          )}
        </Show>
        <Show
          when={(props.item.assignees?.length ?? 0) > 0}
          fallback={<span class="text-[0.6875rem] text-text-faint">Unassigned</span>}
        >
          <For each={props.item.assignees?.slice(0, 3) ?? []}>
            {(assignee) => (
              <Badge variant="neutral" class="text-[0.6875rem]">
                @{assignee}
              </Badge>
            )}
          </For>
          <Show when={(props.item.assignees?.length ?? 0) > 3}>
            <Badge variant="neutral" class="text-[0.6875rem]">
              +{(props.item.assignees?.length ?? 0) - 3}
            </Badge>
          </Show>
        </Show>
      </div>
    </Card>
  );
}
