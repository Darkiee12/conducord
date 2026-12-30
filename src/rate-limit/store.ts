import {
  Array as Arr,
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Schedule,
  Schema,
  type Scope,
} from "effect";
import { RateLimitStoreError, type RateLimitStoreOperation } from "./errors.ts";
import {
  fromBunRedisRateLimitClient,
  fromNodeRedisRateLimitClient,
  type BunRedisRateLimitLike,
  type NodeRedisRateLimitLike,
  type RedisRateLimitClient,
  type RedisRateLimitEvalReply,
  type RedisRateLimitReply,
} from "./redis-client.ts";
import {
  RateLimitResult,
  type RateLimitConsumeMode,
  type RateLimitConsumeOptions,
} from "./types.ts";

export type {
  BunRedisRateLimitLike,
  NodeRedisRateLimitLike,
  RedisRateLimitClient,
  RedisRateLimitEvalReply,
  RedisRateLimitReply,
};

const DEFAULT_MAX_CAPACITY = 10_000;

const DEFAULT_REDIS_KEY_PREFIX = "conducord:rl";

const REDIS_SCAN_COUNT = 200;
const MAX_REDIS_SCAN_ITERATIONS = 10_000;
const REDIS_DELETE_BATCH_SIZE = 100;
const REDIS_DELETE_CONCURRENCY = 8;

const REDIS_FIXED_WINDOW_CONSUME_LUA =
  "local keyType = redis.call('TYPE', KEYS[1]).ok\n" +
  "if keyType ~= 'none' and keyType ~= 'string' then\n" +
  "  if keyType == 'hash' then\n" +
  "    local prev = tonumber(redis.call('HGET', KEYS[1], 'c') or '0')\n" +
  "    local prevTtl = redis.call('PTTL', KEYS[1])\n" +
  "    redis.call('DEL', KEYS[1])\n" +
  "    if prev > 0 and prevTtl > 0 then\n" +
  "      redis.call('SET', KEYS[1], tostring(prev), 'PX', prevTtl)\n" +
  "    end\n" +
  "  else\n" +
  "    redis.call('DEL', KEYS[1])\n" +
  "  end\n" +
  "end\n" +
  "local count = redis.call('INCR', KEYS[1])\n" +
  "if count == 1 then\n" +
  "  redis.call('PEXPIRE', KEYS[1], ARGV[1])\n" +
  "  return {count, tonumber(ARGV[1])}\n" +
  "end\n" +
  "local ttl = redis.call('PTTL', KEYS[1])\n" +
  "if ttl == -1 then\n" +
  "  redis.call('PEXPIRE', KEYS[1], ARGV[1])\n" +
  "  ttl = tonumber(ARGV[1])\n" +
  "end\n" +
  "return {count, ttl}";

const REDIS_HASH_CONSUME_LUA =
  "local keyType = redis.call('TYPE', KEYS[1]).ok\n" +
  "if keyType ~= 'none' and keyType ~= 'hash' then\n" +
  "  if keyType == 'string' then\n" +
  "    local prev = tonumber(redis.call('GET', KEYS[1]) or '0')\n" +
  "    local prevTtl = redis.call('PTTL', KEYS[1])\n" +
  "    redis.call('DEL', KEYS[1])\n" +
  "    if prev > 0 and prevTtl > 0 then\n" +
  "      redis.call('HSET', KEYS[1], 'c', tostring(prev))\n" +
  "      redis.call('PEXPIRE', KEYS[1], prevTtl)\n" +
  "    end\n" +
  "  else\n" +
  "    redis.call('DEL', KEYS[1])\n" +
  "  end\n" +
  "end\n" +
  "local limit = tonumber(ARGV[2])\n" +
  "local count = tonumber(redis.call('HGET', KEYS[1], 'c') or '0')\n" +
  "local ttl = redis.call('PTTL', KEYS[1])\n" +
  "if count >= limit then\n" +
  "  if ttl == -1 then\n" +
  "    redis.call('PEXPIRE', KEYS[1], ARGV[1])\n" +
  "    ttl = tonumber(ARGV[1])\n" +
  "  end\n" +
  "  return {0, count, ttl}\n" +
  "end\n" +
  "local next = redis.call('HINCRBY', KEYS[1], 'c', 1)\n" +
  "redis.call('HSET', KEYS[1], 't:' .. ARGV[3], '1')\n" +
  "if ttl <= 0 then\n" +
  "  redis.call('PEXPIRE', KEYS[1], ARGV[1])\n" +
  "  ttl = tonumber(ARGV[1])\n" +
  "end\n" +
  "return {1, next, ttl}";

