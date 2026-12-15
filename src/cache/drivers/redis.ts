import { Effect, Layer, Option, Predicate, Record as EffectRecord, Schema } from "effect";
import { CacheStoreError, type CacheStoreOperation } from "#cache/errors";
import { CacheStore, type CacheStoreService, deduplicateStrings } from "#cache/store";

export type RedisCommandReply = string | number | boolean | null | void;

export interface RedisCacheClient {
  readonly get: (key: string) => Promise<string | null>;
  readonly set: (
    key: string,
    value: string,
    pxOption?: "PX",
    ttlMs?: number,
  ) => Promise<RedisCommandReply>;
  readonly del: (...keys: ReadonlyArray<string>) => Promise<RedisCommandReply>;
  readonly mget?: (...keys: ReadonlyArray<string>) => Promise<ReadonlyArray<string | null>>;
  readonly incr?: (key: string) => Promise<number>;
}

export interface RedisCacheDriverOptions {
  readonly keyPrefix?: string;
}

const DEFAULT_REDIS_KEY_PREFIX = "conducord:cache";

const INITIAL_TAG_EPOCH = "0";

const TAG_READ_CONCURRENCY = 4;

const RedisEntryEnvelopeSchema = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.String,
    t: Schema.Record(Schema.String, Schema.String),
  }),
);

const decodeRedisEnvelope = Schema.decodeEffect(RedisEntryEnvelopeSchema);

const encodeRedisEnvelope = Schema.encodeEffect(RedisEntryEnvelopeSchema);

const formatEntryKey = (keyPrefix: string, key: string): string => `${keyPrefix}:entry:${key}`;

const formatTagKey = (keyPrefix: string, tag: string): string => `${keyPrefix}:tag:${tag}`;

const runRedis = <A>(
  operation: CacheStoreOperation,
  key: Option.Option<string>,
  fn: () => Promise<A>,
): Effect.Effect<A, CacheStoreError> =>
  Effect.tryPromise({
    try: fn,
    catch: (cause) =>
      new CacheStoreError({
        operation,
        key,
        reason: Predicate.isError(cause) ? cause.message : String(cause),
      }),
  });

export const makeRedisCacheStore = (
  client: RedisCacheClient,
  options?: RedisCacheDriverOptions,
): Effect.Effect<CacheStoreService> =>
  Effect.sync(() => {
    const keyPrefix = options?.keyPrefix ?? DEFAULT_REDIS_KEY_PREFIX;

    const readTagEpochs = (
      tags: ReadonlyArray<string>,
      operation: CacheStoreOperation,
      logicalKey: string,
    ): Effect.Effect<EffectRecord.ReadonlyRecord<string, string>, CacheStoreError> =>
      Effect.gen(function* () {
        const uniqueTags = deduplicateStrings(tags);

        if (uniqueTags.length === 0) {
          return {};
        }

        const mget = Option.fromUndefinedOr(client.mget);

        if (Option.isSome(mget)) {
          const redisTagKeys = uniqueTags.map((tag) => formatTagKey(keyPrefix, tag));

          const values = yield* runRedis(operation, Option.some(logicalKey), () =>
            mget.value(...redisTagKeys),
          );

          return EffectRecord.fromEntries(
            uniqueTags.map((tag, index): readonly [string, string] => [
              tag,
              values[index] ?? INITIAL_TAG_EPOCH,
            ]),
          );
        }

        const pairs = yield* Effect.forEach(
          uniqueTags,
          (tag) =>
            runRedis(operation, Option.some(logicalKey), () =>
              client.get(formatTagKey(keyPrefix, tag)),
            ).pipe(
              Effect.map((value): readonly [string, string] => [tag, value ?? INITIAL_TAG_EPOCH]),
            ),
          { concurrency: TAG_READ_CONCURRENCY },
        );

        return EffectRecord.fromEntries(pairs);
      });

    const deleteEntryBestEffort = (fullKey: string): Effect.Effect<void> =>
      runRedis("delete", Option.none(), () => client.del(fullKey)).pipe(Effect.ignore);

    const store: CacheStoreService = {
      get: (key) =>
        Effect.gen(function* () {
          const fullKey = formatEntryKey(keyPrefix, key);

          const rawOption = Option.fromNullOr(
            yield* runRedis("get", Option.some(key), () => client.get(fullKey)),
          );

          if (Option.isNone(rawOption)) {
            return Option.none();
          }

          const envelopeOption = yield* decodeRedisEnvelope(rawOption.value).pipe(Effect.option);

          if (Option.isNone(envelopeOption)) {
            yield* deleteEntryBestEffort(fullKey);

            return Option.none();
          }

          const envelope = envelopeOption.value;
          const recordedEntries = EffectRecord.toEntries(envelope.t);

          if (recordedEntries.length === 0) {
            return Option.some(envelope.v);
          }

          const tags = recordedEntries.map(([tag]) => tag);
          const currentEpochs = yield* readTagEpochs(tags, "get", key);

          for (const [tag, recordedEpoch] of recordedEntries) {
            if ((currentEpochs[tag] ?? INITIAL_TAG_EPOCH) !== recordedEpoch) {
              yield* deleteEntryBestEffort(fullKey);

              return Option.none();
            }
          }

          return Option.some(envelope.v);
        }),

      set: (key, value, setOptions) =>
        Effect.gen(function* () {
          const fullKey = formatEntryKey(keyPrefix, key);

          if (Option.isSome(setOptions.ttlMs) && setOptions.ttlMs.value <= 0) {
            yield* runRedis("set", Option.some(key), () => client.del(fullKey));

            return;
          }

          const epochs = yield* readTagEpochs(setOptions.tags, "set", key);

          const encoded = yield* encodeRedisEnvelope({
            v: value,
            t: epochs,
          }).pipe(
            Effect.mapError(
              () =>
                new CacheStoreError({
                  operation: "set",
                  key: Option.some(key),
                  reason: "Redis envelope encode failed",
                }),
            ),
          );

          if (Option.isSome(setOptions.ttlMs)) {
            const ttlMs = Math.ceil(setOptions.ttlMs.value);
            yield* runRedis("set", Option.some(key), () =>
              client.set(fullKey, encoded, "PX", ttlMs),
            );

            return;
          }

          yield* runRedis("set", Option.some(key), () => client.set(fullKey, encoded));
        }),

      delete: (key) =>
        runRedis("delete", Option.some(key), () => client.del(formatEntryKey(keyPrefix, key))).pipe(
          Effect.asVoid,
        ),

      invalidateTag: (tag) =>
        Effect.gen(function* () {
          const tagKey = formatTagKey(keyPrefix, tag);
          const incr = Option.fromUndefinedOr(client.incr);

          if (Option.isSome(incr)) {
            yield* runRedis("invalidateTag", Option.some(tag), () => incr.value(tagKey));

            return;
          }

          const epoch = yield* Effect.sync(() => crypto.randomUUID());
          yield* runRedis("invalidateTag", Option.some(tag), () => client.set(tagKey, epoch));
        }),
    };

    return store;
  });

export const redisCacheDriver = (
  client: RedisCacheClient,
  options?: RedisCacheDriverOptions,
): Layer.Layer<CacheStore> => Layer.effect(CacheStore, makeRedisCacheStore(client, options));
