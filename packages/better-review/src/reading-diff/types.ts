export interface ReadingDiffRange {
  startLine: number;
  endLine: number;
}

export interface ReadingDiffPlan {
  remove: ReadingDiffRange[];
  fold: ReadingDiffRange[];
  summary: string;
  report: ReadingDiffReport;
}

export interface ReadingDiffEvidence {
  file: string;
  line?: number;
}

export interface ReadingDiffCallstackNode {
  id: string;
  parentId?: string;
  kind: "entry" | "boundary" | "service" | "persistence" | "side_effect" | "other";
  label: string;
  detail?: string;
  evidence?: ReadingDiffEvidence;
  inferred: boolean;
}

export interface ReadingDiffFeature {
  title: string;
  nodes: ReadingDiffCallstackNode[];
}

export interface ReadingDiffReport {
  features: ReadingDiffFeature[];
}

export interface ReadingDiffStats {
  originalChangedLines: number;
  readingChangedLines: number;
  removedChangedLines: number;
  compressionPercent: number;
  originalFiles: number;
  readingFiles: number;
}

export interface ReadingDiffResult {
  smartDiff: string;
  summary: string;
  report: ReadingDiffReport;
  reportMarkdown: string;
  stats: ReadingDiffStats;
  model: string;
  sourceHeadSha: string;
  selectedSkills: string[];
  generatedAt: number;
  cacheKey: string;
  cached: boolean;
}

export interface ReadingDiffCacheEntry extends Omit<ReadingDiffResult, "cached"> {
  protocolVersion: string;
}

export interface PlanChunkResult {
  smartDiff: string;
  summary: string;
  report: ReadingDiffReport;
}

export type PlanGenerator = (
  numberedDiff: string,
  correction?: string,
  repositoryRoot?: string,
) => Promise<ReadingDiffPlan>;
