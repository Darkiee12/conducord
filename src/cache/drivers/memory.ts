import { Clock, Effect, Layer, Option, Record as EffectRecord } from "effect";
import { CacheStore, type CacheStoreService, deduplicateStrings } from "#cache/store";

export interface MemoryCacheDriverOptions {
  readonly maxEntries?: number;
}

interface MemoryEntry {
  readonly value: string;
  readonly expiresAt: number;
  readonly tags: ReadonlyArray<string>;
  readonly version: Option.Option<number>;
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
    const tagEpochs = new Map<string, number>();
    let lastKey: string | undefined = undefined;

    const getTagEpoch = (tag: string): string => String(tagEpochs.get(tag) ?? 0);

    const matchesExpectedEpochs = (
      expectedTagEpochs: Readonly<Record<string, string>> | undefined,
    ): boolean => {
      if (expectedTagEpochs === undefined) {
        return true;
      }

      for (const [tag, expected] of EffectRecord.toEntries(expectedTagEpochs)) {
        if (getTagEpoch(tag) !== expected) {
          return false;
        }
      }

      return true;
    };

    const unlinkEntryTags = (key: string, entry: MemoryEntry, skipTag?: string): void => {
      const tags = entry.tags;

      for (let i = 0; i < tags.length; i += 1) {
        const tag = tags[i];

        if (tag === undefined || tag === skipTag) {
          continue;
        }

        const indexedKeys = tagIndex.get(tag);

        if (indexedKeys !== undefined) {
          indexedKeys.delete(key);

          if (indexedKeys.size === 0) {
            tagIndex.delete(tag);
          }
        }
      }
    };

    const removeKey = (key: string, skipTag?: string): void => {
      const existing = entries.get(key);

      if (existing !== undefined) {
        entries.delete(key);

        if (lastKey === key) {
          lastKey = undefined;
        }

        unlinkEntryTags(key, existing, skipTag);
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

    const promoteLru = (key: string, entry: MemoryEntry): void => {
      if (lastKey !== key) {
        entries.delete(key);
        entries.set(key, entry);
        lastKey = key;
      }
    };

    const writeEntry = (
      key: string,
      value: string,
      expiresAt: number,
      tags: ReadonlyArray<string>,
      version: Option.Option<number>,
    ): void => {
      const uniqueTags = tags.length <= 1 ? tags : deduplicateStrings(tags);

      removeKey(key);
      evictOldestIfFull();

      entries.set(key, {
        value,
        expiresAt,
        tags: uniqueTags,
        version,
      });
      lastKey = key;

      for (let i = 0; i < uniqueTags.length; i += 1) {
        const tag = uniqueTags[i];

        if (tag === undefined) {
          continue;
        }

        const indexedKeys = tagIndex.get(tag);

        if (indexedKeys !== undefined) {
          indexedKeys.add(key);
        } else {
          tagIndex.set(tag, new Set([key]));
        }
      }
    };

    const store: CacheStoreService = {
      get: (key) =>
        Effect.suspend(() => {
          const entry = entries.get(key);

          if (entry === undefined) {
            return Effect.succeedNone;
          }

          if (entry.expiresAt === Infinity) {
            promoteLru(key, entry);

            return Effect.succeedSome(entry.value);
          }

          return Effect.map(Clock.currentTimeMillis, (now) => {
            const current = entries.get(key);

            if (current === undefined) {
              return Option.none();
            }

            if (now >= current.expiresAt) {
              removeKey(key);

              return Option.none();
            }

            promoteLru(key, current);

            return Option.some(current.value);
          });
        }),

      set: (key, value, setOptions) =>
        Effect.suspend(() => {
          if (!matchesExpectedEpochs(setOptions.expectedTagEpochs)) {
            return Effect.void;
          }

          if (Option.isNone(setOptions.ttlMs)) {
            writeEntry(key, value, Infinity, setOptions.tags, Option.none());

            return Effect.void;
          }

          const ttlMs = setOptions.ttlMs.value;

          if (ttlMs <= 0) {
            removeKey(key);

            return Effect.void;
          }

          return Effect.map(Clock.currentTimeMillis, (now) => {
            if (!matchesExpectedEpochs(setOptions.expectedTagEpochs)) {
              return;
            }

            writeEntry(key, value, now + ttlMs, setOptions.tags, Option.none());
          });
        }),

      setIfNewer: (key, value, version, setOptions) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          if (!matchesExpectedEpochs(setOptions.expectedTagEpochs)) {
            return false;
          }

          const existing = entries.get(key);

          if (existing !== undefined) {
            if (existing.expiresAt !== Infinity && now >= existing.expiresAt) {
              removeKey(key);
            } else if (Option.isSome(existing.version) && version <= existing.version.value) {
              return false;
            }
          }

          if (Option.isNone(setOptions.ttlMs)) {
            writeEntry(key, value, Infinity, setOptions.tags, Option.some(version));

            return true;
          }

          const ttlMs = setOptions.ttlMs.value;

          if (ttlMs <= 0) {
            removeKey(key);

            return true;
          }

          writeEntry(key, value, now + ttlMs, setOptions.tags, Option.some(version));

          return true;
        }),

      delete: (key) =>
        Effect.sync(() => {
          removeKey(key);
        }),

      invalidateTag: (tag) =>
        Effect.sync(() => {
          tagEpochs.set(tag, (tagEpochs.get(tag) ?? 0) + 1);

          const indexedKeys = tagIndex.get(tag);

          if (indexedKeys === undefined) {
            return;
          }

          tagIndex.delete(tag);

          for (const key of indexedKeys) {
            removeKey(key, tag);
          }
        }),

      captureFence: (tags) =>
        Effect.sync(() => {
          const uniqueTags = deduplicateStrings(tags);

          const tagEpochEntries = uniqueTags.map((tag): readonly [string, string] => [
            tag,
            getTagEpoch(tag),
          ]);

          return {
            tagEpochs: EffectRecord.fromEntries(tagEpochEntries),
          };
        }),
    };

    return store;
  });

export const memoryCacheDriver = (options?: MemoryCacheDriverOptions): Layer.Layer<CacheStore> =>
  Layer.effect(CacheStore, makeMemoryCacheStore(options));
