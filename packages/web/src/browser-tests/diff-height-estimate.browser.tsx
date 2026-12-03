/** The virtualizer's height estimate must equal the rendered diff, or scrolling jumps. */
import { setUiDisplay } from "../lib/ui-display";
import { createAssertions } from "./assertions";
import { mountAppFixture } from "./mount-app";

const hunk = (at: number) => `@@ -${at},3 +${at},3 @@\n before\n-old\n+new\n after\n`;
const diff = `diff --git a/src/example.ts b/src/example.ts\n--- a/src/example.ts\n+++ b/src/example.ts\n${hunk(8)}${hunk(40)}${hunk(90)}`;

type Estimating = { getVirtualizedHeight(): number };

export async function testDiffHeightEstimateMatchesRenderInBrowser() {
  const { check, wait, result } = createAssertions(5000);
  for (const density of ["compact", "comfortable"] as const) {
    setUiDisplay({ density, zoom: 100 });
    const dispose = await mountAppFixture({ diff });
    try {
      const host = document.querySelector<HTMLElement>("diffs-container")!;
      await wait(
        () => host.shadowRoot!.querySelectorAll("[data-separator]").length > 0,
        `${density}: hunk expanders render`,
      );
      // The library exposes its active virtualizer for debugging.
      const virtualizer = (
        window as unknown as { __INSTANCE: { observers: Map<Element, Estimating> } }
      ).__INSTANCE;
      const estimate = virtualizer.observers.get(host)!.getVirtualizedHeight();
      const rendered = host.getBoundingClientRect().height;
      check(
        estimate === rendered,
        `${density}: estimated diff height ${estimate} equals rendered height ${rendered}`,
      );
    } finally {
      dispose();
      setUiDisplay({ density: "compact", zoom: 100 });
    }
  }
  return result();
}
