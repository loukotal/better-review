import { Button } from "../design-system";
import { ReviewSettings } from "./ReviewSettings";

/** The bar shown in focus mode, with review settings and the exit control. */
export function FocusModeBar(props: { onExit: () => void }) {
  return (
    <div class="flex items-center justify-between px-3 py-1.5 bg-bg-surface border-b border-accent/30">
      <div class="flex items-center gap-2">
        <span class="text-xs text-accent font-medium">Focus mode</span>
        <span class="hidden sm:inline text-xs text-text-faint">
          Diff takes priority. Press Esc or F to exit.
        </span>
      </div>
      <div class="flex items-center gap-1">
        <ReviewSettings />
        <Button
          onClick={props.onExit}
          variant="ghost"
          size="xs"
          class="text-accent hover:text-accent"
          title="Exit focus mode (F or Esc)"
        >
          Exit <span class="text-accent/60 ml-1 font-mono">F</span>
        </Button>
      </div>
    </div>
  );
}
