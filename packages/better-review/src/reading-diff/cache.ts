import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { READING_DIFF_CACHE_DIR, READING_DIFF_PROTOCOL_VERSION } from "./constants";
import type { ReadingDiffCacheEntry } from "./types";

function readingDiffCacheKeyForProtocol(
  diff: string,
  model: string,
  protocolVersion: string,
): string {
  return createHash("sha256")
    .update(protocolVersion)
    .update("\0")
    .update(model)
    .update("\0")
    .update(diff)
    .digest("hex");
}

export function readingDiffCacheKey(diff: string, model: string): string {
  return readingDiffCacheKeyForProtocol(diff, model, READING_DIFF_PROTOCOL_VERSION);
}

export async function readCache(
  key: string,
  protocolVersion = READING_DIFF_PROTOCOL_VERSION,
): Promise<ReadingDiffCacheEntry | null> {
  try {
    const entry = JSON.parse(
      await readFile(join(READING_DIFF_CACHE_DIR, `${key}.json`), "utf8"),
    ) as ReadingDiffCacheEntry;
    return entry.protocolVersion === protocolVersion ? entry : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return null;
  }
}

export async function writeCache(key: string, entry: ReadingDiffCacheEntry): Promise<void> {
  await mkdir(READING_DIFF_CACHE_DIR, { recursive: true });
  const target = join(READING_DIFF_CACHE_DIR, `${key}.json`);
  const temporary = join(READING_DIFF_CACHE_DIR, `.${key}.${process.pid}.${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(entry, null, 2));
  await rename(temporary, target);
}
