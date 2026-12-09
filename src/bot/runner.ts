import { Effect, Fiber, FiberSet, Layer, Option, Stream } from "effect";
import { DiscordGateway } from "effecord/gateway";
import {
  InteractionResponse,
  sendInteractionResponse,
  type InteractionDispatcher as EffecordInteractionDispatcher,
} from "effecord/interactions";
import type { GatewayEvent, GatewayEventBitSet, GatewayEventTag } from "effecord/model/gateway";
import type { AllowedMentions } from "effecord/model/message";
import type { DiscordRest } from "effecord/rest";
import type { ConducordApp } from "#app";
import type { EventRouteDefinition } from "#bot/event";
import { InteractionDispatcher, type DispatcherOptions } from "#bot/lifecycle";
import { GatewayCapability } from "#runtime/context";

export interface BotRunner<R = never, E = never> {
  readonly requiredGatewayEvents: GatewayEventBitSet;
  readonly start: Effect.Effect<void, E, DiscordGateway | DiscordRest | R>;
}

export const dispatchGatewayInteraction = <E, R>(
  dispatcher: EffecordInteractionDispatcher<E, R>,
  fiberSet: FiberSet.FiberSet<void, never>,
  event: Extract<GatewayEvent, { readonly _tag: "InteractionCreate" }>,
): Effect.Effect<void, never, DiscordRest | R> =>
  Option.match(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup), {
    onNone: () => Effect.void,
    onSome: (dispatchWithFollowup) =>
      dispatchWithFollowup(event.data).pipe(
        Effect.flatMap(({ body, files, followup }) => {
          const responsePayload = Option.match(Option.fromUndefinedOr(files), {
            onNone: () => body,
            onSome: (uploadFiles) =>
              uploadFiles.length > 0 ? InteractionResponse.withFiles(body, uploadFiles) : body,
          });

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
      ),
  });

export const dispatchGatewayEvent = <E, R>(
  eventsByTag: ReadonlyMap<
    GatewayEventTag,
    ReadonlyArray<EventRouteDefinition<GatewayEventTag, E, R>>
  >,
  event: GatewayEvent,
): Effect.Effect<void, never, GatewayCapability | R> =>
  Option.match(Option.fromUndefinedOr(eventsByTag.get(event._tag)), {
    onNone: () => Effect.void,
    onSome: (routes) =>
      Effect.forEach(
        routes,
        (route) =>
          route.execute(event).pipe(
            Effect.withSpan("conducord.event", { attributes: { event: route.event } }),
            Effect.catchCause((cause) =>
              Effect.logError(`Gateway event handler failed (${route.event})`, cause),
            ),
          ),
        { concurrency: "unbounded", discard: true },
      ),
  });

const buildRunnerDispatcherOptions = <E>(
  onError: Option.Option<NonNullable<DispatcherOptions<E>["onError"]>>,
  followupAdapter: Option.Option<NonNullable<DispatcherOptions<E>["followupAdapter"]>>,
  autocompleteTimeoutMs: Option.Option<number>,
  defaultAllowedMentions: Option.Option<AllowedMentions>,
): DispatcherOptions<E> => {
  const base: DispatcherOptions<E> = {
    defaultAllowedMentions,
  };

  const timeoutPart = Option.match(autocompleteTimeoutMs, {
    onNone: () => base,
    onSome: (timeout) => ({ ...base, autocompleteTimeoutMs: timeout }),
  });

  const adapterPart = Option.match(followupAdapter, {
    onNone: () => timeoutPart,
    onSome: (adapter) => ({ followupAdapter: adapter, ...timeoutPart }),
  });

  return Option.match(onError, {
    onNone: () => adapterPart,
    onSome: (formatter) => ({ onError: formatter, ...adapterPart }),
  });
};

export const BotRunner = {
  make: <E = never, RouteR = never, AppR = never, AppE = never, HttpR = never, HttpE = never>(
    app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE>,
    options: DispatcherOptions<E> = {},
  ): BotRunner<Exclude<RouteR, AppR | GatewayCapability>, AppE> => {
    const requiredGatewayEvents = app.registry.requiredGatewayEvents();

    const effectiveOnError = Option.orElse(
      Option.fromUndefinedOr(options.onError),
      () => app.onError,
    );

    const dispatcherOptions = buildRunnerDispatcherOptions(
      effectiveOnError,
      Option.fromUndefinedOr(options.followupAdapter),
      Option.fromUndefinedOr(options.autocompleteTimeoutMs),
      Option.orElse(
        Option.flatten(Option.fromUndefinedOr(options.defaultAllowedMentions)),
        () => app.defaultAllowedMentions,
      ),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, dispatcherOptions);

    const scopedStart: Effect.Effect<
      void,
      never,
      DiscordGateway | DiscordRest | GatewayCapability | RouteR
    > = Effect.gen(function* () {
      const gateway = yield* DiscordGateway;
      const fiberSet = yield* FiberSet.make<void, never>();

      const interactionsStream = gateway.fromEvent("InteractionCreate").pipe(
        Stream.mapEffect((event) => dispatchGatewayInteraction(dispatcher, fiberSet, event), {
          concurrency: "unbounded",
        }),
        Stream.runDrain,
      );

      const eventsStream = gateway.events.pipe(
        Stream.mapEffect((event) => dispatchGatewayEvent(app.registry.eventsByTag, event), {
          concurrency: "unbounded",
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

    const runnerLayer = Layer.merge(app.appLayer, GatewayCapability.live);

    const start: Effect.Effect<
      void,
      AppE,
      DiscordGateway | DiscordRest | Exclude<RouteR, AppR | GatewayCapability>
    > = scopedStart.pipe(Effect.provide(runnerLayer));

    return {
      requiredGatewayEvents,
      start,
    };
  },
} as const;
