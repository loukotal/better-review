import {
  contentText,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { arr, bool, int, nullable, obj, oneOf, str } from "@earendil-works/pi-schema";

import { getReviewProviders } from "../review/providers";
import {
  MAX_PLAN_ROUNDS,
  MAX_REPOSITORY_INSPECTION_ROUNDS,
  MAX_SUMMARY_LENGTH,
  READING_MODEL,
  READING_THINKING_LEVEL,
} from "./constants";
import { extractJsonObject, normalizePlan, normalizeSummary } from "./normalize";
import {
  executeRepositoryTool,
  listRepositoryFilesTool,
  readRepositoryFileTool,
  searchRepositoryTool,
} from "./repo-tools";
import type { ReadingDiffPlan } from "./types";

const evidenceSchema = obj({
  file: str({ minLength: 1, maxLength: 500 }),
  line: nullable(int({ minimum: 1 })),
});

const reportSchema = obj({
  features: arr(
    obj({
      title: str({ minLength: 1, maxLength: 160 }),
      nodes: arr(
        obj({
          id: str({ minLength: 1, maxLength: 48 }),
          parentId: nullable(str({ minLength: 1, maxLength: 48 })),
          kind: oneOf(["entry", "boundary", "service", "persistence", "side_effect", "other"]),
          label: str({ minLength: 1, maxLength: 160 }),
          detail: nullable(str({ maxLength: 300 })),
          evidence: nullable(evidenceSchema),
          inferred: bool(),
        }),
        { maxItems: 24 },
      ),
    }),
    { maxItems: 6 },
  ),
});

const submitReadingReportTool = {
  name: "submit_reading_report",
  description: "Submit feature callstack trees and a one-line summary.",
  parameters: obj({
    summary: str({
      minLength: 1,
      maxLength: MAX_SUMMARY_LENGTH,
      description: "One-line description of the behavior represented by the diff.",
    }),
    report: reportSchema,
  }),
  constrainedSampling: { type: "json_schema" as const, strict: "prefer" as const },
};

const submitSummaryTool = {
  name: "submit_reading_report_summary",
  description: "Submit one concise sentence summarizing all reading-diff chunks.",
  parameters: obj({
    summary: str({ minLength: 1, maxLength: MAX_SUMMARY_LENGTH }),
  }),
  constrainedSampling: { type: "json_schema" as const, strict: "prefer" as const },
};

const baseSystemPrompt = [
  "You produce source-derived feature callstack trees for an experienced reviewer.",
  "Identify the user-visible or system behavior represented by the change, then trace its runtime call tree.",
  "Each feature contains flat nodes linked by id and parentId. Use parentId null for roots and parent ids for calls or events that branch from them.",
  "Use short, code-shaped labels with exact symbols. Put optional behavioral context in detail.",
  "Return only feature callstacks. Do not produce an overview, blast radius, review focus, or unknowns.",
  "Do not rewrite or condense the diff. It remains unchanged as the canonical review surface.",
  "Use repository tools to inspect surrounding implementation before claiming callers, persistence, or side effects.",
  "Call submit_reading_report exactly once with the summary and structured report.",
].join("\n");

function createReadingModels() {
  const models = builtinModels();
  for (const provider of getReviewProviders()) {
    models.setProvider(provider);
  }
  return models;
}

function resolveReadingModel(): {
  models: ReturnType<typeof createReadingModels>;
  model: Model<Api>;
} {
  const selected = READING_MODEL;
  const slash = selected.indexOf("/");
  if (slash === -1) throw new Error(`Invalid selected model: ${selected}`);

  const providerId = selected.slice(0, slash);
  const modelId = selected.slice(slash + 1);
  const models = createReadingModels();
  const model = models.getModel(providerId, modelId);
  if (!model) throw new Error(`Selected model is unavailable: ${selected}`);
  return { models, model };
}

function findToolCall(message: AssistantMessage, name: string): ToolCall | undefined {
  return message.content.find(
    (block): block is ToolCall => block.type === "toolCall" && block.name === name,
  );
}

export async function requestPlan(
  diff: string,
  correction?: string,
  repositoryRoot?: string,
): Promise<ReadingDiffPlan> {
  const { models, model } = resolveReadingModel();
  const correctionText = correction
    ? `\n\nThe previous report was rejected: ${correction}\nSubmit a corrected complete report.`
    : "";
  const repositoryText = repositoryRoot
    ? "A prepared repository checkout is available through the repository tools. Inspect it before submitting."
    : "No prepared repository checkout is available. Limit the callstack to paths supported by the diff.";
  const context: Context = {
    systemPrompt: baseSystemPrompt,
    messages: [
      {
        role: "user",
        content: `Create feature callstack trees for this unified diff.${correctionText}\n\n${repositoryText}\n\n${diff}`,
        timestamp: Date.now(),
      },
    ],
    tools: repositoryRoot
      ? [
          readRepositoryFileTool,
          searchRepositoryTool,
          listRepositoryFilesTool,
          submitReadingReportTool,
        ]
      : [submitReadingReportTool],
  };

  for (let round = 0; round < MAX_PLAN_ROUNDS; round += 1) {
    if (repositoryRoot && round === MAX_REPOSITORY_INSPECTION_ROUNDS) {
      context.messages.push({
        role: "user",
        content:
          "Repository inspection is complete. Do not request more files or searches. Submit the feature callstack trees now using only the evidence already gathered.",
        timestamp: Date.now(),
      });
      context.tools = [submitReadingReportTool];
    }

    const response = await models.completeSimple(model, context, {
      reasoning: READING_THINKING_LEVEL,
      maxTokens: 16_384,
      timeoutMs: 4 * 60_000,
      maxRetryDelayMs: 30_000,
    });
    if (response.stopReason === "error" || response.stopReason === "aborted") {
      throw new Error(response.errorMessage || `Model stopped with ${response.stopReason}`);
    }

    context.messages.push(response);
    const submit = findToolCall(response, submitReadingReportTool.name);
    if (submit) return normalizePlan(submit.arguments);

    const toolCalls = response.content.filter(
      (block): block is ToolCall => block.type === "toolCall",
    );
    if (toolCalls.length === 0) {
      return normalizePlan(extractJsonObject(contentText(response.content)));
    }

    for (const call of toolCalls) {
      try {
        const result = repositoryRoot
          ? await executeRepositoryTool(repositoryRoot, call)
          : "Repository tools are unavailable for this request.";
        context.messages.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: result }],
          isError: false,
          timestamp: Date.now(),
        });
      } catch (error) {
        context.messages.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
          isError: true,
          timestamp: Date.now(),
        });
      }
    }
  }

  throw new Error("The model did not submit a report within the bounded analysis run");
}

export async function summarizeChunks(summaries: string[]): Promise<string> {
  if (summaries.length === 1) return summaries[0];

  const { models, model } = resolveReadingModel();
  const response = await models.completeSimple(
    model,
    {
      systemPrompt:
        "Combine partial code-change summaries into one concrete sentence. Do not add facts. Call submit_reading_report_summary exactly once.",
      messages: [
        {
          role: "user",
          content: summaries.map((summary, index) => `${index + 1}. ${summary}`).join("\n"),
          timestamp: Date.now(),
        },
      ],
      tools: [submitSummaryTool],
    },
    {
      reasoning: "low",
      maxTokens: 1_024,
      timeoutMs: 2 * 60_000,
      maxRetryDelayMs: 30_000,
    },
  );

  const toolCall = findToolCall(response, submitSummaryTool.name);
  const value = toolCall?.arguments ?? extractJsonObject(contentText(response.content));
  if (
    !value ||
    typeof value !== "object" ||
    typeof (value as { summary?: unknown }).summary !== "string"
  ) {
    throw new Error("Model did not submit a combined reading-diff summary");
  }
  return normalizeSummary((value as { summary: string }).summary);
}
