import { type Component } from "solid-js";

import { AppHeader } from "../components/AppHeader";
import { CommentFeedSection } from "../components/CommentFeedSection";

const CommentFeedPage: Component = () => {
  return (
    <div class="flex h-screen flex-col bg-bg text-text">
      <AppHeader constrained="wide" />
      <main class="flex-1 overflow-y-auto">
        <div class="mx-auto max-w-[1600px] px-4 py-4">
          <CommentFeedSection mode="full" returnTo="/feed" />
        </div>
      </main>
    </div>
  );
};

export default CommentFeedPage;
