import { Button } from "../design-system";
import type { PanelVisibility } from "../hooks/usePanelLayout";

/** Header controls for the Changes tab: chat / file-tree panel toggles and focus mode. */
export function PanelToggles(props: {
  panelVisibility: PanelVisibility;
  onTogglePanel: (panel: keyof PanelVisibility) => void;
  onToggleFocusMode: () => void;
}) {
  return (
    <>
      {" "}
      <div class="flex items-center gap-0.5 border-r border-border pr-2 mr-1">
        <Button
          onClick={() => props.onTogglePanel("chat")}
          variant="ghost"
          size="sm"
          class={props.panelVisibility.chat ? "bg-bg-elevated text-text" : "text-text-muted"}
          aria-pressed={props.panelVisibility.chat}
          aria-controls="chat-panel"
          title="Toggle chat panel"
        >
          Chat
        </Button>
        <Button
          onClick={() => props.onTogglePanel("files")}
          variant="ghost"
          size="sm"
          class={props.panelVisibility.files ? "bg-bg-elevated text-text" : "text-text-muted"}
          aria-pressed={props.panelVisibility.files}
          aria-controls="file-tree-panel"
          title="Toggle file tree panel"
        >
          Files
        </Button>
      </div>
      <span class="hidden sm:contents">
        <Button
          onClick={props.onToggleFocusMode}
          variant="ghost"
          size="sm"
          title="Enter focus mode (F)"
        >
          Focus
        </Button>
      </span>
    </>
  );
}