const REDIS_HASH_REFUND_LUA =
  "if redis.call('TYPE', KEYS[1]).ok ~= 'hash' then\n" +
  "  return 0\n" +
  "end\n" +
  "local removed = redis.call('HDEL', KEYS[1], 't:' .. ARGV[1])\n" +
  "if removed == 0 then\n" +
  "  return 0\n" +
  "end\n" +
  "local next = redis.call('HINCRBY', KEYS[1], 'c', -1)\n" +
  "if next < 0 then\n" +
  "  redis.call('HSET', KEYS[1], 'c', 0)\n" +
  "end\n" +
  "return 1";

const REDIS_HASH_PEEK_LUA =
  "local keyType = redis.call('TYPE', KEYS[1]).ok\n" +
  "local raw = nil\n" +
  "if keyType == 'hash' then\n" +
  "  raw = redis.call('HGET', KEYS[1], 'c')\n" +
  "elseif keyType == 'string' then\n" +
  "  raw = redis.call('GET', KEYS[1])\n" +
  "else\n" +
  "  return {0, -2}\n" +
  "end\n" +
  "if not raw then\n" +
  "  return {0, -2}\n" +
  "end\n" +
  "local ttl = redis.call('PTTL', KEYS[1])\n" +
  "return {tonumber(raw), ttl}";

const RedisNumericSchema = Schema.Union([Schema.Finite, Schema.FiniteFromString]);
const RedisEvalConsumeReplySchema = Schema.Tuple([RedisNumericSchema, RedisNumericSchema]);

const RedisHashConsumeReplySchema = Schema.Tuple([
  RedisNumericSchema,
  RedisNumericSchema,
  RedisNumericSchema,
]);

const RedisScanReplySchema = Schema.Tuple([Schema.String, Schema.Array(Schema.String)]);

const decodeRedisNumeric = Schema.decodeUnknownOption(RedisNumericSchema);
const decodeEvalConsumeReply = Schema.decodeUnknownOption(RedisEvalConsumeReplySchema);
const decodeHashConsumeReply = Schema.decodeUnknownOption(RedisHashConsumeReplySchema);
const decodeScanReply = Schema.decodeUnknownOption(RedisScanReplySchema);

let leaseSequence = 0;

const mintLeaseToken = (): string => {
  leaseSequence = (leaseSequence + 1) % 1_679_616;
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  let rand = "";

  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];

    if (b !== undefined) {
      rand += b.toString(36).padStart(2, "0");
    }
  }

  return `${leaseSequence.toString(36)}-${rand}`;
};

const escapeRedisGlob = (value: string): string => value.replace(/[\\*?[\]]/g, "\\$&");

export interface MemoryRateLimitStoreOptions {
  readonly maxCapacity?: number;
  readonly sweepInterval?: Duration.Input;
  readonly enableRefunds?: boolean;
}

export interface RedisRateLimitStoreOptions {
  readonly keyPrefix?: string;
  readonly enableRefunds?: boolean;
}

export interface RateLimitStoreService {
  readonly consume: (
    key: string,
    limit: number,
    windowMs: number,
    options?: RateLimitConsumeOptions,
  ) => Effect.Effect<RateLimitResult, RateLimitStoreError>;
  readonly peek: (
    key: string,
    limit: number,
    options?: RateLimitConsumeOptions,
  ) => Effect.Effect<RateLimitResult, RateLimitStoreError>;
  readonly reset: (key: string) => Effect.Effect<void, RateLimitStoreError>;
  readonly refund?: (
    key: string,
    leaseToken: string,
  ) => Effect.Effect<boolean, RateLimitStoreError>;
  readonly purgePrefix?: (prefix: string) => Effect.Effect<number, RateLimitStoreError>;
}

