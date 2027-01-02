import {
  Context,
  DateTime,
  Effect,
  Exit,
  HashMap,
  Match,
  Option,
  Predicate,
  Record as EffectRecord,
  type Struct,
} from "effect";
import { interactionGuildId, interactionUser } from "effecord/model/interaction";
import { type RateLimitTelemetryOutcome, TelemetryEvent, TelemetrySink } from "#observability";
import { Guards } from "#bot/guards";
import type { Invocation } from "#bot/invocation";
import {
  Middleware,
  type MiddlewareDefinition,
  type MiddlewareStack,
  type PreAckRollbackHook,
  PreAckRollbackHooks,
} from "#bot/middleware";
import type { GuardError } from "#errors";
import { checkRateLimit, createHttpRateLimitMiddleware, formatRateLimitHeaders } from "./http.ts";
import { RateLimitKey } from "./key.ts";
import { RateLimitPolicyEvaluator } from "./policy.ts";
import {
  RateLimitStore,
  peekRateLimit,
  purgeRateLimitPrefix,
  refundRateLimit,
  resetRateLimit,
  type RateLimitStoreService,
} from "./store.ts";
import {
  RateLimitDecision,
  RateLimitResult,
  type RateLimitBypassConfig,
  type RateLimitConsumeOptions,
  type RateLimitDeniedContext,
  type RateLimitPolicy,
  type RateLimitRouteRule,
  type RateLimitTarget,
  type StoreFailureMode,
} from "./types.ts";

const DEFAULT_DENIED_MESSAGE = "You are being rate limited.";

interface ActiveRateLimitLease {
  readonly key: string;
  readonly leaseToken: string;
  refunded: boolean;
  reachedPostAck: boolean;
}

const ActiveRateLimitLeases = Context.Reference<HashMap.HashMap<symbol, ActiveRateLimitLease>>(
  "conducord/rate-limit/ActiveLeases",
  {
    defaultValue: () => HashMap.empty(),
  },
);

const emitDiscordRateLimitTelemetry = (
  invocation: Invocation,
  bucket: string,
  outcome: RateLimitTelemetryOutcome,
  retryAfterMs: Option.Option<number>,
): Effect.Effect<void> =>
  Effect.flatMap(Effect.serviceOption(TelemetrySink), (maybeSink) =>
    Option.isNone(maybeSink)
      ? Effect.void
      : Effect.flatMap(DateTime.now, (timestamp) =>
          maybeSink.value.emit(
            TelemetryEvent.RateLimitChecked({
              surface: "discord",
              bucket,
              outcome,
              retryAfterMs,
              guildId: interactionGuildId(invocation.interaction),
              userId: Option.map(interactionUser(invocation.interaction), (user) => user.id),
              timestamp,
            }),
          ),
        ),
  );

const STORE_UNAVAILABLE_MESSAGE = "Rate limit service is temporarily unavailable.";

export type RateLimitRefundPredicate = (exit: Exit.Exit<void, unknown>) => boolean;

export interface RateLimitMiddlewareOptions<
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
> {
  readonly name?: string;
  readonly defaultPolicy?: RateLimitPolicy;
  readonly routes?: Readonly<Record<string, RateLimitRouteRule>>;
  readonly resolvePolicy?: (
    invocation: Invocation,
  ) => Effect.Effect<RateLimitDecision, PolicyE, PolicyR>;
  readonly bypass?: RateLimitBypassConfig<BypassE, BypassR>;
  readonly targets?: RateLimitTarget;
  readonly onStoreError?: StoreFailureMode;
  readonly keyPrefix?: string;
  readonly keyResolver?: (invocation: Invocation) => Option.Option<string>;
  readonly refundOn?: RateLimitRefundPredicate;
}

type DisallowPolicyFields = {
  readonly [K in keyof RateLimitPolicy]?: undefined;
};

export type RateLimitGuardPolicyConfig<PolicyE = never, PolicyR = never> =
  | (RateLimitPolicy & { readonly resolvePolicy?: undefined })
  | (DisallowPolicyFields & {
      readonly resolvePolicy: (
        invocation: Invocation,
      ) => Effect.Effect<RateLimitDecision, PolicyE, PolicyR>;
    });

