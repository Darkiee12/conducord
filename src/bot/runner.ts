import {
  Array as Arr,
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Predicate,
  Stream,
  type Struct,
  type Types,
} from "effect";
import { DiscordGateway } from "effecord/gateway";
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
import { InteractionDispatcher, type DispatcherOptions } from "#bot/lifecycle";
import { GatewayCapability } from "#runtime/context";

export interface BotRunner<R = never, E = never> {
  readonly requiredGatewayEvents: GatewayEventBitSet;
  readonly memoMap: Layer.MemoMap;
  readonly start: Effect.Effect<void, E, DiscordGateway | DiscordRest | R>;
}

export interface BotRunnerOptions<E = never, ErrR = never> extends DispatcherOptions<E, ErrR> {
  readonly eventsOnly?: boolean;
  readonly memoMap?: Layer.MemoMap;
  readonly interactionConcurrency?: Types.Concurrency;
  readonly eventConcurrency?: Types.Concurrency;
}

export const dispatchGatewayInteraction = <E, R>(
  dispatcher: EffecordInteractionDispatcher<E, R>,
  fiberSet: FiberSet.FiberSet<void, never>,
  event: Extract<GatewayEvent, { readonly _tag: "InteractionCreate" }>,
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

    yield* sendInteractionResponse(event.data, responsePayload);

    if (Option.isNone(followup)) {
      return;
    }

    yield* FiberSet.run(fiberSet)(
      followup.value.pipe(
        Effect.catchCause((cause) => Effect.logError("Gateway deferred followup failed", cause)),
      ),
    );
  }).pipe(
    Effect.catchCause((cause) => Effect.logError("Gateway interaction dispatch failed", cause)),
  );

export const dispatchGatewayEvent = <E, R>(
  eventsByTag: ReadonlyMap<
    GatewayEventTag,
    ReadonlyArray<EventRouteDefinition<GatewayEventTag, E, R>>
  >,
  event: GatewayEvent,
): Effect.Effect<void, never, GatewayCapability | R> => {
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

export const BotRunner = {
  make: <
    E = never,
    RouteR = never,
    AppR = never,
    AppE = never,
    HttpR = never,
    HttpE = never,
    ErrR = never,
  >(
    app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE>,
    options: BotRunnerOptions<E, ErrR> = {},
  ): BotRunner<Exclude<RouteR | ErrR, AppR | GatewayCapability>, AppE> => {
    const eventsOnly = options.eventsOnly ?? false;
    const memoMap = options.memoMap ?? Layer.makeMemoMapUnsafe();
    const interactionConcurrency: Types.Concurrency = options.interactionConcurrency ?? "unbounded";
    const eventConcurrency: Types.Concurrency = options.eventConcurrency ?? "unbounded";

    const requiredGatewayEvents = eventsOnly
      ? GatewayEventBitSet.of(...new Set(app.registry.events.map((evt) => evt.event)))
      : app.registry.requiredGatewayEvents();

    const makeScopedStart = (): Effect.Effect<
      void,
      never,
      DiscordGateway | DiscordRest | GatewayCapability | RouteR | ErrR
    > => {
      if (eventsOnly) {
        return Effect.gen(function* () {
          const gateway = yield* DiscordGateway;

          const eventsStream = gateway.events.pipe(
            Stream.mapEffect((event) => dispatchGatewayEvent(app.registry.eventsByTag, event), {
              concurrency: eventConcurrency,
            }),
            Stream.runDrain,
          );

          const eventFiber = yield* Effect.forkChild(eventsStream);

          yield* Effect.logInfo("Conducord bot started").pipe(
            Effect.annotateLogs({
              commands: 0,
              actions: 0,
              events: app.registry.events.length,
              shards: gateway.shardCount,
              eventsOnly: true,
            }),
          );

          yield* Fiber.join(eventFiber);
        }).pipe(Effect.scoped);
      }

      const effectiveOnError = options.onError ?? Option.getOrUndefined(app.onError);

      const dispatcherOptions: Struct.Mutable<DispatcherOptions<E, RouteR | ErrR>> = {
        defaultAllowedMentions: options.defaultAllowedMentions ?? app.defaultAllowedMentions,
        validateUi: options.validateUi ?? app.validateUi,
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
        const fiberSet = yield* FiberSet.make<void, never>();

        const interactionsStream = gateway.fromEvent("InteractionCreate").pipe(
          Stream.mapEffect((event) => dispatchGatewayInteraction(dispatcher, fiberSet, event), {
            concurrency: interactionConcurrency,
          }),
          Stream.runDrain,
        );

        const eventsStream = gateway.events.pipe(
          Stream.mapEffect((event) => dispatchGatewayEvent(app.registry.eventsByTag, event), {
            concurrency: eventConcurrency,
          }),
          Stream.runDrain,
        );

        const interactionFiber = yield* Effect.forkChild(interactionsStream);
        const eventFiber = yield* Effect.forkChild(eventsStream);

        yield* Effect.logInfo("Conducord bot started").pipe(
          Effect.annotateLogs({
            commands: app.registry.toApplicationCommands().length,
            actions: app.registry.actions.size,
            events: app.registry.events.length,
            shards: gateway.shardCount,
          }),
        );

        yield* Fiber.joinAll([interactionFiber, eventFiber]);
      }).pipe(Effect.scoped);
    };

    const scopedStart = makeScopedStart();
    const runnerLayer = Layer.merge(app.appLayer, GatewayCapability.live);

    const start: Effect.Effect<
      void,
      AppE,
      DiscordGateway | DiscordRest | Exclude<RouteR | ErrR, AppR | GatewayCapability>
    > = Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Effect.scope;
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