interface FixedWindowEntry {
  count: number;
  resetAtMs: number;
  tokens?: Set<string>;
}

const normalizeCapacity = (maxCapacity: number | undefined): number => {
  if (Predicate.isUndefined(maxCapacity) || !Number.isFinite(maxCapacity)) {
    return DEFAULT_MAX_CAPACITY;
  }

  return Math.max(1, Math.floor(maxCapacity));
};

const sweepExpiredInPlace = (entries: Map<string, FixedWindowEntry>, now: number): void => {
  for (const [entryKey, entryValue] of entries) {
    if (entryValue.resetAtMs <= now) {
      entries.delete(entryKey);
    }
  }
};

const evictOldestBatchInPlace = (
  entries: Map<string, FixedWindowEntry>,
  maxCapacity: number,
  protectedKey: string,
): void => {
  const currentSize = entries.size;

  if (currentSize <= maxCapacity) {
    return;
  }

  const batchTarget = Math.max(currentSize - maxCapacity, Math.ceil(maxCapacity * 0.1));

  if (batchTarget === 1) {
    let oldestKey: Option.Option<string> = Option.none();
    let oldestReset = Infinity;

    for (const [entryKey, entryValue] of entries) {
      if (entryKey !== protectedKey && entryValue.resetAtMs < oldestReset) {
        oldestReset = entryValue.resetAtMs;
        oldestKey = Option.some(entryKey);
      }
    }

    if (Option.isSome(oldestKey)) {
      entries.delete(oldestKey.value);
    }

    return;
  }

  const candidates: Array<readonly [string, number]> = [];

  for (const [entryKey, entryValue] of entries) {
    if (entryKey !== protectedKey) {
      candidates.push([entryKey, entryValue.resetAtMs]);
    }
  }

  candidates.sort((left, right) => left[1] - right[1]);

  const evictCount = Math.min(batchTarget, candidates.length);

  for (let index = 0; index < evictCount; index += 1) {
    const candidate = Arr.get(candidates, index);

    if (Option.isSome(candidate)) {
      entries.delete(candidate.value[0]);
    }
  }
};

const formatRedisKey = (keyPrefix: string, key: string): string =>
  keyPrefix.length > 0 ? `${keyPrefix}:${key}` : key;

const runRedis = <A>(
  operation: RateLimitStoreOperation,
  key: string,
  fn: () => Promise<A>,
): Effect.Effect<A, RateLimitStoreError> =>
  Effect.tryPromise({
    try: fn,
    catch: (cause) =>
      new RateLimitStoreError({
        operation,
        key,
        reason: Predicate.isError(cause) ? cause.message : String(cause),
      }),
  });

