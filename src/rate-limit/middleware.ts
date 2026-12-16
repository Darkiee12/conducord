import {
  DateTime,
  Effect,
  Match,
  Option,
  Predicate,
  Record as EffectRecord,
  type Struct,
} from "effect";
import { interactionGuildId, interactionUser } from "effecord/model/interaction";
import { Observability, type RateLimitTelemetryOutcome, TelemetryEvent } from "#observability";
import { Guards } from "#bot/guards";
import type { Invocation } from "#bot/invocation";
import type { MiddlewareDefinition } from "#bot/middleware";
import type { GuardError } from "#errors";
import { checkRateLimit, createHttpRateLimitMiddleware, formatRateLimitHeaders } from "./http.ts";
import { RateLimitKey } from "./key.ts";
import { RateLimitPolicyEvaluator } from "./policy.ts";
import { RateLimitStore } from "./store.ts";
import {
  RateLimitDecision,
  RateLimitResult,
  type RateLimitBypassConfig,
  type RateLimitDeniedContext,
  type RateLimitPolicy,
  type RateLimitRouteRule,
  type RateLimitTarget,
  type StoreFailureMode,
} from "./types.ts";

const DEFAULT_DENIED_MESSAGE = "You are being rate limited.";

const emitDiscordRateLimitTelemetry = (
  invocation: Invocation,
  bucket: string,
  outcome: RateLimitTelemetryOutcome,
  retryAfterMs: Option.Option<number>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const timestamp = yield* DateTime.now;

    yield* Observability.emitTelemetry(
      TelemetryEvent.RateLimitChecked({
        surface: "discord",
        bucket,
        outcome,
        retryAfterMs,
        guildId: interactionGuildId(invocation.interaction),
        userId: Option.map(interactionUser(invocation.interaction), (user) => user.id),
        timestamp,
      }),
    );
  });

const STORE_UNAVAILABLE_MESSAGE = "Rate limit service is temporarily unavailable.";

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
}

export interface RateLimitGuardOptions<BypassE = never, BypassR = never> extends RateLimitPolicy {
  readonly name?: string;
  readonly bypass?: RateLimitBypassConfig<BypassE, BypassR>;
  readonly targets?: RateLimitTarget;
  readonly onStoreError?: StoreFailureMode;
  readonly keyPrefix?: string;
  readonly keyResolver?: (invocation: Invocation) => Option.Option<string>;
}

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

const buildRateLimitMiddleware = <
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
>(
  options: RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR>,
  defaultTargets: RateLimitTarget,
  defaultKeyPrefix: string,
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

        const consumeOutcome = yield* store.consume(key, budget.limit, budget.windowMs).pipe(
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
                    emitDiscordRateLimitTelemetry(invocation, bucket, "fail-closed", Option.none()),
                  ),
                  Effect.andThen(Guards.deny("RATE_LIMIT_UNAVAILABLE", STORE_UNAVAILABLE_MESSAGE)),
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
          Allowed: () =>
            emitDiscordRateLimitTelemetry(invocation, bucket, "allowed", Option.none()).pipe(
              Effect.andThen(next),
            ),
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

const createRouteGuard = <BypassE = never, BypassR = never>(
  options: RateLimitGuardOptions<BypassE, BypassR>,
): MiddlewareDefinition<
  Invocation,
  never,
  GuardError | BypassE,
  RateLimitStore | BypassR,
  "execute",
  "pre-ack"
> => {
  const middlewareOptions: Struct.Mutable<
    RateLimitMiddlewareOptions<never, never, BypassE, BypassR>
  > = {
    name: options.name ?? "rate-limit:guard",
    defaultPolicy: options,
    targets: options.targets ?? "all",
    onStoreError: options.onStoreError ?? "fail-open",
    keyPrefix: options.keyPrefix ?? RateLimitKey.ROUTE_PREFIX,
  };

  if (options.bypass !== undefined) {
    middlewareOptions.bypass = options.bypass;
  }

  if (options.keyResolver !== undefined) {
    middlewareOptions.keyResolver = options.keyResolver;
  }

  return buildRateLimitMiddleware(middlewareOptions, "all", RateLimitKey.ROUTE_PREFIX);
};

export const RateLimit = {
  guard: createRouteGuard,
  middleware: <PolicyE = never, PolicyR = never, BypassE = never, BypassR = never>(
    options: RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR>,
  ): MiddlewareDefinition<
    Invocation,
    never,
    GuardError | PolicyE | BypassE,
    RateLimitStore | PolicyR | BypassR,
    "execute",
    "pre-ack"
  > => buildRateLimitMiddleware(options, "commands", RateLimitKey.DEFAULT_PREFIX),
  check: checkRateLimit,
  headers: formatRateLimitHeaders,
  httpMiddleware: createHttpRateLimitMiddleware,
} as const;
