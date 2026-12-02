// =============================================================================
// StoreService - Generic disk-backed key-value store
// =============================================================================

import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { Context, Data, Effect, Layer, Ref } from "effect";

export const STORE_BASE_DIR = join(homedir(), ".local", "share", "better-review");

function getErrnoCode(error: unknown): string | undefined {
  let current = error;

  while (current && typeof current === "object") {
    const record = current as { code?: unknown; cause?: unknown; error?: unknown };
    if (typeof record.code === "string") return record.code;
    current = record.cause ?? record.error;
  }

  return undefined;
}

/** A stored file exists but is not valid JSON. It is left on disk for manual recovery. */
export class StoreCorruptError extends Data.TaggedError("StoreCorruptError")<{
  readonly namespace: string;
  readonly key: string;
  readonly filePath: string;
  readonly cause: unknown;
}> {
  override get message(): string {
    const reason = this.cause instanceof Error ? this.cause.message : String(this.cause);
    return `Corrupt store entry ${this.namespace}/${this.key} (${this.filePath}): ${reason}`;
  }
}

/** Write via a temporary file in the same directory so readers never see a partial file. */
async function writeFileAtomic(filePath: string, contents: string): Promise<void> {
  const temporary = join(dirname(filePath), `.${randomUUID()}.${process.pid}.tmp`);
  try {
    await writeFile(temporary, contents);
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

// =============================================================================
// StoreService
// =============================================================================

export interface StoreServiceApi {
  /** Fails with `StoreCorruptError` when the stored file is not valid JSON. */
  get: <T>(namespace: string, key: string) => Effect.Effect<T | null, Error>;
  set: <T>(namespace: string, key: string, data: T) => Effect.Effect<void, Error>;
  delete: (namespace: string, key: string) => Effect.Effect<void, Error>;
  list: (namespace: string) => Effect.Effect<string[], Error>;
  clearCache: Effect.Effect<void>;
}

const makeStoreService = Effect.gen(function* () {
  // In-memory cache: namespace -> key -> data
  const cache = yield* Ref.make(new Map<string, Map<string, unknown>>());

  // Ensure base directory exists
  yield* Effect.tryPromise(async () => {
    await mkdir(STORE_BASE_DIR, { recursive: true });
  });

  /**
   * Get the file path for a key in a namespace
   */
  const validatePathPart = (label: string, value: string): string => {
    if (!/^[A-Za-z0-9._:-]+$/.test(value) || value.includes("..")) {
      throw new Error(`Invalid store ${label}: ${value}`);
    }
    return value;
  };

  const getFilePath = (namespace: string, key: string): string => {
    const safeNamespace = validatePathPart("namespace", namespace);
    const safeKey = validatePathPart("key", key);
    return join(STORE_BASE_DIR, safeNamespace, `${safeKey}.json`);
  };

  /**
   * Ensure namespace directory exists
   */
  const ensureNamespace = (namespace: string) =>
    Effect.tryPromise(async () => {
      await mkdir(join(STORE_BASE_DIR, validatePathPart("namespace", namespace)), {
        recursive: true,
      });
    });

  /**
   * Get a value from the store
   */
  const get = <T>(namespace: string, key: string): Effect.Effect<T | null, Error> =>
    Effect.gen(function* () {
      // Check cache first
      const cached = yield* Ref.get(cache);
      const nsCache = cached.get(namespace);
      if (nsCache?.has(key)) {
        return nsCache.get(key) as T;
      }

      const filePath = getFilePath(namespace, key);
      const text = yield* Effect.tryPromise(() => readFile(filePath, "utf8")).pipe(
        Effect.catch((e) => {
          if (getErrnoCode(e) === "ENOENT") {
            return Effect.succeed(null);
          }
          return Effect.fail(e);
        }),
      );

      if (text === null) return null;

      const data = yield* Effect.try({
        try: () => JSON.parse(text) as T,
        catch: (cause) => new StoreCorruptError({ namespace, key, filePath, cause }),
      }).pipe(
        Effect.tapError((error) => Effect.sync(() => console.warn(`[Store] ${error.message}`))),
      );

      // Update cache
      yield* Ref.update(cache, (c) => {
        const newCache = new Map(c);
        const nsMap = new Map(newCache.get(namespace) || []);
        nsMap.set(key, data);
        newCache.set(namespace, nsMap);
        return newCache;
      });

      return data;
    });

  /**
   * Set a value in the store
   */
  const set = <T>(namespace: string, key: string, data: T): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      yield* ensureNamespace(namespace);

      const filePath = getFilePath(namespace, key);
      yield* Effect.tryPromise(() => writeFileAtomic(filePath, JSON.stringify(data, null, 2)));

      // Update cache
      yield* Ref.update(cache, (c) => {
        const newCache = new Map(c);
        const nsMap = new Map(newCache.get(namespace) || []);
        nsMap.set(key, data);
        newCache.set(namespace, nsMap);
        return newCache;
      });
    });

  /**
   * Delete a value from the store
   */
  const del = (namespace: string, key: string): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      const filePath = getFilePath(namespace, key);
      yield* Effect.tryPromise(() => unlink(filePath)).pipe(
        Effect.catch((e) => {
          if (getErrnoCode(e) === "ENOENT") {
            return Effect.void;
          }
          return Effect.fail(e);
        }),
      );

      // Update cache
      yield* Ref.update(cache, (c) => {
        const newCache = new Map(c);
        const nsMap = newCache.get(namespace);
        if (nsMap) {
          const newNsMap = new Map(nsMap);
          newNsMap.delete(key);
          newCache.set(namespace, newNsMap);
        }
        return newCache;
      });
    });

  /**
   * List all keys in a namespace
   */
  const list = (namespace: string): Effect.Effect<string[], Error> =>
    Effect.gen(function* () {
      const nsDir = join(STORE_BASE_DIR, namespace);

      const files = yield* Effect.tryPromise(() => readdir(nsDir)).pipe(
        Effect.catch((e) => {
          // Only treat ENOENT (directory doesn't exist) as empty list
          if (getErrnoCode(e) === "ENOENT") {
            return Effect.succeed([] as string[]);
          }
          // Re-throw other errors (permission denied, etc.)
          return Effect.fail(e);
        }),
      );

      return files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)); // Remove .json extension
    });

  /**
   * Clear all cached data (useful for testing)
   */
  const clearCache = Ref.set(cache, new Map());

  return {
    get,
    set,
    delete: del,
    list,
    clearCache,
  };
});

export type StoreService = Effect.Success<typeof makeStoreService>;
export const StoreService = Context.Service<StoreService>("better-review/StoreService");
export const StoreServiceLive = Layer.effect(StoreService, makeStoreService);