const buildRedisStore = (
  client: RedisRateLimitClient,
  options?: RedisRateLimitStoreOptions,
): Effect.Effect<RateLimitStoreService> =>
  Effect.sync(() => {
    const keyPrefix = options?.keyPrefix ?? DEFAULT_REDIS_KEY_PREFIX;

    const defaultMode: RateLimitConsumeMode =
      options?.enableRefunds === true ? "refundable" : "counter";

    const evalFnOption = Option.fromUndefinedOr(client.eval);
    const scanFnOption = Option.fromUndefinedOr(client.scan);
    const unlinkFnOption = Option.fromUndefinedOr(client.unlink);

    const consume = (
      key: string,
      rawLimit: number,
      windowMs: number,
      consumeOptions?: RateLimitConsumeOptions,
    ): Effect.Effect<RateLimitResult, RateLimitStoreError> =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;

        if (!Number.isFinite(rawLimit) || !Number.isFinite(windowMs)) {
          return RateLimitResult.Allowed({
            limit: 0,
            remaining: 0,
            resetAtMs: now,
          });
        }

        const limit = Math.floor(rawLimit);
        const normalizedWindowMs = Math.ceil(windowMs);

        if (limit <= 0 || normalizedWindowMs <= 0) {
          return RateLimitResult.Allowed({
            limit: Math.max(0, limit),
            remaining: Math.max(0, limit),
            resetAtMs: now,
          });
        }

        const fullKey = formatRedisKey(keyPrefix, key);
        const mode: RateLimitConsumeMode = consumeOptions?.mode ?? defaultMode;

        if (mode === "refundable") {
          if (Option.isNone(evalFnOption)) {
            return yield* new RateLimitStoreError({
              operation: "consume",
              key,
              reason: "Redis client must implement eval for refundable rate limit buckets.",
            });
          }

          const evalFn = evalFnOption.value;
          const leaseToken = mintLeaseToken();

          const reply = yield* runRedis("consume", key, () =>
            evalFn.call(
              client,
              REDIS_HASH_CONSUME_LUA,
              1,
              fullKey,
              String(normalizedWindowMs),
              String(limit),
              leaseToken,
            ),
          );

          const parsed = decodeHashConsumeReply(reply);

          if (Option.isNone(parsed)) {
            return yield* new RateLimitStoreError({
              operation: "consume",
              key,
              reason: "Unexpected Redis EVAL reply; expected [allowed, count, ttlMs] tuple.",
            });
          }

          const [allowedFlag, count, rawTtl] = parsed.value;
          const ttlMs = rawTtl >= 0 ? rawTtl : normalizedWindowMs;
          const resetAtMs = now + ttlMs;

          if (allowedFlag === 0) {
            return RateLimitResult.Limited({
              limit,
              remaining: 0,
              retryAfterMs: Math.max(1, ttlMs),
              resetAtMs,
            });
          }

          return RateLimitResult.Allowed({
            limit,
            remaining: Math.max(0, limit - count),
            resetAtMs,
            leaseToken,
          });
        }

        let count: number;
        let ttlMs: number;

        if (Option.isSome(evalFnOption)) {
          const evalFn = evalFnOption.value;

          const reply = yield* runRedis("consume", key, () =>
            evalFn.call(
              client,
              REDIS_FIXED_WINDOW_CONSUME_LUA,
              1,
              fullKey,
              String(normalizedWindowMs),
            ),
          );

          const parsed = decodeEvalConsumeReply(reply);

          if (Option.isNone(parsed)) {
            return yield* new RateLimitStoreError({
              operation: "consume",
              key,
              reason: "Unexpected Redis EVAL reply; expected [count, ttlMs] tuple.",
            });
          }

          count = parsed.value[0];
          ttlMs = parsed.value[1] >= 0 ? parsed.value[1] : normalizedWindowMs;
        } else {
          count = yield* runRedis("consume", key, () => client.incr(fullKey));

          if (count === 1) {
            yield* runRedis("consume", key, () => client.pexpire(fullKey, normalizedWindowMs));
            ttlMs = normalizedWindowMs;
          } else {
            const rawTtl = yield* runRedis("consume", key, () => client.pttl(fullKey));

            if (rawTtl === -1) {
              yield* runRedis("consume", key, () => client.pexpire(fullKey, normalizedWindowMs));
              ttlMs = normalizedWindowMs;
            } else if (rawTtl === -2) {
              count = yield* runRedis("consume", key, () => client.incr(fullKey));
              yield* runRedis("consume", key, () => client.pexpire(fullKey, normalizedWindowMs));
              ttlMs = normalizedWindowMs;
            } else {
              ttlMs = rawTtl;
            }
          }
        }

        const resetAtMs = now + ttlMs;

        if (count > limit) {
          return RateLimitResult.Limited({
            limit,
            remaining: 0,
            retryAfterMs: Math.max(1, ttlMs),
            resetAtMs,
          });
        }

        return RateLimitResult.Allowed({
          limit,
          remaining: Math.max(0, limit - count),
          resetAtMs,
        });
      });

    const toPeekResult = (
      now: number,
      limit: number,
      count: number,
      rawTtl: number,
    ): RateLimitResult => {
      if (!Number.isFinite(count) || count <= 0 || rawTtl === -2 || rawTtl === 0) {
        return RateLimitResult.Allowed({
          limit,
          remaining: limit,
          resetAtMs: now,
        });
      }

      const ttlMs = rawTtl > 0 ? rawTtl : 0;
      const resetAtMs = now + ttlMs;

      if (count >= limit) {
        return RateLimitResult.Limited({
          limit,
          remaining: 0,
          retryAfterMs: Math.max(1, ttlMs),
          resetAtMs,
        });
      }

      return RateLimitResult.Allowed({
        limit,
        remaining: limit - count,
        resetAtMs,
      });
    };

    const peek = (
      key: string,
      rawLimit: number,
      peekOptions?: RateLimitConsumeOptions,
    ): Effect.Effect<RateLimitResult, RateLimitStoreError> =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;

        if (!Number.isFinite(rawLimit)) {
          return RateLimitResult.Allowed({
            limit: 0,
            remaining: 0,
            resetAtMs: now,
          });
        }

        const limit = Math.floor(rawLimit);

        if (limit <= 0) {
          return RateLimitResult.Allowed({
            limit: 0,
            remaining: 0,
            resetAtMs: now,
          });
        }

        const fullKey = formatRedisKey(keyPrefix, key);
        const mode: RateLimitConsumeMode = peekOptions?.mode ?? defaultMode;

        if (mode === "refundable") {
          if (Option.isNone(evalFnOption)) {
            return yield* new RateLimitStoreError({
              operation: "peek",
              key,
              reason: "Redis client must implement eval for refundable rate limit buckets.",
            });
          }

          const evalFn = evalFnOption.value;

          const reply = yield* runRedis("peek", key, () =>
            evalFn.call(client, REDIS_HASH_PEEK_LUA, 1, fullKey),
          );

          const parsed = decodeEvalConsumeReply(reply);

          if (Option.isNone(parsed)) {
            return yield* new RateLimitStoreError({
              operation: "peek",
              key,
              reason: "Unexpected Redis EVAL reply; expected [count, ttlMs] tuple.",
            });
          }

          return toPeekResult(now, limit, parsed.value[0], parsed.value[1]);
        }

        const rawValue = yield* runRedis("peek", key, () => client.get(fullKey));
        const rawValueOption = Option.fromNullishOr(rawValue);

        if (Option.isNone(rawValueOption)) {
          return RateLimitResult.Allowed({
            limit,
            remaining: limit,
            resetAtMs: now,
          });
        }

        const countOption = decodeRedisNumeric(rawValueOption.value);

        if (Option.isNone(countOption) || countOption.value <= 0) {
          return RateLimitResult.Allowed({
            limit,
            remaining: limit,
            resetAtMs: now,
          });
        }

        const rawTtl = yield* runRedis("peek", key, () => client.pttl(fullKey));

        return toPeekResult(now, limit, countOption.value, rawTtl);
      });

    const reset = (key: string): Effect.Effect<void, RateLimitStoreError> =>
      runRedis("reset", key, () => client.del(formatRedisKey(keyPrefix, key))).pipe(Effect.asVoid);

    const refund = (key: string, leaseToken: string): Effect.Effect<boolean, RateLimitStoreError> =>
      Effect.gen(function* () {
        if (Option.isNone(evalFnOption)) {
          return yield* new RateLimitStoreError({
            operation: "refund",
            key,
            reason: "Redis client must implement eval for refundable rate limit buckets.",
          });
        }

        const evalFn = evalFnOption.value;
        const fullKey = formatRedisKey(keyPrefix, key);

        const reply = yield* runRedis("refund", key, () =>
          evalFn.call(client, REDIS_HASH_REFUND_LUA, 1, fullKey, leaseToken),
        );

        const numeric = decodeRedisNumeric(reply);

        if (Option.isNone(numeric)) {
          return yield* new RateLimitStoreError({
            operation: "refund",
            key,
            reason: "Unexpected Redis EVAL reply; expected numeric refund status.",
          });
        }

        return numeric.value === 1;
      });

    const purgePrefix = (prefix: string): Effect.Effect<number, RateLimitStoreError> =>
      Effect.gen(function* () {
        if (Option.isNone(scanFnOption)) {
          return yield* new RateLimitStoreError({
            operation: "purgePrefix",
            key: prefix,
            reason: "Redis client does not implement scan.",
          });
        }

        if (keyPrefix.length === 0 && prefix.length === 0) {
          return yield* new RateLimitStoreError({
            operation: "purgePrefix",
            key: prefix,
            reason: "Refusing to purgePrefix with empty prefix when keyPrefix is empty.",
          });
        }

        const scanFn = scanFnOption.value;
        const fullPrefix = formatRedisKey(keyPrefix, prefix);
        const matchPattern = `${escapeRedisGlob(fullPrefix)}*`;

        let cursor = "0";
        let deletedTotal = 0;
        let iterations = 0;
        const seenCursors = new Set<string>();

        while (iterations < MAX_REDIS_SCAN_ITERATIONS) {
          iterations += 1;
          const currentCursor = cursor;

          const rawScan = yield* runRedis("purgePrefix", prefix, () =>
            scanFn.call(client, currentCursor, "MATCH", matchPattern, "COUNT", REDIS_SCAN_COUNT),
          );

          const parsedScan = decodeScanReply(rawScan);

          if (Option.isNone(parsedScan)) {
            return yield* new RateLimitStoreError({
              operation: "purgePrefix",
              key: prefix,
              reason: "Unexpected Redis SCAN reply; expected [nextCursor, keys] tuple.",
            });
          }

          const [nextCursor, keys] = parsedScan.value;

          if (keys.length > 0) {
            const batchKeys = Array.from(new Set(keys));

            if (Option.isSome(unlinkFnOption)) {
              const unlinkFn = unlinkFnOption.value;

              for (const batch of Arr.chunksOf(batchKeys, REDIS_DELETE_BATCH_SIZE)) {
                yield* runRedis("purgePrefix", prefix, () => unlinkFn.call(client, ...batch));
              }
            } else {
              yield* Effect.forEach(
                batchKeys,
                (k) => runRedis("purgePrefix", prefix, () => client.del(k)),
                { concurrency: REDIS_DELETE_CONCURRENCY, discard: true },
              );
            }

            deletedTotal += batchKeys.length;
          }

          if (nextCursor === "0" || seenCursors.has(nextCursor)) {
            break;
          }

          seenCursors.add(nextCursor);
          cursor = nextCursor;
        }

        return deletedTotal;
      });

    return {
      consume,
      peek,
      reset,
      refund,
      purgePrefix,
    };
  });

