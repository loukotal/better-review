import {
  isGithubOutboxCommand,
  type GithubOutboxOperation,
  type SearchedPr,
  type GithubWriteAction,
} from "@better-review/shared";

import {
  githubWrites,
  githubPrScope,
  queueGithubWrite,
  refreshGithubActor,
} from "../lib/github-writes";
import { createAssertions } from "./assertions";
import { mountAppFixture } from "./mount-app";

const url = "https://github.com/browser-fixture/isolated/pull/1";
async function exercise(kind: "approve" | "issue-comment", failed = false) {
  const { check, wait, result } = createAssertions(4000);
  const scope = githubPrScope(url);
  let release!: () => void;
  const admission = new Promise<void>((resolve) => {
    release = resolve;
  });
  let posts = 0,
    lists = 0,
    extras = 0,
    confirmed = false;
  const operations: GithubOutboxOperation[] = [];
  const list = () => ({
    fetchedAt: Date.now(),
    prs: [
      {
        url,
        headRefOid: "a".repeat(40),
        number: 1,
        title: "Persistent queue fixture",
        repository: { name: "isolated", nameWithOwner: "browser-fixture/isolated" },
        author: { login: "another-user" },
        createdAt: "2026-01-01T00:00:00Z",
        isDraft: false,
        isAuthor: false,
        reviewRequested: true,
        myReviewState: confirmed ? "APPROVED" : null,
        reviewDecision: confirmed ? "APPROVED" : "REVIEW_REQUIRED",
        additions: 1,
        deletions: 1,
        ciStatus: null,
      } satisfies SearchedPr,
    ],
  });
  await mountAppFixture({
    procedures: {
      "prs.list": list,
      "prs.ciStatusBatch": () => ({ statuses: {} }),
      "prReview.automaticStatuses": () => ({}),
      "prs.refresh": () => {
        lists++;
        return list();
      },
      "pr.extras": () => {
        extras++;
        return { comments: [], issueComments: [], status: null };
      },
      "githubOutbox.enqueue": async (command) => {
        posts++;
        await admission;
        if (!isGithubOutboxCommand(command)) throw new Error("Invalid fixture command");
        const operation: GithubOutboxOperation = {
          command,
          status: "queued",
          revision: 1,
          sequence: operations.length + 1,
          attempts: 0,
          retryMode: "manual",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        operations.push(operation);
        return { outcome: "accepted", operation: structuredClone(operation) };
      },
      "githubOutbox.snapshot": () => ({
        scope,
        revision: operations.reduce((n, item) => n + item.revision, 0),
        operations: structuredClone(operations),
      }),
    },
  });
  await refreshGithubActor();
  const action: GithubWriteAction =
    kind === "approve"
      ? { kind, body: "", expectedHeadSha: "a".repeat(40) }
      : { kind, body: "Saved comment" };
  await queueGithubWrite(url, action);
  await wait(() => posts === 1, "Admission POST did not start");
  const control = document.querySelector("[data-global-github-queue]");
  document.querySelector<HTMLAnchorElement>('a[aria-label="Better Review home"]')!.click();
  await wait(
    () => location.pathname === "/" && !!document.querySelector('a[href*="prUrl="]'),
    "List did not mount",
  );
  check(
    document.querySelector("[data-global-github-queue]") === control,
    "Queue control remounted across routes",
  );
  check(
    !!document.querySelector(
      '[data-global-github-queue] [data-github-sync-status="local-pending"]',
    ),
    "Global queue lost pre-ack intent",
  );
  check(
    !!document.querySelector('main [data-github-sync-status="local-pending"]'),
    "List row lacks pending state",
  );
  check(
    !document.querySelector('span[title="GitHub\'s current overall review decision is Approved."]'),
    "Pending action falsely approved row",
  );
  release();
  await githubWrites.recoverAll();
  await wait(() => operations.length === 1, "Admission did not finish");
  operations[0]!.status = failed ? "retry-failed" : "synced";
  operations[0]!.revision++;
  confirmed = kind === "approve" && !failed;
  const baseline = extras;
  await githubWrites.recoverAll();
  if (confirmed) {
    await wait(
      () =>
        lists === 1 &&
        ![...document.querySelectorAll("a")].some((link) =>
          link.textContent?.includes("Persistent queue fixture"),
        ),
      "Confirmed approval did not update needs-review filter",
    );
    const toggle = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Needs review"),
    );
    check(toggle, "Needs-review filter missing");
    toggle!.click();
    await wait(
      () =>
        !!document.querySelector(
          'span[title="GitHub\'s current overall review decision is Approved."]',
        ),
      "Confirmed approval badge missing after clearing filter",
    );
  } else if (!failed)
    await wait(() => extras > baseline, "Comment completion did not refresh affected extras");
  await new Promise((resolve) => setTimeout(resolve, 150));
  for (let n = 0; n < 3; n++) await githubWrites.recoverAll();
  check(posts === 1, `Write replayed: ${posts} POSTs`);
  check(lists === (confirmed ? 1 : 0), `Unexpected list refreshes: ${lists}`);
  if (failed)
    check(
      !document.querySelector(
        'span[title="GitHub\'s current overall review decision is Approved."]',
      ),
      "Failed approval falsely approved row",
    );
  return result();
}
export function testGlobalQueueApprovalCompletesAfterLeavingBeforeAckInBrowser() {
  return exercise("approve");
}
export function testGlobalQueueFailedApprovalDoesNotApproveListInBrowser() {
  return exercise("approve", true);
}
export function testGlobalQueueCommentCompletionDoesNotRefreshListInBrowser() {
  return exercise("issue-comment");
}

