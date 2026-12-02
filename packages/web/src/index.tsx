/* @refresh reload */
import "./index.css";
import { Router, Route } from "@solidjs/router";
import { QueryClientProvider } from "@tanstack/solid-query";
import { render } from "solid-js/web";

import App from "./App";
import { AppShell } from "./AppShell";
import { queryClient, restoreCache } from "./lib/query";
import { initializeUiTheme } from "./lib/theme";
import { initializeUiDisplay } from "./lib/ui-display";
import AgentReviewIndexPage from "./pages/AgentReviewIndexPage";
import AgentReviewPage from "./pages/AgentReviewPage";
import CommentFeedPage from "./pages/CommentFeedPage";
import DesignSystemPage from "./pages/DesignSystemPage";
import KanbanPage from "./pages/KanbanPage";
import PrListPage from "./pages/PrListPage";

// Restore cache from IndexedDB on startup
restoreCache();
initializeUiTheme();
initializeUiDisplay();

const root = document.getElementById("root");

if (import.meta.env.DEV && !(root instanceof HTMLElement)) {
  throw new Error(
    "Root element not found. Did you forget to add it to your index.html? Or maybe the id attribute got misspelled?",
  );
}

render(
  () => (
    <QueryClientProvider client={queryClient}>
      <Router root={AppShell}>
        <Route path="/" component={PrListPage} />
        <Route path="/feed" component={CommentFeedPage} />
        <Route path="/agent-review" component={AgentReviewIndexPage} />
        <Route path="/agent-review/:sessionId" component={AgentReviewPage} />
        <Route path="/review" component={App} />
        <Route path="/kanban" component={KanbanPage} />
        <Route path="/design-system" component={DesignSystemPage} />
        <Route path="/_debug/design-system" component={DesignSystemPage} />
      </Router>
    </QueryClientProvider>
  ),
  root!,
);
