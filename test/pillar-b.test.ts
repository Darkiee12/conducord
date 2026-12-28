import { describe, expect, it } from "bun:test";
import {
  Cause,
  Context,
  Data,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import { ComponentType } from "effecord/model/message";
import {
  decodeGatewayEvent,
  type GatewayEvent,
  type GatewayEventTag,
} from "effecord/model/gateway";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import { DiscordRest, type CreateInteractionResponseBody } from "effecord/rest";
import { HttpEdge } from "../src/http/index";
import {
  Action,
  BotRunner,
  Command,
  CommandGroup,
  Conducord,
  InitialResponder,
  InteractionDispatcher,
  Invocation,
  Middleware,
  RouteMeta,
  RouteRegistry,
  SubcommandGroup,
} from "../src/index";

class DomainError extends Data.TaggedError("DomainError")<{
  readonly code: string;
}> {}

class UnhandledDomainError extends Data.TaggedError("UnhandledDomainError")<{
  readonly detail: string;
}> {}

class FormatPrefix extends Context.Service<FormatPrefix, { readonly prefix: string }>()(
  "test/pillar-b/FormatPrefix",
) {}

class AppStore extends Context.Service<AppStore, { readonly instanceId: number }>()(
  "test/pillar-b/AppStore",
) {}

class RestBackedNotifier extends Context.Service<
  RestBackedNotifier,
  { readonly describe: Effect.Effect<string> }
>()("test/pillar-b/RestBackedNotifier") {}

const decodeInteractionSync = Schema.decodeUnknownSync(Interaction);

const makeSlashInteraction = (name: string): Interaction =>
  decodeInteractionSync({
    id: "100000000000000101",
    application_id: "200000000000000101",
    type: InteractionType.enums.ApplicationCommand,
    token: "pillar-b-token",
    version: 1,
    data: {
      id: "300000000000000101",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

const makeSubcommandGroupInteraction = (
  groupName: string,
  subGroupName: string,
  leafName: string,
): Interaction =>
  decodeInteractionSync({
    id: "100000000000000102",
    application_id: "200000000000000102",
    type: InteractionType.enums.ApplicationCommand,
    token: "pillar-b-token",
    version: 1,
    data: {
      id: "300000000000000102",
      name: groupName,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: subGroupName,
          type: ApplicationCommandOptionType.enums.SubCommandGroup,
          options: [
            {
              name: leafName,
              type: ApplicationCommandOptionType.enums.SubCommand,
              options: [],
            },
          ],
        },
      ],
    },
  });

const makeSubcommandInteraction = (groupName: string, leafName: string): Interaction =>
  decodeInteractionSync({
    id: "100000000000000103",
    application_id: "200000000000000103",
    type: InteractionType.enums.ApplicationCommand,
    token: "pillar-b-token",
    version: 1,
    data: {
      id: "300000000000000103",
      name: groupName,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: leafName,
          type: ApplicationCommandOptionType.enums.SubCommand,
          options: [],
        },
      ],
    },
  });

const makeButtonInteraction = (customId: string): Interaction =>
  decodeInteractionSync({
    id: "100000000000000104",
    application_id: "200000000000000104",
    type: InteractionType.enums.MessageComponent,
    token: "pillar-b-token",
    version: 1,
    message: {
      id: "400000000000000104",
      channel_id: "500000000000000104",
      author: {
        id: "600000000000000104",
        username: "bot",
        discriminator: "0000",
        global_name: null,
        avatar: null,
      },
      content: "panel",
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
    },
    data: {
      custom_id: customId,
      component_type: ComponentType.enums.Button,
    },
  });

