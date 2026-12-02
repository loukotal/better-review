import assert from "node:assert/strict";
import test from "node:test";

import {
  COMMENT_FEED_SETTINGS_KEY,
  DEFAULT_COMMENT_FEED_SETTINGS,
  loadCommentFeedSettings,
  saveCommentFeedSettings,
} from "./comment-feed-settings";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

test("comment feed settings default to enabled on reviews page and hiding bots", () => {
  const storage = memoryStorage();
  assert.deepEqual(loadCommentFeedSettings(storage), DEFAULT_COMMENT_FEED_SETTINGS);
  assert.equal(DEFAULT_COMMENT_FEED_SETTINGS.showOnReviewsPage, true);
  assert.equal(DEFAULT_COMMENT_FEED_SETTINGS.hideBots, true);
});

test("comment feed settings round-trip through storage", () => {
  const storage = memoryStorage();
  saveCommentFeedSettings({ showOnReviewsPage: false, hideBots: false }, storage);
  assert.deepEqual(loadCommentFeedSettings(storage), {
    showOnReviewsPage: false,
    hideBots: false,
  });

  storage.setItem(COMMENT_FEED_SETTINGS_KEY, "invalid-json");
  assert.deepEqual(loadCommentFeedSettings(storage), DEFAULT_COMMENT_FEED_SETTINGS);
});
