import { Effect, Fiber, Option, Stream } from "effect";
import { DiscordGateway } from "effecord/gateway";
import { sendInteractionResponse } from "effecord/interactions";
import type { GatewayEventBitSet } from "effecord/model/gateway";
import type { DiscordRest } from "effecord/rest";
import type { ConducordApp } from "#app";
import { InteractionDispatcher, type DispatcherOptions } from "#bot/lifecycle";
import { GatewayCapability } from "#runtime/context";

export interface BotRunner<R> {
  readonly requiredGatewayEvents: GatewayEventBitSet;
  readonly start: Effect.Effect<void, never, DiscordGateway | DiscordRest | R>;
}

export const BotRunner = {
  make: <E = never, AppR = never, AppE = never>(
    app: ConducordApp<E, AppR, AppE>,
    options: DispatcherOptions<E> = {},
  ): BotRunner<Exclude<AppR, GatewayCapability>> => {
    const requiredGatewayEvents = app.registry.requiredGatewayEvents();

    const effectiveOnError = Option.orElse(
      Option.fromUndefinedOr(options.onError),
      () => app.onError,
    );

    const followupAdapter = Option.fromUndefinedOr(options.followupAdapter);

    const dispatcherOptions: DispatcherOptions<E> = Option.match(effectiveOnError, {
      onNone: () =>
        Option.match(followupAdapter, {
          onNone: () => ({}),
          onSome: (adapter) => ({ followupAdapter: adapter }),
        }),
      onSome: (onError) =>
        Option.match(followupAdapter, {
          onNone: () => ({ onError }),
          onSome: (adapter) => ({ onError, followupAdapter: adapter }),
        }),
    });

    const dispatcher = InteractionDispatcher.make(app.registry, dispatcherOptions);

    const start: Effect.Effect<
      void,
      never,
      DiscordGateway | DiscordRest | Exclude<AppR, GatewayCapability>
    > = Effect.gen(function* () {
      const gateway = yield* DiscordGateway;

      const interactionsStream = gateway.fromEvent("InteractionCreate").pipe(
        Stream.mapEffect(
          (event) =>
            Option.match(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup), {
              onNone: () => Effect.void,
              onSome: (dispatchWithFollowup) =>
                dispatchWithFollowup(event.data).pipe(
                  Effect.flatMap(({ body, followup }) =>
                    sendInteractionResponse(event.data, body).pipe(
                      Effect.andThen(
                        Option.match(followup, {
                          onNone: () => Effect.void,
                          onSome: (phase2) =>
                            Effect.forkDetach(
                              phase2.pipe(
                                Effect.catchCause((cause) =>
                                  Effect.logError("Gateway deferred followup failed", cause),
                                ),
                              ),
                            ).pipe(Effect.asVoid),
                        }),
                      ),
                    ),
                  ),
                  Effect.catchCause((cause) =>
                    Effect.logError("Gateway interaction dispatch failed", cause),
                  ),
                ),
            }),
          { concurrency: "unbounded" },
        ),
        Stream.runDrain,
      );

      const eventsStream = gateway.events.pipe(
        Stream.mapEffect(
          (event) =>
            Option.match(Option.fromUndefinedOr(app.registry.eventsByTag.get(event._tag)), {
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
            }),
          { concurrency: "unbounded" },
        ),
        Stream.runDrain,
      );

      const interactionFiber = yield* Effect.forkChild(interactionsStream);
      const eventFiber = yield* Effect.forkChild(eventsStream);

      yield* Fiber.joinAll([interactionFiber, eventFiber]);
    }).pipe(Effect.provideService(GatewayCapability, { enabled: true }));

    return {
      requiredGatewayEvents,
      start,
    };
  },
} as const;