const makeSlashInteractionEvent = (name: string) =>
  decodeGatewayEvent("INTERACTION_CREATE", {
    id: "100000000000000201",
    application_id: "200000000000000201",
    type: InteractionType.enums.ApplicationCommand,
    token: "pillar-b-runner-token",
    version: 1,
    data: {
      id: "300000000000000201",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("pillar-b-test-token")).pipe(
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

const extractReplyContent = (response: CreateInteractionResponseBody): string | undefined => {
  if (response.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
    return response.data.content;
  }

  return undefined;
};

describe("Pillar B.1: Typed routeMeta bag", () => {
  it("merges routeMeta outer-to-inner across CommandGroup, SubcommandGroup, and leaf, and exposes it to middleware, ackPolicy, handler, and onError", async () => {
    const GroupOnlyKey = RouteMeta.key<string>("test/group-only");
    const TierKey = RouteMeta.key<"free" | "pro" | "enterprise">("test/tier");
    const LeafOnlyKey = RouteMeta.key<number>("test/leaf-only");
    const MissingKey = RouteMeta.key<boolean>("test/missing");

    const observed: Array<string> = [];

    const preAckReader = Middleware.make<never>({
      name: "pre-ack-reader",
      phase: "pre-ack",
      run: (invocation, next) =>
        Effect.gen(function* () {
          const tier = Invocation.metaOrElse(invocation, TierKey, "free");
          observed.push(`pre:${tier}`);

          return yield* next;
        }),
    });

    const postAckReader = Middleware.make<never>({
      name: "post-ack-reader",
      phase: "post-ack",
      run: (invocation, next) =>
        Effect.gen(function* () {
          const groupTag = Option.getOrElse(
            Invocation.meta(invocation, GroupOnlyKey),
            () => "none",
          );

          observed.push(`post:${groupTag}`);

          return yield* next;
        }),
    });

    const leaf = Command.subcommand({
      name: "deploy",
      description: "Deploy with overridden routeMeta",
      routeMeta: [RouteMeta.entry(TierKey, "enterprise"), RouteMeta.entry(LeafOnlyKey, 42)],
      ackPolicy: (invocation) => {
        const tier = Invocation.metaOrElse(invocation, TierKey, "free");
        observed.push(`ack:${tier}`);

        return Effect.succeed("Immediate" as const);
      },
      handler: ({ invocation }) =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          const groupTag = Option.getOrElse(
            Invocation.meta(invocation, GroupOnlyKey),
            () => "none",
          );

          const tier = Invocation.metaOrElse(invocation, TierKey, "free");
          const leafNum = Invocation.metaOrElse(invocation, LeafOnlyKey, 0);
          const missing = Invocation.meta(invocation, MissingKey);
          const missingFallback = Invocation.metaOrElse(invocation, MissingKey, true);

          yield* responder.reply(
            `${groupTag}|${tier}|${String(leafNum)}|${String(Option.isNone(missing))}|${String(missingFallback)}`,
          );
        }),
    });

    const subGroup = SubcommandGroup.make({
      name: "ops",
      description: "Ops commands",
      routeMeta: [RouteMeta.entry(TierKey, "pro")],
      subcommands: [leaf],
    });

    const group = CommandGroup.make({
      name: "admin",
      description: "Admin commands",
      middleware: [preAckReader, postAckReader],
      routeMeta: [RouteMeta.entry(GroupOnlyKey, "admin-root"), RouteMeta.entry(TierKey, "free")],
      subcommands: [subGroup],
    });

    const registry = await Effect.runPromise(RouteRegistry.make([group]));
    const dispatcher = InteractionDispatcher.make(registry);

    const response = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandGroupInteraction("admin", "ops", "deploy")),
    );

    expect(extractReplyContent(response)).toBe("admin-root|enterprise|42|true|true");
    expect(observed).toEqual(["pre:enterprise", "ack:enterprise", "post:admin-root"]);
  });

  it("supports routeMeta on Command.slash, Action.button, and CommandGroup.meta", async () => {
    const FeatureKey = RouteMeta.key<string>("test/feature");

    const slashCmd = Command.slash({
      name: "status",
      description: "Status command",
      routeMeta: [RouteMeta.entry(FeatureKey, "slash-status")],
      handler: ({ invocation }) =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply(Invocation.metaOrElse(invocation, FeatureKey, "missing"));
        }),
    });

    const buttonAction = Action.button({
      id: "meta_btn",
      ackPolicy: "Immediate",
      routeMeta: [RouteMeta.entry(FeatureKey, "button-meta")],
      handler: ({ invocation }) =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply(Invocation.metaOrElse(invocation, FeatureKey, "missing"));
        }),
    });

    const groupMeta = CommandGroup.meta({
      description: "Meta-configured group",
      routeMeta: [RouteMeta.entry(FeatureKey, "from-group-meta")],
    });

    const billingInfo = Command.subcommand({
      name: "info",
      description: "Billing info",
      handler: ({ invocation }) =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply(Invocation.metaOrElse(invocation, FeatureKey, "missing"));
        }),
    });

    const metaGroup = CommandGroup.make({
      name: "billing",
      meta: groupMeta,
      subcommands: [billingInfo],
    });

    const registry = await Effect.runPromise(
      RouteRegistry.make([slashCmd, buttonAction, metaGroup]),
    );

    const dispatcher = InteractionDispatcher.make(registry);

    const slashResp = await Effect.runPromise(dispatcher.dispatch(makeSlashInteraction("status")));

    expect(extractReplyContent(slashResp)).toBe("slash-status");

    const buttonResp = await Effect.runPromise(
      dispatcher.dispatch(
        makeButtonInteraction(await Effect.runPromise(buttonAction.customId([]))),
      ),
    );

    expect(extractReplyContent(buttonResp)).toBe("button-meta");

    const groupResp = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandInteraction("billing", "info")),
    );

    expect(extractReplyContent(groupResp)).toBe("from-group-meta");
  });
});

