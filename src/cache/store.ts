import { Context, Data, Duration, type Effect, Option } from "effect";
import type { CacheStoreError } from "./errors.ts";

export type CacheCircuitState = Data.TaggedEnum<{
  readonly Closed: {};
  readonly Open: { readonly retryAfterMs: number };
  readonly HalfOpen: { readonly inFlightProbes: number };
}>;

export const CacheCircuitState = Data.taggedEnum<CacheCircuitState>();

export type CacheCircuitOpenState = Exclude<CacheCircuitState, { readonly _tag: "Closed" }>;

export interface CacheTagFence {
  readonly tagEpochs: Readonly<Record<string, string>>;
}

export interface CacheSetOptions {
  readonly ttlMs: Option.Option<number>;
  readonly tags: ReadonlyArray<string>;
  readonly expectedTagEpochs?: Readonly<Record<string, string>>;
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
  readonly captureFence?: (
    tags: ReadonlyArray<string>,
  ) => Effect.Effect<CacheTagFence, CacheStoreError>;
  readonly setIfNewer?: (
    key: string,
    value: string,
    version: number,
    options: CacheSetOptions,
  ) => Effect.Effect<boolean, CacheStoreError>;
  readonly circuitState?: Effect.Effect<CacheCircuitState>;
}

export class CacheStore extends Context.Service<CacheStore, CacheStoreService>()(
  "conducord/cache/CacheStore",
) {}

export const buildCacheKeyPrefix = (name: string, version: Option.Option<string>): string => {
  const encodedName = encodeURIComponent(name);

  return Option.match(version, {
    onNone: () => `${encodedName}:`,
    onSome: (v) => {
      const normalized = v.startsWith("v") || v.startsWith("V") ? v.slice(1) : v;

      return normalized.length > 0
        ? `${encodedName}:v${encodeURIComponent(normalized)}:`
        : `${encodedName}:`;
    },
  });
};

export const buildCacheKey = (name: string, key: string, version: Option.Option<string>): string =>
  `${buildCacheKeyPrefix(name, version)}${encodeURIComponent(key)}`;

export const resolveTtlMs = (ttl: Duration.Input | undefined): Option.Option<number> =>
  Option.fromUndefinedOr(ttl).pipe(
    Option.flatMap(Duration.fromInput),
    Option.map(Duration.toMillis),
    Option.filter((millis) => Number.isFinite(millis)),
  );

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
