import { type Duration, Effect, Option, Schema } from "effect";
import { CacheCodecError, type CacheStoreError } from "./errors.js";
import { CacheStore, buildCacheKey, deduplicateStrings, resolveTtlMs } from "./store.js";

const INVALIDATION_CONCURRENCY = 4;

export interface ReadCacheDefinition<K, A, I, ReadE, ReadR, FailOpen extends boolean = true> {
  readonly name: string;
  readonly version?: string;
  readonly key: (input: K) => string;
  readonly schema: Schema.Codec<A, I, never, never>;
  readonly ttl?: Duration.Input;
  readonly tags?: (input: K) => ReadonlyArray<string>;
  readonly read: (input: K) => Effect.Effect<A, ReadE, ReadR>;
  readonly failOpen?: FailOpen;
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
  FailOpen extends boolean = true,
> extends ReadCacheDefinition<K, A, I, ReadE, ReadR, FailOpen> {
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

export const invalidateTag = (tag: string): Effect.Effect<void, CacheStoreError, CacheStore> =>
  Effect.flatMap(
    CacheStore.useSync((store) => store),
    (store) => store.invalidateTag(tag),
  );

export const invalidateTags = (
  tags: ReadonlyArray<string>,
): Effect.Effect<void, CacheStoreError, CacheStore> => {
  const uniqueTags = deduplicateStrings(tags);

  if (uniqueTags.length === 0) {
    return Effect.void;
  }

  return Effect.flatMap(
    CacheStore.useSync((store) => store),
    (store) =>
      Effect.forEach(uniqueTags, (tag) => store.invalidateTag(tag), {
        concurrency: INVALIDATION_CONCURRENCY,
        discard: true,
      }),
  );
};

const makeFailOpenReadCache = <K, A, I, ReadE, ReadR>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR, boolean>,
): ReadCache<K, A, ReadE, ReadR, never, never> => {
  const jsonSchema = Schema.fromJsonString(definition.schema);
  const decode = Schema.decodeEffect(jsonSchema);
  const encode = Schema.encodeEffect(jsonSchema);
  const version = Option.fromUndefinedOr(definition.version);
  const ttlMs = resolveTtlMs(definition.ttl);

  return {
    name: definition.name,

    get: (input) =>
      Effect.gen(function* () {
        const store = yield* CacheStore;
        const storageKey = buildCacheKey(definition.name, definition.key(input), version);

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
            yield* Effect.logDebug("Cache hit").pipe(
              Effect.annotateLogs({
                "cache.name": definition.name,
                "cache.key": storageKey,
                "cache.outcome": "hit",
              }),
            );

            return decodedOption.value;
          }
        } else {
          yield* Effect.logDebug("Cache miss").pipe(
            Effect.annotateLogs({
              "cache.name": definition.name,
              "cache.key": storageKey,
              "cache.outcome": "miss",
            }),
          );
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
        const storageKey = buildCacheKey(definition.name, definition.key(input), version);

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

const makeStrictReadCache = <K, A, I, ReadE, ReadR>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR, boolean>,
): ReadCache<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError> => {
  const jsonSchema = Schema.fromJsonString(definition.schema);
  const decode = Schema.decodeEffect(jsonSchema);
  const encode = Schema.encodeEffect(jsonSchema);
  const version = Option.fromUndefinedOr(definition.version);
  const ttlMs = resolveTtlMs(definition.ttl);

  return {
    name: definition.name,

    get: (input) =>
      Effect.gen(function* () {
        const store = yield* CacheStore;
        const storageKey = buildCacheKey(definition.name, definition.key(input), version);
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

          yield* Effect.logDebug("Cache hit").pipe(
            Effect.annotateLogs({
              "cache.name": definition.name,
              "cache.key": storageKey,
              "cache.outcome": "hit",
            }),
          );

          return decoded;
        }

        yield* Effect.logDebug("Cache miss").pipe(
          Effect.annotateLogs({
            "cache.name": definition.name,
            "cache.key": storageKey,
            "cache.outcome": "miss",
          }),
        );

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
        const storageKey = buildCacheKey(definition.name, definition.key(input), version);
        yield* store.delete(storageKey);
      }),
  };
};

function makeReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR, false>,
): ReadCache<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError>;
function makeReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR, true>,
): ReadCache<K, A, ReadE, ReadR, never, never>;
function makeReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR, boolean>,
): ReadCache<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError> {
  if (definition.failOpen === false) {
    return makeStrictReadCache(definition);
  }

  return makeFailOpenReadCache(definition);
}

function makeReadWriteCache<A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR, false>,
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
>;
function makeReadWriteCache<A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR, true>,
): ReadWriteCache<K, M, A, ReadE, MutateE, ReadR, MutateR, never, never>;
function makeReadWriteCache<A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR, boolean>,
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
> {
  if (definition.failOpen === false) {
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
  }

  const base = makeFailOpenReadCache(definition);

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
}

export const Cache = {
  read: makeReadCache,
  readWrite: makeReadWriteCache,
  invalidateTag,
  invalidateTags,
} as const;
