import { Effect, Fiber, Option, Stream } from "effect";
import { DiscordGateway } from "effecord/gateway";
import { sendInteractionResponse } from "effecord/interactions";
import type { GatewayEventBitSet } from "effecord/model/gateway";
import type { Interaction } from "effecord/model/interaction";
import type { DiscordRest } from "effecord/rest";
import type { ConducordApp } from "../app";
import { GatewayCapability } from "../runtime/context";
import {
  createInteractionDispatcher,
  type DispatcherOptions,
  type ErrorFormatter,
  type FollowupAdapter,
} from "./lifecycle";

interface MutableRunnerDispatcherOptions<E> {
  onError?: ErrorFormatter<E>;
  followupAdapter?: (interaction: Interaction) => FollowupAdapter;
}

export interface BotRunner<R> {
  readonly requiredGatewayEvents: GatewayEventBitSet;
  readonly start: Effect.Effect<void, never, DiscordGateway | DiscordRest | R>;
}

export const createBotRunner = <E = never, AppR = never, AppE = never>(
  app: ConducordApp<E, AppR, AppE>,
  options: DispatcherOptions<E> = {},
): BotRunner<Exclude<AppR, GatewayCapability>> => {
  const requiredGatewayEvents = app.registry.requiredGatewayEvents();

  const dispatcherOptions: MutableRunnerDispatcherOptions<E> = {};

  if (app.onError !== undefined) {
    dispatcherOptions.onError = app.onError;
  }

  if (options.onError !== undefined) {
    dispatcherOptions.onError = options.onError;
  }

  if (options.followupAdapter !== undefined) {
    dispatcherOptions.followupAdapter = options.followupAdapter;
  }

  const dispatcher = createInteractionDispatcher(app.registry, dispatcherOptions);

  const start: Effect.Effect<
    void,
    never,
    DiscordGateway | DiscordRest | Exclude<AppR, GatewayCapability>
  > = Effect.gen(function* () {
    const gateway = yield* DiscordGateway;

    const interactionsStream = gateway.fromEvent("InteractionCreate").pipe(
      Stream.mapEffect(
        (event) =>
          dispatcher.dispatchWithFollowup !== undefined
            ? dispatcher.dispatchWithFollowup(event.data).pipe(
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
              )
            : Effect.void,
        { concurrency: "unbounded" },
      ),
      Stream.runDrain,
    );

    const eventsStream = gateway.events.pipe(
      Stream.mapEffect(
        (event) =>
          Effect.forEach(
            app.registry.events,
            (route) =>
              route.execute(event, GatewayCapability.live).pipe(
                Effect.withSpan("conducord.event", { attributes: { event: route.event } }),
                Effect.catchCause((cause) =>
                  Effect.logError(`Gateway event handler failed (${route.event})`, cause),
                ),
              ),
            { concurrency: "unbounded", discard: true },
          ),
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
};
