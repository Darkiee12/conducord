import { describe, expect, it } from "bun:test";
import { Deferred, Effect, Fiber, Layer, Queue, Redacted, Ref, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import {
  decodeGatewayEvent,
  type GatewayEvent,
  type GatewayEventTag,
} from "effecord/model/gateway";
import { ApplicationCommandType, InteractionType } from "effecord/model/interaction";
import { DiscordRest } from "effecord/rest";
import { Conducord } from "#app";
import { Command } from "#bot/command";
import { Event } from "#bot/event";
import { InitialResponder } from "#bot/responders";
import { BotRunner } from "#bot/runner";

const makeMessageCreateEvent = (index: number) =>
  decodeGatewayEvent("MESSAGE_CREATE", {
    id: `50000000000000000${String(index)}`,
    channel_id: "500000000000000099",
    author: {
      id: "500000000000000003",
      username: "tester",
      discriminator: "0",
      global_name: null,
      avatar: null,
    },
    content: `msg-${String(index)}`,
    timestamp: "2026-01-01T00:00:00.000Z",
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: 0,
  });

const makeSlashInteractionEvent = (name: string, index: number) =>
  decodeGatewayEvent("INTERACTION_CREATE", {
    id: `10000000000000001${String(index)}`,
    application_id: "200000000000000020",
    type: InteractionType.enums.ApplicationCommand,
    token: `runner-concurrency-token-${String(index)}`,
    version: 1,
    data: {
      id: "300000000000000030",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("runner-concurrency-test-bot-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const makeMockGatewayLayer = (
  eventsQueue: Queue.Queue<GatewayEvent>,
  interactionsQueue: Queue.Queue<GatewayEvent>,
): Layer.Layer<DiscordGateway> => {
  const eventsStream = Stream.fromQueue(eventsQueue);
  const interactionsStream = Stream.fromQueue(interactionsQueue);

  const fromEvent: DiscordGatewayService["fromEvent"] = <Tag extends GatewayEventTag>(tag: Tag) =>
    interactionsStream.pipe(
      Stream.filter(
        (event): event is Extract<GatewayEvent, { readonly _tag: Tag }> => event._tag === tag,
      ),
    );

  const gateway: DiscordGatewayService = {
    shardCount: 1,
    send: () => Effect.void,
    sendForGuild: () => Effect.void,
    shardStatus: () => Effect.die("unused"),
    shardStatuses: Effect.succeed([]),
    shardChanges: () => Stream.empty,
    restartShard: () => Effect.void,
    setPresence: () => Effect.void,
    updateVoiceState: () => Effect.void,
    awaitFailure: Effect.never,
    chunkGuild: () => Effect.die("unused"),
    dispatches: Stream.empty,
    events: eventsStream,
    fromEvent,
    handleEvent: () => Effect.void,
  };

  return Layer.succeed(DiscordGateway, gateway);
};

const runBoundedEventTest = (options: {
  readonly eventsOnly: boolean;
  readonly eventConcurrency: number;
  readonly totalEvents: number;
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const inFlight = yield* Ref.make(0);
      const maxInFlight = yield* Ref.make(0);
      const completed = yield* Ref.make(0);
      const allDone = yield* Deferred.make<void>();

      const onMessage = Event.make({
        event: "MessageCreate",
        handler: () =>
          Effect.gen(function* () {
            const active = yield* Ref.updateAndGet(inFlight, (n) => n + 1);
            yield* Ref.update(maxInFlight, (max) => Math.max(max, active));

            yield* Effect.sleep("25 millis");

            yield* Ref.update(inFlight, (n) => n - 1);

            const done = yield* Ref.updateAndGet(completed, (n) => n + 1);

            if (done === options.totalEvents) {
              yield* Deferred.succeed(allDone, undefined);
            }
          }),
      });

      const app = yield* Conducord.make({
        routes: [onMessage],
        appLayer: Layer.empty,
      });

      const runner = BotRunner.make(app, {
        eventsOnly: options.eventsOnly,
        eventConcurrency: options.eventConcurrency,
      });

      const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
      const interactionsQueue = yield* Queue.unbounded<GatewayEvent>();

      const runtimeLayer = Layer.merge(
        makeMockGatewayLayer(eventsQueue, interactionsQueue),
        makeMockRestLayer(),
      );

      const runnerFiber = yield* Effect.forkChild(runner.start.pipe(Effect.provide(runtimeLayer)));

      for (let i = 1; i <= options.totalEvents; i += 1) {
        const event = yield* makeMessageCreateEvent(i);
        yield* Queue.offer(eventsQueue, event);
      }

      yield* Deferred.await(allDone);
      yield* Fiber.interrupt(runnerFiber);

      return {
        maxInFlight: yield* Ref.get(maxInFlight),
        completed: yield* Ref.get(completed),
      };
    }),
  );

describe("BotRunner concurrency configuration", () => {
  it("defaults to unbounded concurrency for gateway events", async () => {
    const totalEvents = 3;

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const inFlight = yield* Ref.make(0);
        const maxInFlight = yield* Ref.make(0);
        const completed = yield* Ref.make(0);
        const allEntered = yield* Deferred.make<void>();
        const allDone = yield* Deferred.make<void>();

        const onMessage = Event.make({
          event: "MessageCreate",
          handler: () =>
            Effect.gen(function* () {
              const active = yield* Ref.updateAndGet(inFlight, (n) => n + 1);
              yield* Ref.update(maxInFlight, (max) => Math.max(max, active));

              if (active === totalEvents) {
                yield* Deferred.succeed(allEntered, undefined);
              }

              yield* Deferred.await(allEntered);
              yield* Ref.update(inFlight, (n) => n - 1);

              const done = yield* Ref.updateAndGet(completed, (n) => n + 1);

              if (done === totalEvents) {
                yield* Deferred.succeed(allDone, undefined);
              }
            }),
        });

        const app = yield* Conducord.make({
          routes: [onMessage],
          appLayer: Layer.empty,
        });

        const runner = BotRunner.make(app);

        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const interactionsQueue = yield* Queue.unbounded<GatewayEvent>();

        const runtimeLayer = Layer.merge(
          makeMockGatewayLayer(eventsQueue, interactionsQueue),
          makeMockRestLayer(),
        );

        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(runtimeLayer)),
        );

        for (let i = 1; i <= totalEvents; i += 1) {
          const event = yield* makeMessageCreateEvent(i);
          yield* Queue.offer(eventsQueue, event);
        }

        yield* Deferred.await(allDone);
        yield* Fiber.interrupt(runnerFiber);

        return {
          maxInFlight: yield* Ref.get(maxInFlight),
          completed: yield* Ref.get(completed),
        };
      }),
    );

    expect(result.maxInFlight).toBe(totalEvents);
    expect(result.completed).toBe(totalEvents);
  });

  it("defaults to unbounded concurrency for gateway interactions", async () => {
    const totalInteractions = 3;

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const inFlight = yield* Ref.make(0);
        const maxInFlight = yield* Ref.make(0);
        const completed = yield* Ref.make(0);
        const allEntered = yield* Deferred.make<void>();
        const allDone = yield* Deferred.make<void>();

        const ping = Command.slash({
          name: "ping",
          description: "Concurrent immediate command",
          ackPolicy: "Immediate",
          handler: () =>
            Effect.gen(function* () {
              const active = yield* Ref.updateAndGet(inFlight, (n) => n + 1);
              yield* Ref.update(maxInFlight, (max) => Math.max(max, active));

              if (active === totalInteractions) {
                yield* Deferred.succeed(allEntered, undefined);
              }

              yield* Deferred.await(allEntered);
              yield* Ref.update(inFlight, (n) => n - 1);

              const responder = yield* InitialResponder;
              yield* responder.reply("pong");

              const done = yield* Ref.updateAndGet(completed, (n) => n + 1);

              if (done === totalInteractions) {
                yield* Deferred.succeed(allDone, undefined);
              }
            }),
        });

        const app = yield* Conducord.make({
          routes: [ping],
          appLayer: Layer.empty,
        });

        const runner = BotRunner.make(app);

        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const interactionsQueue = yield* Queue.unbounded<GatewayEvent>();

        const runtimeLayer = Layer.merge(
          makeMockGatewayLayer(eventsQueue, interactionsQueue),
          makeMockRestLayer(),
        );

        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(runtimeLayer)),
        );

        for (let i = 1; i <= totalInteractions; i += 1) {
          const event = yield* makeSlashInteractionEvent("ping", i);
          yield* Queue.offer(interactionsQueue, event);
        }

        yield* Deferred.await(allDone);
        yield* Fiber.interrupt(runnerFiber);

        return {
          maxInFlight: yield* Ref.get(maxInFlight),
          completed: yield* Ref.get(completed),
        };
      }),
    );

    expect(result.maxInFlight).toBe(totalInteractions);
    expect(result.completed).toBe(totalInteractions);
  });

  it("bounds max concurrent event handlers with eventConcurrency: 1 in eventsOnly mode", async () => {
    const result = await runBoundedEventTest({
      eventsOnly: true,
      eventConcurrency: 1,
      totalEvents: 3,
    });

    expect(result.maxInFlight).toBe(1);
    expect(result.completed).toBe(3);
  });

  it("bounds max concurrent event handlers with eventConcurrency: 2 in eventsOnly mode", async () => {
    const result = await runBoundedEventTest({
      eventsOnly: true,
      eventConcurrency: 2,
      totalEvents: 4,
    });

    expect(result.maxInFlight).toBe(2);
    expect(result.completed).toBe(4);
  });

  it("bounds max concurrent event handlers with eventConcurrency: 1 in default mode", async () => {
    const result = await runBoundedEventTest({
      eventsOnly: false,
      eventConcurrency: 1,
      totalEvents: 3,
    });

    expect(result.maxInFlight).toBe(1);
    expect(result.completed).toBe(3);
  });

  it("bounds max concurrent event handlers with eventConcurrency: 2 in default mode", async () => {
    const result = await runBoundedEventTest({
      eventsOnly: false,
      eventConcurrency: 2,
      totalEvents: 4,
    });

    expect(result.maxInFlight).toBe(2);
    expect(result.completed).toBe(4);
  });

  it("bounds max concurrent interaction dispatches with interactionConcurrency: 1", async () => {
    const totalInteractions = 3;

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const inFlight = yield* Ref.make(0);
        const maxInFlight = yield* Ref.make(0);
        const completed = yield* Ref.make(0);
        const allDone = yield* Deferred.make<void>();

        const slow = Command.slash({
          name: "slow",
          description: "Sequential immediate command",
          ackPolicy: "Immediate",
          handler: () =>
            Effect.gen(function* () {
              const active = yield* Ref.updateAndGet(inFlight, (n) => n + 1);
              yield* Ref.update(maxInFlight, (max) => Math.max(max, active));

              yield* Effect.sleep("25 millis");

              yield* Ref.update(inFlight, (n) => n - 1);

              const responder = yield* InitialResponder;
              yield* responder.reply("done");

              const done = yield* Ref.updateAndGet(completed, (n) => n + 1);

              if (done === totalInteractions) {
                yield* Deferred.succeed(allDone, undefined);
              }
            }),
        });

        const app = yield* Conducord.make({
          routes: [slow],
          appLayer: Layer.empty,
        });

        const runner = BotRunner.make(app, {
          interactionConcurrency: 1,
        });

        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const interactionsQueue = yield* Queue.unbounded<GatewayEvent>();

        const runtimeLayer = Layer.merge(
          makeMockGatewayLayer(eventsQueue, interactionsQueue),
          makeMockRestLayer(),
        );

        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(runtimeLayer)),
        );

        for (let i = 1; i <= totalInteractions; i += 1) {
          const event = yield* makeSlashInteractionEvent("slow", i);
          yield* Queue.offer(interactionsQueue, event);
        }

        yield* Deferred.await(allDone);
        yield* Fiber.interrupt(runnerFiber);

        return {
          maxInFlight: yield* Ref.get(maxInFlight),
          completed: yield* Ref.get(completed),
        };
      }),
    );

    expect(result.maxInFlight).toBe(1);
    expect(result.completed).toBe(totalInteractions);
  });
});
