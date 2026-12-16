import { MOCK_MESSAGE } from "./helpers/mock-message";
import { describe, expect, it } from "bun:test";
import { Cause, Context, Effect, Exit, FiberSet, Layer, Option, Ref, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Rpc, RpcGroup } from "effect/rpc";
import { GatewayIntentBitSet } from "effecord/model/gateway";
import {
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import {
  Action,
  Command,
  Conducord,
  CustomId,
  AllowedMentionsPolicy,
  DEFAULT_ALLOWED_MENTIONS,
  DeferredResponder,
  InitialResponder,
  InteractionDispatcher,
  Plugin,
  PluginCollisionError,
  RouteCollisionError,
  StaleInteractionError,
  type AckPolicyViolationError,
  type AnyBotRoute,
  type ResponderError,
} from "../src/index";
import { CloudflareEnv, HttpEdge } from "../src/http/index";
import { HmrRunner } from "../src/cli/hmr";

const decodeInteraction = Schema.decodeUnknownSync(Interaction);

const baseMessage = {
  id: "600000000000000010",
  channel_id: "700000000000000010",
  author: {
    id: "100000000000000010",
    username: "bot",
    discriminator: "0",
    avatar: null,
    global_name: null,
  },
  content: "hello",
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
};

const makeButtonInteraction = (customId: string): Interaction =>
  decodeInteraction({
    id: "200000000000000010",
    application_id: "300000000000000010",
    type: InteractionType.enums.MessageComponent,
    token: "tok",
    version: 1,
    data: {
      custom_id: customId,
      component_type: 2,
    },
    message: baseMessage,
  });

const makeStringSelectInteraction = (
  customId: string,
  values: ReadonlyArray<string>,
): Interaction =>
  decodeInteraction({
    id: "200000000000000011",
    application_id: "300000000000000010",
    type: InteractionType.enums.MessageComponent,
    token: "tok",
    version: 1,
    data: {
      custom_id: customId,
      component_type: 3,
      values,
    },
    message: baseMessage,
  });

const makeModalInteraction = (
  customId: string,
  textValues: ReadonlyArray<readonly [string, string]>,
): Interaction =>
  decodeInteraction({
    id: "200000000000000012",
    application_id: "300000000000000010",
    type: InteractionType.enums.ModalSubmit,
    token: "tok",
    version: 1,
    data: {
      custom_id: customId,
      components: textValues.map(([fieldId, value]) => ({
        type: 1,
        components: [
          {
            type: 4,
            custom_id: fieldId,
            value,
          },
        ],
      })),
    },
  });

const makeUserMenuInteraction = (withResolved: boolean): Interaction => {
  if (withResolved) {
    return decodeInteraction({
      id: "200000000000000013",
      application_id: "300000000000000010",
      type: InteractionType.enums.ApplicationCommand,
      token: "tok",
      version: 1,
      data: {
        id: "400000000000000013",
        name: "Inspect User",
        type: ApplicationCommandType.enums.User,
        target_id: "888000000000000001",
        resolved: {
          users: {
            "888000000000000001": {
              id: "888000000000000001",
              username: "alice",
              discriminator: "0",
              avatar: null,
              global_name: null,
            },
          },
        },
      },
    });
  }

  return decodeInteraction({
    id: "200000000000000013",
    application_id: "300000000000000010",
    type: InteractionType.enums.ApplicationCommand,
    token: "tok",
    version: 1,
    data: {
      id: "400000000000000013",
      name: "Inspect User",
      type: ApplicationCommandType.enums.User,
      target_id: "888000000000000001",
    },
  });
};

const EnvSchema = Schema.Struct({
  TAG: Schema.String,
});

const decodeEnvTag = Schema.decodeUnknownOption(EnvSchema);

describe("v0.4.0 Track 1: Action split, Context Menu targets, defaultAllowedMentions", () => {
  it("dispatches Action.select values, Action.modal fields + DeferEphemeral default, and StaleInteractionError on mismatch", async () => {
    const receivedSelectValues: Array<ReadonlyArray<string>> = [];
    const receivedReasons: Array<string> = [];
    const staleErrors: Array<StaleInteractionError> = [];

    const selectAction = Action.select({
      id: "pick-role",
      kind: "string",
      ackPolicy: "Immediate",
      handler: ({ values }) =>
        Effect.gen(function* () {
          receivedSelectValues.push(values);
          const responder = yield* InitialResponder;

          yield* responder.reply(`Picked ${values.join(",")}`);
        }),
    });

    const modalAction = Action.modal({
      id: "ban-modal",
      fields: ["reason"] as const,
      handler: ({ fields }) =>
        Effect.gen(function* () {
          receivedReasons.push(fields.reason);
          const deferred = yield* DeferredResponder;

          yield* deferred.editReply(`Reason: ${fields.reason}`);
        }),
    });

    expect(modalAction.fields.reason).toBe("reason");

    const routes: ReadonlyArray<AnyBotRoute<AckPolicyViolationError | ResponderError>> = [
      selectAction,
      modalAction,
    ];

    const app = await Effect.runPromise(
      Conducord.make({
        routes,
        appLayer: Layer.empty,
        onError: ({ cause }) => {
          const err = Cause.squash(cause);

          if (err instanceof StaleInteractionError) {
            staleErrors.push(err);
          }

          return { content: "stale-handled" };
        },
      }),
    );

    const dispatcherOptions = Option.isSome(app.onError)
      ? {
          onError: app.onError.value,
          defaultAllowedMentions: app.defaultAllowedMentions,
          followupAdapter: () => ({
            editReply: () => Effect.succeed(MOCK_MESSAGE),
            followup: () => Effect.succeed(MOCK_MESSAGE),
          }),
        }
      : {
          defaultAllowedMentions: app.defaultAllowedMentions,
          followupAdapter: () => ({
            editReply: () => Effect.succeed(MOCK_MESSAGE),
            followup: () => Effect.succeed(MOCK_MESSAGE),
          }),
        };

    const dispatcher = InteractionDispatcher.make(app.registry, dispatcherOptions);

    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const selectId = await Effect.runPromise(selectAction.customId([]));

    const selectRes = await Effect.runPromise(
      dispatch(makeStringSelectInteraction(selectId, ["opt-a", "opt-b"])),
    );

    expect(receivedSelectValues).toEqual([["opt-a", "opt-b"]]);
    expect(selectRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    const modalId = await Effect.runPromise(modalAction.customId([]));

    const modalRes = await Effect.runPromise(
      dispatch(makeModalInteraction(modalId, [["reason", "spamming"]])),
    );

    expect(modalRes.body.type).toBe(InteractionCallbackType.enums.DeferredChannelMessageWithSource);

    if (Option.isSome(modalRes.followup)) {
      await Effect.runPromise(modalRes.followup.value);
    }

    expect(receivedReasons).toEqual(["spamming"]);

    const mismatchRes = await Effect.runPromise(dispatch(makeButtonInteraction(selectId)));

    expect(staleErrors.length).toBe(1);
    expect(mismatchRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (mismatchRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(mismatchRes.body.data.content).toBe("stale-handled");
    }
  });

  it("resolves targetUser on UserMenuInvocation and routes MissingCommandTargetError through onError", async () => {
    const seenUsernames: Array<string> = [];
    const missingErrors: Array<unknown> = [];

    const userCmd = Command.userMenu({
      name: "Inspect User",
      handler: ({ invocation }) =>
        Effect.gen(function* () {
          seenUsernames.push(invocation.targetUser.username);
          const responder = yield* InitialResponder;

          yield* responder.reply(`Target: ${invocation.targetUser.username}`);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [userCmd],
        appLayer: Layer.empty,
        onError: ({ cause }) => {
          missingErrors.push(Cause.squash(cause));

          return { content: "missing-target-handled" };
        },
      }),
    );

    const dispatcher = InteractionDispatcher.make(
      app.registry,
      Option.isSome(app.onError) ? { onError: app.onError.value } : {},
    );

    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const okRes = await Effect.runPromise(dispatch(makeUserMenuInteraction(true)));

    expect(seenUsernames).toEqual(["alice"]);

    if (okRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(okRes.body.data.content).toBe("Target: alice");
    }

    const missingRes = await Effect.runPromise(dispatch(makeUserMenuInteraction(false)));

    expect(missingErrors.length).toBe(1);

    if (missingRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(missingRes.body.data.content).toBe("missing-target-handled");
    }
  });

  it("applies AllowedMentionsPolicy.None() ({ parse: [] }) by default and allows Unrestricted opt-out", async () => {
    const cmd = Command.slash({
      name: "say",
      description: "Echo",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("@everyone hello");
        }),
    });

    const defaultApp = await Effect.runPromise(
      Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
      }),
    );

    expect(defaultApp.defaultAllowedMentions).toEqual(AllowedMentionsPolicy.None());
    expect(DEFAULT_ALLOWED_MENTIONS).toEqual({ parse: [] });

    const defaultDispatcher = InteractionDispatcher.make(defaultApp.registry, {
      defaultAllowedMentions: defaultApp.defaultAllowedMentions,
    });

    const defaultDispatch = Option.getOrThrow(
      Option.fromUndefinedOr(defaultDispatcher.dispatchWithFollowup),
    );

    const slashInteraction = decodeInteraction({
      id: "200000000000000099",
      application_id: "300000000000000010",
      type: InteractionType.enums.ApplicationCommand,
      token: "tok",
      version: 1,
      data: {
        id: "400000000000000099",
        name: "say",
        type: ApplicationCommandType.enums.ChatInput,
      },
    });

    const defaultRes = await Effect.runPromise(defaultDispatch(slashInteraction));

    if (defaultRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(defaultRes.body.data.allowedMentions).toEqual({ parse: [] });
    }

    const optOutApp = await Effect.runPromise(
      Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
        defaultAllowedMentions: AllowedMentionsPolicy.Unrestricted(),
      }),
    );

    expect(optOutApp.defaultAllowedMentions).toEqual(AllowedMentionsPolicy.Unrestricted());

    const optOutDispatcher = InteractionDispatcher.make(optOutApp.registry, {
      defaultAllowedMentions: optOutApp.defaultAllowedMentions,
    });

    const optOutDispatch = Option.getOrThrow(
      Option.fromUndefinedOr(optOutDispatcher.dispatchWithFollowup),
    );

    const optOutRes = await Effect.runPromise(optOutDispatch(slashInteraction));

    if (optOutRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(optOutRes.body.data.allowedMentions).toBeUndefined();
    }
  });
});

