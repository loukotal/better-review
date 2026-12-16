import { createAssertions } from "./assertions";
import { mountAppFixture } from "./mount-app";

export async function testSessionPullUpdatesPromptRunsInBackgroundInBrowser() {
  const { check, wait, result } = createAssertions(8000);
  const oldHead = "1".repeat(40);
  const latestHead = "2".repeat(40);
  let pullCalls = 0;
  let lastPullInput: { sessionId?: string; prUrl?: string } | undefined;
  let releasePull!: () => void;
  const pullHeld = new Promise<void>((resolve) => {
    releasePull = resolve;
  });

  const prUrl = "https://github.com/fixture/fixture/pull/1";
  const cleanup = await mountAppFixture({
    prUrl,
    headSha: latestHead,
    procedures: {
      "prReview.getOrCreateSession": () => ({
        session: { id: "bootstrap" },
        sessions: [
          {
            id: "bootstrap",
            title: "PR Review: fixture/fixture#1",
            headSha: oldHead,
            createdAt: 1,
            updatedAt: 1,
            hidden: false,
          },
        ],
        headSha: latestHead,
        sessionHeadSha: oldHead,
        sessionScope: { mode: "full", commitSha: null },
      }),
      "prReview.pullLatest": async (input: unknown) => {
        pullCalls += 1;
        lastPullInput = input as { sessionId?: string; prUrl?: string };
        await pullHeld;
        return {
          changed: true,
          headSha: latestHead,
          session: { id: "bootstrap" },
          sessionScope: { mode: "full", commitSha: null },
        };
      },
    },
  });

  try {
    const prompt = () => document.querySelector<HTMLElement>("[data-session-pull-prompt]");

    await wait(
      () => !!prompt(),
      "Non-blocking pull updates prompt did not appear when session head was behind PR head",
    );
    check(
      !document.querySelector('dialog[open][aria-label="Pull updates and continue"]'),
      "Pull updates prompt must be non-blocking (not a modal dialog)",
    );
    check(
      (prompt()!.textContent ?? "").includes(oldHead.slice(0, 7)) &&
        (prompt()!.textContent ?? "").includes(latestHead.slice(0, 7)),
      "Prompt should show both old and new commit SHAs",
    );

    const pullButton = [...prompt()!.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Pull updates and continue"),
    );
    check(!!pullButton, "Prompt lacks Pull updates and continue button");
    pullButton!.click();

    await wait(
      () => (prompt()?.textContent ?? "").includes("Pulling updates in background"),
      "Prompt did not switch to background progress state",
    );
    releasePull();

    await wait(() => pullCalls === 1 && !prompt(), "Pulling updates did not clear prompt");
    check(lastPullInput?.sessionId === "bootstrap", "pullLatest sent wrong sessionId");
    check(lastPullInput?.prUrl === prUrl, "pullLatest sent wrong prUrl");
    return result();
  } finally {
    releasePull();
    cleanup();
  }
}

export async function testSessionPullUpdatesPromptDismissDoesNotPullInBrowser() {
  const { check, wait, result } = createAssertions(8000);
  const oldHead = "3".repeat(40);
  const latestHead = "4".repeat(40);
  let pullCalls = 0;

  const cleanup = await mountAppFixture({
    headSha: latestHead,
    procedures: {
      "prReview.getOrCreateSession": () => ({
        session: { id: "bootstrap" },
        sessions: [
          {
            id: "bootstrap",
            title: "PR Review: fixture/fixture#1",
            headSha: oldHead,
            createdAt: 1,
            updatedAt: 1,
            hidden: false,
          },
        ],
        headSha: latestHead,
        sessionHeadSha: oldHead,
        sessionScope: { mode: "full", commitSha: null },
      }),
      "prReview.pullLatest": () => {
        pullCalls += 1;
        return {
          changed: true,
          headSha: latestHead,
          session: { id: "bootstrap" },
          sessionScope: { mode: "full", commitSha: null },
        };
      },
    },
  });

  try {
    const prompt = () => document.querySelector<HTMLElement>("[data-session-pull-prompt]");

    await wait(() => !!prompt(), "Pull updates prompt did not appear");
    const dismissButton = [...prompt()!.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("Not now"),
    );
    check(!!dismissButton, "Prompt lacks Not now button");
    dismissButton!.click();

    await wait(() => !prompt(), "Not now did not dismiss prompt");
    check(pullCalls === 0, "Dismissing prompt should not call pullLatest");
    return result();
  } finally {
    cleanup();
  }
}
