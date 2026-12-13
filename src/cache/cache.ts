import { type Duration, Effect, LogLevel, Option, References, Schema } from "effect";
import { CacheCodecError, type CacheStoreError } from "./errors.ts";
import { CacheStore, deduplicateStrings, resolveTtlMs } from "./store.ts";

const INVALIDATION_CONCURRENCY = 4;

export interface ReadCacheDefinition<K, A, I, ReadE, ReadR> {
  readonly name: string;
  readonly version?: string;
  readonly key: (input: K) => string;
  readonly schema: Schema.Codec<A, I, never, never>;
  readonly ttl?: Duration.Input;
  readonly tags?: (input: K) => ReadonlyArray<string>;
  readonly read: (input: K) => Effect.Effect<A, ReadE, ReadR>;
}

export interface ReadWriteCacheDefinition<
  K,
  M,
  A,
  I,
  ReadE,
  MutateE,
  ReadR,
  MutateR,
> extends ReadCacheDefinition<K, A, I, ReadE, ReadR> {
  readonly mutate: (input: M) => Effect.Effect<A, MutateE, MutateR>;
  readonly mutationTags: (input: M) => ReadonlyArray<string>;
}

export interface ReadCache<K, A, ReadE, ReadR, ReadCacheE = never, InvalidateE = never> {
  readonly name: string;
  readonly get: (input: K) => Effect.Effect<A, ReadE | ReadCacheE, ReadR | CacheStore>;
  readonly invalidate: (input: K) => Effect.Effect<void, InvalidateE, CacheStore>;
}

export interface ReadWriteCache<
  K,
  M,
  A,
  ReadE,
  MutateE,
  ReadR,
  MutateR,
  ReadCacheE = never,
  StoreOnlyE = never,
> extends ReadCache<K, A, ReadE, ReadR, ReadCacheE, StoreOnlyE> {
  readonly mutate: (input: M) => Effect.Effect<A, MutateE | StoreOnlyE, MutateR | CacheStore>;
}

const invalidateTag = (tag: string): Effect.Effect<void, CacheStoreError, CacheStore> =>
  Effect.gen(function* () {
    const store = yield* CacheStore;

    return yield* store.invalidateTag(tag);
  });

const invalidateTags = (
  tags: ReadonlyArray<string>,
): Effect.Effect<void, CacheStoreError, CacheStore> => {
  const uniqueTags = deduplicateStrings(tags);

  if (uniqueTags.length === 0) {
    return Effect.void;
  }

  return Effect.gen(function* () {
    const store = yield* CacheStore;

    return yield* Effect.forEach(uniqueTags, (tag) => store.invalidateTag(tag), {
      concurrency: INVALIDATION_CONCURRENCY,
      discard: true,
    });
  });
};

const buildCacheKeyPrefix = (name: string, version: string | undefined): string => {
  const encodedName = encodeURIComponent(name);

  return version !== undefined && version.length > 0
    ? `${encodedName}:v=${encodeURIComponent(version)}:`
    : `${encodedName}:`;
};

const logCacheDebug = (
  message: string,
  cacheName: string,
  storageKey: string,
  outcome: "hit" | "miss",
): Effect.Effect<void> =>
  Effect.flatMap(References.MinimumLogLevel, (minLevel) =>
    LogLevel.isGreaterThanOrEqualTo("Debug", minLevel)
      ? Effect.logDebug(message).pipe(
          Effect.annotateLogs({
            "cache.name": cacheName,
            "cache.key": storageKey,
            "cache.outcome": outcome,
          }),
        )
      : Effect.void,
  );

const makeReadCache = <A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
): ReadCache<K, A, ReadE, ReadR, never, never> => {
  const jsonSchema = Schema.fromJsonString(definition.schema);
  const decode = Schema.decodeEffect(jsonSchema);
  const encode = Schema.encodeEffect(jsonSchema);
  const keyPrefix = buildCacheKeyPrefix(definition.name, definition.version);
  const ttlMs = resolveTtlMs(definition.ttl);

  return {
    name: definition.name,

    get: (input) =>
      Effect.gen(function* () {
        const store = yield* CacheStore;
        const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;

        const cachedOption = yield* store.get(storageKey).pipe(
          Effect.catchTag("CacheStoreError", (error) =>
            Effect.logWarning("Cache read failed; falling back to source").pipe(
              Effect.annotateLogs({
                "cache.name": definition.name,
                "cache.key": storageKey,
                "cache.outcome": "store_error",
                "cache.reason": error.reason,
              }),
              Effect.as(Option.none<string>()),
            ),
          ),
        );

        if (Option.isSome(cachedOption)) {
          const decodedOption = yield* decode(cachedOption.value).pipe(
            Effect.asSome,
            Effect.catch(() =>
              Effect.logWarning("Cache decode failed; discarding corrupt entry").pipe(
                Effect.annotateLogs({
                  "cache.name": definition.name,
                  "cache.key": storageKey,
                  "cache.outcome": "decode_miss",
                }),
                Effect.andThen(store.delete(storageKey).pipe(Effect.ignore)),
                Effect.as(Option.none<A>()),
              ),
            ),
          );

          if (Option.isSome(decodedOption)) {
            yield* logCacheDebug("Cache hit", definition.name, storageKey, "hit");

            return decodedOption.value;
          }
        } else {
          yield* logCacheDebug("Cache miss", definition.name, storageKey, "miss");
        }

        const freshValue = yield* definition.read(input);

        const encodedOption = yield* encode(freshValue).pipe(
          Effect.asSome,
          Effect.catch(() =>
            Effect.logWarning("Cache encode failed; returning fresh value without caching").pipe(
              Effect.annotateLogs({
                "cache.name": definition.name,
                "cache.key": storageKey,
                "cache.outcome": "encode_error",
              }),
              Effect.as(Option.none<string>()),
            ),
          ),
        );

        if (Option.isSome(encodedOption)) {
          const tags = definition.tags !== undefined ? definition.tags(input) : [];

          yield* store.set(storageKey, encodedOption.value, { ttlMs, tags }).pipe(
            Effect.catchTag("CacheStoreError", (error) =>
              Effect.logWarning("Cache write failed; returning fresh value").pipe(
                Effect.annotateLogs({
                  "cache.name": definition.name,
                  "cache.key": storageKey,
                  "cache.outcome": "write_error",
                  "cache.reason": error.reason,
                }),
              ),
            ),
          );
        }

        return freshValue;
      }),

    invalidate: (input) =>
      Effect.gen(function* () {
        const store = yield* CacheStore;
        const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;

        yield* store.delete(storageKey).pipe(
          Effect.catchTag("CacheStoreError", (error) =>
            Effect.logWarning("Cache key invalidation failed").pipe(
              Effect.annotateLogs({
                "cache.name": definition.name,
                "cache.key": storageKey,
                "cache.outcome": "invalidate_error",
                "cache.reason": error.reason,
              }),
            ),
          ),
        );
      }),
  };
};

