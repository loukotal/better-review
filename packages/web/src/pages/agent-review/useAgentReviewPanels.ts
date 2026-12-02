import { type Accessor, createMemo, createSignal, onCleanup, onMount } from "solid-js";

import {
  type AgentReviewPanelVisibility,
  loadFocusMode,
  loadPanelVisibility,
  saveFocusMode,
  savePanelVisibility,
} from "./panel-persistence";

/**
 * Side-panel visibility, focus mode and compact (narrow viewport) layout for
 * the agent review page, persisted to localStorage.
 *
 * Must be called synchronously inside the page component: it registers an
 * `onMount` media-query listener on the caller's owner.
 */
export function useAgentReviewPanels(isDiffSession: Accessor<boolean>) {
  const [panelVisibility, setPanelVisibility] =
    createSignal<AgentReviewPanelVisibility>(loadPanelVisibility());
  const [focusMode, setFocusMode] = createSignal(loadFocusMode());

  const [compactPanels, setCompactPanels] = createSignal(window.innerWidth < 1280);
  onMount(() => {
    const media = window.matchMedia("(max-width: 1279px)");
    const update = () => {
      setCompactPanels(media.matches);
      if (media.matches) setPanelVisibility({ files: false, review: false });
    };
    update();
    media.addEventListener("change", update);
    onCleanup(() => media.removeEventListener("change", update));
  });

  const showFilesPanel = createMemo(
    () => isDiffSession() && panelVisibility().files && !focusMode(),
  );

  const showReviewPanel = createMemo(() => panelVisibility().review && !focusMode());

  const togglePanel = (panel: keyof AgentReviewPanelVisibility) => {
    const next = {
      ...(compactPanels() ? { files: false, review: false } : panelVisibility()),
      [panel]: !panelVisibility()[panel],
    };

    setPanelVisibility(next);
    savePanelVisibility(next);
  };

  const toggleFocusMode = () => {
    const next = !focusMode();
    setFocusMode(next);
    saveFocusMode(next);
  };

  return {
    panelVisibility,
    setPanelVisibility,
    focusMode,
    compactPanels,
    showFilesPanel,
    showReviewPanel,
    togglePanel,
    toggleFocusMode,
  };
}
