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
  type Scope,
} from "effect";
import { RateLimitStoreError, type RateLimitStoreOperation } from "./errors.ts";
import { RateLimitResult } from "./types.ts";

const DEFAULT_MAX_CAPACITY = 10_000;

const DEFAULT_REDIS_KEY_PREFIX = "conducord:rl";

const REDIS_FIXED_WINDOW_CONSUME_LUA =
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

export interface MemoryRateLimitStoreOptions {
  readonly maxCapacity?: number;
  readonly sweepInterval?: Duration.Input;
}

export type RedisRateLimitReply = string | number | boolean | null | void;

export type RedisRateLimitEvalReply = RedisRateLimitReply | ReadonlyArray<RedisRateLimitReply>;

export interface RedisRateLimitClient {
  readonly incr: (key: string) => Promise<number>;
  readonly pexpire: (key: string, milliseconds: number) => Promise<RedisRateLimitReply>;
  readonly pttl: (key: string) => Promise<number>;
  readonly get: (key: string) => Promise<string | number | null>;
  readonly del: (key: string) => Promise<RedisRateLimitReply>;
  readonly eval?: (
    script: string,
    numKeys: number,
    ...args: ReadonlyArray<string>
  ) => Promise<RedisRateLimitEvalReply>;
}

export interface RedisRateLimitStoreOptions {
  readonly keyPrefix?: string;
}

export interface RateLimitStoreService {
  readonly consume: (
    key: string,
    limit: number,
    windowMs: number,
  ) => Effect.Effect<RateLimitResult, RateLimitStoreError>;
  readonly peek: (
    key: string,
    limit: number,
  ) => Effect.Effect<RateLimitResult, RateLimitStoreError>;
  readonly reset: (key: string) => Effect.Effect<void, RateLimitStoreError>;
}

interface FixedWindowEntry {
  count: number;
  resetAtMs: number;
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

const parseNumericReply = (value: RedisRateLimitReply): Option.Option<number> => {
  if (Predicate.isNumber(value)) {
    return Number.isFinite(value) ? Option.some(value) : Option.none();
  }

  if (Predicate.isString(value)) {
    const parsed = Number.parseInt(value, 10);

    return Number.isFinite(parsed) ? Option.some(parsed) : Option.none();
  }

  return Option.none();
};

const isRedisReplyArray = (
  reply: RedisRateLimitEvalReply,
): reply is ReadonlyArray<RedisRateLimitReply> => Arr.isArray(reply);

const parseEvalConsumeReply = (
  reply: RedisRateLimitEvalReply,
): Option.Option<readonly [count: number, ttlMs: number]> => {
  if (!isRedisReplyArray(reply)) {
    return Option.none();
  }

  const countOption = Option.flatMap(Arr.get(reply, 0), parseNumericReply);
  const ttlOption = Option.flatMap(Arr.get(reply, 1), parseNumericReply);

  if (Option.isNone(countOption) || Option.isNone(ttlOption)) {
    return Option.none();
  }

  return Option.some([countOption.value, ttlOption.value]);
};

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
    const evalFnOption = Option.fromUndefinedOr(client.eval);

    const consume = (
      key: string,
      rawLimit: number,
      windowMs: number,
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

          const parsed = parseEvalConsumeReply(reply);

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

    const peek = (
      key: string,
      rawLimit: number,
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
        const rawValue = yield* runRedis("peek", key, () => client.get(fullKey));
        const rawValueOption = Option.fromNullishOr(rawValue);

        if (Option.isNone(rawValueOption)) {
          return RateLimitResult.Allowed({
            limit,
            remaining: limit,
            resetAtMs: now,
          });
        }

        const count = Predicate.isNumber(rawValueOption.value)
          ? rawValueOption.value
          : Number.parseInt(rawValueOption.value, 10);

        if (!Number.isFinite(count) || count <= 0) {
          return RateLimitResult.Allowed({
            limit,
            remaining: limit,
            resetAtMs: now,
          });
        }

        const rawTtl = yield* runRedis("peek", key, () => client.pttl(fullKey));

        if (rawTtl === -2 || rawTtl === 0) {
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
      });

    const reset = (key: string): Effect.Effect<void, RateLimitStoreError> =>
      runRedis("reset", key, () => client.del(formatRedisKey(keyPrefix, key))).pipe(Effect.asVoid);

    return {
      consume,
      peek,
      reset,
    };
  });

const buildMemoryStore = (
  options?: MemoryRateLimitStoreOptions,
): Effect.Effect<RateLimitStoreService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const maxCapacity = normalizeCapacity(options?.maxCapacity);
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

          return RateLimitResult.Allowed({
            limit,
            remaining: limit - nextCount,
            resetAtMs: existing.value.resetAtMs,
          });
        }

        const resetAtMs = now + windowMs;

        if (Option.isSome(existing)) {
          existing.value.count = 1;
          existing.value.resetAtMs = resetAtMs;
        } else {
          entries.set(key, {
            count: 1,
            resetAtMs,
          });

          if (entries.size > maxCapacity) {
            sweepExpiredInPlace(entries, now);
            evictOldestBatchInPlace(entries, maxCapacity, key);
          }
        }

        return RateLimitResult.Allowed({
          limit,
          remaining: Math.max(0, limit - 1),
          resetAtMs,
        });
      });

    const peek = (key: string, rawLimit: number): Effect.Effect<RateLimitResult> =>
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

    return {
      consume,
      peek,
      reset,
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
}
