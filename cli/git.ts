import { spawn } from "node:child_process";

import type { ReviewSessionDiffVariant } from "@better-review/shared";

import { readableToText } from "./io";

export async function runGit(
  cwd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const child = spawn("git", args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const exitCodePromise = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    readableToText(child.stdout),
    readableToText(child.stderr),
    exitCodePromise,
  ]);

  return { stdout, stderr, exitCode };
}

export async function getGitDiff(cwd: string, args: string[] = []): Promise<string> {
  const { stdout, stderr, exitCode } = await runGit(cwd, [
    "diff",
    "--no-ext-diff",
    "--binary",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    ...args,
  ]);

  if (exitCode !== 0) {
    throw new Error(stderr.trim() || "git diff failed");
  }

  return stdout;
}

export async function gitRefExists(cwd: string, ref: string): Promise<boolean> {
  const { exitCode } = await runGit(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  return exitCode === 0;
}

export async function hasHeadCommit(cwd: string): Promise<boolean> {
  return await gitRefExists(cwd, "HEAD");
}

export async function hasParentCommit(cwd: string): Promise<boolean> {
  const { exitCode } = await runGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^"]);
  return exitCode === 0;
}

export async function getEmptyTreeSha(cwd: string): Promise<string> {
  const { stdout, stderr, exitCode } = await runGit(cwd, [
    "hash-object",
    "-t",
    "tree",
    "/dev/null",
  ]);
  if (exitCode !== 0) {
    throw new Error(stderr.trim() || "git hash-object failed");
  }
  return stdout.trim();
}

export async function resolvePreferredBaseRef(
  cwd: string,
  refs: readonly string[],
): Promise<string | undefined> {
  for (const ref of refs) {
    if (await gitRefExists(cwd, ref)) return ref;
  }
  return undefined;
}

export async function resolveCommitSha(cwd: string, ref: string): Promise<string> {
  const { stdout, stderr, exitCode } = await runGit(cwd, ["rev-parse", ref]);
  if (exitCode !== 0) {
    throw new Error(stderr.trim() || `git rev-parse ${ref} failed`);
  }
  return stdout.trim();
}

export async function resolveMergeBaseSha(
  cwd: string,
  left: string,
  right: string,
): Promise<string> {
  const { stdout, stderr, exitCode } = await runGit(cwd, ["merge-base", left, right]);
  if (exitCode !== 0) {
    throw new Error(stderr.trim() || `git merge-base ${left} ${right} failed`);
  }
  return stdout.trim();
}

export async function getCommitsInRange(
  cwd: string,
  baseSha: string,
  headSha: string,
): Promise<NonNullable<ReviewSessionDiffVariant["commits"]>> {
  const { stdout, stderr, exitCode } = await runGit(cwd, [
    "log",
    "--format=%H%x00%B%x00",
    `${baseSha}..${headSha}`,
    "--",
  ]);
  if (exitCode !== 0) throw new Error(stderr.trim() || "git log failed");
  const fields = stdout.split("\0");
  const commits: NonNullable<ReviewSessionDiffVariant["commits"]> = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    commits.push({ sha: fields[index]!.trim(), message: fields[index + 1]!.trim() });
  }
  return commits;
}

