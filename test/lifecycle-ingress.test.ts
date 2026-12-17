import { MOCK_MESSAGE } from "./helpers/mock-message";
import { describe, expect, it } from "bun:test";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Logger,
  Option,
  Predicate,
  Queue,
  Redacted,
  Ref,
  References,
  Schema,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import { InteractionResponse } from "effecord/interactions";
import {
  decodeGatewayEvent,
  type GatewayEvent,
  type GatewayEventTag,
} from "effecord/model/gateway";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionType,
} from "effecord/model/interaction";
import { DiscordRest } from "effecord/rest";
import {
  Action,
  BotRunner,
  Command,
  CommandOption,
  Conducord,
  DeferredResponder,
  Event,
  IngressDecision,
  type IngressInterceptor,
  InitialResponder,
  InteractionDispatcher,
  Plugin,
  ReadinessGate,
  type ReadyInfo,
} from "../src/index";

class PolicyConfig extends Context.Service<
  PolicyConfig,
  { readonly blockedUserId: string; readonly tenant: string }
>()("test/PolicyConfig") {}

const decodeInteractionSync = Schema.decodeUnknownSync(Interaction);

const makeSlashInteraction = (name: string, userId = "900000000000000001") =>
  decodeInteractionSync({
    id: "100000000000000010",
    application_id: "200000000000000020",
    type: InteractionType.enums.ApplicationCommand,
    token: "ingress-test-token",
    version: 1,
    user: {
      id: userId,
      username: "tester",
      discriminator: "0000",
      global_name: null,
      avatar: null,
    },
    data: {
      id: "300000000000000030",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

const makeAutocompleteInteraction = (name: string, query: string, userId = "900000000000000001") =>
  decodeInteractionSync({
    id: "100000000000000011",
    application_id: "200000000000000020",
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    token: "ingress-auto-token",
    version: 1,
    user: {
      id: userId,
      username: "tester",
      discriminator: "0000",
      global_name: null,
      avatar: null,
    },
    data: {
      id: "300000000000000031",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: "query",
          type: ApplicationCommandOptionType.enums.String,
          value: query,
          focused: true,
        },
      ],
    },
  });

const makeButtonInteraction = (customId: string, userId = "900000000000000001") =>
  decodeInteractionSync({
    id: "100000000000000012",
    application_id: "200000000000000020",
    type: InteractionType.enums.MessageComponent,
    token: "ingress-button-token",
    version: 1,
    user: {
      id: userId,
      username: "tester",
      discriminator: "0000",
      global_name: null,
      avatar: null,
    },
    message: {
      id: "400000000000000040",
      channel_id: "600000000000000001",
      author: {
        id: "200000000000000020",
        username: "bot",
        discriminator: "0000",
        global_name: null,
        avatar: null,
      },
      content: "button host",
      timestamp: "2026-12-15T00:00:00.000Z",
      edited_timestamp: null,
      tts: false,
      mention_everyone: false,
      mentions: [],
      mention_roles: [],
      attachments: [],
      embeds: [],
      pinned: false,
      type: 0,
    },
    data: {
      custom_id: customId,
      component_type: 2,
    },
  });

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("lifecycle-ingress-test-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const makeMockGateway = () =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<GatewayEvent>();
    const eventsStream = Stream.fromQueue(queue);

    const fromEvent: DiscordGatewayService["fromEvent"] = <Tag extends GatewayEventTag>(
      _tag: Tag,
    ) => Stream.empty;

    const service: DiscordGatewayService = {
      shardCount: 2,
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

    const emitReady = Effect.gen(function* () {
      const readyEvent = yield* decodeGatewayEvent("READY", {
        v: 10,
        user: {
          id: "100000000000000001",
          username: "conducord-lifecycle",
          global_name: null,
          discriminator: "0000",
          avatar: null,
        },
        guilds: [],
        session_id: "lifecycle-session",
        resume_gateway_url: "wss://gateway.discord.gg",
        application: { id: "100000000000000001", flags: 0 },
      });

      yield* Queue.offer(queue, readyEvent);
    });

    const emitMessageCreate = (content: string) =>
      Effect.gen(function* () {
        const messageEvent = yield* decodeGatewayEvent("MESSAGE_CREATE", {
          id: "500000000000000001",
          channel_id: "600000000000000001",
          author: {
            id: "700000000000000001",
            username: "sender",
            discriminator: "0000",
            global_name: null,
            avatar: null,
          },
          content,
          timestamp: "2026-12-15T00:00:00.000Z",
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

        yield* Queue.offer(queue, messageEvent);
      });

    return {
      layer: Layer.succeed(DiscordGateway, service),
      emitReady,
      emitMessageCreate,
      shutdown: Queue.shutdown(queue),
    };
  });

const makeLogCapture = () => {
  type CapturedAnnotations = ReturnType<typeof References.CurrentLogAnnotations.defaultValue>;

  const captured: Array<{
    readonly message: string;
    readonly annotations: CapturedAnnotations;
  }> = [];

  const logger = Logger.make((options) => {
    const message = Array.isArray(options.message)
      ? options.message.map(String).join(" ")
      : String(options.message);

    captured.push({
      message,
      annotations: options.fiber.getRef(References.CurrentLogAnnotations),
    });
  });

  return {
    captured,
    layer: Logger.layer([logger]),
  };
};

describe("ReadinessGate and Plugin.daemons", () => {
  it("runs boot daemons immediately, gates ready daemons until Gateway Ready, and tears both down cleanly", async () => {
    const timeline = await Effect.runPromise(Ref.make<ReadonlyArray<string>>([]));
    const bootStarted = await Effect.runPromise(Deferred.make<void>());
    const readyStarted = await Effect.runPromise(Deferred.make<ReadyInfo>());
    const bootStopped = await Effect.runPromise(Ref.make(false));
    const readyStopped = await Effect.runPromise(Ref.make(false));

    const daemonPlugin = Plugin.make({
      name: "lifecycle-daemons",
      daemons: [
        {
          name: "boot-daemon",
          startAfter: "boot",
          run: Effect.gen(function* () {
            yield* Ref.update(timeline, (list) => [...list, "boot:start"]);
            yield* Deferred.succeed(bootStarted, undefined);

            return yield* Effect.never.pipe(
              Effect.onInterrupt(() =>
                Ref.set(bootStopped, true).pipe(
                  Effect.andThen(Ref.update(timeline, (list) => [...list, "boot:stop"])),
                ),
              ),
            );
          }),
        },
        {
          name: "ready-daemon",
          startAfter: "ready",
          run: Effect.gen(function* () {
            const gate = yield* ReadinessGate;
            const info = yield* gate.await;

            yield* Ref.update(timeline, (list) => [
              ...list,
              `ready:start:${String(info.shardCount)}:${info.event.data.user.username}`,
            ]);

            yield* Deferred.succeed(readyStarted, info);

            return yield* Effect.never.pipe(
              Effect.onInterrupt(() =>
                Ref.set(readyStopped, true).pipe(
                  Effect.andThen(Ref.update(timeline, (list) => [...list, "ready:stop"])),
                ),
              ),
            );
          }),
        },
      ],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [daemonPlugin],
        appLayer: Layer.empty,
      }),
    );

    const runner = BotRunner.make(app);
    expect(runner.requiredGatewayEvents.has("Ready")).toBe(true);
    expect(app.registry.requiredGatewayEvents().has("Ready")).toBe(false);

    const eventsOnlyRunner = BotRunner.make(app, { eventsOnly: true });
    expect(eventsOnlyRunner.requiredGatewayEvents.has("Ready")).toBe(true);
    expect(eventsOnlyRunner.requiredGatewayEvents.has("InteractionCreate")).toBe(false);

    const mockGateway = await Effect.runPromise(makeMockGateway());
    const restLayer = makeMockRestLayer();

    await Effect.runPromise(
      Effect.gen(function* () {
        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(Layer.merge(mockGateway.layer, restLayer))),
        );

        yield* Deferred.await(bootStarted);
        yield* Effect.sleep(Duration.millis(20));
        expect(yield* Deferred.isDone(readyStarted)).toBe(false);

        yield* mockGateway.emitReady;

        const readyInfo = yield* Deferred.await(readyStarted);
        expect(readyInfo.shardCount).toBe(2);
        expect(readyInfo.event.data.user.username).toBe("conducord-lifecycle");

        yield* Fiber.interrupt(runnerFiber);

        expect(yield* Ref.get(bootStopped)).toBe(true);
        expect(yield* Ref.get(readyStopped)).toBe(true);

        const events = yield* Ref.get(timeline);
        expect(events[0]).toBe("boot:start");
        expect(events[1]).toBe("ready:start:2:conducord-lifecycle");
        expect(events).toContain("boot:stop");
        expect(events).toContain("ready:stop");
      }),
    );
  });

  it("runs top-level Conducord.make({ daemons }) for boot/ready, shares AppR via runner.memoMap, and tears down cleanly", async () => {
    class SharedDaemonState extends Context.Service<
      SharedDaemonState,
      { readonly instanceId: string; readonly events: Ref.Ref<ReadonlyArray<string>> }
    >()("test/SharedDaemonState") {}

    let layerBuilds = 0;

    const appLayer = Layer.effect(
      SharedDaemonState,
      Effect.gen(function* () {
        layerBuilds += 1;
        const events = yield* Ref.make<ReadonlyArray<string>>([]);

        return {
          instanceId: `inst-${String(layerBuilds)}`,
          events,
        };
      }),
    );

    const bootStarted = await Effect.runPromise(Deferred.make<void>());
    const readyStarted = await Effect.runPromise(Deferred.make<ReadyInfo>());
    const bootStopped = await Effect.runPromise(Ref.make(false));
    const readyStopped = await Effect.runPromise(Ref.make(false));

    const pluginDaemonStarted = await Effect.runPromise(Deferred.make<void>());

    const helperPlugin = Plugin.make({
      name: "daemon-merge-helper",
      daemons: [
        {
          name: "plugin-boot-daemon",
          startAfter: "boot",
          run: Deferred.succeed(pluginDaemonStarted, undefined).pipe(Effect.andThen(Effect.never)),
        },
      ],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [helperPlugin],
        appLayer,
        daemons: [
          {
            name: "app-boot-daemon",
            startAfter: "boot",
            run: Effect.gen(function* () {
              const state = yield* SharedDaemonState;

              yield* Ref.update(state.events, (list) => [...list, `boot:${state.instanceId}`]);
              yield* Deferred.succeed(bootStarted, undefined);

              return yield* Effect.never.pipe(
                Effect.onInterrupt(() =>
                  Ref.set(bootStopped, true).pipe(
                    Effect.andThen(Ref.update(state.events, (list) => [...list, "boot:stop"])),
                  ),
                ),
              );
            }),
          },
          {
            name: "app-ready-daemon",
            startAfter: "ready",
            run: Effect.gen(function* () {
              const state = yield* SharedDaemonState;
              const gate = yield* ReadinessGate;
              const info = yield* gate.await;

              yield* Ref.update(state.events, (list) => [
                ...list,
                `ready:${state.instanceId}:${String(info.shardCount)}`,
              ]);

              yield* Deferred.succeed(readyStarted, info);

              return yield* Effect.never.pipe(
                Effect.onInterrupt(() =>
                  Ref.set(readyStopped, true).pipe(
                    Effect.andThen(Ref.update(state.events, (list) => [...list, "ready:stop"])),
                  ),
                ),
              );
            }),
          },
        ],
      }),
    );

    expect(app.daemons.length).toBe(3);

    const memoMap = Layer.makeMemoMapUnsafe();
    const runner = BotRunner.make(app, { memoMap });

    expect(runner.requiredGatewayEvents.has("Ready")).toBe(true);

    const mockGateway = await Effect.runPromise(makeMockGateway());
    const restLayer = makeMockRestLayer();

    await Effect.runPromise(
      Effect.gen(function* () {
        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(Layer.merge(mockGateway.layer, restLayer))),
        );

        yield* Deferred.await(bootStarted);
        yield* Deferred.await(pluginDaemonStarted);
        yield* Effect.sleep(Duration.millis(20));
        expect(yield* Deferred.isDone(readyStarted)).toBe(false);

        yield* mockGateway.emitReady;

        const readyInfo = yield* Deferred.await(readyStarted);
        expect(readyInfo.shardCount).toBe(2);

        const memoContext = yield* Layer.buildWithMemoMap(
          app.appLayer,
          memoMap,
          yield* Effect.scope,
        );

        const stateFromMemo = Context.get(memoContext, SharedDaemonState);

        yield* Fiber.interrupt(runnerFiber);

        expect(layerBuilds).toBe(1);
        expect(yield* Ref.get(bootStopped)).toBe(true);
        expect(yield* Ref.get(readyStopped)).toBe(true);

        const recorded = yield* Ref.get(stateFromMemo.events);
        expect(recorded[0]).toBe("boot:inst-1");
        expect(recorded[1]).toBe("ready:inst-1:2");
        expect(recorded).toContain("boot:stop");
        expect(recorded).toContain("ready:stop");
      }).pipe(Effect.scoped),
    );
  });
});

