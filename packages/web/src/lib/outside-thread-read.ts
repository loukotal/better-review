import type { GithubCommentView } from "./github-outbox-projection";

const STORAGE_KEY = "better-review:outside-thread-read:v1";
const MAX_ENTRIES = 500;

type ReadMap = Record<string, string>;

const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function subscribeOutsideThreadRead(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readStorage(storage?: Storage): ReadMap {
  try {
    const raw = (storage ?? localStorage).getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const map: ReadMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") map[k] = v;
    }
    return map;
  } catch {
    return {};
  }
}

function writeStorage(map: ReadMap, storage?: Storage): void {
  try {
    const entries = Object.entries(map);
    const trimmed =
      entries.length > MAX_ENTRIES ? Object.fromEntries(entries.slice(-MAX_ENTRIES)) : map;
    (storage ?? localStorage).setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {}
}

function entryKey(prUrl: string, rootKey: string): string {
  return `${prUrl}::${rootKey}`;
}

export function threadReadFingerprint(comments: GithubCommentView[]): string {
  const last = comments[comments.length - 1];
  return `${comments.length}:${last?.key ?? ""}:${last?.body.length ?? 0}`;
}

export function isOutsideThreadRead(
  prUrl: string,
  rootKey: string,
  fingerprint: string,
  storage?: Storage,
): boolean {
  const map = readStorage(storage);
  return map[entryKey(prUrl, rootKey)] === fingerprint;
}

export function setOutsideThreadRead(
  prUrl: string,
  rootKey: string,
  fingerprint: string | null,
  storage?: Storage,
): void {
  const map = readStorage(storage);
  const key = entryKey(prUrl, rootKey);
  if (fingerprint === null) {
    delete map[key];
  } else {
    delete map[key];
    map[key] = fingerprint;
  }
  writeStorage(map, storage);
  notify();
}
