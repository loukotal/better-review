import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";

const MAX_CACHE_ENTRIES = 8;
const cache = new Map<string, FileDiffMetadata[]>();

/** Cache parsed patch metadata by raw diff string to avoid reparsing on tab/mode switches. */
export function parsePatchFilesCached(rawDiff: string): FileDiffMetadata[] {
  const existing = cache.get(rawDiff);
  if (existing) {
    cache.delete(rawDiff);
    cache.set(rawDiff, existing);
    return existing;
  }
  const parsed = parsePatchFiles(rawDiff).flatMap((patch) => patch.files);
  cache.set(rawDiff, parsed);
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return parsed;
}
