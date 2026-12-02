import { MAX_SUMMARY_LENGTH } from "./constants";
import type {
  ReadingDiffCallstackNode,
  ReadingDiffEvidence,
  ReadingDiffPlan,
  ReadingDiffReport,
} from "./types";

function ensureText(value: unknown, label: string, maxLength = 500): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be text`);
  return value.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function normalizeEvidence(value: unknown, label: string): ReadingDiffEvidence {
  if (!value || typeof value !== "object") throw new Error(`${label} must be an object`);
  const evidence = value as { file?: unknown; line?: unknown };
  if (
    evidence.line !== null &&
    evidence.line !== undefined &&
    (!Number.isInteger(evidence.line) || Number(evidence.line) < 1)
  ) {
    throw new Error(`${label}.line must be a positive integer`);
  }
  return {
    file: ensureText(evidence.file, `${label}.file`, 500),
    line:
      evidence.line === null || evidence.line === undefined ? undefined : (evidence.line as number),
  };
}

function normalizeReport(value: unknown): ReadingDiffReport {
  if (!value || typeof value !== "object") throw new Error("Reading diff plan needs a report");
  const report = value as Record<string, unknown>;
  if (!Array.isArray(report.features)) throw new Error("Reading report needs feature callstacks");

  return {
    features: report.features.slice(0, 6).map((value, featureIndex) => {
      if (!value || typeof value !== "object")
        throw new Error(`report.features[${featureIndex}] invalid`);
      const feature = value as Record<string, unknown>;
      if (!Array.isArray(feature.nodes)) {
        throw new Error(`report.features[${featureIndex}].nodes invalid`);
      }

      const nodes = feature.nodes.slice(0, 24).map((nodeValue, nodeIndex) => {
        if (!nodeValue || typeof nodeValue !== "object") {
          throw new Error(`report.features[${featureIndex}].nodes[${nodeIndex}] invalid`);
        }
        const node = nodeValue as Record<string, unknown>;
        const allowedKinds = new Set([
          "entry",
          "boundary",
          "service",
          "persistence",
          "side_effect",
          "other",
        ]);
        if (typeof node.kind !== "string" || !allowedKinds.has(node.kind)) {
          throw new Error(`report.features[${featureIndex}].nodes[${nodeIndex}].kind invalid`);
        }
        return {
          id: ensureText(node.id, `report.features[${featureIndex}].nodes[${nodeIndex}].id`, 48),
          parentId:
            typeof node.parentId === "string"
              ? ensureText(
                  node.parentId,
                  `report.features[${featureIndex}].nodes[${nodeIndex}].parentId`,
                  48,
                )
              : undefined,
          kind: node.kind as ReadingDiffCallstackNode["kind"],
          label: ensureText(
            node.label,
            `report.features[${featureIndex}].nodes[${nodeIndex}].label`,
            160,
          ),
          detail:
            typeof node.detail === "string"
              ? ensureText(
                  node.detail,
                  `report.features[${featureIndex}].nodes[${nodeIndex}].detail`,
                  300,
                )
              : undefined,
          evidence: node.evidence
            ? normalizeEvidence(
                node.evidence,
                `report.features[${featureIndex}].nodes[${nodeIndex}].evidence`,
              )
            : undefined,
          inferred: node.inferred === true,
        };
      });

      const ids = new Set<string>();
      for (const node of nodes) {
        if (ids.has(node.id)) {
          throw new Error(`report.features[${featureIndex}] has duplicate node id ${node.id}`);
        }
        ids.add(node.id);
      }
      for (const node of nodes) {
        if (node.parentId === node.id || (node.parentId && !ids.has(node.parentId))) {
          throw new Error(`report.features[${featureIndex}] has invalid parent ${node.parentId}`);
        }
        const visited = new Set([node.id]);
        let parentId = node.parentId;
        while (parentId) {
          if (visited.has(parentId)) {
            throw new Error(`report.features[${featureIndex}] contains a callstack cycle`);
          }
          visited.add(parentId);
          parentId = nodes.find((candidate) => candidate.id === parentId)?.parentId;
        }
      }

      return {
        title: ensureText(feature.title, `report.features[${featureIndex}].title`, 160),
        nodes,
      };
    }),
  };
}

export function normalizePlan(value: unknown): ReadingDiffPlan {
  if (!value || typeof value !== "object") throw new Error("Model did not submit a report object");
  const plan = value as { summary?: unknown; report?: unknown };
  if (typeof plan.summary !== "string" || !plan.summary.trim()) {
    throw new Error("Reading report must include a one-line summary");
  }

  return {
    remove: [],
    fold: [],
    summary: normalizeSummary(plan.summary),
    report: normalizeReport(plan.report),
  };
}

export function normalizeSummary(summary: string): string {
  return summary.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY_LENGTH);
}

export function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  if (!candidate.trim()) throw new Error("Model returned neither a tool call nor JSON");
  return JSON.parse(candidate);
}
