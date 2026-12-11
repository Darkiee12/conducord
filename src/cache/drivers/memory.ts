import { Clock, Effect, Layer, Option } from "effect";
import { CacheStore, type CacheStoreService, deduplicateStrings } from "../store.js";

export interface MemoryCacheDriverOptions {
  readonly maxEntries?: number;
}

interface MemoryEntry {
  readonly value: string;
  readonly expiresAt: Option.Option<number>;
  readonly tags: ReadonlyArray<string>;
}

const DEFAULT_MAX_ENTRIES = 10_000;

const resolveMaxEntries = (maxEntries: number | undefined): number => {
  if (maxEntries === undefined || !Number.isFinite(maxEntries)) {
    return DEFAULT_MAX_ENTRIES;
  }

  return Math.max(1, Math.floor(maxEntries));
};

export const makeMemoryCacheStore = (
  options?: MemoryCacheDriverOptions,
): Effect.Effect<CacheStoreService> =>
  Effect.sync(() => {
    const maxEntries = resolveMaxEntries(options?.maxEntries);
    const entries = new Map<string, MemoryEntry>();
    const tagIndex = new Map<string, Set<string>>();

    const unlinkEntryTags = (key: string, entry: MemoryEntry): void => {
      for (const tag of entry.tags) {
        const indexedKeys = tagIndex.get(tag);

        if (indexedKeys !== undefined) {
          indexedKeys.delete(key);

          if (indexedKeys.size === 0) {
            tagIndex.delete(tag);
          }
        }
      }
    };

    const removeKey = (key: string): void => {
      const existing = entries.get(key);

      if (existing !== undefined) {
        entries.delete(key);
        unlinkEntryTags(key, existing);
      }
    };

    const evictOldestIfFull = (): void => {
      while (entries.size >= maxEntries) {
        const oldest = entries.keys().next();

        if (oldest.done === true) {
          return;
        }

        removeKey(oldest.value);
      }
    };

    const store: CacheStoreService = {
      get: (key) =>
        Effect.gen(function* () {
          const entry = entries.get(key);

          if (entry === undefined) {
            return Option.none();
          }

          const now = yield* Clock.currentTimeMillis;

          if (Option.isSome(entry.expiresAt) && now >= entry.expiresAt.value) {
            removeKey(key);

            return Option.none();
          }

          entries.delete(key);
          entries.set(key, entry);

          return Option.some(entry.value);
        }),

      set: (key, value, setOptions) =>
        Effect.gen(function* () {
          if (Option.isSome(setOptions.ttlMs) && setOptions.ttlMs.value <= 0) {
            removeKey(key);

            return;
          }

          const now = yield* Clock.currentTimeMillis;
          const uniqueTags = deduplicateStrings(setOptions.tags);

          removeKey(key);
          evictOldestIfFull();

          const expiresAt = Option.map(setOptions.ttlMs, (ms) => now + ms);

          entries.set(key, {
            value,
            expiresAt,
            tags: uniqueTags,
          });

          for (const tag of uniqueTags) {
            const indexedKeys = tagIndex.get(tag);

            if (indexedKeys !== undefined) {
              indexedKeys.add(key);
            } else {
              tagIndex.set(tag, new Set([key]));
            }
          }
        }),

      delete: (key) =>
        Effect.sync(() => {
          removeKey(key);
        }),

      invalidateTag: (tag) =>
        Effect.sync(() => {
          const indexedKeys = tagIndex.get(tag);

          if (indexedKeys === undefined) {
            return;
          }

          const keysToRemove = Array.from(indexedKeys);

          for (const key of keysToRemove) {
            removeKey(key);
          }

          tagIndex.delete(tag);
        }),
    };

    return store;
  });

export const memoryCacheDriver = (options?: MemoryCacheDriverOptions): Layer.Layer<CacheStore> =>
  Layer.effect(CacheStore, makeMemoryCacheStore(options));
