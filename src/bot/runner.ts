import {
  Array as Arr,
  Cause,
  Clock,
  Context,
  Deferred,
  type Duration,
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Predicate,
  type Scope,
  Stream,
  type Struct,
} from "effect";
import { DiscordGateway } from "effecord/gateway";
import {
  InteractionResponse,
  sendInteractionResponse,
  type InteractionDispatcher as EffecordInteractionDispatcher,
} from "effecord/interactions";
import type { GatewayEvent, GatewayEventBitSet, GatewayEventTag } from "effecord/model/gateway";
import type { DiscordRest } from "effecord/rest";
import type { ConducordApp } from "#app";
import type { EventRouteDefinition } from "#bot/event";
import {
  IngressDecision,
  InteractionDispatcher,
  runGatewayEventIngress,
  type DispatcherOptions,
  type IngressInterceptor,
} from "#bot/lifecycle";
import type { PluginDaemon } from "#bot/plugin";
import { GatewayCapability } from "#runtime/context";

export type ReadyGatewayEvent = Extract<GatewayEvent, { readonly _tag: "Ready" }>;

export interface ReadyInfo {
  readonly event: ReadyGatewayEvent;
  readonly shardCount: number;
  readonly readyAt: number;
}

export interface ReadinessGateService {
  readonly await: Effect.Effect<ReadyInfo>;
  readonly complete: (info: ReadyInfo) => Effect.Effect<boolean>;
}

export class ReadinessGate extends Context.Service<ReadinessGate, ReadinessGateService>()(
  "conducord/ReadinessGate",
) {
  static readonly live: Layer.Layer<ReadinessGate> = Layer.effect(
    ReadinessGate,
    Effect.gen(function* () {
      const deferred = yield* Deferred.make<ReadyInfo>();

      return {
        await: Deferred.await(deferred),
        complete: (info) => Deferred.succeed(deferred, info),
      };
    }),
  );
}

const DEFAULT_SHUTDOWN_DRAIN_TIMEOUT: Duration.Input = "5 seconds";

export interface BotRunnerOptions<E = never, R = never, IngressR = never> extends DispatcherOptions<
  E,
  R,
  IngressR
> {
  readonly shutdownDrainTimeout?: Duration.Input;
}

export interface BotRunner<R = never, E = never> {
  readonly requiredGatewayEvents: GatewayEventBitSet;
  readonly start: Effect.Effect<void, E, DiscordGateway | DiscordRest | R>;
}

export const dispatchGatewayInteraction = <E, R>(
  dispatcher: EffecordInteractionDispatcher<E, R>,
  fiberSet: FiberSet.FiberSet<void, never>,
  event: Extract<GatewayEvent, { readonly _tag: "InteractionCreate" }>,
): Effect.Effect<void, never, DiscordRest | R> => {
  const dispatchWithFollowup = dispatcher.dispatchWithFollowup;

  if (Predicate.isUndefined(dispatchWithFollowup)) {
    return Effect.void;
  }

  return dispatchWithFollowup(event.data).pipe(
    Effect.flatMap(({ body, files, followup }) => {
      const responsePayload =
        Predicate.isNotUndefined(files) && Arr.isReadonlyArrayNonEmpty(files)
          ? InteractionResponse.withFiles(body, files)
          : body;

      return sendInteractionResponse(event.data, responsePayload).pipe(
        Effect.andThen(
          Option.match(followup, {
            onNone: () => Effect.void,
            onSome: (phase2) =>
              FiberSet.run(fiberSet)(
                phase2.pipe(
                  Effect.catchCause((cause) =>
                    Effect.logError("Gateway deferred followup failed", cause),
                  ),
                ),
              ).pipe(Effect.asVoid),
          }),
        ),
      );
    }),
    Effect.catchCause((cause) => Effect.logError("Gateway interaction dispatch failed", cause)),
  );
};

