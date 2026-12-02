export interface LocalFont {
  family: string;
}

export type LocalFontWindow = Window & {
  queryLocalFonts?: () => Promise<LocalFont[]>;
};

/** Quote a single CSS family, including names coming from the local font API. */
export function quoteFontFamily(family: string): string {
  return `"${family.replace(/["\\\n\r\f<>]/g, (char) => `\\${char.codePointAt(0)!.toString(16)} `)}", monospace`;
}

export function monospaceFamilies(
  fonts: LocalFont[],
  measure: (family: string, text: string) => number,
): string[] {
  return [...new Set(fonts.map((font) => font.family))]
    .filter((family) => {
      const widths = ["iiiiiiii", "WWWWWWWW", "00000000", "........"].map((text) =>
        measure(family, text),
      );
      return widths[0]! > 0 && Math.max(...widths) - Math.min(...widths) < 0.1;
    })
    .sort((a, b) => a.localeCompare(b));
}

export async function loadLocalMonospaceFonts(browser: LocalFontWindow): Promise<string[]> {
  if (!browser.queryLocalFonts) throw new Error("Local font access is unavailable.");
  // Must run in response to a click, as this can prompt for permission.
  const fonts = await browser.queryLocalFonts();
  const context = browser.document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("Font measurement is unavailable.");
  return monospaceFamilies(fonts, (family, text) => {
    context.font = `16px ${quoteFontFamily(family)}`;
    return context.measureText(text).width;
  });
}
