import type { FileDiffMetadata } from "@pierre/diffs";

export interface DiffSearchMatch {
  fileName: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
  preview: string;
}

export const DEFAULT_SEARCH_MATCH_LIMIT = 1000;

/** Search parsed patch lines so results remain available when diff rows are virtualized. */
export function searchDiffFiles(
  files: FileDiffMetadata[],
  query: string,
  options?: { limit?: number },
): DiffSearchMatch[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [];
  const limit = options?.limit ?? DEFAULT_SEARCH_MATCH_LIMIT;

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
      if (matches.length >= limit) return matches;
    }

    for (const { side, key } of sides) {
      const lines = file[key];
      // Walk each hunk once. Full source arrays can also contain unpatched gaps.
      for (const hunk of file.hunks) {
        const start = side === "RIGHT" ? hunk.additionLineIndex : hunk.deletionLineIndex;
        const count = side === "RIGHT" ? hunk.additionCount : hunk.deletionCount;
        const lineStart = side === "RIGHT" ? hunk.additionStart : hunk.deletionStart;
        const end = Math.min(start + count, lines.length);
        for (let i = start; i < end; i++) {
          const line = lines[i];
          if (!line.toLowerCase().includes(normalizedQuery)) continue;
          matches.push({
            fileName: file.name,
            line: lineStart + i - start,
            side,
            preview: line.trim(),
          });
          if (matches.length >= limit) return matches;
        }
      }
    }
  }

  return matches;
}