describe("Pillar B.2: Per-group & leaf onError with fallthrough", () => {
  it("walks leaf -> SubcommandGroup -> CommandGroup -> app onError -> built-in default via context.fallback()", async () => {
    const trace: Array<string> = [];
    const ScopeKey = RouteMeta.key<string>("test/err-scope");

    const makeLeaf = (
      name: "hit_leaf" | "hit_sub" | "hit_group" | "hit_app" | "hit_default",
      errorCode: string,
    ) =>
      Command.bindName(
        Command.subcommand({
          description: "Chain test leaf",
          routeMeta: [RouteMeta.entry(ScopeKey, `leaf:${name}`)],
          onError: (ctx) => {
            trace.push(`leaf:${name}`);
            const err = Cause.squash(ctx.cause);

            if (err instanceof DomainError && err.code === "LEAF") {
              const scope = Option.flatMap(ctx.invocation, (inv) => Invocation.meta(inv, ScopeKey));

              return `handled-by-leaf:${Option.getOrElse(scope, () => "none")}`;
            }

            return ctx.fallback();
          },
          handler: () =>
            Effect.fail(
              errorCode === "UNHANDLED"
                ? new UnhandledDomainError({ detail: "boom" })
                : new DomainError({ code: errorCode }),
            ),
        }),
        name,
      );

    const subGroup = SubcommandGroup.make({
      name: "sub",
      description: "Subgroup",
      onError: (ctx) => {
        trace.push("subgroup");
        const err = Cause.squash(ctx.cause);

        if (err instanceof DomainError && err.code === "SUB") {
          return "handled-by-subgroup";
        }

        return ctx.fallback();
      },
      subcommands: [
        makeLeaf("hit_leaf", "LEAF"),
        makeLeaf("hit_sub", "SUB"),
        makeLeaf("hit_group", "GROUP"),
        makeLeaf("hit_app", "APP"),
        makeLeaf("hit_default", "UNHANDLED"),
      ],
    });

    const group = CommandGroup.make({
      name: "chain",
      description: "Chain group",
      onError: (ctx) => {
        trace.push("group");
        const err = Cause.squash(ctx.cause);

        if (err instanceof DomainError && err.code === "GROUP") {
          return "handled-by-group";
        }

        return ctx.fallback();
      },
      subcommands: [subGroup],
    });

    const registry = await Effect.runPromise(RouteRegistry.make([group]));

    const dispatcher = InteractionDispatcher.make(registry, {
      onError: (ctx) => {
        trace.push("app");
        const err = Cause.squash(ctx.cause);

        if (err instanceof DomainError && err.code === "APP") {
          return "handled-by-app";
        }

        return ctx.fallback();
      },
    });

    trace.length = 0;

    const rLeaf = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandGroupInteraction("chain", "sub", "hit_leaf")),
    );

    expect(extractReplyContent(rLeaf)).toBe("handled-by-leaf:leaf:hit_leaf");
    expect(trace).toEqual(["leaf:hit_leaf"]);

    trace.length = 0;

    const rSub = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandGroupInteraction("chain", "sub", "hit_sub")),
    );

    expect(extractReplyContent(rSub)).toBe("handled-by-subgroup");
    expect(trace).toEqual(["leaf:hit_sub", "subgroup"]);

    trace.length = 0;

    const rGroup = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandGroupInteraction("chain", "sub", "hit_group")),
    );

    expect(extractReplyContent(rGroup)).toBe("handled-by-group");
    expect(trace).toEqual(["leaf:hit_group", "subgroup", "group"]);

    trace.length = 0;

    const rApp = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandGroupInteraction("chain", "sub", "hit_app")),
    );

    expect(extractReplyContent(rApp)).toBe("handled-by-app");
    expect(trace).toEqual(["leaf:hit_app", "subgroup", "group", "app"]);

    trace.length = 0;

    const rDefault = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandGroupInteraction("chain", "sub", "hit_default")),
    );

    expect(extractReplyContent(rDefault)).toContain("Something went wrong");
    expect(trace).toEqual(["leaf:hit_default", "subgroup", "group", "app"]);
  });

  it("propagates ErrR service requirements from group/leaf/action onError and runs Effect-returning formatters", async () => {
    const groupMeta = CommandGroup.meta({
      description: "Group with service-dependent onError",
      onError: (ctx) =>
        Effect.gen(function* () {
          const { prefix } = yield* FormatPrefix;
          const err = Cause.squash(ctx.cause);

          return err instanceof DomainError ? `${prefix}:${err.code}` : ctx.fallback();
        }),
    });

    const failSub = Command.subcommand({
      name: "fail",
      description: "Fails with DomainError",
      handler: () => Effect.fail(new DomainError({ code: "E42" })),
    });

    const group = CommandGroup.make({
      name: "svc",
      meta: groupMeta,
      subcommands: [failSub],
    });

    const btn = Action.button({
      id: "err_btn",
      ackPolicy: "Immediate",
      onError: () =>
        Effect.gen(function* () {
          const { prefix } = yield* FormatPrefix;

          return `${prefix}:button-handled`;
        }),
      handler: () => Effect.fail(new DomainError({ code: "BTN" })),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([group, btn]));
    const dispatcher = InteractionDispatcher.make(registry);

    const groupResp = await Effect.runPromise(
      dispatcher
        .dispatch(makeSubcommandInteraction("svc", "fail"))
        .pipe(Effect.provideService(FormatPrefix, { prefix: "FMT" })),
    );

    expect(extractReplyContent(groupResp)).toBe("FMT:E42");

    const btnResp = await Effect.runPromise(
      dispatcher
        .dispatch(makeButtonInteraction(await Effect.runPromise(btn.customId([]))))
        .pipe(Effect.provideService(FormatPrefix, { prefix: "FMT" })),
    );

    expect(extractReplyContent(btnResp)).toBe("FMT:button-handled");
  });
});