export async function testGlobalQueuePollsOnlyOnVisibleHomeAndFeedInBrowser() {
  const { check, wait, result } = createAssertions(4000);
  const otherScope = githubPrScope("https://github.com/browser-fixture/isolated/pull/2");
  let pendingReads = 0;
  const snapshots: string[] = [];
  const dispose = await mountAppFixture({
    procedures: {
      "githubOutbox.pending": () => {
        pendingReads++;
        return [{ scope: otherScope }];
      },
      "githubOutbox.snapshot": (input) => {
        const scope = input as ReturnType<typeof githubPrScope>;
        snapshots.push(scope.url);
        return { scope, revision: 0, operations: [] };
      },
    },
  });
  const review = location.pathname + location.search;
  const navigate = (href: string) => {
    const link = document.createElement("a");
    link.href = href;
    document.body.append(link);
    link.click();
    link.remove();
  };
  const setVisibility = (visibilityState: DocumentVisibilityState) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: visibilityState,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const throughPollInterval = () => new Promise((resolve) => setTimeout(resolve, 2100));
  try {
    await wait(() => snapshots.includes(url), "Open PR did not fetch its snapshot");
    await throughPollInterval();
    check(pendingReads === 0, `Review made ${pendingReads} global pending reads`);
    check(!snapshots.includes(otherScope.url), "Review fetched another PR's snapshot");

    navigate("/");
    await wait(() => snapshots.includes(otherScope.url), "Home did not discover pending PRs");
    const homeReads = pendingReads;
    await wait(() => pendingReads > homeReads, "Visible home did not poll");

    navigate("/feed");
    await wait(() => location.pathname === "/feed", "Feed did not open");
    const feedReads = pendingReads;
    await wait(() => pendingReads > feedReads, "Visible feed did not poll");

    setVisibility("hidden");
    const hiddenReads = pendingReads;
    await throughPollInterval();
    check(pendingReads === hiddenReads, "Hidden feed kept polling");
    setVisibility("visible");
    await wait(() => pendingReads > hiddenReads, "Feed did not refresh on return");

    navigate(review);
    await wait(() => location.pathname === "/review", "Review did not reopen");
    const reviewReads = pendingReads;
    await throughPollInterval();
    check(pendingReads === reviewReads, "Global polling continued after leaving the feed");
    document.querySelector<HTMLButtonElement>('button[aria-label="GitHub queue"]')!.click();
    await wait(() => pendingReads > reviewReads, "Opening the queue did not refresh it");
    return result();
  } finally {
    dispose();
    Reflect.deleteProperty(document, "visibilityState");
  }
}

