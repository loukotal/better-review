import { createAssertions } from "./assertions";
import { mountAppFixture } from "./mount-app";

export async function testSessionPullUpdatesModalPromptsAndPullsInBrowser() {
  const { check, wait, result } = createAssertions(8000);
  const oldHead = "1".repeat(40);
  const latestHead = "2".repeat(40);
  let pullCalls = 0;
  let lastPullInput: { sessionId?: string; prUrl?: string } | undefined;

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
      "prReview.pullLatest": (input: unknown) => {
        pullCalls += 1;
        lastPullInput = input as { sessionId?: string; prUrl?: string };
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
    const dialog = () =>
      document.querySelector<HTMLDialogElement>('dialog[aria-label="Pull updates and continue"]');

    await wait(
      () => !!dialog()?.open,
      "Pull updates and continue modal did not open when session head was behind PR head",
    );
    check(
      (dialog()!.textContent ?? "").includes(oldHead.slice(0, 7)) &&
        (dialog()!.textContent ?? "").includes(latestHead.slice(0, 7)),
      "Modal should show both old and new commit SHAs",
    );

    const pullButton = [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Pull updates and continue"),
    );
    check(!!pullButton, "Modal lacks Pull updates and continue button");
    pullButton!.click();

    await wait(() => pullCalls === 1 && !dialog()?.open, "Pulling updates did not close modal");
    check(lastPullInput?.sessionId === "bootstrap", "pullLatest sent wrong sessionId");
    check(lastPullInput?.prUrl === prUrl, "pullLatest sent wrong prUrl");
    return result();
  } finally {
    cleanup();
  }
}

export async function testSessionPullUpdatesModalDismissDoesNotPullInBrowser() {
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
    const dialog = () =>
      document.querySelector<HTMLDialogElement>('dialog[aria-label="Pull updates and continue"]');

    await wait(() => !!dialog()?.open, "Pull updates modal did not open");
    const dismissButton = [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("Not now"),
    );
    check(!!dismissButton, "Modal lacks Not now button");
    dismissButton!.click();

    await wait(() => !dialog()?.open, "Not now did not dismiss modal");
    check(pullCalls === 0, "Dismissing modal should not call pullLatest");
    return result();
  } finally {
    cleanup();
  }
}
