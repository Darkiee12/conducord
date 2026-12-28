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
  Semaphore,
  Layer,
  Option,
  Predicate,
  Record as EffectRecord,
  type Scope,
  Stream,
  type Struct,
  type Types,
} from "effect";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import {
  InteractionResponse,
  sendInteractionResponse,
  type InteractionDispatcher as EffecordInteractionDispatcher,
} from "effecord/interactions";
import {
  GatewayEventBitSet,
  type GatewayEvent,
  type GatewayEventTag,
} from "effecord/model/gateway";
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

export interface BotRunner<R = never, E = never> {
  readonly requiredGatewayEvents: GatewayEventBitSet;
  readonly memoMap: Layer.MemoMap;
  readonly start: Effect.Effect<void, E, DiscordGateway | DiscordRest | R>;
}

export interface BotRunnerOptions<
  E = never,
  ErrR = never,
  IngressR = never,
> extends DispatcherOptions<E, ErrR, IngressR> {
  readonly eventsOnly?: boolean;
  readonly memoMap?: Layer.MemoMap;
  readonly interactionConcurrency?: Types.Concurrency;
  readonly eventConcurrency?: Types.Concurrency;
  readonly shutdownDrainTimeout?: Duration.Input;
}

export const dispatchGatewayInteraction = <E, R>(
  dispatcher: EffecordInteractionDispatcher<E, R>,
  fiberSet: FiberSet.FiberSet<void, never>,
  event: Extract<GatewayEvent, { readonly _tag: "InteractionCreate" }>,
  followupSemaphore: Option.Option<Semaphore.Semaphore> = Option.none(),
): Effect.Effect<void, never, DiscordRest | R> =>
  Effect.gen(function* () {
    const dispatchWithFollowup = dispatcher.dispatchWithFollowup;

    if (Predicate.isUndefined(dispatchWithFollowup)) {
      return;
    }

    const { body, files, followup } = yield* dispatchWithFollowup(event.data);

    const responsePayload =
      Predicate.isNotUndefined(files) && Arr.isReadonlyArrayNonEmpty(files)
        ? InteractionResponse.withFiles(body, files)
        : body;

    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* sendInteractionResponse(event.data, responsePayload);

        if (Option.isNone(followup)) {
          return;
        }

        const runFollowup = Option.isSome(followupSemaphore)
          ? followupSemaphore.value.withPermits(1)(followup.value)
          : followup.value;

        yield* FiberSet.run(fiberSet)(
          runFollowup.pipe(
            Effect.catchCause((cause) =>
              Effect.logError("Gateway deferred followup failed", cause),
            ),
          ),
        );
      }),
    );
  }).pipe(
    Effect.catchCause((cause) => Effect.logError("Gateway interaction dispatch failed", cause)),
  );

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

  return Effect.gen(function* () {
    const decision = yield* runGatewayEventIngress(ingressInterceptors, event);

    if (IngressDecision.$is("Deny")(decision)) {
      return;
    }

    if (EffectRecord.isEmptyRecord(decision.annotations)) {
      yield* runRoutes();

      return;
    }

    yield* runRoutes().pipe(Effect.annotateLogs(decision.annotations));
  }).pipe(Effect.catchCause((cause) => Effect.logError("Gateway event ingress failed", cause)));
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
  Effect.gen(function* () {
    const inFlight = yield* FiberSet.size(fiberSet);

    if (inFlight === 0) {
      return;
    }

    yield* Effect.logInfo("Draining in-flight interaction followups").pipe(
      Effect.annotateLogs({ in_flight: inFlight }),
    );

    const drained = yield* FiberSet.awaitEmpty(fiberSet).pipe(Effect.timeoutOption(timeout));

    if (Option.isNone(drained)) {
      yield* Effect.logWarning(
        "Timed out draining in-flight interaction followups; interrupting remaining fibers",
      );
    }
  });

