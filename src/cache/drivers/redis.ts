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
  readonly eval?: (
    script: string,
    numKeys: number,
    ...args: ReadonlyArray<string | number>
  ) => Promise<RedisCommandReply>;
}

export interface RedisCacheDriverOptions {
  readonly keyPrefix?: string;
}

const DEFAULT_REDIS_KEY_PREFIX = "conducord:cache";

const INITIAL_TAG_EPOCH = "0";

const TAG_READ_CONCURRENCY = 4;

const REDIS_FENCED_SET_SCRIPT = [
  "for i = 2, #KEYS do",
  "  local cur = redis.call('GET', KEYS[i]) or '0'",
  "  if cur ~= ARGV[i + 1] then return 0 end",
  "end",
  "if ARGV[2] ~= '' then",
  "  redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))",
  "else",
  "  redis.call('SET', KEYS[1], ARGV[1])",
  "end",
  "return 1",
].join("\n");

const REDIS_SET_IF_NEWER_SCRIPT = [
  "for i = 2, #KEYS do",
  "  local cur = redis.call('GET', KEYS[i]) or '0'",
  "  if cur ~= ARGV[i + 2] then return 0 end",
  "end",
  "local existing = redis.call('GET', KEYS[1])",
  "if existing then",
  "  local ok, decoded = pcall(cjson.decode, existing)",
  "  if ok and type(decoded) == 'table' and type(decoded.ver) == 'number' then",
  "    if tonumber(ARGV[3]) <= decoded.ver then return 0 end",
  "  end",
  "end",
  "if ARGV[2] ~= '' then",
  "  redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))",
  "else",
  "  redis.call('SET', KEYS[1], ARGV[1])",
  "end",
  "return 1",
].join("\n");

const RedisEntryEnvelopeSchema = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.String,
    t: Schema.Record(Schema.String, Schema.String),
    ver: Schema.optionalKey(Schema.Finite),
  }),
);

const RedisNumericReplySchema = Schema.Union([Schema.Finite, Schema.FiniteFromString]);

const decodeRedisEnvelope = Schema.decodeEffect(RedisEntryEnvelopeSchema);

const encodeRedisEnvelope = Schema.encodeEffect(RedisEntryEnvelopeSchema);

const decodeRedisNumericReply = Schema.decodeUnknownOption(RedisNumericReplySchema);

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

          const expectedEntries =
            setOptions.expectedTagEpochs !== undefined
              ? EffectRecord.toEntries(setOptions.expectedTagEpochs)
              : [];

          const epochs =
            setOptions.expectedTagEpochs !== undefined
              ? setOptions.expectedTagEpochs
              : yield* readTagEpochs(setOptions.tags, "set", key);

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

          const ttlStr = Option.isSome(setOptions.ttlMs)
            ? String(Math.ceil(setOptions.ttlMs.value))
            : "";

          if (expectedEntries.length > 0) {
            const evalFn = Option.fromUndefinedOr(client.eval);

            if (Option.isSome(evalFn)) {
              const tagKeys = expectedEntries.map(([tag]) => formatTagKey(keyPrefix, tag));
              const expectedValues = expectedEntries.map(([, epoch]) => epoch);

              yield* runRedis("set", Option.some(key), () =>
                evalFn.value(
                  REDIS_FENCED_SET_SCRIPT,
                  1 + tagKeys.length,
                  fullKey,
                  ...tagKeys,
                  encoded,
                  ttlStr,
                  ...expectedValues,
                ),
              );

              return;
            }

            const currentEpochs = yield* readTagEpochs(
              expectedEntries.map(([tag]) => tag),
              "set",
              key,
            );

            for (const [tag, expectedEpoch] of expectedEntries) {
              if ((currentEpochs[tag] ?? INITIAL_TAG_EPOCH) !== expectedEpoch) {
                return;
              }
            }
          }

          if (Option.isSome(setOptions.ttlMs)) {
            const ttlMs = Math.ceil(setOptions.ttlMs.value);
            yield* runRedis("set", Option.some(key), () =>
              client.set(fullKey, encoded, "PX", ttlMs),
            );

            return;
          }

          yield* runRedis("set", Option.some(key), () => client.set(fullKey, encoded));
        }),

      setIfNewer: (key, value, version, setOptions) =>
        Effect.gen(function* () {
          const evalFn = Option.fromUndefinedOr(client.eval);

          if (Option.isNone(evalFn)) {
            return yield* new CacheStoreError({
              operation: "setIfNewer",
              key: Option.some(key),
              reason: "RedisCacheClient.eval is required for atomic setIfNewer",
            });
          }

          const fullKey = formatEntryKey(keyPrefix, key);

          if (Option.isSome(setOptions.ttlMs) && setOptions.ttlMs.value <= 0) {
            yield* runRedis("setIfNewer", Option.some(key), () => client.del(fullKey));

            return true;
          }

          const expectedEntries =
            setOptions.expectedTagEpochs !== undefined
              ? EffectRecord.toEntries(setOptions.expectedTagEpochs)
              : [];

          const epochs =
            setOptions.expectedTagEpochs !== undefined
              ? setOptions.expectedTagEpochs
              : yield* readTagEpochs(setOptions.tags, "setIfNewer", key);

          const encoded = yield* encodeRedisEnvelope({
            v: value,
            t: epochs,
            ver: version,
          }).pipe(
            Effect.mapError(
              () =>
                new CacheStoreError({
                  operation: "setIfNewer",
                  key: Option.some(key),
                  reason: "Redis envelope encode failed",
                }),
            ),
          );

          const ttlStr = Option.isSome(setOptions.ttlMs)
            ? String(Math.ceil(setOptions.ttlMs.value))
            : "";

          const tagKeys = expectedEntries.map(([tag]) => formatTagKey(keyPrefix, tag));
          const expectedValues = expectedEntries.map(([, epoch]) => epoch);

          const rawReply = yield* runRedis("setIfNewer", Option.some(key), () =>
            evalFn.value(
              REDIS_SET_IF_NEWER_SCRIPT,
              1 + tagKeys.length,
              fullKey,
              ...tagKeys,
              encoded,
              ttlStr,
              String(version),
              ...expectedValues,
            ),
          );

          const parsed = decodeRedisNumericReply(rawReply);

          if (Option.isNone(parsed)) {
            return yield* new CacheStoreError({
              operation: "setIfNewer",
              key: Option.some(key),
              reason: "Unexpected Redis EVAL reply for setIfNewer",
            });
          }

          return parsed.value === 1;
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

      captureFence: (tags) =>
        readTagEpochs(tags, "captureFence", tags.join(",")).pipe(
          Effect.map((tagEpochs) => ({ tagEpochs })),
        ),
    };

    return store;
  });

export const redisCacheDriver = (
  client: RedisCacheClient,
  options?: RedisCacheDriverOptions,
): Layer.Layer<CacheStore> => Layer.effect(CacheStore, makeRedisCacheStore(client, options));
