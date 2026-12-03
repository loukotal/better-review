/** A diff scrolled to the end of its container must paint its last rows. */
import { parsePatchFiles, VirtualizedFileDiff, Virtualizer } from "@pierre/diffs";

import { createAssertions } from "./assertions";

const LINE_HEIGHT = 18;
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function patch(lines: number) {
  const body = Array.from({ length: lines }, (_, line) => `-old ${line}\n+new ${line}`).join("\n");
  return `diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,${lines} +1,${lines} @@\n${body}\n`;
}

/** Lines that should be painted but are not, once scrolled to the end and settled. */
async function missingAtScrollEnd(lines: number, viewportHeight: number) {
  const scroll = document.createElement("div");
  scroll.style.cssText = `position:fixed;inset:0 auto auto 0;width:900px;height:${viewportHeight}px;overflow:auto;--diffs-line-height:${LINE_HEIGHT}px`;
  const content = document.createElement("div");
  scroll.append(content);
  document.body.append(scroll);
  const virtualizer = new Virtualizer();
  virtualizer.setup(scroll, content);
  const diff = new VirtualizedFileDiff(
    { diffStyle: "split", disableFileHeader: true },
    virtualizer,
    { lineHeight: LINE_HEIGHT },
  );
  try {
    diff.render({
      fileDiff: parsePatchFiles(patch(lines))[0]!.files[0]!,
      containerWrapper: content,
    });
    for (let i = 0; i < 2; i++) await frame();
    let moved = 0;
    for (let i = 0; i < 5; i++) {
      const before = scroll.scrollTop;
      scroll.scrollTop = scroll.scrollHeight;
      for (let j = 0; j < 2; j++) await frame();
      if (scroll.scrollTop !== before) moved = i;
    }
    const view = scroll.getBoundingClientRect();
    const rows = [
      ...(content
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelectorAll<HTMLElement>("[data-additions] [data-line]") ?? []),
    ];
    const painted = rows.filter((row) => {
      const box = row.getBoundingClientRect();
      return box.bottom > view.top && box.top < view.bottom;
    });
    const last = painted.at(-1);
    const expected = Math.floor(viewportHeight / LINE_HEIGHT) - 1;
    return {
      lastLine: last ? Number(last.dataset.line) : 0,
      paintedShort: Math.max(0, expected - painted.length),
      settledAfter: moved,
    };
  } finally {
    diff.cleanUp();
    virtualizer.cleanUp();
    scroll.remove();
  }
}

export async function testDiffScrollEndPaintsLastRowsInBrowser() {
  const { check, result } = createAssertions(20_000);
  // Sweep file lengths so the viewport's first row lands on every position
  // within the virtualizer's 50-line render chunks.
  const failures: string[] = [];
  for (let lines = 300; lines < 350; lines += 1) {
    const outcome = await missingAtScrollEnd(lines, 980);
    if (outcome.lastLine !== lines || outcome.paintedShort > 0 || outcome.settledAfter >= 3)
      failures.push(
        `${lines}: last ${outcome.lastLine}, ${outcome.paintedShort} short, settled after ${outcome.settledAfter}`,
      );
  }
  check(
    failures.length === 0,
    `diffs paint through their last line at the scroll end: ${failures.join("; ")}`,
  );
  return result();
}