export const BotRunner = {
  make: <
    E = never,
    RouteR = never,
    AppR = never,
    AppE = never,
    HttpR = never,
    HttpE = never,
    RuntimeOut = never,
    RuntimeE = never,
    ErrR = never,
    IngressR = never,
  >(
    app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE, RuntimeOut, RuntimeE>,
    options: BotRunnerOptions<E, ErrR, IngressR> = {},
  ): BotRunner<
    Exclude<RouteR | ErrR | IngressR, AppR | RuntimeOut | GatewayCapability | ReadinessGate>,
    AppE | RuntimeE
  > => {
    const eventsOnly = options.eventsOnly ?? false;
    const memoMap = options.memoMap ?? Layer.makeMemoMapUnsafe();
    const interactionConcurrency: Types.Concurrency = options.interactionConcurrency ?? "unbounded";
    const eventConcurrency: Types.Concurrency = options.eventConcurrency ?? "unbounded";
    const shutdownDrainTimeout = options.shutdownDrainTimeout ?? DEFAULT_SHUTDOWN_DRAIN_TIMEOUT;

    const routeGatewayEvents = eventsOnly
      ? GatewayEventBitSet.of(...new Set(app.registry.events.map((evt) => evt.event)))
      : app.registry.requiredGatewayEvents();

    const requiredGatewayEvents = routeGatewayEvents.add("Ready");

    const mergedIngressInterceptors: ReadonlyArray<IngressInterceptor<RouteR | IngressR>> =
      Predicate.isNotUndefined(options.ingressInterceptors) &&
      options.ingressInterceptors.length > 0
        ? [...app.ingressInterceptors, ...options.ingressInterceptors]
        : app.ingressInterceptors;

    const makeEventsStream = (
      gateway: DiscordGatewayService,
      readinessGate: ReadinessGateService,
    ): Effect.Effect<void, never, GatewayCapability | RouteR | IngressR> =>
      gateway.events.pipe(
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
          { concurrency: eventConcurrency },
        ),
        Stream.runDrain,
      );

    const makeScopedStart = (): Effect.Effect<
      void,
      never,
      DiscordGateway | DiscordRest | GatewayCapability | ReadinessGate | RouteR | ErrR | IngressR
    > => {
      if (eventsOnly) {
        return Effect.gen(function* () {
          const gateway = yield* DiscordGateway;
          const readinessGate = yield* ReadinessGate;

          for (const daemon of app.daemons) {
            yield* forkPluginDaemon(daemon, readinessGate);
          }

          const eventFiber = yield* Effect.forkScoped(makeEventsStream(gateway, readinessGate));

          yield* Effect.logInfo("Conducord bot started").pipe(
            Effect.annotateLogs({
              commands: 0,
              actions: 0,
              events: app.registry.events.length,
              daemons: app.daemons.length,
              shards: gateway.shardCount,
              eventsOnly: true,
            }),
          );

          yield* Fiber.join(eventFiber);
        }).pipe(Effect.scoped);
      }

      const effectiveOnError = options.onError ?? Option.getOrUndefined(app.onError);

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

      return Effect.gen(function* () {
        const gateway = yield* DiscordGateway;
        const readinessGate = yield* ReadinessGate;
        const fiberSet = yield* FiberSet.make<void, never>();

        yield* Effect.addFinalizer(() => drainInFlightFollowups(fiberSet, shutdownDrainTimeout));

        for (const daemon of app.daemons) {
          yield* forkPluginDaemon(daemon, readinessGate);
        }

        const permits =
          Predicate.isNumber(interactionConcurrency) && Number.isFinite(interactionConcurrency)
            ? Math.floor(interactionConcurrency)
            : 0;

        const followupSemaphore =
          permits > 0
            ? Option.some(yield* Semaphore.make(permits))
            : Option.none<Semaphore.Semaphore>();

        const interactionsStream = gateway.fromEvent("InteractionCreate").pipe(
          Stream.mapEffect(
            (event) => dispatchGatewayInteraction(dispatcher, fiberSet, event, followupSemaphore),
            {
              concurrency: interactionConcurrency,
            },
          ),
          Stream.runDrain,
        );

        const interactionFiber = yield* Effect.forkScoped(interactionsStream);
        const eventFiber = yield* Effect.forkScoped(makeEventsStream(gateway, readinessGate));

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
    };

    const scopedStart = makeScopedStart();

    const baseLayer = Layer.mergeAll(
      app.appLayer,
      GatewayCapability.live,
      Layer.fresh(ReadinessGate.live),
    );

    const start: Effect.Effect<
      void,
      AppE | RuntimeE,
      | DiscordGateway
      | DiscordRest
      | Exclude<RouteR | ErrR | IngressR, AppR | RuntimeOut | GatewayCapability | ReadinessGate>
    > = Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Effect.scope;

        const runnerLayer: Layer.Layer<
          AppR | RuntimeOut | GatewayCapability | ReadinessGate,
          AppE | RuntimeE,
          DiscordRest
        > = Layer.provideMerge(app.runtimeLayer, baseLayer);

        const context = yield* Layer.buildWithMemoMap(runnerLayer, memoMap, scope);

        return yield* scopedStart.pipe(Effect.provide(context));
      }),
    );

    return {
      requiredGatewayEvents,
      memoMap,
      start,
    };
  },
} as const;
