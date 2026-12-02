import { readCache, readingDiffCacheKey, writeCache } from "./reading-diff/cache";
import {
  MAX_TOTAL_DIFF_BYTES,
  READING_DIFF_PROTOCOL_VERSION,
  READING_MODEL,
} from "./reading-diff/constants";
import {
  applyReadingDiffPlan,
  diffStats,
  numberedDiff,
  splitDiffIntoChunks,
} from "./reading-diff/diff-transform";
import { requestPlan, summarizeChunks } from "./reading-diff/model";
import { combineReports, renderReadingDiffReportMarkdown } from "./reading-diff/report";
import type {
  PlanChunkResult,
  PlanGenerator,
  ReadingDiffCacheEntry,
  ReadingDiffReport,
  ReadingDiffResult,
  ReadingDiffStats,
} from "./reading-diff/types";

// The implementation lives in ./reading-diff/*; this module keeps the public entry point.
export type {
  ReadingDiffCallstackNode,
  ReadingDiffEvidence,
  ReadingDiffFeature,
  ReadingDiffPlan,
  ReadingDiffRange,
  ReadingDiffReport,
  ReadingDiffResult,
  ReadingDiffStats,
} from "./reading-diff/types";
export { readingDiffCacheKey } from "./reading-diff/cache";
export { applyReadingDiffPlan, numberedDiff } from "./reading-diff/diff-transform";
export { renderReadingDiffReportMarkdown } from "./reading-diff/report";

async function planChunk(
  diff: string,
  generatePlan: PlanGenerator,
  repositoryRoot?: string,
): Promise<PlanChunkResult> {
  let correction: string | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const plan = await generatePlan(numberedDiff(diff), correction, repositoryRoot);
    try {
      return {
        smartDiff: applyReadingDiffPlan(diff, plan),
        summary: plan.summary,
        report: plan.report,
      };
    } catch (error) {
      correction = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error(`The model could not produce a valid reading report: ${correction}`);
}

export async function abridgeReadingDiff(
  diff: string,
  generatePlan: PlanGenerator = requestPlan,
  repositoryRoot?: string,
): Promise<{
  smartDiff: string;
  summary: string;
  report: ReadingDiffReport;
  reportMarkdown: string;
  stats: ReadingDiffStats;
}> {
  if (!diff.trim()) throw new Error("Cannot generate a reading diff for an empty diff");
  if (Buffer.byteLength(diff) > MAX_TOTAL_DIFF_BYTES) {
    throw new Error("This diff is over the 2 MB reading-diff limit. Use a narrower commit scope.");
  }

  const chunks = splitDiffIntoChunks(diff);
  const results: PlanChunkResult[] = [];
  for (const chunk of chunks) {
    results.push(await planChunk(chunk, generatePlan, repositoryRoot));
  }

  const smartDiff = results.map((result) => result.smartDiff).join("");
  const summary = await summarizeChunks(results.map((result) => result.summary));
  const report = combineReports(results);
  return {
    smartDiff,
    summary,
    report,
    reportMarkdown: renderReadingDiffReportMarkdown(report),
    stats: diffStats(diff, smartDiff),
  };
}

export async function analyzeReadingDiff(
  diff: string,
  generatePlan: PlanGenerator = requestPlan,
  repositoryRoot?: string,
): Promise<{
  smartDiff: string;
  summary: string;
  report: ReadingDiffReport;
  reportMarkdown: string;
  stats: ReadingDiffStats;
}> {
  if (!diff.trim()) throw new Error("Cannot analyze an empty diff");
  if (Buffer.byteLength(diff) > MAX_TOTAL_DIFF_BYTES) {
    throw new Error("This diff is over the 2 MB analysis limit. Use a narrower commit scope.");
  }

  const results: PlanChunkResult[] = [];
  for (const chunk of splitDiffIntoChunks(diff)) {
    const plan = await generatePlan(chunk, undefined, repositoryRoot);
    results.push({ smartDiff: chunk, summary: plan.summary, report: plan.report });
  }

  const summary = await summarizeChunks(results.map((result) => result.summary));
  const report = combineReports(results);
  return {
    smartDiff: diff,
    summary,
    report,
    reportMarkdown: renderReadingDiffReportMarkdown(report),
    stats: diffStats(diff, diff),
  };
}

const inFlight = new Map<string, Promise<ReadingDiffResult>>();

export async function getOrGenerateReadingDiff(
  diff: string,
  options: {
    force?: boolean;
    sourceHeadSha?: string;
    prepareRepository?: () => Promise<string>;
  } = {},
): Promise<ReadingDiffResult> {
  const model = READING_MODEL;
  const cacheKey = readingDiffCacheKey(diff, model);

  if (!options.force) {
    const cached = await readCache(cacheKey);
    if (cached) return { ...cached, cached: true };

    const pending = inFlight.get(cacheKey);
    if (pending) return pending;
  }

  const generation = (async () => {
    const repositoryRoot = await options.prepareRepository?.();
    const abridged = await analyzeReadingDiff(diff, requestPlan, repositoryRoot);
    const entry: ReadingDiffCacheEntry = {
      ...abridged,
      model,
      sourceHeadSha: options.sourceHeadSha ?? "unknown",
      selectedSkills: [],
      generatedAt: Date.now(),
      cacheKey,
      protocolVersion: READING_DIFF_PROTOCOL_VERSION,
    };
    await writeCache(cacheKey, entry);
    return { ...entry, cached: false };
  })();

  inFlight.set(cacheKey, generation);
  try {
    return await generation;
  } finally {
    if (inFlight.get(cacheKey) === generation) inFlight.delete(cacheKey);
  }
}
