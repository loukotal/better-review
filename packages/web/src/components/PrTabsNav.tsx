import { For, Show } from "solid-js";

import type { PrDetail } from "@better-review/shared";

import { Button } from "../design-system";
import type { OutboxOperations } from "../hooks/usePrApproval";
import type { PrTab } from "../lib/pr-navigation";
import { PrDraftControl } from "./PrDraftControl";

/** Overview / Changes / Checks tabs of a loaded PR, with the draft action and detail refresh. */
export function PrTabsNav(props: {
  activeTab: PrTab;
  onSelectTab: (tab: PrTab) => void;
  onPointerDown: () => void;
  draftInStatusSlot: boolean;
  prUrl: string;
  loadedPrUrl: string | null;
  detail?: PrDetail;
  detailError?: string;
  operations: OutboxOperations;
  refreshingDetail: boolean;
  onRefreshDetail: () => Promise<unknown>;
}) {
  return (
    <nav
      aria-label="Pull request tabs"
      class="pr-tabs flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1 sm:gap-2 sm:px-4 sm:py-2"
      onPointerDown={() => props.onPointerDown()}
    >
      <For each={["overview", "changes", "checks"] as const}>
        {(tab) => (
          <Button
            size="sm"
            variant={props.activeTab === tab ? "primary" : "ghost"}
            aria-current={props.activeTab === tab ? "page" : undefined}
            onClick={() => props.onSelectTab(tab)}
          >
            {tab[0].toUpperCase() + tab.slice(1)}
          </Button>
        )}
      </For>
      <div class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 sm:gap-2">
        {/* Draft PRs: the stage action lives with PR navigation unless the
            authored PR's status bar shows it in place of Approve. */}
        <Show when={!props.draftInStatusSlot}>
          <PrDraftControl
            placement="header"
            url={props.loadedPrUrl!}
            detail={props.detail}
            canSubmit={!props.detailError && props.loadedPrUrl === props.prUrl}
            operations={props.operations}
          />
        </Show>
        <Show when={props.activeTab !== "checks"}>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void props.onRefreshDetail().catch(() => {})}
            disabled={props.refreshingDetail}
            aria-busy={props.refreshingDetail}
          >
            <span>
              Refresh<span class="hidden sm:inline"> details</span>
            </span>
          </Button>
        </Show>
      </div>
    </nav>
  );
}
