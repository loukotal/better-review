/* @refresh reload */
import "./index.css";
import { Router, Route } from "@solidjs/router";
import { QueryClientProvider } from "@tanstack/solid-query";
import { lazy, Suspense } from "solid-js";
import { render } from "solid-js/web";

import { AppShell } from "./AppShell";
import { queryClient, restoreCache } from "./lib/query";
import { initializeUiTheme } from "./lib/theme";
import { initializeUiDisplay } from "./lib/ui-display";

const App = lazy(() => import("./App"));
const AgentReviewIndexPage = lazy(() => import("./pages/AgentReviewIndexPage"));
const AgentReviewPage = lazy(() => import("./pages/AgentReviewPage"));
const CommentFeedPage = lazy(() => import("./pages/CommentFeedPage"));
const DesignSystemPage = lazy(() => import("./pages/DesignSystemPage"));
const KanbanPage = lazy(() => import("./pages/KanbanPage"));
const PrListPage = lazy(() => import("./pages/PrListPage"));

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
      <Suspense>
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
      </Suspense>
    </QueryClientProvider>
  ),
  root!,
);
