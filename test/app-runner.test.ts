import { MOCK_MESSAGE } from "./helpers/mock-message";
import { describe, expect, it } from "bun:test";
import {
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import {
  decodeGatewayEvent,
  type GatewayEvent,
  type GatewayEventTag,
} from "effecord/model/gateway";
import { ApplicationCommandType, InteractionType } from "effecord/model/interaction";
import { DiscordRest } from "effecord/rest";
import {
  Action,
  BotRunner,
  Command,
  Conducord,
  DeferredResponder,
  Event,
  InitialResponder,
  Plugin,
  RouteRegistry,
  RuntimeBindings,
  WorkerHandler,
} from "../src/index";

interface WorkerEnv {
  readonly DISCORD_PUBLIC_KEY: string;
  readonly GREETING: string;
}

const EnvBindings = RuntimeBindings.tag<WorkerEnv, "test/WorkerEnv">("test/WorkerEnv");

class AppConfig extends Context.Service<AppConfig, { readonly prefix: string }>()(
  "test/AppConfig",
) {}

class AppBootError extends Data.TaggedError("AppBootError")<{
  readonly reason: string;
}> {}

const makeSlashInteractionEvent = (name: string) =>
  decodeGatewayEvent("INTERACTION_CREATE", {
    id: "100000000000000010",
    application_id: "200000000000000020",
    type: InteractionType.enums.ApplicationCommand,
    token: "app-runner-test-token",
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

  return DiscordRest.layer(Redacted.make("app-runner-test-bot-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const makeMockGatewayLayer = (
  eventsQueue: Queue.Queue<GatewayEvent>,
): Layer.Layer<DiscordGateway> => {
  const eventsStream = Stream.fromQueue(eventsQueue);

  const fromEvent: DiscordGatewayService["fromEvent"] = <Tag extends GatewayEventTag>(tag: Tag) =>
    eventsStream.pipe(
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

describe("WorkerHandler AppLayer / RequestLayer split", () => {
  it("typechecks Worker routes yielding RuntimeBindings with Conducord.make + WorkerHandler.make({ requestLayer })", async () => {
    const greet = Command.slash({
      name: "greet",
      description: "Greet using per-request Worker env bindings",
      handler: () =>
        Effect.gen(function* () {
          const env = yield* EnvBindings;
          const config = yield* AppConfig;
          const responder = yield* InitialResponder;

          yield* responder.reply(`${config.prefix}: ${env.GREETING}`);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [greet],
        appLayer: Layer.succeed(AppConfig, { prefix: "hi" }),
      }),
    );

    const worker = WorkerHandler.make(app, {
      publicKey: (env: WorkerEnv) => env.DISCORD_PUBLIC_KEY,
      requestLayer: (_request, env) => Layer.succeed(EnvBindings, env),
      interactionsPath: "/interactions",
    });

    const notFound = await worker.fetch(new Request("https://example.com/health"), {
      DISCORD_PUBLIC_KEY: "00".repeat(32),
      GREETING: "world",
    });

    expect(notFound.status).toBe(404);
  });

  it("typechecks Worker routes yielding RuntimeBindings alone with Layer.empty appLayer and rejects missing requestLayer", async () => {
    const envOnly = Command.slash({
      name: "env",
      description: "Read Worker env bindings only",
      handler: () =>
        Effect.gen(function* () {
          const env = yield* EnvBindings;
          const responder = yield* InitialResponder;

          yield* responder.reply(env.GREETING);
        }),
    });

    const envApp = await Effect.runPromise(
      Conducord.make({
        routes: [envOnly],
        appLayer: Layer.empty,
      }),
    );

    const worker = WorkerHandler.make(envApp, {
      publicKey: (env: WorkerEnv) => env.DISCORD_PUBLIC_KEY,
      requestLayer: (_request, env) => Layer.succeed(EnvBindings, env),
    });

    expect(worker.fetch).toBeFunction();

    const verifyMissingRequestLayerIsRejected = () => {
      // @ts-expect-error requestLayer is required when routes depend on services not in appLayer
      WorkerHandler.make(envApp, {
        publicKey: "00".repeat(32),
      });

      WorkerHandler.make(envApp, {
        publicKey: "00".repeat(32),
        // @ts-expect-error requestLayer must satisfy Exclude<RouteR, AppR>
        requestLayer: () => Layer.empty,
      });
    };

    expect(verifyMissingRequestLayerIsRejected).toBeFunction();
  });

  it("preserves zero-breaking-change WorkerHandler.make calls without requestLayer when AppR satisfies RouteR", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Ping using AppConfig only",
      handler: () =>
        Effect.gen(function* () {
          const config = yield* AppConfig;
          const responder = yield* InitialResponder;

          yield* responder.reply(config.prefix);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [ping],
        appLayer: Layer.succeed(AppConfig, { prefix: "pong" }),
      }),
    );

    const worker = WorkerHandler.make(app, {
      publicKey: "00".repeat(32),
    });

    expect(worker.fetch).toBeFunction();
  });
});

describe("BotRunner.make", () => {
  it("consumes app.appLayer cleanly and interrupts in-flight deferred followups on shutdown", async () => {
    const started = await Effect.runPromise(Deferred.make<string>());
    const hold = await Effect.runPromise(Deferred.make<void>());
    const interrupted = await Effect.runPromise(Ref.make(false));

    const slow = Command.slash({
      name: "slow",
      description: "Deferred command reading AppConfig",
      ackPolicy: "Defer",
      handler: () =>
        Effect.gen(function* () {
          const config = yield* AppConfig;
          const deferred = yield* DeferredResponder;

          yield* Deferred.succeed(started, config.prefix);

          yield* Deferred.await(hold).pipe(Effect.onInterrupt(() => Ref.set(interrupted, true)));

          yield* deferred.editReply("unreachable");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [slow],
        appLayer: Layer.succeed(AppConfig, { prefix: "from-app-layer" }),
      }),
    );

    const runner = BotRunner.make(app, { shutdownDrainTimeout: "50 millis" });

    const typedStart: Effect.Effect<void, never, DiscordGateway | DiscordRest> = runner.start;

    await Effect.runPromise(
      Effect.gen(function* () {
        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const runtimeLayer = Layer.merge(makeMockGatewayLayer(eventsQueue), makeMockRestLayer());

        const runnerFiber = yield* Effect.forkChild(typedStart.pipe(Effect.provide(runtimeLayer)));

        const interactionEvent = yield* makeSlashInteractionEvent("slow");
        yield* Queue.offer(eventsQueue, interactionEvent);

        const observedPrefix = yield* Deferred.await(started);
        expect(observedPrefix).toBe("from-app-layer");

        yield* Fiber.interrupt(runnerFiber);

        const wasInterrupted = yield* Ref.get(interrupted);
        expect(wasInterrupted).toBe(true);
      }),
    );
  });

  it("drains in-flight deferred followups cleanly within shutdownDrainTimeout", async () => {
    const started = await Effect.runPromise(Deferred.make<void>());
    const completed = await Effect.runPromise(Ref.make(false));
    const interrupted = await Effect.runPromise(Ref.make(false));

    const finishable = Command.slash({
      name: "finishable",
      description: "Deferred command that finishes during drain",
      ackPolicy: "Defer",
      handler: () =>
        Effect.gen(function* () {
          const deferred = yield* DeferredResponder;

          yield* Deferred.succeed(started, undefined);

          yield* Effect.sleep("40 millis").pipe(
            Effect.onInterrupt(() => Ref.set(interrupted, true)),
          );

          yield* deferred.editReply("drained cleanly");
          yield* Ref.set(completed, true);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [finishable],
        appLayer: Layer.empty,
      }),
    );

    const runner = BotRunner.make(app, {
      shutdownDrainTimeout: "500 millis",
      followupAdapter: () => ({
        editReply: () => Effect.succeed(MOCK_MESSAGE),
        followup: () => Effect.succeed(MOCK_MESSAGE),
      }),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const runtimeLayer = Layer.merge(makeMockGatewayLayer(eventsQueue), makeMockRestLayer());

        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(runtimeLayer)),
        );

        const interactionEvent = yield* makeSlashInteractionEvent("finishable");
        yield* Queue.offer(eventsQueue, interactionEvent);

        yield* Deferred.await(started);
        yield* Fiber.interrupt(runnerFiber);

        expect(yield* Ref.get(completed)).toBe(true);
        expect(yield* Ref.get(interrupted)).toBe(false);
      }),
    );
  });

  it("interrupts in-flight deferred followups that exceed shutdownDrainTimeout", async () => {
    const started = await Effect.runPromise(Deferred.make<void>());
    const completed = await Effect.runPromise(Ref.make(false));
    const interrupted = await Effect.runPromise(Ref.make(false));

    const stalled = Command.slash({
      name: "stalled",
      description: "Deferred command that exceeds drain timeout",
      ackPolicy: "Defer",
      handler: () =>
        Effect.gen(function* () {
          const deferred = yield* DeferredResponder;

          yield* Deferred.succeed(started, undefined);

          yield* Effect.sleep("5 seconds").pipe(
            Effect.onInterrupt(() => Ref.set(interrupted, true)),
          );

          yield* deferred.editReply("unreachable");
          yield* Ref.set(completed, true);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [stalled],
        appLayer: Layer.empty,
      }),
    );

    const runner = BotRunner.make(app, { shutdownDrainTimeout: "40 millis" });

    await Effect.runPromise(
      Effect.gen(function* () {
        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const runtimeLayer = Layer.merge(makeMockGatewayLayer(eventsQueue), makeMockRestLayer());

        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(runtimeLayer)),
        );

        const interactionEvent = yield* makeSlashInteractionEvent("stalled");
        yield* Queue.offer(eventsQueue, interactionEvent);

        yield* Deferred.await(started);
        yield* Fiber.interrupt(runnerFiber);

        expect(yield* Ref.get(completed)).toBe(false);
        expect(yield* Ref.get(interrupted)).toBe(true);
      }),
    );
  });

  it("propagates AppE from app.appLayer into BotRunner.start error channel", async () => {
    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.effect(AppConfig, Effect.fail(new AppBootError({ reason: "bad-config" }))),
      }),
    );

    const runner = BotRunner.make(app);

    const typedStart: Effect.Effect<void, AppBootError, DiscordGateway | DiscordRest> =
      runner.start;

    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const runtimeLayer = Layer.merge(makeMockGatewayLayer(eventsQueue), makeMockRestLayer());

        return yield* typedStart.pipe(Effect.provide(runtimeLayer));
      }),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });
});

