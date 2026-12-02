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
