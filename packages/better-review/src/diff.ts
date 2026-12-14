// =============================================================================
// Diff Parsing and Filtering Utilities
// =============================================================================

// Hunk info extracted from diff headers
export interface HunkInfo {
  newStart: number; // Starting line in new file
  newCount: number; // Number of lines in new file
  oldStart: number; // Starting line in old file
  oldCount: number;
}

// Metadata for a file's diff
export interface FileDiffMeta {
  diff: string;
  hunks: HunkInfo[];
  totalAdded: number;
  totalRemoved: number;
}

export type DiffCommentSide = "LEFT" | "RIGHT";

export interface DiffCommentTarget {
  line: number;
  side: DiffCommentSide;
  startLine?: number;
  startSide?: DiffCommentSide;
}

// Parse line counts from a unified diff
export function getLineChanges(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

// Parse a diff string to extract hunk info and line counts
export function parseDiffMeta(diff: string): Omit<FileDiffMeta, "diff"> {
  const hunks: HunkInfo[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;

  for (const line of diff.split("\n")) {
    if (line.startsWith("@@ ")) {
      const hunkMatch = line.match(HUNK_HEADER_RE);
      if (hunkMatch) {
        hunks.push({
          oldStart: parseInt(hunkMatch[1], 10),
          oldCount: hunkMatch[2] ? parseInt(hunkMatch[2], 10) : 1,
          newStart: parseInt(hunkMatch[3], 10),
          newCount: hunkMatch[4] ? parseInt(hunkMatch[4], 10) : 1,
        });
      }
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      totalAdded++;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      totalRemoved++;
    }
  }

  return { hunks, totalAdded, totalRemoved };
}

function lineRangeContains(line: number, start: number, count: number): boolean {
  return count > 0 && line >= start && line < start + count;
}

function hunkContainsTarget(hunk: HunkInfo, line: number, side: DiffCommentSide): boolean {
  return side === "LEFT"
    ? lineRangeContains(line, hunk.oldStart, hunk.oldCount)
    : lineRangeContains(line, hunk.newStart, hunk.newCount);
}

export function isDiffCommentTargetInPatch(
  fileDiff: FileDiffMeta,
  target: DiffCommentTarget,
): boolean {
  const startLine = target.startLine ?? target.line;
  const startSide = target.startSide ?? target.side;

  return fileDiff.hunks.some(
    (hunk) =>
      hunkContainsTarget(hunk, startLine, startSide) &&
      hunkContainsTarget(hunk, target.line, target.side),
  );
}

/** Checkout preparation needs only the destination paths, in patch order. */
export function diffFileNames(diff: string): string[] {
  const paths = new Set<string>();
  for (const match of diff.matchAll(/(?:^|\n)diff --git a\/.+ b\/(.+)(?=\n|$)/g))
    paths.add(match[1]);
  return [...paths];
}

// Parse a full unified diff (from `gh pr diff`) into per-file diffs with metadata
export function parseFullDiff(fullDiff: string): Map<string, FileDiffMeta> {
  const fileDiffs = new Map<string, FileDiffMeta>();
  const lines = fullDiff.split("\n");
  let currentFile: string | null = null;
  let currentDiff: string[] = [];
  let currentHunks: HunkInfo[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;

  const saveCurrentFile = () => {
    if (currentFile && currentDiff.length > 0) {
      fileDiffs.set(currentFile, {
        diff: currentDiff.join("\n"),
        hunks: currentHunks,
        totalAdded,
        totalRemoved,
      });
    }
  };

  for (const line of lines) {
    // Check for diff header: "diff --git a/path/to/file b/path/to/file"
    if (line.startsWith("diff --git ")) {
      // Save previous file's diff
      saveCurrentFile();

      // Extract new file path
      const match = line.match(/^diff --git a\/(.+) b\/(.+)$/);
      if (match) {
        currentFile = match[2]; // Use the "b" path (new file name)
        currentDiff = [line];
        currentHunks = [];
        totalAdded = 0;
        totalRemoved = 0;
      }
    } else if (currentFile) {
      currentDiff.push(line);
      if (line.startsWith("@@ ")) {
        const hunkMatch = line.match(HUNK_HEADER_RE);
        if (hunkMatch) {
          currentHunks.push({
            oldStart: parseInt(hunkMatch[1], 10),
            oldCount: hunkMatch[2] ? parseInt(hunkMatch[2], 10) : 1,
            newStart: parseInt(hunkMatch[3], 10),
            newCount: hunkMatch[4] ? parseInt(hunkMatch[4], 10) : 1,
          });
        }
      } else if (line.startsWith("+") && !line.startsWith("+++")) {
        totalAdded++;
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        totalRemoved++;
      }
    }
  }

  // Don't forget the last file
  saveCurrentFile();

  return fileDiffs;
}
