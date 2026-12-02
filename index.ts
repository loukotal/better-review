#!/usr/bin/env tsx

import {
  exportReviewFeedback,
  formatReviewFeedbackForAgent,
  type ReviewSession,
  type ReviewSessionDiffVariant,
  type ReviewSessionMode as ReviewMode,
  type ReviewSessionPayload,
  type ReviewSessionResult,
} from "@better-review/shared";

import { buildSessionUrl, createSession, ensureApiAvailable, waitForResult } from "./cli/api";
import { parseArgs, printUsage, type CliOptions } from "./cli/args";
import { buildDiffVariants, runGit, tryGitRepoRoot } from "./cli/git";
import { openUrl, readInput } from "./cli/io";

interface CliReviewOutput extends ReviewSessionResult {
  feedbackMarkdown: string;
  agentMessage: string;
}

function buildDefaultTitle(mode: ReviewMode, cwd: string): string {
  const parts = cwd.split("/").filter(Boolean);
  const name = parts.length > 0 ? parts[parts.length - 1] : "workspace";
  if (mode === "plan") return `Plan Review: ${name}`;
  if (mode === "message") return `Last Message Review: ${name}`;
  return `Diff Review: ${name}`;
}

function buildPayload(
  mode: ReviewMode,
  content: string,
  label?: string,
  diffVariants?: ReviewSessionDiffVariant[],
  selectedVariantId?: string,
): ReviewSessionPayload {
  if (mode === "plan") {
    return { kind: "markdown", content };
  }
  if (mode === "message") {
    return { kind: "message", content };
  }

  const selectedVariant = diffVariants?.find((variant) => variant.id === selectedVariantId);

  return {
    kind: "diff",
    rawPatch: content,
    label: selectedVariant?.label ?? label,
    selectedVariantId: selectedVariant?.id,
    variants: diffVariants,
  };
}

function toCliOutput(session: ReviewSession, result: ReviewSessionResult): CliReviewOutput {
  return {
    ...result,
    feedbackMarkdown: exportReviewFeedback(result),
    agentMessage: formatReviewFeedbackForAgent(session, result),
  };
}

async function handleCreateCommand(mode: ReviewMode, options: CliOptions): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const repoRoot = options.repoRoot ?? (await tryGitRepoRoot(cwd));
  const branchResult = await runGit(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch =
    branchResult.exitCode === 0 ? branchResult.stdout.trim() : repoRoot ? null : undefined;

  let content: string;
  let diffVariants: ReviewSessionDiffVariant[] | undefined;
  let selectedVariantId: string | undefined;

  if (mode === "diff") {
    if (options.file) {
      content = await readInput(options.file);
    } else {
      diffVariants = await buildDiffVariants(cwd, options.base);
      const selectedVariant = diffVariants.find(
        (variant) => variant.id === (options.scope ?? "all"),
      );
      if (!selectedVariant) {
        throw new Error(`Review scope ${options.scope ?? "all"} is unavailable in this repository`);
      }
      selectedVariantId = selectedVariant.id;
      content = selectedVariant.rawPatch;
      options.label = selectedVariant.label;
    }
  } else {
    content = await readInput(options.file);
  }

  if (content.trim().length === 0) {
    throw new Error(mode === "diff" ? "No diff content found" : "Input content was empty");
  }

  await ensureApiAvailable(options.apiUrl);

  const session = await createSession(options.apiUrl, options.apiToken, {
    mode,
    origin: options.origin,
    title: options.title ?? buildDefaultTitle(mode, cwd),
    cwd,
    repoRoot,
    branch,
    payload: buildPayload(mode, content, options.label, diffVariants, selectedVariantId),
    returnChannel: {
      type: "stdout",
    },
  });

  const sessionUrl = buildSessionUrl(options.webUrl, session.id);

  if (options.printUrlOnly) {
    console.log(sessionUrl);
    return;
  }

  console.error(`Session created: ${session.id}`);
  console.error(`Open review: ${sessionUrl}`);

  if (options.openBrowser) {
    await openUrl(sessionUrl).catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
    });
  }

  const result = await waitForResult(
    options.apiUrl,
    options.apiToken,
    session.id,
    options.timeoutMs,
    options.pollMs,
  );
  console.log(JSON.stringify(toCliOutput(session, result), null, 2));
}

async function handleOpenSession(sessionId: string, options: CliOptions): Promise<void> {
  const sessionUrl = buildSessionUrl(options.webUrl, sessionId);
  console.log(sessionUrl);

  if (options.openBrowser) {
    await openUrl(sessionUrl).catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
    });
  }
}

async function main(): Promise<void> {
  const { command, positionals, options } = parseArgs(process.argv.slice(2));

  if (!command) {
    printUsage();
    process.exit(1);
  }

  if (command === "plan") {
    await handleCreateCommand("plan", options);
    return;
  }

  if (command === "last") {
    await handleCreateCommand("message", options);
    return;
  }

  if (command === "review") {
    await handleCreateCommand("diff", options);
    return;
  }

  if (command === "open-session") {
    const sessionId = positionals[0];
    if (!sessionId) {
      throw new Error("Missing session id for open-session");
    }
    await handleOpenSession(sessionId, options);
    return;
  }

  if (command === "--help" || command === "help") {
    printUsage();
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