describe("v0.4.0 Track 2: Full-Stack Plugin.make & HttpEdge.fromApp", () => {
  it("shares one Layer.MemoMap across Discord and HTTP/RPC, forwards CloudflareEnv, and rejects collisions", async () => {
    let initCount = 0;

    class SharedService extends Context.Service<SharedService, { readonly id: number }>()(
      "test/SharedService",
    ) {}

    const SharedLayer = Layer.effect(
      SharedService,
      Effect.sync(() => {
        initCount += 1;

        return { id: initCount };
      }),
    );

    const HealthRoute = HttpRouter.route(
      "GET",
      "/api/health",
      Effect.gen(function* () {
        const shared = yield* SharedService;
        const env = yield* CloudflareEnv;
        const parsedEnv = decodeEnvTag(env);
        const envTag = Option.isSome(parsedEnv) ? parsedEnv.value.TAG : "none";

        return HttpServerResponse.jsonUnsafe({
          ok: true,
          initId: shared.id,
          envTag,
        });
      }),
    );

    const PingRpc = Rpc.make("Ping", {
      payload: Schema.Struct({ msg: Schema.String }),
      success: Schema.Struct({ echo: Schema.String }),
    });

    const PingGroup = RpcGroup.make(PingRpc);

    const PingHandlers = PingGroup.toLayer({
      Ping: ({ msg }) => Effect.succeed({ echo: msg }),
    });

    const apiPlugin = Plugin.make({
      name: "api",
      layer: Layer.merge(SharedLayer, PingHandlers),
      rpcGroup: PingGroup,
      rawRoutes: [HealthRoute],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [apiPlugin],
        appLayer: Layer.empty,
      }),
    );

    const edge = HttpEdge.fromApp(app, {
      publicKey: "00".repeat(32),
      interactionsPath: "/interactions",
      rpcPath: "/api/rpc",
    });

    await edge.ready();

    const healthRes = await edge.fetch(new Request("https://bot.test/api/health"), {
      TAG: "worker-env",
    });

    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ ok: true, initId: 1, envTag: "worker-env" });

    const nonPostInteractions = await edge.fetch(
      new Request("https://bot.test/interactions", { method: "GET" }),
      { TAG: "worker-env" },
    );

    expect(nonPostInteractions.status).toBe(405);
    expect(initCount).toBe(1);

    await edge.dispose();

    expect(() =>
      HttpEdge.fromApp(app, {
        publicKey: "00".repeat(32),
        interactionsPath: "/api/health",
      }),
    ).toThrow(RouteCollisionError);

    const dupPlugin = Plugin.make({
      name: "api-dup",
      rpcGroup: PingGroup,
    });

    const collisionExit = await Effect.runPromiseExit(
      Conducord.make({
        routes: [],
        plugins: [apiPlugin, dupPlugin],
        appLayer: Layer.empty,
      }),
    );

    expect(Exit.isFailure(collisionExit)).toBe(true);

    if (Exit.isFailure(collisionExit)) {
      expect(Cause.squash(collisionExit.cause)).toBeInstanceOf(PluginCollisionError);
    }
  });
});