export const dispatchGatewayEvent = <E, R, IngressR = never>(
  eventsByTag: ReadonlyMap<
    GatewayEventTag,
    ReadonlyArray<EventRouteDefinition<GatewayEventTag, E, R>>
  >,
  event: GatewayEvent,
  ingressInterceptors: ReadonlyArray<IngressInterceptor<IngressR>> = [],
): Effect.Effect<void, never, GatewayCapability | R | IngressR> => {
  const runRoutes = (): Effect.Effect<void, never, GatewayCapability | R> => {
    const routes = eventsByTag.get(event._tag);

    if (Predicate.isUndefined(routes)) {
      return Effect.void;
    }

    return Effect.forEach(
      routes,
      (route) =>
        route.execute(event).pipe(
          Effect.withSpan("conducord.event", { attributes: { event: route.event } }),
          Effect.catchCause((cause) =>
            Effect.logError(`Gateway event handler failed (${route.event})`, cause),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );
  };

  if (ingressInterceptors.length === 0) {
    return runRoutes();
  }

  return runGatewayEventIngress(ingressInterceptors, event).pipe(
    Effect.flatMap((decision) =>
      IngressDecision.$match(decision, {
        Deny: () => Effect.void,
        Allow: ({ annotations }) =>
          Predicate.isNotUndefined(annotations)
            ? runRoutes().pipe(Effect.annotateLogs(annotations))
            : runRoutes(),
      }),
    ),
    Effect.catchCause((cause) => Effect.logError("Gateway event ingress failed", cause)),
  );
};

const forkPluginDaemon = <DaemonE, R>(
  daemon: PluginDaemon<DaemonE, R>,
  readinessGate: ReadinessGateService,
): Effect.Effect<Fiber.Fiber<void, never>, never, Scope.Scope | R> => {
  const execution =
    daemon.startAfter === "ready"
      ? readinessGate.await.pipe(Effect.andThen(daemon.run))
      : daemon.run;

  return Effect.forkScoped(
    execution.pipe(
      Effect.withSpan("conducord.daemon", {
        attributes: {
          daemon: daemon.name,
          start_after: daemon.startAfter,
        },
      }),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logError(`Plugin daemon failed (${daemon.name})`, cause),
      ),
    ),
  );
};

const drainInFlightFollowups = (
  fiberSet: FiberSet.FiberSet<void, never>,
  timeout: Duration.Input,
): Effect.Effect<void> =>
  FiberSet.size(fiberSet).pipe(
    Effect.flatMap((inFlight) =>
      inFlight === 0
        ? Effect.void
        : Effect.logInfo("Draining in-flight interaction followups").pipe(
            Effect.annotateLogs({ in_flight: inFlight }),
            Effect.andThen(
              FiberSet.awaitEmpty(fiberSet).pipe(
                Effect.timeoutOption(timeout),
                Effect.flatMap((drained) =>
                  Option.isNone(drained)
                    ? Effect.logWarning(
                        "Timed out draining in-flight interaction followups; interrupting remaining fibers",
                      )
                    : Effect.void,
                ),
              ),
            ),
          ),
    ),
  );

export const BotRunner = {
  make: <
    E = never,
    RouteR = never,
    AppR = never,
    AppE = never,
    HttpR = never,
    HttpE = never,
    ErrR = never,
    IngressR = never,
  >(
    app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE>,
    options: BotRunnerOptions<E, ErrR, IngressR> = {},
  ): BotRunner<
    Exclude<RouteR | ErrR | IngressR, AppR | GatewayCapability | ReadinessGate>,
    AppE
  > => {
    const requiredGatewayEvents = app.registry.requiredGatewayEvents();
    const shutdownDrainTimeout = options.shutdownDrainTimeout ?? DEFAULT_SHUTDOWN_DRAIN_TIMEOUT;

    const effectiveOnError = options.onError ?? Option.getOrUndefined(app.onError);

    const mergedIngressInterceptors: ReadonlyArray<IngressInterceptor<RouteR | IngressR>> =
      Predicate.isNotUndefined(options.ingressInterceptors) &&
      options.ingressInterceptors.length > 0
        ? [...app.ingressInterceptors, ...options.ingressInterceptors]
        : app.ingressInterceptors;

    const dispatcherOptions: Struct.Mutable<
      DispatcherOptions<E, RouteR | ErrR, RouteR | IngressR>
    > = {
      defaultAllowedMentions: options.defaultAllowedMentions ?? app.defaultAllowedMentions,
      validateUi: options.validateUi ?? app.validateUi,
      ingressInterceptors: mergedIngressInterceptors,
    };

    if (Predicate.isNotUndefined(effectiveOnError)) {
      dispatcherOptions.onError = effectiveOnError;
    }

    if (Predicate.isNotUndefined(options.followupAdapter)) {
      dispatcherOptions.followupAdapter = options.followupAdapter;
    }

    if (Predicate.isNotUndefined(options.autocompleteTimeoutMs)) {
      dispatcherOptions.autocompleteTimeoutMs = options.autocompleteTimeoutMs;
    }

    const dispatcher = InteractionDispatcher.make(app.registry, dispatcherOptions);

    const scopedStart: Effect.Effect<
      void,
      never,
      DiscordGateway | DiscordRest | GatewayCapability | ReadinessGate | RouteR | ErrR | IngressR
    > = Effect.gen(function* () {
      const gateway = yield* DiscordGateway;
      const readinessGate = yield* ReadinessGate;
      const fiberSet = yield* FiberSet.make<void, never>();

      yield* Effect.addFinalizer(() => drainInFlightFollowups(fiberSet, shutdownDrainTimeout));

      for (const daemon of app.daemons) {
        yield* forkPluginDaemon(daemon, readinessGate);
      }

      const interactionsStream = gateway.fromEvent("InteractionCreate").pipe(
        Stream.mapEffect((event) => dispatchGatewayInteraction(dispatcher, fiberSet, event), {
          concurrency: "unbounded",
        }),
        Stream.runDrain,
      );

      const eventsStream = gateway.events.pipe(
        Stream.mapEffect(
          (event) =>
            Effect.gen(function* () {
              if (Predicate.isTagged(event, "Ready")) {
                const readyAt = yield* Clock.currentTimeMillis;

                yield* readinessGate.complete({
                  event,
                  shardCount: gateway.shardCount,
                  readyAt,
                });
              }

              yield* dispatchGatewayEvent(
                app.registry.eventsByTag,
                event,
                mergedIngressInterceptors,
              );
            }),
          { concurrency: "unbounded" },
        ),
        Stream.runDrain,
      );

      const interactionFiber = yield* Effect.forkScoped(interactionsStream);
      const eventFiber = yield* Effect.forkScoped(eventsStream);

      yield* Effect.logInfo("Conducord bot started").pipe(
        Effect.annotateLogs({
          commands: app.registry.toApplicationCommands().length,
          actions: app.registry.actions.size,
          events: app.registry.events.length,
          daemons: app.daemons.length,
          shards: gateway.shardCount,
        }),
      );

      yield* Fiber.joinAll([interactionFiber, eventFiber]);
    }).pipe(Effect.scoped);

    const runnerLayer = Layer.mergeAll(app.appLayer, GatewayCapability.live, ReadinessGate.live);

    const start: Effect.Effect<
      void,
      AppE,
      | DiscordGateway
      | DiscordRest
      | Exclude<RouteR | ErrR | IngressR, AppR | GatewayCapability | ReadinessGate>
    > = scopedStart.pipe(Effect.provide(runnerLayer));

    return {
      requiredGatewayEvents,
      start,
    };
  },
} as const;