const buildMemoryStore = (
  options?: MemoryRateLimitStoreOptions,
): Effect.Effect<RateLimitStoreService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const maxCapacity = normalizeCapacity(options?.maxCapacity);

    const defaultMode: RateLimitConsumeMode =
      options?.enableRefunds === true ? "refundable" : "counter";

    const entries = new Map<string, FixedWindowEntry>();

    const sweep = Effect.map(Clock.currentTimeMillis, (now) => {
      sweepExpiredInPlace(entries, now);
    });

    const intervalOption = Option.fromUndefinedOr(options?.sweepInterval).pipe(
      Option.flatMap(Duration.fromInput),
      Option.filter((duration) => {
        const millis = Duration.toMillis(duration);

        return Number.isFinite(millis) && millis > 0;
      }),
    );

    if (Option.isSome(intervalOption)) {
      yield* sweep.pipe(
        Effect.repeat(Schedule.spaced(intervalOption.value)),
        Effect.asVoid,
        Effect.forkScoped,
      );
    }

    const consume = (
      key: string,
      rawLimit: number,
      windowMs: number,
      consumeOptions?: RateLimitConsumeOptions,
    ): Effect.Effect<RateLimitResult> =>
      Effect.map(Clock.currentTimeMillis, (now): RateLimitResult => {
        if (!Number.isFinite(rawLimit) || !Number.isFinite(windowMs)) {
          return RateLimitResult.Allowed({
            limit: 0,
            remaining: 0,
            resetAtMs: now,
          });
        }

        const limit = Math.floor(rawLimit);

        if (limit <= 0 || windowMs <= 0) {
          return RateLimitResult.Allowed({
            limit: Math.max(0, limit),
            remaining: Math.max(0, limit),
            resetAtMs: now,
          });
        }

        const trackLease = (consumeOptions?.mode ?? defaultMode) === "refundable";
        const existing = Option.fromUndefinedOr(entries.get(key));

        if (Option.isSome(existing) && existing.value.resetAtMs > now) {
          if (existing.value.count >= limit) {
            return RateLimitResult.Limited({
              limit,
              remaining: 0,
              retryAfterMs: existing.value.resetAtMs - now,
              resetAtMs: existing.value.resetAtMs,
            });
          }

          const nextCount = existing.value.count + 1;
          existing.value.count = nextCount;

          if (trackLease) {
            const leaseToken = mintLeaseToken();

            if (existing.value.tokens === undefined) {
              existing.value.tokens = new Set([leaseToken]);
            } else {
              existing.value.tokens.add(leaseToken);
            }

            return RateLimitResult.Allowed({
              limit,
              remaining: limit - nextCount,
              resetAtMs: existing.value.resetAtMs,
              leaseToken,
            });
          }

          return RateLimitResult.Allowed({
            limit,
            remaining: limit - nextCount,
            resetAtMs: existing.value.resetAtMs,
          });
        }

        const resetAtMs = now + windowMs;
        const leaseToken = trackLease ? mintLeaseToken() : undefined;

        if (Option.isSome(existing)) {
          existing.value.count = 1;
          existing.value.resetAtMs = resetAtMs;

          if (leaseToken !== undefined) {
            existing.value.tokens = new Set([leaseToken]);
          } else {
            delete existing.value.tokens;
          }
        } else {
          const newEntry: FixedWindowEntry =
            leaseToken !== undefined
              ? { count: 1, resetAtMs, tokens: new Set([leaseToken]) }
              : { count: 1, resetAtMs };

          entries.set(key, newEntry);

          if (entries.size > maxCapacity) {
            sweepExpiredInPlace(entries, now);
            evictOldestBatchInPlace(entries, maxCapacity, key);
          }
        }

        if (leaseToken !== undefined) {
          return RateLimitResult.Allowed({
            limit,
            remaining: Math.max(0, limit - 1),
            resetAtMs,
            leaseToken,
          });
        }

        return RateLimitResult.Allowed({
          limit,
          remaining: Math.max(0, limit - 1),
          resetAtMs,
        });
      });

    const peek = (
      key: string,
      rawLimit: number,
      _peekOptions?: RateLimitConsumeOptions,
    ): Effect.Effect<RateLimitResult> =>
      Effect.map(Clock.currentTimeMillis, (now): RateLimitResult => {
        if (!Number.isFinite(rawLimit)) {
          return RateLimitResult.Allowed({
            limit: 0,
            remaining: 0,
            resetAtMs: now,
          });
        }

        const limit = Math.floor(rawLimit);

        if (limit <= 0) {
          return RateLimitResult.Allowed({
            limit: 0,
            remaining: 0,
            resetAtMs: now,
          });
        }

        const existing = Option.fromUndefinedOr(entries.get(key));

        if (Option.isNone(existing) || existing.value.resetAtMs <= now) {
          return RateLimitResult.Allowed({
            limit,
            remaining: limit,
            resetAtMs: now,
          });
        }

        if (existing.value.count >= limit) {
          return RateLimitResult.Limited({
            limit,
            remaining: 0,
            retryAfterMs: existing.value.resetAtMs - now,
            resetAtMs: existing.value.resetAtMs,
          });
        }

        return RateLimitResult.Allowed({
          limit,
          remaining: limit - existing.value.count,
          resetAtMs: existing.value.resetAtMs,
        });
      });

    const reset = (key: string): Effect.Effect<void> =>
      Effect.sync(() => {
        entries.delete(key);
      });

    const refund = (key: string, leaseToken: string): Effect.Effect<boolean> =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const existing = Option.fromUndefinedOr(entries.get(key));

        if (Option.isNone(existing) || existing.value.resetAtMs <= now) {
          return false;
        }

        const tokens = Option.fromUndefinedOr(existing.value.tokens);

        if (Option.isNone(tokens) || !tokens.value.delete(leaseToken)) {
          return false;
        }

        existing.value.count = Math.max(0, existing.value.count - 1);

        return true;
      });

    const purgePrefix = (prefix: string): Effect.Effect<number, RateLimitStoreError> =>
      prefix.length === 0
        ? Effect.fail(
            new RateLimitStoreError({
              operation: "purgePrefix",
              key: prefix,
              reason: "Refusing to purgePrefix with empty prefix.",
            }),
          )
        : Effect.sync(() => {
            let deleted = 0;

            for (const key of entries.keys()) {
              if (key.startsWith(prefix)) {
                entries.delete(key);
                deleted += 1;
              }
            }

            return deleted;
          });

    return {
      consume,
      peek,
      reset,
      refund,
      purgePrefix,
    };
  });

