import { Clock, Context, Duration, Effect, Layer, Option, Schedule, type Scope } from "effect";
import type { RateLimitStoreError } from "./errors.ts";
import { RateLimitResult } from "./types.ts";

const DEFAULT_MAX_CAPACITY = 10_000;

export interface MemoryRateLimitStoreOptions {
  readonly maxCapacity?: number;
  readonly sweepInterval?: Duration.Input;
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
  if (maxCapacity === undefined || !Number.isFinite(maxCapacity)) {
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
    let oldestKey: string | undefined = undefined;
    let oldestReset = Infinity;

    for (const [entryKey, entryValue] of entries) {
      if (entryKey !== protectedKey && entryValue.resetAtMs < oldestReset) {
        oldestReset = entryValue.resetAtMs;
        oldestKey = entryKey;
      }
    }

    if (oldestKey !== undefined) {
      entries.delete(oldestKey);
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
    const candidate = candidates[index];

    if (candidate !== undefined) {
      entries.delete(candidate[0]);
    }
  }
};

const buildMemoryStore = (
  options?: MemoryRateLimitStoreOptions,
): Effect.Effect<RateLimitStoreService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const maxCapacity = normalizeCapacity(options?.maxCapacity);
    const entries = new Map<string, FixedWindowEntry>();

    const sweep = Effect.map(Clock.currentTimeMillis, (now) => {
      sweepExpiredInPlace(entries, now);
    });

    if (options?.sweepInterval !== undefined) {
      const intervalOption = Duration.fromInput(options.sweepInterval).pipe(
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

        const existing = entries.get(key);

        if (existing !== undefined && existing.resetAtMs > now) {
          if (existing.count >= limit) {
            return RateLimitResult.Limited({
              limit,
              remaining: 0,
              retryAfterMs: existing.resetAtMs - now,
              resetAtMs: existing.resetAtMs,
            });
          }

          const nextCount = existing.count + 1;
          existing.count = nextCount;

          return RateLimitResult.Allowed({
            limit,
            remaining: limit - nextCount,
            resetAtMs: existing.resetAtMs,
          });
        }

        const resetAtMs = now + windowMs;

        if (existing !== undefined) {
          existing.count = 1;
          existing.resetAtMs = resetAtMs;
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

        const existing = entries.get(key);

        if (existing === undefined || existing.resetAtMs <= now) {
          return RateLimitResult.Allowed({
            limit,
            remaining: limit,
            resetAtMs: now,
          });
        }

        if (existing.count >= limit) {
          return RateLimitResult.Limited({
            limit,
            remaining: 0,
            retryAfterMs: existing.resetAtMs - now,
            resetAtMs: existing.resetAtMs,
          });
        }

        return RateLimitResult.Allowed({
          limit,
          remaining: limit - existing.count,
          resetAtMs: existing.resetAtMs,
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
}
