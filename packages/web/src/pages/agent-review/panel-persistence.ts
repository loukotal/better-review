export interface AgentReviewPanelVisibility {
  files: boolean;
  review: boolean;
}

const AGENT_REVIEW_PANELS_STORAGE_KEY = "agent-review-panel-visibility";
const AGENT_REVIEW_FOCUS_MODE_STORAGE_KEY = "agent-review-focus-mode";

export function loadPanelVisibility(): AgentReviewPanelVisibility {
  try {
    const stored = localStorage.getItem(AGENT_REVIEW_PANELS_STORAGE_KEY);
    if (stored) {
      return { files: true, review: true, ...JSON.parse(stored) };
    }
  } catch {}

  return { files: true, review: true };
}

export function savePanelVisibility(visibility: AgentReviewPanelVisibility): void {
  try {
    localStorage.setItem(AGENT_REVIEW_PANELS_STORAGE_KEY, JSON.stringify(visibility));
  } catch {}
}

export function loadFocusMode(): boolean {
  try {
    return localStorage.getItem(AGENT_REVIEW_FOCUS_MODE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveFocusMode(enabled: boolean): void {
  try {
    localStorage.setItem(AGENT_REVIEW_FOCUS_MODE_STORAGE_KEY, String(enabled));
  } catch {}
}