const makeStrictReadCache = <A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
): ReadCache<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError> => {
  const jsonSchema = Schema.fromJsonString(definition.schema);
  const decode = Schema.decodeEffect(jsonSchema);
  const encode = Schema.encodeEffect(jsonSchema);
  const keyPrefix = buildCacheKeyPrefix(definition.name, definition.version);
  const ttlMs = resolveTtlMs(definition.ttl);

  return {
    name: definition.name,

    get: (input) =>
      Effect.gen(function* () {
        const store = yield* CacheStore;
        const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;
        const cachedOption = yield* store.get(storageKey);

        if (Option.isSome(cachedOption)) {
          const decoded = yield* decode(cachedOption.value).pipe(
            Effect.mapError(
              () =>
                new CacheCodecError({
                  cacheName: definition.name,
                  key: storageKey,
                  direction: "decode",
                  reason: "Schema decode failed",
                }),
            ),
          );

          yield* logCacheDebug("Cache hit", definition.name, storageKey, "hit");

          return decoded;
        }

        yield* logCacheDebug("Cache miss", definition.name, storageKey, "miss");

        const freshValue = yield* definition.read(input);

        const encoded = yield* encode(freshValue).pipe(
          Effect.mapError(
            () =>
              new CacheCodecError({
                cacheName: definition.name,
                key: storageKey,
                direction: "encode",
                reason: "Schema encode failed",
              }),
          ),
        );

        const tags = definition.tags !== undefined ? definition.tags(input) : [];
        yield* store.set(storageKey, encoded, { ttlMs, tags });

        return freshValue;
      }),

    invalidate: (input) =>
      Effect.gen(function* () {
        const store = yield* CacheStore;
        const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;
        yield* store.delete(storageKey);
      }),
  };
};

const makeReadWriteCache = <A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR>,
): ReadWriteCache<K, M, A, ReadE, MutateE, ReadR, MutateR, never, never> => {
  const base = makeReadCache(definition);

  return {
    ...base,
    mutate: (input) =>
      Effect.gen(function* () {
        const store = yield* CacheStore;
        const mutated = yield* definition.mutate(input);
        const uniqueTags = deduplicateStrings(definition.mutationTags(input));

        if (uniqueTags.length > 0) {
          yield* Effect.forEach(
            uniqueTags,
            (tag) =>
              store.invalidateTag(tag).pipe(
                Effect.catchTag("CacheStoreError", (error) =>
                  Effect.logWarning("Cache tag invalidation failed after mutation").pipe(
                    Effect.annotateLogs({
                      "cache.name": definition.name,
                      "cache.tag": tag,
                      "cache.outcome": "invalidate_error",
                      "cache.reason": error.reason,
                    }),
                  ),
                ),
              ),
            { concurrency: INVALIDATION_CONCURRENCY, discard: true },
          );
        }

        return mutated;
      }),
  };
};

const makeStrictReadWriteCache = <A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR>,
): ReadWriteCache<
  K,
  M,
  A,
  ReadE,
  MutateE,
  ReadR,
  MutateR,
  CacheStoreError | CacheCodecError,
  CacheStoreError
> => {
  const base = makeStrictReadCache(definition);

  return {
    ...base,
    mutate: (input) =>
      Effect.gen(function* () {
        const mutated = yield* definition.mutate(input);
        const tags = definition.mutationTags(input);
        yield* invalidateTags(tags);

        return mutated;
      }),
  };
};

export const Cache = {
  read: makeReadCache,
  readStrict: makeStrictReadCache,
  readWrite: makeReadWriteCache,
  readWriteStrict: makeStrictReadWriteCache,
  invalidateTag,
  invalidateTags,
} as const;
