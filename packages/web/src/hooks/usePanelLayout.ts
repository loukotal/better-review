import { createEffect, createSignal, onCleanup, onMount, type Accessor } from "solid-js";

const PANELS_STORAGE_KEY = "panel-visibility";
const FOCUS_MODE_STORAGE_KEY = "focus-mode";

export interface PanelVisibility {
  chat: boolean;
  files: boolean;
}

function loadPanelVisibility(): PanelVisibility {
  try {
    const stored = localStorage.getItem(PANELS_STORAGE_KEY);
    if (stored) {
      return { chat: false, files: true, ...JSON.parse(stored) };
    }
  } catch {}
  return { chat: false, files: true };
}

function savePanelVisibility(visibility: PanelVisibility): void {
  try {
    localStorage.setItem(PANELS_STORAGE_KEY, JSON.stringify(visibility));
  } catch {}
}

/**
 * Chat/file-tree panel visibility, the compact-layout breakpoint and focus mode, with their
 * localStorage persistence. Call synchronously inside the component that owns the layout.
 */
export function usePanelLayout(options: {
  /** Whether the Changes tab is active; the focus-mode shortcut only applies there. */
  changesActive: Accessor<boolean>;
  /** Whether the URL asks for the chat panel to be shown (`?showChat=1`). */
  showChatRequested: Accessor<boolean>;
}) {
  const { changesActive, showChatRequested } = options;

  // Panel visibility
  const [compactLayout, setCompactLayout] = createSignal(false);
  const [panelVisibility, setPanelVisibility] =
    createSignal<PanelVisibility>(loadPanelVisibility());
  const togglePanel = (panel: keyof PanelVisibility) => {
    const opening = !panelVisibility()[panel];
    const newVisibility =
      compactLayout() && opening
        ? { chat: panel === "chat", files: panel === "files" }
        : { ...panelVisibility(), [panel]: opening };
    setPanelVisibility(newVisibility);
    savePanelVisibility(newVisibility);
  };

  onMount(() => {
    const query = window.matchMedia("(max-width: 1279px)");
    const syncLayout = () => {
      const enteringCompactLayout = query.matches && !compactLayout();
      setCompactLayout(query.matches);

      if (enteringCompactLayout) {
        setPanelVisibility({ chat: false, files: false });
      }
    };

    syncLayout();
    query.addEventListener("change", syncLayout);
    onCleanup(() => query.removeEventListener("change", syncLayout));
  });
  createEffect(() => {
    if (showChatRequested()) {
      setPanelVisibility((previous) => ({
        ...previous,
        chat: true,
        ...(compactLayout() ? { files: false } : {}),
      }));
    }
  });
  // Focus mode - hides header and chat, maximizes diff area
  const [focusMode, setFocusMode] = createSignal(
    localStorage.getItem(FOCUS_MODE_STORAGE_KEY) === "true",
  );
  const toggleFocusMode = () => {
    const next = !focusMode();
    setFocusMode(next);
    localStorage.setItem(FOCUS_MODE_STORAGE_KEY, String(next));
  };

  // Keyboard shortcut for focus mode
  onMount(() => {
    const handler = (e: KeyboardEvent) => {
      if (!changesActive()) return;
      // Don't trigger in input/textarea/contenteditable
      const tag = (e.target as HTMLElement)?.tagName;
      const isEditable = (e.target as HTMLElement)?.isContentEditable;
      if (tag === "INPUT" || tag === "TEXTAREA" || isEditable) return;
      if (e.key === "f" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleFocusMode();
      }
      if (e.key === "Escape" && focusMode()) {
        e.preventDefault();
        toggleFocusMode();
      }
    };
    window.addEventListener("keydown", handler);
    onCleanup(() => window.removeEventListener("keydown", handler));
  });

  return {
    compactLayout,
    panelVisibility,
    setPanelVisibility,
    togglePanel,
    focusMode,
    toggleFocusMode,
  };
}
