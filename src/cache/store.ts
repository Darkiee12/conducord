import { Context, Duration, type Effect, Option } from "effect";
import type { CacheStoreError } from "./errors.js";

export interface CacheSetOptions {
  readonly ttlMs: Option.Option<number>;
  readonly tags: ReadonlyArray<string>;
}

export interface CacheStoreService {
  readonly get: (key: string) => Effect.Effect<Option.Option<string>, CacheStoreError>;
  readonly set: (
    key: string,
    value: string,
    options: CacheSetOptions,
  ) => Effect.Effect<void, CacheStoreError>;
  readonly delete: (key: string) => Effect.Effect<void, CacheStoreError>;
  readonly invalidateTag: (tag: string) => Effect.Effect<void, CacheStoreError>;
}

export class CacheStore extends Context.Service<CacheStore, CacheStoreService>()(
  "conducord/cache/CacheStore",
) {}

export const buildCacheKey = (
  name: string,
  key: string,
  version: Option.Option<string>,
): string => {
  const encodedName = encodeURIComponent(name);
  const encodedKey = encodeURIComponent(key);

  return Option.match(version, {
    onNone: () => `${encodedName}:${encodedKey}`,
    onSome: (v) => `${encodedName}:v${encodeURIComponent(v)}:${encodedKey}`,
  });
};

export const resolveTtlMs = (ttl: Duration.Input | undefined): Option.Option<number> => {
  if (ttl === undefined) {
    return Option.none();
  }

  const duration = Duration.fromInputUnsafe(ttl);
  const millis = Duration.toMillis(duration);

  if (millis === Infinity) {
    return Option.none();
  }

  return Option.some(millis);
};

export const deduplicateStrings = (items: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (items.length <= 1) {
    return items;
  }

  const seen = new Set<string>();
  const unique: Array<string> = [];

  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      unique.push(item);
    }
  }

  return unique;
};
