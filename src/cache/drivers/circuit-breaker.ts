import { Clock, Data, Duration, Effect, Exit, Layer, Option, Ref, Schema } from "effect";
import { CacheStore, type CacheStoreService } from "#cache/store";
import { CacheStoreError, type CacheStoreOperation } from "#cache/errors";

export const CacheCircuitBreakerState = Schema.Literals(["closed", "open", "half-open"]);

export type CacheCircuitBreakerState = typeof CacheCircuitBreakerState.Type;

export interface CacheCircuitBreakerStateChangeEvent {
  readonly from: CacheCircuitBreakerState;
  readonly to: CacheCircuitBreakerState;
}

export interface CacheCircuitBreakerFastFailEvent {
  readonly operation: CacheStoreOperation;
  readonly key: Option.Option<string>;
  readonly state: CacheCircuitBreakerState;
}

export interface CacheCircuitBreakerOptions {
  readonly failureThreshold: number;
  readonly cooldown: Duration.Input;
  readonly halfOpenMaxProbes?: number;
  readonly onStateChange?: (event: CacheCircuitBreakerStateChangeEvent) => Effect.Effect<void>;
  readonly onFastFail?: (event: CacheCircuitBreakerFastFailEvent) => Effect.Effect<void>;
}

interface BreakerConfig {
  readonly failureThreshold: number;
  readonly cooldownMs: number;
  readonly halfOpenMaxProbes: number;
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

type AdmitDecision = Data.TaggedEnum<{
  readonly AllowClosed: {
    readonly epoch: number;
  };
  readonly AllowProbe: {
    readonly probeEpoch: number;
  };
  readonly Reject: {
    readonly state: CacheCircuitBreakerState;
  };
}>;

const AdmitDecision = Data.taggedEnum<AdmitDecision>();

type BreakerOutcome = "success" | "failure" | "ignored";

interface CircuitBreaker {
  readonly guard: <A>(
    operation: CacheStoreOperation,
    key: Option.Option<string>,
    effect: Effect.Effect<A, CacheStoreError>,
  ) => Effect.Effect<A, CacheStoreError>;
  readonly isCircuitOpen: Effect.Effect<boolean>;
}

type MutableCacheStoreService = {
  -readonly [K in keyof CacheStoreService]: CacheStoreService[K];
};

const breakerStateName = (state: BreakerState): CacheCircuitBreakerState =>
  BreakerState.$match(state, {
    Closed: (): CacheCircuitBreakerState => "closed",
    Open: (): CacheCircuitBreakerState => "open",
    HalfOpen: (): CacheCircuitBreakerState => "half-open",
  });

const normalizeBreakerConfig = (options: CacheCircuitBreakerOptions): BreakerConfig => {
  const failureThreshold =
    Number.isFinite(options.failureThreshold) && options.failureThreshold >= 1
      ? Math.floor(options.failureThreshold)
      : 1;

  const cooldownMs = Duration.fromInput(options.cooldown).pipe(
    Option.map(Duration.toMillis),
    Option.filter((millis) => Number.isFinite(millis) && millis >= 0),
    Option.getOrElse(() => 0),
  );

  const halfOpenMaxProbes = Option.fromUndefinedOr(options.halfOpenMaxProbes).pipe(
    Option.filter((n) => Number.isFinite(n) && n >= 1),
    Option.map(Math.floor),
    Option.getOrElse(() => 1),
  );

  return { failureThreshold, cooldownMs, halfOpenMaxProbes };
};

const classifyExit = <A>(exit: Exit.Exit<A, CacheStoreError>): BreakerOutcome => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }

  return Option.isSome(Exit.findErrorOption(exit)) ? "failure" : "ignored";
};

const isOpenAt = (state: BreakerState, config: BreakerConfig, nowMs: number): boolean =>
  BreakerState.$is("Open")(state) && nowMs - state.openedAtMs < config.cooldownMs;

