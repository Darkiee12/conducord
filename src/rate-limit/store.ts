import {
  Clock,
  Context,
  Duration,
  Effect,
  HashMap,
  Layer,
  Option,
  Ref,
  Schedule,
  type Scope,
} from "effect";
import type { RateLimitStoreError } from "./errors.js";
import { RateLimitResult } from "./types.js";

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
  readonly count: number;
  readonly resetAtMs: number;
}

const normalizeCapacity = (maxCapacity: number | undefined): number => {
  if (maxCapacity === undefined || !Number.isFinite(maxCapacity)) {
    return DEFAULT_MAX_CAPACITY;
  }

  return Math.max(1, Math.floor(maxCapacity));
};

const sweepExpiredEntries = (
  entries: HashMap.HashMap<string, FixedWindowEntry>,
  now: number,
): HashMap.HashMap<string, FixedWindowEntry> =>
  HashMap.filter(entries, (entry) => entry.resetAtMs > now);

const evictOldestBatch = (
  entries: HashMap.HashMap<string, FixedWindowEntry>,
  maxCapacity: number,
  protectedKey: string,
): HashMap.HashMap<string, FixedWindowEntry> => {
  const currentSize = HashMap.size(entries);

  if (currentSize <= maxCapacity) {
    return entries;
  }

  const batchTarget = Math.max(currentSize - maxCapacity, Math.ceil(maxCapacity * 0.1));
  const candidates: Array<readonly [string, number]> = [];

  for (const [entryKey, entryValue] of entries) {
    if (entryKey !== protectedKey) {
      candidates.push([entryKey, entryValue.resetAtMs]);
    }
  }

  candidates.sort((left, right) => left[1] - right[1]);

  let next = entries;
  const evictCount = Math.min(batchTarget, candidates.length);

  for (let index = 0; index < evictCount; index += 1) {
    const candidate = candidates[index];

    if (candidate !== undefined) {
      next = HashMap.remove(next, candidate[0]);
    }
  }

  return next;
};

const buildMemoryStore = (
  options?: MemoryRateLimitStoreOptions,
): Effect.Effect<RateLimitStoreService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const maxCapacity = normalizeCapacity(options?.maxCapacity);
    const storeRef = yield* Ref.make(HashMap.empty<string, FixedWindowEntry>());

    const sweep = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;

      yield* Ref.update(storeRef, (entries) => sweepExpiredEntries(entries, now));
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

        if (limit <= 0 || windowMs <= 0) {
          return RateLimitResult.Allowed({
            limit: Math.max(0, limit),
            remaining: Math.max(0, limit),
            resetAtMs: now,
          });
        }

        return yield* Ref.modify(
          storeRef,
          (entries): [RateLimitResult, HashMap.HashMap<string, FixedWindowEntry>] => {
            const existing = HashMap.get(entries, key);

            if (Option.isSome(existing) && existing.value.resetAtMs > now) {
              if (existing.value.count >= limit) {
                return [
                  RateLimitResult.Limited({
                    limit,
                    remaining: 0,
                    retryAfterMs: existing.value.resetAtMs - now,
                    resetAtMs: existing.value.resetAtMs,
                  }),
                  entries,
                ];
              }

              const nextCount = existing.value.count + 1;

              const nextEntries = HashMap.set(entries, key, {
                count: nextCount,
                resetAtMs: existing.value.resetAtMs,
              });

              return [
                RateLimitResult.Allowed({
                  limit,
                  remaining: limit - nextCount,
                  resetAtMs: existing.value.resetAtMs,
                }),
                nextEntries,
              ];
            }

            const resetAtMs = now + windowMs;

            let nextEntries = HashMap.set(entries, key, {
              count: 1,
              resetAtMs,
            });

            if (HashMap.size(nextEntries) > maxCapacity) {
              nextEntries = sweepExpiredEntries(nextEntries, now);
              nextEntries = evictOldestBatch(nextEntries, maxCapacity, key);
            }

            return [
              RateLimitResult.Allowed({
                limit,
                remaining: Math.max(0, limit - 1),
                resetAtMs,
              }),
              nextEntries,
            ];
          },
        );
      });

    const peek = (key: string, rawLimit: number): Effect.Effect<RateLimitResult> =>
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

        const entries = yield* Ref.get(storeRef);
        const existing = HashMap.get(entries, key);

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
      Ref.update(storeRef, (entries) => HashMap.remove(entries, key));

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
