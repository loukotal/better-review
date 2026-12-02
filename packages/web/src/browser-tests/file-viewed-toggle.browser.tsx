import { createAssertions } from "./assertions";
import { mountAppFixture } from "./mount-app";

/** The viewed toggle is its own large target; it must not collapse or expand the file. */
export async function testFileViewedToggleIsSeparateTargetInBrowser() {
  const { check, wait, result } = createAssertions(5000);
  await mountAppFixture();
  const toggle = () => document.querySelector<HTMLButtonElement>("[data-file-read-toggle]");
  const header = () => toggle()?.parentElement?.querySelector<HTMLButtonElement>("[aria-expanded]");
  await wait(() => !!toggle(), "Viewed toggle missing");
  const box = toggle()!.getBoundingClientRect();
  check(box.width >= 60 && box.height >= 24, `Viewed toggle too small: ${box.width}x${box.height}`);
  check(toggle()!.textContent?.includes("Viewed"), "Viewed toggle has no label");
  check(header()?.getAttribute("aria-expanded") === "true", "File starts collapsed");
  toggle()!.click();
  await wait(() => toggle()!.getAttribute("aria-checked") === "true", "File was not marked viewed");
  toggle()!.click();
  await wait(() => toggle()!.getAttribute("aria-checked") === "false", "File was not unmarked");
  check(header()?.getAttribute("aria-expanded") === "true", "Viewed toggle collapsed the file");
  return result();
}

const finding =
  '<<ANNOTATION file="src/example.ts" line="9" severity="warning">>Check this.<</ANNOTATION>>';

/** A finding's file link must reach a file collapsed because it was marked viewed. */
export async function testFindingLinkOpensViewedFileInBrowser() {
  const { wait, result } = createAssertions(6000);
  const head = "a".repeat(40);
  localStorage.setItem("panel-visibility", JSON.stringify({ chat: true, files: false }));
  await mountAppFixture({
    reviewSnapshot: (sessionId) => ({
      sessionId,
      revision: head,
      running: false,
      compacting: false,
      settlements: [],
      messages: [
        {
          id: "review",
          role: "assistant",
          parts: [{ type: "text", text: `Review done.\n\n${finding}` }],
          metadata: { timestamp: "2026-01-01", revision: head },
        },
      ],
    }),
  });
  const toggle = () => document.querySelector<HTMLButtonElement>("[data-file-read-toggle]");
  const expanded = () =>
    toggle()?.parentElement?.querySelector("[aria-expanded]")?.getAttribute("aria-expanded");
  await wait(() => !!toggle(), "Viewed toggle missing");
  toggle()!.click();
  await wait(() => expanded() === "false", "Viewed file did not collapse");
  const link = () =>
    [...document.querySelectorAll<HTMLButtonElement>("#chat-panel button")].find(
      (button) => button.title === "src/example.ts:9",
    );
  await wait(() => !!link(), "Finding link missing in chat");
  link()!.click();
  await wait(() => expanded() === "true", "Finding link did not open the viewed file");
  const container = () => document.querySelector("diffs-container");
  await wait(
    () => !!container()?.shadowRoot?.querySelector('[data-line="9"]'),
    "Finding line was not shown",
  );
  return result();
}