export async function buildDiffVariants(
  cwd: string,
  base?: string,
): Promise<ReviewSessionDiffVariant[]> {
  const headExists = await hasHeadCommit(cwd);
  const headSha = headExists ? await resolveCommitSha(cwd, "HEAD") : null;
  const baseRef =
    base ??
    (await resolvePreferredBaseRef(cwd, [
      "origin/develop",
      "develop",
      "origin/main",
      "main",
      "origin/master",
      "master",
      "origin/HEAD",
    ]));
  if (base && !(await gitRefExists(cwd, base))) {
    throw new Error(`Unknown review base: ${base}`);
  }
  const uncommittedBaseSha = headSha ?? (await getEmptyTreeSha(cwd));
  const baseSha =
    headSha && baseRef ? await resolveMergeBaseSha(cwd, baseRef, headSha) : uncommittedBaseSha;
  const branchCommits = headSha && baseRef ? await getCommitsInRange(cwd, baseSha, headSha) : [];

  const variants: ReviewSessionDiffVariant[] = [
    {
      id: "all",
      label: baseRef && headSha ? `Branch + uncommitted vs ${baseRef}` : "Uncommitted changes",
      description:
        baseRef && headSha
          ? `Branch commits, staged and unstaged changes from the merge base with ${baseRef}`
          : "Staged and unstaged changes; no branch base available",
      rawPatch: await getGitDiff(cwd, [baseSha, "--"]),
      contentSource: { kind: "working-tree", baseSha },
      baseRef: headSha ? baseRef : undefined,
      commits: branchCommits,
    },
    {
      id: "uncommitted",
      label: "Uncommitted changes",
      description: "Staged and unstaged changes",
      rawPatch: await getGitDiff(cwd, [uncommittedBaseSha, "--"]),
      contentSource: { kind: "working-tree", baseSha: uncommittedBaseSha },
    },
    {
      id: "unstaged",
      label: "Unstaged changes",
      description: "git diff",
      rawPatch: await getGitDiff(cwd),
      contentSource: { kind: "unstaged", headSha },
    },
    {
      id: "staged",
      label: "Staged changes",
      description: "git diff --cached",
      rawPatch: await getGitDiff(cwd, ["--cached"]),
      contentSource: { kind: "staged", headSha },
    },
  ];

  if (headExists && headSha) {
    if (baseRef) {
      variants.push({
        id: "branch",
        label: `Branch vs ${baseRef}`,
        description: `git diff ${baseRef}...HEAD`,
        rawPatch: await getGitDiff(cwd, [baseSha, headSha, "--"]),
        contentSource: { kind: "git-refs", baseSha, headSha },
        baseRef,
        commits: branchCommits,
      });
    }
    const hasParent = await hasParentCommit(cwd);
    const parentBaseSha = hasParent
      ? await resolveCommitSha(cwd, "HEAD^")
      : await getEmptyTreeSha(cwd);
    const lastCommitRawPatch = hasParent
      ? await getGitDiff(cwd, ["HEAD^..HEAD"])
      : await getGitDiff(cwd, [`${parentBaseSha}..HEAD`]);

    variants.push({
      id: "last-commit",
      label: "Latest commit",
      description: hasParent ? "git diff HEAD^..HEAD" : "git diff <empty-tree>..HEAD",
      rawPatch: lastCommitRawPatch,
      contentSource: { kind: "commit", baseSha: parentBaseSha, headSha },
      commit: {
        sha: headSha,
        message: (await runGit(cwd, ["log", "-1", "--format=%B", headSha])).stdout.trim(),
      },
    });

    for (const [baseName, candidates] of [
      ["main", ["main", "origin/main"]],
      ["develop", ["develop", "origin/develop"]],
    ] as const) {
      const baseRef = await resolvePreferredBaseRef(cwd, candidates);
      if (!baseRef) continue;
      const mergeBaseSha = await resolveMergeBaseSha(cwd, baseRef, "HEAD");
      variants.push({
        id: `branch-${baseName}`,
        label: `Branch vs ${baseName}`,
        description: `git diff ${baseRef}...HEAD`,
        rawPatch: await getGitDiff(cwd, [`${baseRef}...HEAD`]),
        contentSource: { kind: "git-refs", baseSha: mergeBaseSha, headSha },
        baseRef,
        commits: await getCommitsInRange(cwd, mergeBaseSha, headSha),
      });
    }
  }

  return variants;
}

export async function tryGitRepoRoot(cwd: string): Promise<string | undefined> {
  const { stdout, exitCode } = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (exitCode !== 0) return undefined;
  const value = stdout.trim();
  return value.length > 0 ? value : undefined;
}