describe("v0.4.0 Track 3: HMR Generation Lifecycle & Intent Checks", () => {
  it("detects missing intents for registered events and swaps generations cleanly", async () => {
    const warnings = HmrRunner.checkMissingEventIntents(
      ["MessageCreate", "GuildMemberAdd", "GuildCreate"],
      GatewayIntentBitSet.of("Guilds"),
    );

    expect(warnings.map((w) => w.event)).toEqual(["MessageCreate", "GuildMemberAdd"]);

    const closedGenerations: Array<number> = [];

    const makeScopedApp = (genNum: number) =>
      Effect.runPromise(
        Conducord.make({
          routes: [],
          appLayer: Layer.effectDiscard(
            Effect.acquireRelease(Effect.void, () =>
              Effect.sync(() => {
                closedGenerations.push(genNum);
              }),
            ),
          ),
        }),
      );

    const app1 = await makeScopedApp(1);
    const app2 = await makeScopedApp(2);

    const gen1 = await Effect.runPromise(HmrRunner.buildGeneration(1, app1));
    const genRef = Ref.makeUnsafe(gen1);

    await Effect.runPromise(FiberSet.run(gen1.fiberSet)(Effect.sleep("10 millis")));

    const gen2 = await Effect.runPromise(HmrRunner.reloadGeneration(genRef, app2, 1_000));

    expect(gen2.id).toBe(2);
    expect(closedGenerations).toEqual([1]);

    await Effect.runPromise(HmrRunner.drainAndCloseGeneration(gen2, 1_000));
    expect(closedGenerations).toEqual([1, 2]);
  });

  it("keeps CustomId unsafe constructors zero-overhead at runtime", () => {
    expect(String(CustomId.unsafeButton("c1:btn"))).toBe("c1:btn");
    expect(String(CustomId.unsafeSelect<"string">("c1:sel"))).toBe("c1:sel");
    expect(String(CustomId.unsafeModal("c1:mod"))).toBe("c1:mod");
  });
});