export type RateLimitGuardOptions<
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
> = RateLimitGuardPolicyConfig<PolicyE, PolicyR> & {
  readonly name?: string;
  readonly bypass?: RateLimitBypassConfig<BypassE, BypassR>;
  readonly targets?: RateLimitTarget;
  readonly onStoreError?: StoreFailureMode;
  readonly keyPrefix?: string;
  readonly keyResolver?: (invocation: Invocation) => Option.Option<string>;
  readonly refundOn?: RateLimitRefundPredicate;
};

const normalizeRouteRule = (rule: RateLimitRouteRule): RateLimitDecision => {
  if (RateLimitDecision.$is("Bypass")(rule)) {
    return rule;
  }

  if (RateLimitDecision.$is("Enforce")(rule)) {
    return rule;
  }

  return RateLimitDecision.Enforce({ policy: rule });
};

const resolveStaticDecision = (
  invocation: Invocation,
  routes: Readonly<Record<string, RateLimitRouteRule>> | undefined,
  defaultPolicy: RateLimitPolicy | undefined,
): RateLimitDecision => {
  if (routes !== undefined) {
    const matched = EffectRecord.get(routes, invocation.routeKey);

    if (Option.isSome(matched)) {
      return normalizeRouteRule(matched.value);
    }
  }

  if (defaultPolicy !== undefined) {
    return RateLimitDecision.Enforce({ policy: defaultPolicy });
  }

  return RateLimitDecision.Bypass();
};

const formatDeniedMessage = (policy: RateLimitPolicy, context: RateLimitDeniedContext): string => {
  if (policy.message === undefined) {
    return DEFAULT_DENIED_MESSAGE;
  }

  return Predicate.isString(policy.message) ? policy.message : policy.message(context);
};

const evaluateRefundPredicate = (
  refundOn: RateLimitRefundPredicate,
  exit: Exit.Exit<void, unknown>,
  key: string,
): Effect.Effect<boolean> =>
  Effect.try({
    try: () => refundOn(exit),
    catch: (cause) => (Predicate.isError(cause) ? cause.message : String(cause)),
  }).pipe(
    Effect.catch((reason) =>
      Effect.logWarning("Rate limit refundOn predicate threw; skipping refund").pipe(
        Effect.annotateLogs({
          rate_limit_key: key,
          reason,
        }),
        Effect.as(false),
      ),
    ),
  );

const performRefund = (
  store: RateLimitStoreService,
  lease: ActiveRateLimitLease,
): Effect.Effect<void> => {
  lease.refunded = true;
  const refundFn = Option.fromUndefinedOr(store.refund);

  if (Option.isNone(refundFn)) {
    return Effect.logWarning(
      "Rate limit refundOn configured, but RateLimitStore does not implement refund",
    ).pipe(Effect.annotateLogs({ rate_limit_key: lease.key }));
  }

  return Effect.suspend(() => refundFn.value(lease.key, lease.leaseToken)).pipe(
    Effect.asVoid,
    Effect.catchTag("RateLimitStoreError", (storeError) =>
      Effect.logWarning("Rate limit refund failed", storeError.reason).pipe(
        Effect.annotateLogs({
          operation: storeError.operation,
          rate_limit_key: storeError.key,
        }),
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Rate limit refund failed unexpectedly").pipe(
        Effect.annotateLogs({
          rate_limit_key: lease.key,
          reason: String(cause),
        }),
      ),
    ),
  );
};

const buildPreAckMiddleware = <PolicyE = never, PolicyR = never, BypassE = never, BypassR = never>(
  options: RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR>,
  defaultTargets: RateLimitTarget,
  defaultKeyPrefix: string,
  leaseId: symbol | undefined,
): MiddlewareDefinition<
  Invocation,
  never,
  GuardError | PolicyE | BypassE,
  RateLimitStore | PolicyR | BypassR,
  "execute",
  "pre-ack"
