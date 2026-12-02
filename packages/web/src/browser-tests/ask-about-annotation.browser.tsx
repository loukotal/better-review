import { createAssertions } from "./assertions";
import { mountAppFixture } from "./mount-app";

const head = "a".repeat(40);
const finding =
  '<<ANNOTATION file="src/example.ts" line="9" severity="warning">>The new value skips validation.\nCheck the input first.<</ANNOTATION>>';

/** Ask on a diff finding opens the chat with the finding quoted and the cursor ready. */
export async function testAskAboutDiffAnnotationFillsChatInBrowser() {
  const { check, wait, result } = createAssertions(6000);
  localStorage.setItem("panel-visibility", JSON.stringify({ chat: false, files: false }));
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
  const ask = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) =>
        button.textContent?.trim() === "Ask" &&
        !button.closest("#chat-panel") &&
        button.getClientRects().length > 0,
    );
  await wait(() => !!ask(), "Diff finding has no Ask action");
  ask()!.click();
  const input = () =>
    document.querySelector<HTMLTextAreaElement>("#chat-panel form textarea:not(:disabled)");
  await wait(
    () => !!input()?.value.startsWith("About the AI warning at src/example.ts:9:"),
    `Chat input was not filled: ${JSON.stringify(input()?.value)}`,
  );
  check(
    input()!.value.includes("> The new value skips validation.\n> Check the input first."),
    "Finding text is not quoted",
  );
  await wait(() => document.activeElement === input(), "Chat input did not take focus");
  check(
    input()!.selectionStart === input()!.value.length,
    "Cursor is not after the quote, ready for the question",
  );
  const chatAsk = [...document.querySelectorAll<HTMLButtonElement>("#chat-panel button")].find(
    (button) => button.textContent?.trim() === "Ask",
  );
  check(!!chatAsk, "Chat finding has no Ask action");
  chatAsk?.click();
  await wait(
    () => input()!.value.split("About the AI warning").length === 3,
    "Asking from the chat replaced the text already typed",
  );
  return result();
}

/** Clearing a finding's comment draft and closing it must not leave the next open empty. */
export async function testFindingCommentRefillsAfterClearedDraftInBrowser() {
  const { check, wait, result } = createAssertions(6000);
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
  const comment = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) =>
        button.textContent?.trim() === "Comment" &&
        !button.closest("#chat-panel") &&
        button.getClientRects().length > 0,
    );
  const editor = () =>
    [...document.querySelectorAll<HTMLTextAreaElement>("textarea:not(:disabled)")].find(
      (textarea) => !textarea.closest("#chat-panel") && textarea.getClientRects().length > 0,
    );
  const open = async () => {
    await wait(() => !!comment(), "Finding has no Comment action");
    comment()!.click();
    await wait(
      () => !!editor()?.value.includes("The new value skips validation."),
      `Comment draft not prefilled: ${JSON.stringify(editor()?.value)}`,
    );
  };
  await open();
  const textarea = editor()!;
  textarea.value = "";
  textarea.dispatchEvent(new InputEvent("input", { bubbles: true }));
  [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent?.trim() === "Cancel" && button.getClientRects().length)!
    .click();
  await wait(() => !editor(), "Comment draft did not close");
  await open();
  check(document.activeElement === editor(), "Reopened draft does not have focus");
  return result();
}
