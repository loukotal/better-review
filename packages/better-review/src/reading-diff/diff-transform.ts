import { MAX_CHUNK_BYTES } from "./constants";
import type { ReadingDiffPlan, ReadingDiffRange, ReadingDiffStats } from "./types";

function isHunkSourceLine(line: string): boolean {
  if (line.startsWith("+++ ") || line.startsWith("--- ")) return false;
  return line.startsWith("+") || line.startsWith("-") || line.startsWith(" ");
}

function isChangedLine(line: string): boolean {
  return isHunkSourceLine(line) && (line.startsWith("+") || line.startsWith("-"));
}

function hunkIds(lines: string[]): number[] {
  let current = -1;
  let nextHunk = 0;
  return lines.map((line) => {
    if (line.startsWith("diff --git ")) current = -1;
    if (line.startsWith("@@")) current = nextHunk++;
    return isHunkSourceLine(line) && current >= 0 ? current : -1;
  });
}

function sourceIndent(line: string): string {
  return line.slice(1).match(/^\s*/)?.[0] ?? "";
}

function validateRange(range: ReadingDiffRange, lineCount: number, label: string): void {
  if (range.startLine < 1 || range.endLine < range.startLine || range.endLine > lineCount) {
    throw new Error(`${label} ${range.startLine}-${range.endLine} is outside the numbered diff`);
  }
}