> => {
  const middlewareName = options.name ?? "rate-limit";
  const targets = options.targets ?? defaultTargets;
  const onStoreError = options.onStoreError ?? "fail-open";
  const keyPrefix = options.keyPrefix ?? defaultKeyPrefix;

  const consumeOptions: RateLimitConsumeOptions =
    leaseId !== undefined ? { mode: "refundable" } : { mode: "counter" };

  let warnedMissingLeaseToken = false;

  return {
    kind: "Middleware",
    name: middlewareName,
    phase: "pre-ack",
    scope: "execute",
    run: (invocation, next) =>
      Effect.gen(function* () {
        if (!RateLimitPolicyEvaluator.matchesTarget(invocation, targets)) {
          return yield* next;
        }

        const bypassed = yield* RateLimitPolicyEvaluator.shouldBypass(options.bypass, invocation);

        if (bypassed) {
          return yield* next;
        }

        const decision =
          options.resolvePolicy !== undefined
            ? yield* options.resolvePolicy(invocation)
            : resolveStaticDecision(invocation, options.routes, options.defaultPolicy);

        const policyOption: Option.Option<RateLimitPolicy> = Match.valueTags(decision, {
          Bypass: () => Option.none(),
          Enforce: (enforce) => Option.some(enforce.policy),
        });

        if (Option.isNone(policyOption)) {
          return yield* next;
        }

        const policy = policyOption.value;
        const budgetOption = RateLimitPolicyEvaluator.resolveBudget(policy, invocation);

        if (Option.isNone(budgetOption)) {
          return yield* next;
        }

        const budget = budgetOption.value;

        const keyOption =
          options.keyResolver !== undefined
            ? options.keyResolver(invocation)
            : RateLimitKey.resolve(invocation, {
                scope: policy.scope ?? "guild-user",
                bucket: policy.bucket ?? invocation.routeKey,
                dmFallback: policy.dmFallback ?? "user",
                keyPrefix,
              });

        if (Option.isNone(keyOption)) {
          return yield* next;
        }

        const key = keyOption.value;
        const bucket = policy.bucket ?? invocation.routeKey;
        const store = yield* RateLimitStore;

        const consumeOutcome = yield* store
          .consume(key, budget.limit, budget.windowMs, consumeOptions)
          .pipe(
            Effect.asSome,
            Effect.catchTag("RateLimitStoreError", (storeError) =>
              Match.value(onStoreError).pipe(
                Match.when("fail-open", () =>
                  Effect.logWarning("Rate limit store error; failing open", storeError.reason).pipe(
                    Effect.annotateLogs({
                      operation: storeError.operation,
                      rate_limit_key: storeError.key,
                    }),
                    Effect.andThen(
                      emitDiscordRateLimitTelemetry(invocation, bucket, "fail-open", Option.none()),
                    ),
                    Effect.as(Option.none<RateLimitResult>()),
                  ),
                ),
                Match.when("fail-closed", () =>
                  Effect.logError("Rate limit store error; failing closed", storeError.reason).pipe(
                    Effect.annotateLogs({
                      operation: storeError.operation,
                      rate_limit_key: storeError.key,
                    }),
                    Effect.andThen(
                      emitDiscordRateLimitTelemetry(
                        invocation,
                        bucket,
                        "fail-closed",
                        Option.none(),
                      ),
                    ),
                    Effect.andThen(
                      Guards.deny("RATE_LIMIT_UNAVAILABLE", STORE_UNAVAILABLE_MESSAGE),
                    ),
                  ),
                ),
                Match.exhaustive,
              ),
            ),
          );

        if (Option.isNone(consumeOutcome)) {
          return yield* next;
        }

        const result = consumeOutcome.value;

        return yield* RateLimitResult.$match(result, {
          Allowed: (allowed) =>
            Effect.gen(function* () {
              yield* emitDiscordRateLimitTelemetry(invocation, bucket, "allowed", Option.none());

              if (leaseId === undefined) {
                return yield* next;
              }

              const leaseTokenOption = Option.fromUndefinedOr(allowed.leaseToken);

              if (Option.isNone(leaseTokenOption)) {
                if (!warnedMissingLeaseToken) {
                  warnedMissingLeaseToken = true;
                  yield* Effect.logWarning(
                    "Rate limit refundOn configured, but store did not return a leaseToken; ensure the RateLimitStore supports refundable mode",
                  ).pipe(Effect.annotateLogs({ rate_limit_key: key }));
                }

                return yield* next;
              }

              const lease: ActiveRateLimitLease = {
                key,
                leaseToken: leaseTokenOption.value,
                refunded: false,
                reachedPostAck: false,
              };

              const currentLeases = yield* Effect.service(ActiveRateLimitLeases);
              const nextLeases = HashMap.set(currentLeases, leaseId, lease);

              const currentHooks = yield* Effect.service(PreAckRollbackHooks);

              const rollbackHook: PreAckRollbackHook = (exit) =>
                !lease.refunded && !lease.reachedPostAck && Exit.isFailure(exit)
                  ? performRefund(store, lease)
                  : Effect.void;

              const nextHooks = [...currentHooks, rollbackHook];

              return yield* next.pipe(
                Effect.provideService(ActiveRateLimitLeases, nextLeases),
                Effect.provideService(PreAckRollbackHooks, nextHooks),
                Effect.onExit((exit) =>
                  !lease.refunded && !lease.reachedPostAck && Exit.isFailure(exit)
                    ? performRefund(store, lease)
                    : Effect.void,
                ),
              );
            }),
          Limited: (limited) => {
            const message = formatDeniedMessage(policy, {
              invocation,
              key,
              limit: limited.limit,
              retryAfterMs: limited.retryAfterMs,
              resetAtMs: limited.resetAtMs,
              policy,
            });

            return emitDiscordRateLimitTelemetry(
              invocation,
              bucket,
              "limited",
              Option.some(limited.retryAfterMs),
            ).pipe(
              Effect.andThen(
                Guards.deny("RATE_LIMITED", message, {
                  retryAfterMs: limited.retryAfterMs,
                }),
              ),
            );
          },
        });
      }),
  };
};

