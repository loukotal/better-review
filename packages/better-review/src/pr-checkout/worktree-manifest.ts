import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { reviewBaseRef, reviewDiffRange } from "./git-cache";
import { getErrnoCode } from "./support";
import type {
  PreparedCheckoutManifest,
  PreparedPrCheckout,
  PreparePrCheckoutInput,
  RepoAccessCheck,
} from "./types";
import { localPrBranchName } from "./worktree";

function checkoutManifestPath(worktreePath: string): string {
  return join(worktreePath, ".better-review", "CHECKOUT_READY.json");
}

function isRepoAccessCheck(value: unknown): value is RepoAccessCheck {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.checkedAt === "number" &&
    typeof record.trackedFileCount === "number" &&
    Array.isArray(record.sampledFiles) &&
    record.sampledFiles.every((file) => typeof file === "string") &&
    typeof record.sparseCheckout === "boolean"
  );
}

function isPreparedCheckoutManifest(value: unknown): value is PreparedCheckoutManifest {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    typeof record.owner === "string" &&
    typeof record.repo === "string" &&
    typeof record.number === "number" &&
    typeof record.prUrl === "string" &&
    typeof record.baseSha === "string" &&
    typeof record.headSha === "string" &&
    typeof record.baseRef === "string" &&
    typeof record.headRef === "string" &&
    (record.reviewMode === "full" || record.reviewMode === "commit") &&
    (typeof record.commitSha === "string" || record.commitSha === null) &&
    Array.isArray(record.files) &&
    record.files.every((file) => typeof file === "string") &&
    isRepoAccessCheck(record.repoAccess) &&
    typeof record.preparedAt === "number" &&
    (typeof record.lastUsedAt === "number" || record.lastUsedAt === undefined)
  );
}

function sameStringList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function manifestMatchesInput(
  manifest: PreparedCheckoutManifest,
  input: PreparePrCheckoutInput,
): boolean {
  return (
    manifest.owner === input.owner &&
    manifest.repo === input.repo &&
    manifest.number === input.number &&
    manifest.prUrl === input.prUrl &&
    manifest.baseSha === input.baseSha &&
    manifest.headSha === input.headSha &&
    manifest.baseRef === input.baseRef &&
    manifest.headRef === input.headRef &&
    manifest.reviewMode === input.reviewMode &&
    manifest.commitSha === input.commitSha &&
    sameStringList(manifest.files, input.files)
  );
}

export async function readPreparedCheckout(
  worktreePath: string,
  input: PreparePrCheckoutInput,
): Promise<PreparedPrCheckout | null> {
  try {
    const manifest = JSON.parse(
      await readFile(checkoutManifestPath(worktreePath), "utf8"),
    ) as unknown;
    if (!isPreparedCheckoutManifest(manifest) || !manifestMatchesInput(manifest, input)) {
      return null;
    }
    await writeFile(
      checkoutManifestPath(worktreePath),
      JSON.stringify({ ...manifest, lastUsedAt: Date.now() }, null, 2),
    );
    return { worktreePath, repoAccess: manifest.repoAccess };
  } catch (error) {
    if (error && typeof error === "object" && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function readCheckoutManifest(
  worktreePath: string,
): Promise<PreparedCheckoutManifest | null> {
  try {
    const manifest = JSON.parse(
      await readFile(checkoutManifestPath(worktreePath), "utf8"),
    ) as unknown;
    return isPreparedCheckoutManifest(manifest) ? manifest : null;
  } catch (error) {
    if (getErrnoCode(error) === "ENOENT") return null;
    throw error;
  }
}

export function checkoutLastUsedAt(manifest: PreparedCheckoutManifest): number {
  return manifest.lastUsedAt ?? manifest.preparedAt ?? manifest.repoAccess.checkedAt;
}

export async function writePrContext(
  input: PreparePrCheckoutInput,
  worktreePath: string,
  repoAccess: RepoAccessCheck,
): Promise<void> {
  const contextDir = join(worktreePath, ".better-review");
  await mkdir(contextDir, { recursive: true });

  const scope =
    input.reviewMode === "commit" && input.commitSha
      ? `commit ${input.commitSha}`
      : `full PR ${input.baseSha}..${input.headSha}`;

  const fileList =
    input.files.length > 0 ? input.files.map((file) => `- ${file}`).join("\n") : "- (unknown)";
  const canonicalDiff = reviewDiffRange(input, "HEAD");

  await writeFile(
    join(contextDir, "PR_CONTEXT.md"),
    [
      `# PR ${input.owner}/${input.repo}#${input.number}`,
      "",
      `URL: ${input.prUrl}`,
      `Base branch: ${input.baseRef}`,
      `Head branch: ${input.headRef}`,
      `Local review branch: ${localPrBranchName(input)}`,
      `Base SHA: ${input.baseSha}`,
      `Head SHA: ${input.headSha}`,
      `Review scope: ${scope}`,
      "",
      "Canonical PR diff commands:",
      `- git diff --stat ${canonicalDiff}`,
      `- git diff --name-only ${canonicalDiff}`,
      `- git diff ${canonicalDiff}`,
      "",
      "Changed files from the app:",
      fileList,
      "",
      "Repository access check:",
      `- Status: passed`,
      `- Tracked files visible: ${repoAccess.trackedFileCount}`,
      `- Sparse checkout: ${repoAccess.sparseCheckout ? "enabled" : "disabled"}`,
      `- Readable file samples: ${repoAccess.sampledFiles.join(", ")}`,
      "",
      "Use this checkout as the source of truth. Prefer code navigation, tests, and git commands over judging only a patch.",
      `Do not review files outside the canonical PR diff unless the user explicitly asks for broader context.`,
      `Do not substitute a mutable branch ref for ${reviewBaseRef(input)}. If the canonical diff fails, report that the prepared checkout is invalid and reload the PR session.`,
    ].join("\n"),
  );

  const manifest: PreparedCheckoutManifest = {
    version: 1,
    owner: input.owner,
    repo: input.repo,
    number: input.number,
    prUrl: input.prUrl,
    baseSha: input.baseSha,
    headSha: input.headSha,
    baseRef: input.baseRef,
    headRef: input.headRef,
    reviewMode: input.reviewMode,
    commitSha: input.commitSha,
    files: input.files,
    repoAccess,
    preparedAt: Date.now(),
    lastUsedAt: Date.now(),
  };
  await writeFile(checkoutManifestPath(worktreePath), JSON.stringify(manifest, null, 2));
}