const admitRequest = (
  state: BreakerState,
  config: BreakerConfig,
  nowMs: number,
): readonly [AdmitDecision, BreakerState] =>
  BreakerState.$match(state, {
    Closed: (closedState): readonly [AdmitDecision, BreakerState] => [
      AdmitDecision.AllowClosed({ epoch: closedState.epoch }),
      state,
    ],
    Open: (openState): readonly [AdmitDecision, BreakerState] => {
      if (nowMs - openState.openedAtMs < config.cooldownMs) {
        return [AdmitDecision.Reject({ state: "open" }), state];
      }

      const probeEpoch = openState.epoch + 1;

      return [
        AdmitDecision.AllowProbe({ probeEpoch }),
        BreakerState.HalfOpen({ inFlightProbes: 1, epoch: probeEpoch }),
      ];
    },
    HalfOpen: (halfOpenState): readonly [AdmitDecision, BreakerState] => {
      if (halfOpenState.inFlightProbes >= config.halfOpenMaxProbes) {
        return [AdmitDecision.Reject({ state: "half-open" }), state];
      }

      return [
        AdmitDecision.AllowProbe({ probeEpoch: halfOpenState.epoch }),
        BreakerState.HalfOpen({
          inFlightProbes: halfOpenState.inFlightProbes + 1,
          epoch: halfOpenState.epoch,
        }),
      ];
    },
  });

const settleClosed = (
  state: BreakerState,
  closedEpoch: number,
  outcome: BreakerOutcome,
  config: BreakerConfig,
  nowMs: number,
): BreakerState => {
  if (!BreakerState.$is("Closed")(state) || state.epoch !== closedEpoch) {
    return state;
  }

  if (outcome === "success") {
    return BreakerState.Closed({ consecutiveFailures: 0, epoch: closedEpoch });
  }

  if (outcome === "failure") {
    const nextFailures = state.consecutiveFailures + 1;

    if (nextFailures >= config.failureThreshold) {
      return BreakerState.Open({ openedAtMs: nowMs, epoch: closedEpoch + 1 });
    }

    return BreakerState.Closed({ consecutiveFailures: nextFailures, epoch: closedEpoch });
  }

  return state;
};

const settleProbe = (
  state: BreakerState,
  probeEpoch: number,
  outcome: BreakerOutcome,
  nowMs: number,
): BreakerState => {
  if (!BreakerState.$is("HalfOpen")(state) || state.epoch !== probeEpoch) {
    return state;
  }

  if (outcome === "success") {
    return BreakerState.Closed({ consecutiveFailures: 0, epoch: probeEpoch + 1 });
  }

  if (outcome === "failure") {
    return BreakerState.Open({ openedAtMs: nowMs, epoch: probeEpoch + 1 });
  }

  return BreakerState.HalfOpen({
    inFlightProbes: Math.max(0, state.inFlightProbes - 1),
    epoch: probeEpoch,
  });
};