function importLineIndexes(lines: string[], ids: number[]): Set<number> {
  const indexes = new Set<number>();
  const singleLine = [
    /^\s*(?:import|export)\s+(?:type\s+)?(?:[\w*{]|["'])/,
    /^\s*(?:const|let|var)\s+[^=]+\s*=\s*require\s*\(/,
    /^\s*(?:from\s+\S+\s+import|import\s+\S+)/,
    /^\s*use\s+(?:crate|self|super|[A-Za-z_])(?:::\S+)?\s*;/,
    /^\s*#\s*include\s*[<"]/,
    /^\s*import\s+[\w.]+(?:\.\*)?\s*;/,
  ];

  const blockStart = [
    /^\s*import\s*\($/,
    /^\s*(?:import|export)\s+(?:type\s+)?\{$/,
    /^\s*from\s+\S+\s+import\s*\($/,
    /^\s*use\s+\S*\{$/,
  ];

  for (let index = 0; index < lines.length; index += 1) {
    if (!isHunkSourceLine(lines[index])) continue;
    const marker = lines[index][0];
    const content = lines[index].slice(1);
    if (singleLine.some((pattern) => pattern.test(content))) indexes.add(index);

    if (!blockStart.some((pattern) => pattern.test(content))) continue;
    indexes.add(index);
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      if (ids[cursor] !== ids[index] || lines[cursor][0] !== marker) break;
      indexes.add(cursor);
      const row = lines[cursor].slice(1).trim();
      if (row === ")" || row === "};" || /}\s+from\s+["']/.test(row)) {
        index = cursor;
        break;
      }
    }
  }
  return indexes;
}

export function applyReadingDiffPlan(diff: string, plan: ReadingDiffPlan): string {
  const lines = diff.split("\n");
  const ids = hunkIds(lines);
  const removed = importLineIndexes(lines, ids);
  const foldStarts = new Map<number, ReadingDiffRange>();
  const folded = new Set<number>();

  for (const [index, range] of plan.remove.entries()) {
    validateRange(range, lines.length, `remove[${index}]`);
    let removedSourceLine = false;
    let firstMetadataLine: number | undefined;
    for (let lineNumber = range.startLine; lineNumber <= range.endLine; lineNumber += 1) {
      const lineIndex = lineNumber - 1;
      if (!isHunkSourceLine(lines[lineIndex])) {
        firstMetadataLine ??= lineNumber;
        continue;
      }
      removed.add(lineIndex);
      removedSourceLine = true;
    }
    if (!removedSourceLine) {
      throw new Error(
        `remove[${index}] includes diff metadata at line ${firstMetadataLine ?? range.startLine}`,
      );
    }
  }

  for (const [index, range] of plan.fold.entries()) {
    validateRange(range, lines.length, `fold[${index}]`);
    if (range.endLine - range.startLine < 1) {
      throw new Error(`fold[${index}] must contain at least two lines`);
    }

    let segmentStart: number | undefined;
    let segmentEnd: number | undefined;
    let segmentHunk = -1;
    let segmentMarker = "";
    let createdFold = false;

    const finishSegment = () => {
      if (segmentStart === undefined || segmentEnd === undefined) return;
      if (segmentEnd - segmentStart >= 1) {
        const normalizedRange = {
          startLine: segmentStart + 1,
          endLine: segmentEnd + 1,
        };
        foldStarts.set(segmentStart, normalizedRange);
        for (let lineIndex = segmentStart; lineIndex <= segmentEnd; lineIndex += 1) {
          folded.add(lineIndex);
        }
        createdFold = true;
      }
      segmentStart = undefined;
      segmentEnd = undefined;
      segmentHunk = -1;
      segmentMarker = "";
    };

    for (let lineNumber = range.startLine; lineNumber <= range.endLine; lineNumber += 1) {
      const lineIndex = lineNumber - 1;
      const eligible =
        isHunkSourceLine(lines[lineIndex]) &&
        ids[lineIndex] >= 0 &&
        !removed.has(lineIndex) &&
        !folded.has(lineIndex);
      const continuesSegment =
        eligible &&
        segmentStart !== undefined &&
        ids[lineIndex] === segmentHunk &&
        lines[lineIndex][0] === segmentMarker;

      if (!continuesSegment) finishSegment();
      if (!eligible) continue;
      if (segmentStart === undefined) {
        segmentStart = lineIndex;
        segmentHunk = ids[lineIndex];
        segmentMarker = lines[lineIndex][0];
      }
      segmentEnd = lineIndex;
    }
    finishSegment();

    if (!createdFold) {
      throw new Error(`fold[${index}] does not contain two compatible hunk source lines`);
    }
  }

  // If a plan removes every source row from a hunk, retain one fixed placeholder so
  // the diff remains navigable and parseable without inventing source text.
  const sourceByHunk = new Map<number, number[]>();
  for (let index = 0; index < lines.length; index += 1) {
    if (ids[index] < 0) continue;
    const list = sourceByHunk.get(ids[index]) ?? [];
    list.push(index);
    sourceByHunk.set(ids[index], list);
  }
  for (const sourceLines of sourceByHunk.values()) {
    const visible = sourceLines.some(
      (lineIndex) =>
        !removed.has(lineIndex) && (!folded.has(lineIndex) || foldStarts.has(lineIndex)),
    );
    if (visible) continue;
    const anchor =
      sourceLines.find((lineIndex) => isChangedLine(lines[lineIndex])) ?? sourceLines[0];
    removed.delete(anchor);
    foldStarts.set(anchor, { startLine: anchor + 1, endLine: anchor + 1 });
  }

  const output: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const fold = foldStarts.get(index);
    if (fold) {
      output.push(`${lines[index][0]}${sourceIndent(lines[index])}...`);
      index = Math.max(index, fold.endLine - 1);
      continue;
    }
    if (removed.has(index) || folded.has(index)) continue;
    output.push(lines[index]);
  }
  return output.join("\n");
}

export function numberedDiff(diff: string): string {
  return diff
    .split("\n")
    .map((line, index) => `${index + 1}|${line}`)
    .join("\n");
}

export function splitDiffIntoChunks(diff: string): string[] {
  if (Buffer.byteLength(diff) <= MAX_CHUNK_BYTES) return [diff];

  const starts = [...diff.matchAll(/^diff --git /gm)].map((match) => match.index ?? 0);
  if (starts.length === 0) throw new Error("Large input is not a supported unified diff");

  const sections: string[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const start = index === 0 ? 0 : starts[index];
    const end = starts[index + 1] ?? diff.length;
    const section = diff.slice(start, end);
    if (Buffer.byteLength(section) > MAX_CHUNK_BYTES) {
      throw new Error(
        "One changed file is too large to analyze safely in one pass. Review that file directly in the diff.",
      );
    }
    sections.push(section);
  }

  const chunks: string[] = [];
  let current = "";
  for (const section of sections) {
    if (current && Buffer.byteLength(current) + Buffer.byteLength(section) > MAX_CHUNK_BYTES) {
      chunks.push(current);
      current = "";
    }
    current += section;
  }
  if (current) chunks.push(current);
  return chunks;
}

export function diffStats(original: string, reading: string): ReadingDiffStats {
  const countChanged = (value: string) => value.split("\n").filter(isChangedLine).length;
  const countFiles = (value: string) =>
    value.split("\n").filter((line) => line.startsWith("diff --git ")).length;
  const originalChangedLines = countChanged(original);
  const readingChangedLines = countChanged(reading);
  const removedChangedLines = Math.max(0, originalChangedLines - readingChangedLines);
  return {
    originalChangedLines,
    readingChangedLines,
    removedChangedLines,
    compressionPercent:
      originalChangedLines === 0
        ? 0
        : Math.round((removedChangedLines / originalChangedLines) * 100),
    originalFiles: countFiles(original),
    readingFiles: countFiles(reading),
  };
}
