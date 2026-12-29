import { Clock, Data, Duration, Effect, Exit, Layer, Option, Predicate } from "effect";
import { CacheStore, type CacheStoreService } from "#cache/store";
import { CacheStoreError } from "#cache/errors";

export interface CacheCircuitBreakerOptions {
  readonly failureThreshold: number;
  readonly cooldown: Duration.Input;
  readonly halfOpenMaxProbes?: number;
}

type BreakerState = Data.TaggedEnum<{
  readonly Closed: {
    readonly consecutiveFailures: number;
    readonly epoch: number;
  };
  readonly Open: {
    readonly openedAtMs: number;
    readonly epoch: number;
  };
  readonly HalfOpen: {
    readonly inFlightProbes: number;
    readonly epoch: number;
  };
}>;

const BreakerState = Data.taggedEnum<BreakerState>();

const isCacheStoreErrorExit = <A, E>(exit: Exit.Exit<A, E>): boolean => {
  if (Exit.isSuccess(exit)) {
    return false;
  }

  for (const reason of exit.cause.reasons) {
    if (Predicate.isTagged(reason, "Fail") && reason.error instanceof CacheStoreError) {
      return true;
    }
  }

  return false;
};

const wrapCacheStoreWithCircuitBreaker = (
  inner: CacheStoreService,
  options: CacheCircuitBreakerOptions,
): CacheStoreService => {
  const failureThreshold =
    Number.isFinite(options.failureThreshold) && options.failureThreshold >= 1
      ? Math.floor(options.failureThreshold)
      : 1;

  const cooldownMs = Math.max(0, Duration.toMillis(Duration.fromInputUnsafe(options.cooldown)));

  const halfOpenMaxProbes =
    options.halfOpenMaxProbes !== undefined &&
    Number.isFinite(options.halfOpenMaxProbes) &&
    options.halfOpenMaxProbes >= 1
      ? Math.floor(options.halfOpenMaxProbes)
      : 1;

  let state: BreakerState = BreakerState.Closed({
    consecutiveFailures: 0,
    epoch: 0,
  });

  const makeOpenError = (
    operation: CacheStoreError["operation"],
    key: Option.Option<string>,
  ): CacheStoreError =>
    new CacheStoreError({
      operation,
      key,
      reason: "Cache circuit breaker is open",
    });

  const runProbe = <A>(
    probeEpoch: number,
    effect: Effect.Effect<A, CacheStoreError>,
  ): Effect.Effect<A, CacheStoreError> =>
    effect.pipe(
      Effect.onExit((exit) =>
        Effect.map(Clock.currentTimeMillis, (finishedAt) => {
          if (!Predicate.isTagged(state, "HalfOpen") || state.epoch !== probeEpoch) {
            return;
          }

          const remainingProbes = Math.max(0, state.inFlightProbes - 1);

          if (Exit.isSuccess(exit)) {
            state = BreakerState.Closed({ consecutiveFailures: 0, epoch: probeEpoch + 1 });
          } else if (isCacheStoreErrorExit(exit)) {
            state = BreakerState.Open({ openedAtMs: finishedAt, epoch: probeEpoch + 1 });
          } else {
            state = BreakerState.HalfOpen({
              inFlightProbes: remainingProbes,
              epoch: probeEpoch,
            });
          }
        }),
      ),
    );

  const guard = <A>(
    operation: CacheStoreError["operation"],
    key: Option.Option<string>,
    effect: Effect.Effect<A, CacheStoreError>,
  ): Effect.Effect<A, CacheStoreError> =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      if (Predicate.isTagged(state, "Open")) {
        if (now - state.openedAtMs < cooldownMs) {
          return makeOpenError(operation, key);
        }

        const probeEpoch = state.epoch + 1;
        state = BreakerState.HalfOpen({ inFlightProbes: 1, epoch: probeEpoch });

        return runProbe(probeEpoch, effect);
      }

      if (Predicate.isTagged(state, "HalfOpen")) {
        if (state.inFlightProbes >= halfOpenMaxProbes) {
          return makeOpenError(operation, key);
        }

        const probeEpoch = state.epoch;
        state = BreakerState.HalfOpen({
          inFlightProbes: state.inFlightProbes + 1,
          epoch: probeEpoch,
        });

        return runProbe(probeEpoch, effect);
      }

      const closedEpoch = state.epoch;

      return effect.pipe(
        Effect.onExit((exit) =>
          Effect.map(Clock.currentTimeMillis, (finishedAt) => {
            if (!Predicate.isTagged(state, "Closed") || state.epoch !== closedEpoch) {
              return;
            }

            if (Exit.isSuccess(exit)) {
              state = BreakerState.Closed({ consecutiveFailures: 0, epoch: closedEpoch });
            } else if (isCacheStoreErrorExit(exit)) {
              const nextFailures = state.consecutiveFailures + 1;

              state =
                nextFailures >= failureThreshold
                  ? BreakerState.Open({ openedAtMs: finishedAt, epoch: closedEpoch + 1 })
                  : BreakerState.Closed({
                      consecutiveFailures: nextFailures,
                      epoch: closedEpoch,
                    });
            }
          }),
        ),
      );
    });

  return {
    get: (key) => guard("get", Option.some(key), inner.get(key)),
    set: (key, value, setOptions) =>
      guard("set", Option.some(key), inner.set(key, value, setOptions)),
    delete: (key) => guard("delete", Option.some(key), inner.delete(key)),
    invalidateTag: (tag) => guard("invalidateTag", Option.some(tag), inner.invalidateTag(tag)),
  };
};

export const withCircuitBreaker = <E, R>(
  layer: Layer.Layer<CacheStore, E, R>,
  options: CacheCircuitBreakerOptions,
): Layer.Layer<CacheStore, E, R> =>
  Layer.effect(
    CacheStore,
    Effect.map(CacheStore, (inner) => wrapCacheStoreWithCircuitBreaker(inner, options)),
  ).pipe(Layer.provide(layer));
