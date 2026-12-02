import { join } from "node:path";

import { STORE_BASE_DIR } from "../store";

export const READING_DIFF_PROTOCOL_VERSION = "better-review-reading-diff-v5";
export const READING_DIFF_CACHE_DIR = join(STORE_BASE_DIR, "reading-diffs");
export const READING_MODEL = "openai-codex/gpt-5.6-luna";
export const READING_THINKING_LEVEL = "xhigh";
export const MAX_TOTAL_DIFF_BYTES = 2 * 1024 * 1024;
export const MAX_CHUNK_BYTES = 300 * 1024;
export const MAX_SUMMARY_LENGTH = 240;
export const MAX_REPOSITORY_INSPECTION_ROUNDS = 6;
export const MAX_PLAN_ROUNDS = MAX_REPOSITORY_INSPECTION_ROUNDS + 2;
export const MAX_REPOSITORY_FILE_BYTES = 96 * 1024;
export const MAX_REPOSITORY_TOOL_OUTPUT = 40 * 1024;