const buildPostAckRefundMiddleware = (
  middlewareName: string,
  leaseId: symbol,
  refundOn: RateLimitRefundPredicate,
): MiddlewareDefinition<Invocation, never, never, RateLimitStore, "execute", "post-ack"> => ({
  kind: "Middleware",
  name: `${middlewareName}:refund`,
  phase: "post-ack",
  scope: "execute",
  run: (_invocation, next) =>
    Effect.gen(function* () {
      const leases = yield* Effect.service(ActiveRateLimitLeases);
      const leaseOption = HashMap.get(leases, leaseId);

      if (Option.isNone(leaseOption)) {
        return yield* next;
      }

      const lease = leaseOption.value;
      lease.reachedPostAck = true;
      const store = yield* RateLimitStore;

      return yield* next.pipe(
        Effect.onExit((exit) => {
          if (lease.refunded) {
            return Effect.void;
          }

          return evaluateRefundPredicate(refundOn, exit, lease.key).pipe(
            Effect.flatMap((shouldRefund) =>
              shouldRefund && !lease.refunded ? performRefund(store, lease) : Effect.void,
            ),
          );
        }),
      );
    }),
});

const buildRefundingStack = <PolicyE = never, PolicyR = never, BypassE = never, BypassR = never>(
  options: RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR> & {
    readonly refundOn: RateLimitRefundPredicate;
  },
  defaultTargets: RateLimitTarget,
  defaultKeyPrefix: string,
): MiddlewareStack<
  Invocation,
  GuardError | PolicyE | BypassE,
  RateLimitStore | PolicyR | BypassR,
  never,
  never,
  never,
  RateLimitStore | PolicyR | BypassR,
  never
> => {
  const middlewareName = options.name ?? "rate-limit";
  const leaseId = Symbol("conducord/rate-limit/lease");
  const preAck = buildPreAckMiddleware(options, defaultTargets, defaultKeyPrefix, leaseId);
  const postAck = buildPostAckRefundMiddleware(middlewareName, leaseId, options.refundOn);

  return Middleware.chain(preAck, postAck);
};

const toGuardMiddlewareOptions = <
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
>(
  options: RateLimitGuardOptions<PolicyE, PolicyR, BypassE, BypassR>,
): RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR> => {
  const middlewareOptions: Struct.Mutable<
    RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR>
  > = {
    name: options.name ?? "rate-limit:guard",
    targets: options.targets ?? "all",
    onStoreError: options.onStoreError ?? "fail-open",
    keyPrefix: options.keyPrefix ?? RateLimitKey.ROUTE_PREFIX,
  };

  if (options.resolvePolicy !== undefined) {
    middlewareOptions.resolvePolicy = options.resolvePolicy;
  } else {
    middlewareOptions.defaultPolicy = options;
  }

  if (options.bypass !== undefined) {
    middlewareOptions.bypass = options.bypass;
  }

  if (options.keyResolver !== undefined) {
    middlewareOptions.keyResolver = options.keyResolver;
  }

  if (options.refundOn !== undefined) {
    middlewareOptions.refundOn = options.refundOn;
  }

  return middlewareOptions;
};