describe("IngressInterceptor", () => {
  it("short-circuits denied commands, autocomplete, actions, and unknown custom IDs before route lookup", async () => {
    const sideEffects = await Effect.runPromise(Ref.make<ReadonlyArray<string>>([]));

    const ping = Command.slash({
      name: "ping",
      description: "Ping",
      options: {
        query: CommandOption.string({ description: "Query", autocomplete: true }),
      },
      autocomplete: {
        query: () =>
          Ref.update(sideEffects, (list) => [...list, "autocomplete"]).pipe(
            Effect.as([{ name: "Choice A", value: "a" }]),
          ),
      },
      handler: () =>
        Effect.gen(function* () {
          yield* Ref.update(sideEffects, (list) => [...list, "command"]);
          const responder = yield* InitialResponder;
          yield* responder.reply("pong");
        }),
    });

    const approve = Action.button({
      id: "approve",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          yield* Ref.update(sideEffects, (list) => [...list, "action"]);
          const responder = yield* InitialResponder;
          yield* responder.reply("approved");
        }),
    });

    const blocker: IngressInterceptor<PolicyConfig> = {
      name: "user-blocklist",
      onInteraction: (interaction) =>
        Effect.gen(function* () {
          const policy = yield* PolicyConfig;

          if (
            interaction.type !== InteractionType.enums.Ping &&
            interaction.user?.id === BigInt(policy.blockedUserId)
          ) {
            return IngressDecision.denyEphemeral("Blocked by ingress policy.");
          }

          return IngressDecision.allow({ tenant: policy.tenant });
        }),
    };

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [ping, approve],
        appLayer: Layer.succeed(PolicyConfig, {
          blockedUserId: "900000000000000999",
          tenant: "acme",
        }),
        ingressInterceptors: [blocker],
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, {
      ingressInterceptors: app.ingressInterceptors,
      defaultAllowedMentions: app.defaultAllowedMentions,
    });

    const runDispatch = (interaction: Interaction) =>
      Effect.runPromise(dispatcher.dispatch(interaction).pipe(Effect.provide(app.appLayer)));

    const blockedCommand = await runDispatch(makeSlashInteraction("ping", "900000000000000999"));
    expect(blockedCommand).toEqual(
      InteractionResponse.ephemeral({
        content: "Blocked by ingress policy.",
        allowedMentions: { parse: [] },
      }),
    );

    const blockedAuto = await runDispatch(
      makeAutocompleteInteraction("ping", "he", "900000000000000999"),
    );

    expect(blockedAuto).toEqual(InteractionResponse.autocomplete([]));

    const actionCustomId = await Effect.runPromise(approve.customId([]));

    const blockedAction = await runDispatch(
      makeButtonInteraction(actionCustomId, "900000000000000999"),
    );

    expect(blockedAction).toEqual(
      InteractionResponse.ephemeral({
        content: "Blocked by ingress policy.",
        allowedMentions: { parse: [] },
      }),
    );

    const blockedMalformedCustomId = await runDispatch(
      makeButtonInteraction("not-a-valid-conducord-custom-id", "900000000000000999"),
    );

    expect(blockedMalformedCustomId).toEqual(
      InteractionResponse.ephemeral({
        content: "Blocked by ingress policy.",
        allowedMentions: { parse: [] },
      }),
    );

    expect(await Effect.runPromise(Ref.get(sideEffects))).toEqual([]);
  });

  it("merges Allow.annotations from app and plugin interceptors and applies them via Effect.annotateLogs", async () => {
    const logCapture = makeLogCapture();

    const deferredCmd = Command.slash({
      name: "report",
      description: "Deferred report",
      ackPolicy: "Defer",
      handler: () =>
        Effect.gen(function* () {
          yield* Effect.logInfo("deferred-handler-log");
          const deferred = yield* DeferredResponder;
          yield* deferred.editReply("done");
        }),
    });

    const plugin = Plugin.make({
      name: "telemetry-ingress",
      ingressInterceptors: [
        {
          name: "plugin-tagger",
          onInteraction: () => Effect.succeed(IngressDecision.allow({ source: "plugin" })),
        },
      ],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [deferredCmd],
        plugins: [plugin],
        appLayer: Layer.empty,
        ingressInterceptors: [
          {
            name: "app-tagger",
            onInteraction: () => Effect.succeed(IngressDecision.allow({ env: "test" })),
          },
        ],
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, {
      ingressInterceptors: app.ingressInterceptors,
      followupAdapter: () => ({
        editReply: () => Effect.succeed(MOCK_MESSAGE),
        followup: () => Effect.succeed(MOCK_MESSAGE),
      }),
    });

    const dispatchWithFollowup = dispatcher.dispatchWithFollowup;
    expect(Predicate.isNotUndefined(dispatchWithFollowup)).toBe(true);

    if (Predicate.isNotUndefined(dispatchWithFollowup)) {
      await Effect.runPromise(
        Effect.gen(function* () {
          const result = yield* dispatchWithFollowup(makeSlashInteraction("report"));
          expect(Option.isSome(result.followup)).toBe(true);

          if (Option.isSome(result.followup)) {
            yield* result.followup.value;
          }
        }).pipe(Effect.provide(logCapture.layer)),
      );
    }

    const handlerLog = logCapture.captured.find(
      (entry) => entry.message === "deferred-handler-log",
    );

    expect(Predicate.isNotUndefined(handlerLog)).toBe(true);
    expect(handlerLog?.annotations["env"]).toBe("test");
    expect(handlerLog?.annotations["source"]).toBe("plugin");
  });

  it("runs onGatewayEvent interceptors before event fan-out, skipping handlers on Deny and annotating logs on Allow", async () => {
    const logCapture = makeLogCapture();
    const observedMessages = await Effect.runPromise(Ref.make<ReadonlyArray<string>>([]));
    const allowedHandled = await Effect.runPromise(Deferred.make<void>());

    const onMessage = Event.make({
      event: "MessageCreate",
      handler: (event) =>
        Effect.gen(function* () {
          yield* Effect.logInfo("gateway-event-handled");
          yield* Ref.update(observedMessages, (list) => [...list, event.data.content]);

          if (event.data.content === "allow-me") {
            yield* Deferred.succeed(allowedHandled, undefined);
          }
        }),
    });

    const gatewayFilter: IngressInterceptor = {
      name: "message-filter",
      onGatewayEvent: (event) => {
        if (Predicate.isTagged(event, "MessageCreate") && event.data.content === "drop-me") {
          return Effect.succeed(IngressDecision.deny());
        }

        return Effect.succeed(IngressDecision.allow({ ingress_checked: true }));
      },
    };

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [onMessage],
        appLayer: Layer.empty,
        ingressInterceptors: [gatewayFilter],
      }),
    );

    const runner = BotRunner.make(app);
    const mockGateway = await Effect.runPromise(makeMockGateway());
    const restLayer = makeMockRestLayer();

    await Effect.runPromise(
      Effect.gen(function* () {
        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(
            Effect.provide(Layer.mergeAll(mockGateway.layer, restLayer, logCapture.layer)),
          ),
        );

        yield* mockGateway.emitMessageCreate("drop-me");
        yield* mockGateway.emitMessageCreate("allow-me");

        yield* Deferred.await(allowedHandled);
        yield* Fiber.interrupt(runnerFiber);
      }),
    );

    expect(await Effect.runPromise(Ref.get(observedMessages))).toEqual(["allow-me"]);

    const eventLog = logCapture.captured.find((entry) => entry.message === "gateway-event-handled");
    expect(Predicate.isNotUndefined(eventLog)).toBe(true);
    expect(eventLog?.annotations["ingress_checked"]).toBe(true);
  });
});
