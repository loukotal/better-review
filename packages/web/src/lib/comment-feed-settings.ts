import { createSignal } from "solid-js";

export interface CommentFeedSettings {
  showOnReviewsPage: boolean;
  hideBots: boolean;
}

export const COMMENT_FEED_SETTINGS_KEY = "better-review:comment-feed-settings:v1";
export const DEFAULT_COMMENT_FEED_SETTINGS: CommentFeedSettings = {
  showOnReviewsPage: true,
  hideBots: true,
};

type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

export function loadCommentFeedSettings(storage?: SettingsStorage): CommentFeedSettings {
  try {
    const raw: unknown = JSON.parse(
      (storage ?? localStorage).getItem(COMMENT_FEED_SETTINGS_KEY) ?? "null",
    );
    if (!raw || typeof raw !== "object") return DEFAULT_COMMENT_FEED_SETTINGS;
    const stored = raw as Partial<Record<keyof CommentFeedSettings, unknown>>;
    return {
      showOnReviewsPage:
        typeof stored.showOnReviewsPage === "boolean"
          ? stored.showOnReviewsPage
          : DEFAULT_COMMENT_FEED_SETTINGS.showOnReviewsPage,
      hideBots:
        typeof stored.hideBots === "boolean"
          ? stored.hideBots
          : DEFAULT_COMMENT_FEED_SETTINGS.hideBots,
    };
  } catch {
    return DEFAULT_COMMENT_FEED_SETTINGS;
  }
}

export function saveCommentFeedSettings(
  settings: CommentFeedSettings,
  storage?: SettingsStorage,
): void {
  try {
    (storage ?? localStorage).setItem(COMMENT_FEED_SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
}

const [settingsSignal, setSettingsSignal] = createSignal(loadCommentFeedSettings());
export const commentFeedSettings = settingsSignal;

export function setCommentFeedSettings(patch: Partial<CommentFeedSettings>): void {
  const next = { ...settingsSignal(), ...patch };
  setSettingsSignal(next);
  saveCommentFeedSettings(next);
}