function createRouteGuard<PolicyE = never, PolicyR = never, BypassE = never, BypassR = never>(
  options: RateLimitGuardOptions<PolicyE, PolicyR, BypassE, BypassR> & {
    readonly refundOn: RateLimitRefundPredicate;
  },
): MiddlewareStack<
  Invocation,
  GuardError | PolicyE | BypassE,
  RateLimitStore | PolicyR | BypassR,
  never,
  never,
  never,
  RateLimitStore | PolicyR | BypassR,
  never
>;
function createRouteGuard<PolicyE = never, PolicyR = never, BypassE = never, BypassR = never>(
  options: RateLimitGuardOptions<PolicyE, PolicyR, BypassE, BypassR> & {
    readonly refundOn?: undefined;
  },
): MiddlewareDefinition<
  Invocation,
  never,
  GuardError | PolicyE | BypassE,
  RateLimitStore | PolicyR | BypassR,
  "execute",
  "pre-ack"
>;
function createRouteGuard<PolicyE = never, PolicyR = never, BypassE = never, BypassR = never>(
  options: RateLimitGuardOptions<PolicyE, PolicyR, BypassE, BypassR>,
):
  | MiddlewareDefinition<
      Invocation,
      never,
      GuardError | PolicyE | BypassE,
      RateLimitStore | PolicyR | BypassR,
      "execute",
      "pre-ack"
    >
  | MiddlewareStack<
      Invocation,
      GuardError | PolicyE | BypassE,
      RateLimitStore | PolicyR | BypassR,
      never,
      never,
      never,
      RateLimitStore | PolicyR | BypassR,
      never
    > {
  const mwOptions = toGuardMiddlewareOptions(options);

  if (options.refundOn !== undefined) {
    return buildRefundingStack(
      { ...mwOptions, refundOn: options.refundOn },
      "all",
      RateLimitKey.ROUTE_PREFIX,
    );
  }

  return buildPreAckMiddleware(mwOptions, "all", RateLimitKey.ROUTE_PREFIX, undefined);
}

function createRateLimitMiddleware<
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
>(
  options: RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR> & {
    readonly refundOn: RateLimitRefundPredicate;
  },
): MiddlewareStack<
  Invocation,
  GuardError | PolicyE | BypassE,
  RateLimitStore | PolicyR | BypassR,
  never,
  never,
  never,
  RateLimitStore | PolicyR | BypassR,
  never
>;
function createRateLimitMiddleware<
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
>(
  options: RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR> & {
    readonly refundOn?: undefined;
  },
): MiddlewareDefinition<
  Invocation,
  never,
  GuardError | PolicyE | BypassE,
  RateLimitStore | PolicyR | BypassR,
  "execute",
  "pre-ack"
>;
function createRateLimitMiddleware<
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
>(
  options: RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR>,
):
  | MiddlewareDefinition<
      Invocation,
      never,
      GuardError | PolicyE | BypassE,
      RateLimitStore | PolicyR | BypassR,
      "execute",
      "pre-ack"
    >
  | MiddlewareStack<
      Invocation,
      GuardError | PolicyE | BypassE,
      RateLimitStore | PolicyR | BypassR,
      never,
      never,
      never,
      RateLimitStore | PolicyR | BypassR,
      never
    > {
  if (options.refundOn !== undefined) {
    return buildRefundingStack(
      { ...options, refundOn: options.refundOn },
      "commands",
      RateLimitKey.DEFAULT_PREFIX,
    );
  }

  return buildPreAckMiddleware(options, "commands", RateLimitKey.DEFAULT_PREFIX, undefined);
}

export const buildRateLimitPluginMiddlewares = <
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
>(
  options: RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR>,
) => {
  if (options.refundOn !== undefined) {
    return buildRefundingStack(
      { ...options, refundOn: options.refundOn },
      "commands",
      RateLimitKey.DEFAULT_PREFIX,
    ).middlewares;
  }

  return [buildPreAckMiddleware(options, "commands", RateLimitKey.DEFAULT_PREFIX, undefined)];
};

export const RateLimit = {
  guard: createRouteGuard,
  middleware: createRateLimitMiddleware,
  check: checkRateLimit,
  peek: peekRateLimit,
  reset: resetRateLimit,
  refund: refundRateLimit,
  purgePrefix: purgeRateLimitPrefix,
  headers: formatRateLimitHeaders,
  httpMiddleware: createHttpRateLimitMiddleware,
} as const;