type SharedQueueFixture = {
  procedures: NonNullable<Parameters<typeof mountAppFixture>[0]>["procedures"];
  countPending: (peer: boolean) => void;
  countIdentity: (peer: boolean) => void;
};

type QueueTestWindow = Window & {
  sharedQueueFixture: SharedQueueFixture;
  browserTests: { run: (test: { file: string; name: string }) => Promise<unknown> };
};

async function mountSharedQueueFixture(fixture: SharedQueueFixture, peer: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  return mountAppFixture({
    initialPath: peer ? "/feed" : "/",
    waitForFiles: false,
    procedures: {
      ...fixture.procedures,
      "githubOutbox.pending": () => {
        fixture.countPending(peer);
        return fixture.procedures?.["githubOutbox.pending"]?.(undefined);
      },
      "githubOutbox.identity": () => {
        fixture.countIdentity(peer);
        return { actor: { id: 42, login: "browser-fixture" } };
      },
    },
  });
}

export async function mountSharedQueuePeerInBrowser() {
  await mountSharedQueueFixture((window.opener as QueueTestWindow).sharedQueueFixture, true);
  return { passed: 1 };
}

export async function testGlobalQueueSharesPollingAcrossWindowsInBrowser() {
  const { check, wait, result } = createAssertions(5000);
  const scope = githubPrScope(url);
  const operation: GithubOutboxOperation = {
    command: {
      operationId: "2f76066e-3436-4337-910e-163b5981e5c4",
      scope,
      expectedActor: { id: 42, login: "browser-fixture" },
      action: { kind: "issue-comment", body: "Shared queue item" },
      dependencies: [],
    },
    status: "queued",
    revision: 1,
    sequence: 1,
    attempts: 0,
    retryMode: "automatic",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const host = window as unknown as QueueTestWindow;
  const harnessUrl = location.href;
  const pendingReads = { primary: 0, peer: 0 };
  const identityReads = { primary: 0, peer: 0 };
  host.sharedQueueFixture = {
    countPending: (peer) => pendingReads[peer ? "peer" : "primary"]++,
    countIdentity: (peer) => identityReads[peer ? "peer" : "primary"]++,
    procedures: {
      "githubOutbox.pending": () => (operation.status === "synced" ? [] : [{ scope }]),
      "githubOutbox.snapshot": () => ({
        scope,
        revision: operation.revision,
        operations: [structuredClone(operation)],
      }),
      "pr.extras": () => ({ comments: [], issueComments: [], status: null }),
    },
  };
  const dispose = await mountSharedQueueFixture(host.sharedQueueFixture, false);
  let peer: QueueTestWindow | null = null;
  const queued = '[data-global-github-queue] [data-github-sync-status="queued"]';
  try {
    await wait(() => !!document.querySelector(queued), "Primary did not discover the queued write");
    peer = window.open(harnessUrl) as QueueTestWindow | null;
    check(peer, "Peer window did not open");
    await wait(() => !!peer?.browserTests, "Peer browser harness did not load");
    await peer!.browserTests.run({
      file: "./global-github-queue.browser.tsx",
      name: "mountSharedQueuePeerInBrowser",
    });
    await wait(() => !!peer?.document.querySelector(queued), "Peer did not receive queued write");
    const before = pendingReads.primary;
    await wait(() => pendingReads.primary > before, "Primary did not continue polling");
    check(pendingReads.peer === 0 && identityReads.peer === 0, "Peer duplicated polling");

    operation.status = "synced";
    operation.revision++;
    await wait(() => !peer?.document.querySelector(queued), "Peer did not receive completion");

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    const pausedAt = pendingReads.primary;
    await wait(
      () => pendingReads.peer > 0 && identityReads.peer > 0,
      "Peer did not take over polling",
    );
    const peerReads = pendingReads.peer;
    await wait(() => pendingReads.peer > peerReads, "New primary did not continue polling");
    check(pendingReads.primary === pausedAt, "Hidden primary kept polling");
    return result();
  } finally {
    peer?.close();
    dispose();
    Reflect.deleteProperty(document, "visibilityState");
  }
}