describe("Pillar B.3: runtimeLayer hook for DiscordRest-dependent services", () => {
  it("composes runtimeLayer with appLayer and DiscordRest in BotRunner using one shared memoMap", async () => {
    let appStoreBuilds = 0;

    const appLayer = Layer.effect(
      AppStore,
      Effect.sync(() => {
        appStoreBuilds += 1;

        return { instanceId: appStoreBuilds };
      }),
    );

    const runtimeLayer = Layer.effect(
      RestBackedNotifier,
      Effect.gen(function* () {
        const store = yield* AppStore;
        const rest = yield* DiscordRest;
        const hasRest = Predicate.isObject(rest.oauth2);

        return {
          describe: Effect.succeed(`store#${String(store.instanceId)}:rest=${String(hasRest)}`),
        };
      }),
    );

    const observed = await Effect.runPromise(Deferred.make<string>());

    const notifyCmd = Command.slash({
      name: "notify",
      description: "Uses both AppStore and RestBackedNotifier",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const store = yield* AppStore;
          const notifier = yield* RestBackedNotifier;
          const responder = yield* InitialResponder;
          const desc = yield* notifier.describe;
          const summary = `route#${String(store.instanceId)}|${desc}`;
          yield* Deferred.succeed(observed, summary);
          yield* responder.reply(summary);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [notifyCmd],
        appLayer,
        runtimeLayer,
      }),
    );

    const runner = BotRunner.make(app, { shutdownDrainTimeout: "50 millis" });

    const typedStart: Effect.Effect<void, never, DiscordGateway | DiscordRest> = runner.start;

    await Effect.runPromise(
      Effect.gen(function* () {
        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const mockEnv = Layer.merge(makeMockGatewayLayer(eventsQueue), makeMockRestLayer());

        const runnerFiber = yield* Effect.forkChild(typedStart.pipe(Effect.provide(mockEnv)));

        const event = yield* makeSlashInteractionEvent("notify");
        yield* Queue.offer(eventsQueue, event);

        const result = yield* Deferred.await(observed);
        expect(result).toBe("route#1|store#1:rest=true");
        expect(appStoreBuilds).toBe(1);

        yield* Fiber.interrupt(runnerFiber);
      }),
    );
  });

  it("allows HttpEdge.fromApp to mount a ConducordApp that defines runtimeLayer without requiring DiscordRest", async () => {
    const healthCmd = Command.slash({
      name: "ping",
      description: "Simple ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          yield* responder.reply("pong");
        }),
    });

    const runtimeLayer = Layer.effect(
      RestBackedNotifier,
      Effect.gen(function* () {
        yield* DiscordRest;

        return { describe: Effect.succeed("gateway-only") };
      }),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [healthCmd],
        appLayer: Layer.empty,
        runtimeLayer,
      }),
    );

    const edge = HttpEdge.fromApp(app, {
      publicKey: "00".repeat(32),
    });

    expect(Predicate.isFunction(edge.fetch)).toBe(true);
    await edge.dispose();
  });
});
