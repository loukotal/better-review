import type { FileDiffMetadata } from "@pierre/diffs";

export interface DiffSearchMatch {
  fileName: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
  preview: string;
}

function getLineNumber(
  file: FileDiffMetadata,
  side: "LEFT" | "RIGHT",
  lineIndex: number,
  startHunkIndex: number,
): { lineNumber: number | null; hunkIndex: number } {
  const hunks = file.hunks;
  for (let i = startHunkIndex; i < hunks.length; i += 1) {
    const hunk = hunks[i];
    const start = side === "RIGHT" ? hunk.additionLineIndex : hunk.deletionLineIndex;
    const count = side === "RIGHT" ? hunk.additionCount : hunk.deletionCount;
    if (lineIndex < start) return { lineNumber: null, hunkIndex: i };
    if (lineIndex < start + count) {
      const lineStart = side === "RIGHT" ? hunk.additionStart : hunk.deletionStart;
      return { lineNumber: lineStart + lineIndex - start, hunkIndex: i };
    }
  }

  return { lineNumber: null, hunkIndex: hunks.length };
}

/** Search parsed patch lines so results remain available when diff rows are virtualized. */
export function searchDiffFiles(files: FileDiffMetadata[], query: string): DiffSearchMatch[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [];

  const matches: DiffSearchMatch[] = [];
  const sides: Array<{
    side: NonNullable<DiffSearchMatch["side"]>;
    key: "additionLines" | "deletionLines";
  }> = [
    { side: "RIGHT", key: "additionLines" },
    { side: "LEFT", key: "deletionLines" },
  ];

  for (const file of files) {
    if (file.name.toLowerCase().includes(normalizedQuery)) {
      matches.push({ fileName: file.name, preview: file.name });
    }

    for (const { side, key } of sides) {
      const lines = file[key];
      let hunkIndex = 0;
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        if (!line.toLowerCase().includes(normalizedQuery)) continue;

        const resolved = getLineNumber(file, side, lineIndex, hunkIndex);
        hunkIndex = resolved.hunkIndex;
        if (resolved.lineNumber === null) continue;
        matches.push({
          fileName: file.name,
          line: resolved.lineNumber,
          side,
          preview: line.trim(),
        });
      }
    }
  }

  return matches;
}
