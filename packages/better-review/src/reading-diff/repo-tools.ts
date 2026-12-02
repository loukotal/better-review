import { execFile as execFileCallback } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";

import type { ToolCall } from "@earendil-works/pi-ai";
import { obj, opt, str } from "@earendil-works/pi-schema";

import { MAX_REPOSITORY_FILE_BYTES, MAX_REPOSITORY_TOOL_OUTPUT } from "./constants";

const execFile = promisify(execFileCallback);

export const readRepositoryFileTool = {
  name: "read_repo_file",
  description: "Read one repository-relative text file from the prepared PR checkout.",
  parameters: obj({ path: str({ minLength: 1, maxLength: 500 }) }),
};

export const searchRepositoryTool = {
  name: "search_repo",
  description:
    "Search the prepared PR checkout for an exact identifier or short text fragment. Returns repository-relative file and line matches.",
  parameters: obj({ query: str({ minLength: 2, maxLength: 160 }) }),
};

export const listRepositoryFilesTool = {
  name: "list_repo_files",
  description: "List tracked repository files, optionally filtered by a short text fragment.",
  parameters: obj({ filter: opt(str({ maxLength: 120 })) }),
};

async function resolveRepositoryFile(repositoryRoot: string, filePath: string): Promise<string> {
  if (isAbsolute(filePath) || filePath.includes("\0")) {
    throw new Error("Repository paths must be relative");
  }
  const root = await realpath(repositoryRoot);
  const candidate = resolve(root, filePath);
  const candidateRelative = relative(root, candidate);
  if (!candidateRelative || candidateRelative.startsWith("..") || isAbsolute(candidateRelative)) {
    throw new Error(`File is outside the prepared checkout: ${filePath}`);
  }
  const canonical = await realpath(candidate);
  const canonicalRelative = relative(root, canonical);
  if (!canonicalRelative || canonicalRelative.startsWith("..") || isAbsolute(canonicalRelative)) {
    throw new Error(`File resolves outside the prepared checkout: ${filePath}`);
  }
  return canonical;
}

async function readRepositoryFile(repositoryRoot: string, filePath: string): Promise<string> {
  const canonical = await resolveRepositoryFile(repositoryRoot, filePath);
  const content = await readFile(canonical);
  const truncated = content.byteLength > MAX_REPOSITORY_FILE_BYTES;
  const text = content.subarray(0, MAX_REPOSITORY_FILE_BYTES).toString("utf8");
  return truncated ? `${text}\n\n[truncated after ${MAX_REPOSITORY_FILE_BYTES} bytes]` : text;
}

async function runRepositoryCommand(
  repositoryRoot: string,
  command: string,
  args: string[],
): Promise<string> {
  const root = await realpath(repositoryRoot);
  try {
    const result = await execFile(command, args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: MAX_REPOSITORY_TOOL_OUTPUT * 4,
      timeout: 15_000,
    });
    return String(result.stdout).slice(0, MAX_REPOSITORY_TOOL_OUTPUT);
  } catch (error) {
    const output = (error as { stdout?: string }).stdout;
    if (typeof output === "string" && output.trim()) {
      return output.slice(0, MAX_REPOSITORY_TOOL_OUTPUT);
    }
    throw error;
  }
}

export async function executeRepositoryTool(
  repositoryRoot: string,
  call: ToolCall,
): Promise<string> {
  const args = call.arguments as { path?: unknown; query?: unknown; filter?: unknown };
  if (call.name === readRepositoryFileTool.name) {
    if (typeof args.path !== "string") throw new Error("read_repo_file requires path");
    return readRepositoryFile(repositoryRoot, args.path);
  }
  if (call.name === searchRepositoryTool.name) {
    if (typeof args.query !== "string" || args.query.includes("\n")) {
      throw new Error("search_repo requires one short query");
    }
    const output = await runRepositoryCommand(repositoryRoot, "rg", [
      "-n",
      "--hidden",
      "--fixed-strings",
      "--glob",
      "!.git/**",
      "--glob",
      "!**/node_modules/**",
      "--glob",
      "!**/dist/**",
      "--glob",
      "!**/build/**",
      "--",
      args.query,
      ".",
    ]);
    return output || "No matches.";
  }
  if (call.name === listRepositoryFilesTool.name) {
    const output = await runRepositoryCommand(repositoryRoot, "git", ["ls-files"]);
    const filter = typeof args.filter === "string" ? args.filter.toLowerCase() : "";
    return output
      .split("\n")
      .filter((file) => !filter || file.toLowerCase().includes(filter))
      .slice(0, 2_000)
      .join("\n");
  }
  throw new Error(`Unsupported repository tool: ${call.name}`);
}