describe("RouteRegistry.requiredGatewayEvents", () => {
  it("omits InteractionCreate for event-only and empty registries", async () => {
    const emptyRegistry = await Effect.runPromise(RouteRegistry.make([]));
    expect(emptyRegistry.requiredGatewayEvents().has("InteractionCreate")).toBe(false);
    expect(emptyRegistry.requiredGatewayEvents().has("Ready")).toBe(false);

    const onMessage = Event.make({
      event: "MessageCreate",
      handler: () => Effect.void,
    });

    const eventOnlyRegistry = await Effect.runPromise(RouteRegistry.make([onMessage]));
    const bitSet = eventOnlyRegistry.requiredGatewayEvents();

    expect(bitSet.has("MessageCreate")).toBe(true);
    expect(bitSet.has("InteractionCreate")).toBe(false);
    expect(bitSet.has("Ready")).toBe(false);
  });

  it("includes InteractionCreate when commands or actions are registered", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          yield* responder.reply("pong");
        }),
    });

    const approve = Action.button({
      id: "approve",
      params: [Schema.String],
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          yield* responder.reply("ok");
        }),
    });

    const onMessage = Event.make({
      event: "MessageCreate",
      handler: () => Effect.void,
    });

    const commandRegistry = await Effect.runPromise(RouteRegistry.make([ping]));
    expect(commandRegistry.requiredGatewayEvents().has("InteractionCreate")).toBe(true);

    const actionRegistry = await Effect.runPromise(RouteRegistry.make([approve]));
    expect(actionRegistry.requiredGatewayEvents().has("InteractionCreate")).toBe(true);

    const mixedRegistry = await Effect.runPromise(RouteRegistry.make([approve, onMessage]));
    const mixedBitSet = mixedRegistry.requiredGatewayEvents();
    expect(mixedBitSet.has("InteractionCreate")).toBe(true);
    expect(mixedBitSet.has("MessageCreate")).toBe(true);
  });

  it("infers heterogeneous error and service unions across mixed routes in Conducord.make, RouteRegistry.make, and Plugin.make", async () => {
    class AlphaService extends Context.Service<AlphaService, { readonly alpha: string }>()(
      "test/AlphaService",
    ) {}

    class BetaService extends Context.Service<BetaService, { readonly beta: number }>()(
      "test/BetaService",
    ) {}

    class AlphaError extends Data.TaggedError("AlphaError")<{ readonly message: string }> {}

    class BetaError extends Data.TaggedError("BetaError")<{ readonly code: number }> {}

    const immediateCommand = Command.slash({
      name: "alpha",
      description: "Immediate command with AlphaService and AlphaError",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const alpha = yield* AlphaService;

          if (alpha.alpha.length === 0) {
            return yield* new AlphaError({ message: "empty" });
          }

          const responder = yield* InitialResponder;
          yield* responder.reply(alpha.alpha);
        }),
    });

    const deferredModal = Action.modal({
      id: "beta-modal",
      fields: ["note"] as const,
      handler: ({ fields }) =>
        Effect.gen(function* () {
          const beta = yield* BetaService;

          if (beta.beta < 0) {
            return yield* new BetaError({ code: beta.beta });
          }

          const deferred = yield* DeferredResponder;
          yield* deferred.editReply(`${fields.note}:${String(beta.beta)}`);
        }),
    });

    const mixedRoutes = [immediateCommand, deferredModal] as const;

    const registry = await Effect.runPromise(RouteRegistry.make(mixedRoutes));
    expect(registry.toApplicationCommands().map((c) => c.name)).toEqual(["alpha"]);

    const plugin = Plugin.make({
      name: "heterogeneous-plugin",
      routes: mixedRoutes,
    });

    expect(plugin.routes.length).toBe(2);

    const app = await Effect.runPromise(
      Conducord.make({
        routes: mixedRoutes,
        appLayer: Layer.merge(
          Layer.succeed(AlphaService, { alpha: "ok" }),
          Layer.succeed(BetaService, { beta: 42 }),
        ),
        onError: ({ cause }) => Effect.succeed({ content: String(cause), ephemeral: true }),
      }),
    );

    expect(app.registry.toApplicationCommands().map((c) => c.name)).toEqual(["alpha"]);
  });
});