const makeCircuitBreaker = (options: CacheCircuitBreakerOptions): CircuitBreaker => {
  const config = normalizeBreakerConfig(options);

  const stateRef = Ref.makeUnsafe<BreakerState>(
    BreakerState.Closed({ consecutiveFailures: 0, epoch: 0 }),
  );

  const notifyTransition = (prev: BreakerState, next: BreakerState): Effect.Effect<void> => {
    const from = breakerStateName(prev);
    const to = breakerStateName(next);
    const onStateChange = options.onStateChange;

    if (from === to || onStateChange === undefined) {
      return Effect.void;
    }

    return Effect.suspend(() => onStateChange({ from, to })).pipe(Effect.ignoreCause);
  };

  const failFast = (
    operation: CacheStoreOperation,
    key: Option.Option<string>,
    currentState: CacheCircuitBreakerState,
  ): Effect.Effect<never, CacheStoreError> => {
    const onFastFail = options.onFastFail;

    const notify =
      onFastFail !== undefined
        ? Effect.suspend(() => onFastFail({ operation, key, state: currentState })).pipe(
            Effect.ignoreCause,
          )
        : Effect.void;

    return notify.pipe(
      Effect.andThen(
        Effect.fail(
          new CacheStoreError({
            operation,
            key,
            reason: "Cache circuit breaker is open",
          }),
        ),
      ),
    );
  };

  const commitUpdate = (update: (current: BreakerState) => BreakerState): Effect.Effect<void> =>
    Ref.modify(stateRef, (prev) => {
      const next = update(prev);

      return [notifyTransition(prev, next), next] as const;
    }).pipe(Effect.flatten);

  const guard = <A>(
    operation: CacheStoreOperation,
    key: Option.Option<string>,
    effect: Effect.Effect<A, CacheStoreError>,
  ): Effect.Effect<A, CacheStoreError> =>
    Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
      Ref.modify(stateRef, (prev) => {
        const [decision, next] = admitRequest(prev, config, nowMs);

        return [{ decision, prev, next }, next] as const;
      }).pipe(
        Effect.flatMap(({ decision, prev, next }) =>
          AdmitDecision.$match(decision, {
            Reject: ({ state }) => failFast(operation, key, state),
            AllowClosed: ({ epoch }) =>
              effect.pipe(
                Effect.onExit((exit) =>
                  Effect.flatMap(Clock.currentTimeMillis, (finishedAt) =>
                    commitUpdate((current) =>
                      settleClosed(current, epoch, classifyExit(exit), config, finishedAt),
                    ),
                  ),
                ),
              ),
            AllowProbe: ({ probeEpoch }) =>
              notifyTransition(prev, next).pipe(
                Effect.andThen(
                  effect.pipe(
                    Effect.onExit((exit) =>
                      Effect.flatMap(Clock.currentTimeMillis, (finishedAt) =>
                        commitUpdate((current) =>
                          settleProbe(current, probeEpoch, classifyExit(exit), finishedAt),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
          }),
        ),
      ),
    );

  const isCircuitOpen: Effect.Effect<boolean> = Effect.zipWith(
    Clock.currentTimeMillis,
    Ref.get(stateRef),
    (nowMs, state) => isOpenAt(state, config, nowMs),
  );

  return { guard, isCircuitOpen };
};

const applyCircuitBreaker = (
  inner: CacheStoreService,
  breaker: CircuitBreaker,
): CacheStoreService => {
  const innerCaptureFence = inner.captureFence;
  const innerSetIfNewer = inner.setIfNewer;

  const wrapped: MutableCacheStoreService = {
    get: (key) => breaker.guard("get", Option.some(key), inner.get(key)),
    set: (key, value, setOptions) =>
      breaker.guard("set", Option.some(key), inner.set(key, value, setOptions)),
    delete: (key) => breaker.guard("delete", Option.some(key), inner.delete(key)),
    invalidateTag: (tag) =>
      breaker.guard("invalidateTag", Option.some(tag), inner.invalidateTag(tag)),
    isCircuitOpen: breaker.isCircuitOpen,
  };

  if (innerCaptureFence !== undefined) {
    wrapped.captureFence = (tags) =>
      breaker.guard("captureFence", Option.none(), innerCaptureFence(tags));
  }

  if (innerSetIfNewer !== undefined) {
    wrapped.setIfNewer = (key, value, version, setOptions) =>
      breaker.guard(
        "setIfNewer",
        Option.some(key),
        innerSetIfNewer(key, value, version, setOptions),
      );
  }

  return wrapped;
};

export const withCircuitBreaker = <E, R>(
  layer: Layer.Layer<CacheStore, E, R>,
  options: CacheCircuitBreakerOptions,
): Layer.Layer<CacheStore, E, R> =>
  Layer.effect(
    CacheStore,
    Effect.map(CacheStore, (inner) => applyCircuitBreaker(inner, makeCircuitBreaker(options))),
  ).pipe(Layer.provide(layer));
