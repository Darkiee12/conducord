import { Clock, Data, Duration, Effect, Exit, Layer, Option, Ref } from "effect";
import {
  CacheCircuitState,
  CacheStore,
  type CacheCircuitOpenState,
  type CacheStoreService,
} from "#cache/store";
import { CacheStoreError, type CacheStoreOperation } from "#cache/errors";

export interface CacheCircuitBreakerStateChangeEvent {
  readonly from: CacheCircuitState;
  readonly to: CacheCircuitState;
}

export interface CacheCircuitBreakerFastFailEvent {
  readonly operation: CacheStoreOperation;
  readonly key: Option.Option<string>;
  readonly state: CacheCircuitOpenState;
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
    readonly state: CacheCircuitOpenState;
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
  readonly circuitState: Effect.Effect<CacheCircuitState>;
}

type MutableCacheStoreService = {
  -readonly [K in keyof CacheStoreService]: CacheStoreService[K];
};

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

const projectCircuitState = (
  state: BreakerState,
  config: BreakerConfig,
  nowMs: number,
): CacheCircuitState =>
  BreakerState.$match(state, {
    Closed: (): CacheCircuitState => CacheCircuitState.Closed(),
    Open: (openState): CacheCircuitState => {
      const remainingMs = config.cooldownMs - (nowMs - openState.openedAtMs);

      return remainingMs > 0
        ? CacheCircuitState.Open({ retryAfterMs: remainingMs })
        : CacheCircuitState.HalfOpen({ inFlightProbes: 0 });
    },
    HalfOpen: (halfOpenState): CacheCircuitState =>
      CacheCircuitState.HalfOpen({ inFlightProbes: halfOpenState.inFlightProbes }),
  });

const snapshotTransitionState = (
  state: BreakerState,
  config: BreakerConfig,
  nowMs: number,
): CacheCircuitState =>
  BreakerState.$match(state, {
    Closed: (): CacheCircuitState => CacheCircuitState.Closed(),
    Open: (openState): CacheCircuitState =>
      CacheCircuitState.Open({
        retryAfterMs: Math.max(0, config.cooldownMs - (nowMs - openState.openedAtMs)),
      }),
    HalfOpen: (halfOpenState): CacheCircuitState =>
      CacheCircuitState.HalfOpen({ inFlightProbes: halfOpenState.inFlightProbes }),
  });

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
      const remainingMs = config.cooldownMs - (nowMs - openState.openedAtMs);

      if (remainingMs > 0) {
        return [
          AdmitDecision.Reject({
            state: CacheCircuitState.Open({ retryAfterMs: remainingMs }),
          }),
          state,
        ];
      }

      const probeEpoch = openState.epoch + 1;

      return [
        AdmitDecision.AllowProbe({ probeEpoch }),
        BreakerState.HalfOpen({ inFlightProbes: 1, epoch: probeEpoch }),
      ];
    },
    HalfOpen: (halfOpenState): readonly [AdmitDecision, BreakerState] => {
      if (halfOpenState.inFlightProbes >= config.halfOpenMaxProbes) {
        return [
          AdmitDecision.Reject({
            state: CacheCircuitState.HalfOpen({ inFlightProbes: halfOpenState.inFlightProbes }),
          }),
          state,
        ];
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

  const isSameBreakerPhase = (prev: BreakerState, next: BreakerState): boolean =>
    BreakerState.$match(prev, {
      Closed: () => BreakerState.$is("Closed")(next),
      Open: () => BreakerState.$is("Open")(next),
      HalfOpen: () => BreakerState.$is("HalfOpen")(next),
    });

  const notifyTransition = (
    prev: BreakerState,
    next: BreakerState,
    nowMs: number,
  ): Effect.Effect<void> => {
    const onStateChange = options.onStateChange;

    if (isSameBreakerPhase(prev, next) || onStateChange === undefined) {
      return Effect.void;
    }

    const from = snapshotTransitionState(prev, config, nowMs);
    const to = snapshotTransitionState(next, config, nowMs);

    return Effect.suspend(() => onStateChange({ from, to })).pipe(Effect.ignoreCause);
  };

  const failFast = (
    operation: CacheStoreOperation,
    key: Option.Option<string>,
    currentState: CacheCircuitOpenState,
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

  const commitUpdate = (
    nowMs: number,
    update: (current: BreakerState) => BreakerState,
  ): Effect.Effect<void> =>
    Ref.modify(stateRef, (prev) => {
      const next = update(prev);

      return [notifyTransition(prev, next, nowMs), next] as const;
    }).pipe(Effect.flatten);

  const guard = <A>(
    operation: CacheStoreOperation,
    key: Option.Option<string>,
    effect: Effect.Effect<A, CacheStoreError>,
  ): Effect.Effect<A, CacheStoreError> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
        Ref.modify(stateRef, (prev) => {
          const [decision, next] = admitRequest(prev, config, nowMs);

          return [{ decision, prev, next }, next] as const;
        }).pipe(
          Effect.flatMap(({ decision, prev, next }) =>
            AdmitDecision.$match(decision, {
              Reject: ({ state }) => restore(failFast(operation, key, state)),
              AllowClosed: ({ epoch }) =>
                restore(effect).pipe(
                  Effect.onExit((exit) =>
                    Effect.flatMap(Clock.currentTimeMillis, (finishedAt) =>
                      commitUpdate(finishedAt, (current) =>
                        settleClosed(current, epoch, classifyExit(exit), config, finishedAt),
                      ),
                    ),
                  ),
                ),
              AllowProbe: ({ probeEpoch }) =>
                restore(notifyTransition(prev, next, nowMs).pipe(Effect.andThen(effect))).pipe(
                  Effect.onExit((exit) =>
                    Effect.flatMap(Clock.currentTimeMillis, (finishedAt) =>
                      commitUpdate(finishedAt, (current) =>
                        settleProbe(current, probeEpoch, classifyExit(exit), finishedAt),
                      ),
                    ),
                  ),
                ),
            }),
          ),
        ),
      ),
    );

  const circuitState: Effect.Effect<CacheCircuitState> = Effect.zipWith(
    Clock.currentTimeMillis,
    Ref.get(stateRef),
    (nowMs, state) => projectCircuitState(state, config, nowMs),
  );

  return { guard, circuitState };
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
    circuitState: breaker.circuitState,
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
