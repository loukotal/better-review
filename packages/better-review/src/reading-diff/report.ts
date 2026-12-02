import type { PlanChunkResult, ReadingDiffEvidence, ReadingDiffReport } from "./types";

function uniqueBy<T>(values: T[], key: (value: T) => string): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const identity = key(value);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export function combineReports(results: PlanChunkResult[]): ReadingDiffReport {
  if (results.length === 1) return results[0].report;
  return {
    features: uniqueBy(
      results.flatMap((result) => result.report.features),
      (feature) => feature.title,
    ).slice(0, 6),
  };
}

function markdownEvidence(evidence: ReadingDiffEvidence): string {
  return `\`${evidence.file}${evidence.line ? `:${evidence.line}` : ""}\``;
}

export function renderReadingDiffReportMarkdown(report: ReadingDiffReport): string {
  const lines = ["## Feature callstacks", ""];
  if (report.features.length === 0) {
    lines.push("No feature callstack could be established from the available evidence.");
  }
  for (const feature of report.features) {
    lines.push(`### ${feature.title}`, "");
    for (const node of feature.nodes) {
      const evidence = node.evidence ? ` (${markdownEvidence(node.evidence)})` : "";
      const parent = node.parentId ? ` ← ${node.parentId}` : "";
      lines.push(
        `- \`${node.id}\`${parent}: ${node.label}${evidence}${node.inferred ? " [inferred]" : ""}`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
