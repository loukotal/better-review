import assert from "node:assert/strict";
import test from "node:test";

import { diffFontFamily, FONT_FAMILY_MAP, type FontFamily } from "../diff/types";
import {
  loadLocalMonospaceFonts,
  monospaceFamilies,
  quoteFontFamily,
  type LocalFontWindow,
} from "./local-fonts";

test("installed fonts are deduplicated, sorted, and filtered by character width", () => {
  const fonts = ["Z Mono", "Sans", "A Mono", "Z Mono"].map((family) => ({ family }));
  assert.deepEqual(
    monospaceFamilies(fonts, (family, text) =>
      family === "Sans" ? (text.startsWith("i") ? 20 : 80) : 64,
    ),
    ["A Mono", "Z Mono"],
  );
  assert.deepEqual(
    monospaceFamilies(fonts, () => 0),
    [],
  );
});

test("local font names remain a single CSS string, not injected shadow DOM styles", () => {
  assert.equal(quoteFontFamily("My Mono"), '"My Mono", monospace');
  const css = quoteFontFamily('Font"; } </style>\n\\');
  assert.ok(!css.includes("</style>"));
  assert.ok(!css.includes("\n"));
  assert.ok(css.includes("\\22 "));
  assert.ok(css.includes("\\5c "));
});

test("font settings resolve built-in and persisted local fonts", () => {
  assert.equal(diffFontFamily("system"), "monospace");
  assert.equal(diffFontFamily("jetbrains-mono"), "'JetBrains Mono', monospace");
  assert.equal(diffFontFamily("local:My Installed Mono"), '"My Installed Mono", monospace');
});

test("every built-in font keeps its stack, and unknown saved values fall back to system", () => {
  for (const [font, stack] of Object.entries(FONT_FAMILY_MAP))
    assert.equal(diffFontFamily(font as FontFamily), stack);
  assert.equal(diffFontFamily("removed-font" as FontFamily), "monospace");
  assert.equal(diffFontFamily("local:"), "monospace");
  assert.equal(diffFontFamily(undefined as unknown as FontFamily), "monospace");
  assert.equal(diffFontFamily(42 as unknown as FontFamily), "monospace");
});

test("unsupported browsers report unavailable local font access", async () => {
  await assert.rejects(loadLocalMonospaceFonts({} as LocalFontWindow), /unavailable/);
});

test("font permission failures propagate to the settings UI", async () => {
  await assert.rejects(
    loadLocalMonospaceFonts({
      queryLocalFonts: async () => {
        throw new Error("Permission denied");
      },
    } as unknown as LocalFontWindow),
    /Permission denied/,
  );
});