export class RateLimitStore extends Context.Service<RateLimitStore, RateLimitStoreService>()(
  "conducord/rate-limit/RateLimitStore",
) {
  static readonly memory = (options?: MemoryRateLimitStoreOptions): Layer.Layer<RateLimitStore> =>
    Layer.effect(RateLimitStore, buildMemoryStore(options));

  static readonly redis = (
    client: RedisRateLimitClient,
    options?: RedisRateLimitStoreOptions,
  ): Layer.Layer<RateLimitStore> => Layer.effect(RateLimitStore, buildRedisStore(client, options));

  static readonly fromNodeRedis = fromNodeRedisRateLimitClient;

  static readonly fromBunRedis = fromBunRedisRateLimitClient;
}

export const refundRateLimit = (
  key: string,
  leaseToken: string,
): Effect.Effect<boolean, RateLimitStoreError, RateLimitStore> =>
  Effect.gen(function* () {
    const store = yield* RateLimitStore;
    const refundFn = Option.fromUndefinedOr(store.refund);

    if (Option.isNone(refundFn)) {
      return yield* new RateLimitStoreError({
        operation: "refund",
        key,
        reason: "RateLimitStore does not implement refund.",
      });
    }

    return yield* refundFn.value(key, leaseToken);
  });

export const purgeRateLimitPrefix = (
  prefix: string,
): Effect.Effect<number, RateLimitStoreError, RateLimitStore> =>
  Effect.gen(function* () {
    const store = yield* RateLimitStore;
    const purgeFn = Option.fromUndefinedOr(store.purgePrefix);

    if (Option.isNone(purgeFn)) {
      return yield* new RateLimitStoreError({
        operation: "purgePrefix",
        key: prefix,
        reason: "RateLimitStore does not implement purgePrefix.",
      });
    }

    return yield* purgeFn.value(prefix);
  });

export const peekRateLimit = (
  key: string,
  limit: number,
  options?: RateLimitConsumeOptions,
): Effect.Effect<RateLimitResult, RateLimitStoreError, RateLimitStore> =>
  Effect.flatMap(RateLimitStore, (store) => store.peek(key, limit, options));

export const resetRateLimit = (
  key: string,
): Effect.Effect<void, RateLimitStoreError, RateLimitStore> =>
  Effect.flatMap(RateLimitStore, (store) => store.reset(key));
