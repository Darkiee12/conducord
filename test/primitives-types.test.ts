import { MOCK_MESSAGE } from "./helpers/mock-message";
import { describe, expect, it } from "bun:test";
import { Context, Data, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import {
  Action,
  Command,
  CommandOption,
  Conducord,
  CustomId,
  DeferredResponder,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  Plugin,
  RouteRegistry,
  SnowflakeBase62,
  type AckPolicyViolationError,
  type AnyBotRoute,
  type CommandRouteDefinition,
  type FollowupAdapter,
  type ResponderError,
} from "../src/index";
import { Button, StringSelect } from "../src/ui/index";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeSlashInteraction = (name: string): Interaction =>
  decodeInteraction({
    id: "100000000000000001",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-interaction-token",
    version: 1,
    data: {
      id: "300000000000000003",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

const makeComponentInteraction = (customId: string): Interaction =>
  decodeInteraction({
    id: "100000000000000002",
    application_id: "200000000000000002",
    type: InteractionType.enums.MessageComponent,
    token: "test-component-token",
    version: 1,
    message: {
      id: "400000000000000004",
      channel_id: "500000000000000005",
      author: {
        id: "600000000000000006",
        username: "conducord",
        discriminator: "0",
        avatar: null,
        global_name: null,
      },
      content: "card",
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
      component_type: 2,
    },
  });

class AuthSession extends Context.Service<AuthSession, { readonly userId: string }>()(
  "test/AuthSession",
) {}

class GuildSettings extends Context.Service<GuildSettings, { readonly locale: string }>()(
  "test/GuildSettings",
) {}

class AuthError extends Data.TaggedError("AuthError")<{
  readonly reason: string;
}> {}

class SettingsError extends Data.TaggedError("SettingsError")<{
  readonly reason: string;
}> {}

describe("primitives type safety", () => {
  it("preserves exact tuple arity and per-position types in Action.button customId and handler", async () => {
    const captured: Array<{ readonly snowflake: string; readonly count: number }> = [];

    const adapter: FollowupAdapter = {
      editReply: () => Effect.succeed(MOCK_MESSAGE),
      followup: () => Effect.succeed(MOCK_MESSAGE),
    };

    const action = Action.button({
      id: "review",
      params: [SnowflakeBase62, Schema.FiniteFromString],
      ackPolicy: "DeferUpdate",
      handler: ({ params }) =>
        Effect.gen(function* () {
          const [snowflake, count] = params;
          const exactSnowflake: string = snowflake;
          const exactCount: number = count;
          const deferred = yield* DeferredResponder;

          captured.push({ snowflake: exactSnowflake, count: exactCount });
          yield* deferred.editReply(`reviewed:${exactSnowflake}:${String(exactCount + 1)}`);
        }),
    });

    const route: AnyBotRoute<ResponderError> = action;
    const targetSnowflake = "123456789012345678";
    const customId = await Effect.runPromise(action.customId([targetSnowflake, 42]));

    const registry = await Effect.runPromise(RouteRegistry.make([route]));

    const dispatcher = InteractionDispatcher.make(registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = Option.fromUndefinedOr(dispatcher.dispatchWithFollowup);

    if (Option.isSome(dispatchWithFollowup)) {
      const result = await Effect.runPromise(
        dispatchWithFollowup.value(makeComponentInteraction(customId)),
      );

      expect(result.body.type).toBe(InteractionCallbackType.enums.DeferredUpdateMessage);

      if (Option.isSome(result.followup)) {
        await Effect.runPromise(result.followup.value);
      }
    }

    expect(captured).toEqual([{ snowflake: targetSnowflake, count: 42 }]);
  });

  it("supports heterogeneous middleware tuples providing distinct services and removes both from outer R", async () => {
    const trace: Array<string> = [];

    const authMiddleware = Middleware.make<AuthSession, AuthError>({
      name: "auth",
      run: (_ctx, next) => next.pipe(Effect.provideService(AuthSession, { userId: "user-99" })),
    });

    const guildSettingsMiddleware = Middleware.make<GuildSettings, SettingsError>({
      name: "guild-settings",
      run: (_ctx, next) => next.pipe(Effect.provideService(GuildSettings, { locale: "en-US" })),
    });

    const command = Command.slash({
      name: "profile",
      description: "Read auth session and guild settings",
      ackPolicy: "Immediate",
      middleware: [authMiddleware, guildSettingsMiddleware],
      handler: () =>
        Effect.gen(function* () {
          const auth = yield* AuthSession;
          const settings = yield* GuildSettings;
          const responder = yield* InitialResponder;

          trace.push(`${auth.userId}:${settings.locale}`);
          yield* responder.reply(`ok:${auth.userId}:${settings.locale}`);
        }),
    });

    const zeroReqRoute: CommandRouteDefinition<
      AckPolicyViolationError | AuthError | SettingsError,
      never
    > = command;

    const registry = await Effect.runPromise(RouteRegistry.make([zeroReqRoute]));
    const dispatcher = InteractionDispatcher.make(registry);

    await Effect.runPromise(
      dispatcher.dispatch(makeSlashInteraction("profile")).pipe(Effect.provide(Layer.empty)),
    );

    expect(trace).toEqual(["user-99:en-US"]);
  });

  it("enforces branded CustomId kinds, trigger-narrowed context menu invocations, and phantom-spec Plugin HTTP inference", async () => {
    const buttonId = CustomId.unsafeButton("c1:btn");
    const selectId = CustomId.unsafeSelect<"string">("c1:sel");

    const okButton = Button({ label: "OK", customId: buttonId });

    const okSelect = StringSelect({
      customId: selectId,
      options: [{ label: "A", value: "a" }],
    });

    expect(okButton._tag).toBe("Button");
    expect(okSelect._tag).toBe("StringSelect");

    const typeChecksOnly = () => {
      // @ts-expect-error raw strings are rejected by branded ButtonCustomId
      Button({ label: "Bad", customId: "c1:raw" });

      // @ts-expect-error SelectCustomId cannot be passed to Button
      Button({ label: "Bad", customId: selectId });

      // @ts-expect-error ButtonCustomId cannot be passed to StringSelect
      StringSelect({ customId: buttonId, options: [{ label: "A", value: "a" }] });

      Command.userMenu({
        name: "Inspect User",
        handler: ({ invocation }) => {
          const username: string = invocation.targetUser.username;

          // @ts-expect-error targetMessage does not exist on UserMenuInvocation
          return Effect.log(username, invocation.targetMessage);
        },
      });
    };

    expect(typeChecksOnly).toBeDefined();

    const httpPlugin = Plugin.make({
      name: "type-check-http",
      rawRoutes: [HttpRouter.route("GET", "/typecheck", HttpServerResponse.text("ok"))],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [httpPlugin],
        appLayer: Layer.empty,
      }),
    );

    expect(app.rawRoutes.length).toBe(1);
  });

  it("narrows CommandOption string/integer/number choices to literal unions with empty-choices fallback", async () => {
    const captured: Array<unknown> = [];

    const cmd = Command.slash({
      name: "choose",
      description: "Test const-narrowed choices",
      options: {
        mode: CommandOption.string({
          description: "Mode",
          required: true,
          choices: [
            { name: "Fast", value: "fast" },
            { name: "Accurate", value: "accurate" },
          ],
        }),
        opt_mode: CommandOption.string({
          description: "Optional mode",
          required: false,
          choices: [
            { name: "Alpha", value: "alpha" },
            { name: "Beta", value: "beta" },
          ],
        }),
        tier: CommandOption.integer({
          description: "Tier",
          required: true,
          choices: [
            { name: "One", value: 1 },
            { name: "Two", value: 2 },
          ],
        }),
        opt_tier: CommandOption.integer({
          description: "Optional tier",
          choices: [
            { name: "Ten", value: 10 },
            { name: "Twenty", value: 20 },
          ],
        }),
        ratio: CommandOption.number({
          description: "Ratio",
          required: true,
          choices: [
            { name: "Half", value: 0.5 },
            { name: "Full", value: 1.5 },
          ],
        }),
        opt_ratio: CommandOption.number({
          description: "Optional ratio",
          choices: [{ name: "Quarter", value: 0.25 }],
        }),
        empty_str: CommandOption.string({
          description: "Empty string choices",
          required: true,
          choices: [],
        }),
        empty_num: CommandOption.number({
          description: "Empty number choices",
          choices: [],
        }),
      },
      handler: ({ options }) =>
        Effect.gen(function* () {
          const mode: "fast" | "accurate" = options.mode;
          const optMode: Option.Option<"alpha" | "beta"> = options.opt_mode;
          const tier: 1 | 2 = options.tier;
          const optTier: Option.Option<10 | 20> = options.opt_tier;
          const ratio: 0.5 | 1.5 = options.ratio;
          const optRatio: Option.Option<0.25> = options.opt_ratio;
          const emptyStr: string = options.empty_str;
          const emptyNum: Option.Option<number> = options.empty_num;

          // @ts-expect-error literal union excludes unrelated string literal
          const badMode: "slow" = options.mode;
          // @ts-expect-error literal union excludes unrelated integer literal
          const badTier: 3 = options.tier;
          // @ts-expect-error literal union excludes unrelated number literal
          const badRatio: 2.5 = options.ratio;

          expect([badMode, badTier, badRatio]).toBeDefined();
          captured.push({ mode, optMode, tier, optTier, ratio, optRatio, emptyStr, emptyNum });

          const responder = yield* InitialResponder;
          yield* responder.reply(`${mode}:${String(tier)}:${String(ratio)}:${emptyStr}`);
        }),
    });

    const sub = Command.subcommand({
      name: "sub",
      description: "Subcommand with choices",
      options: {
        kind: CommandOption.string({
          description: "Kind",
          required: true,
          choices: [{ name: "Only", value: "only" }],
        }),
        query: CommandOption.string({
          description: "Autocomplete query",
          autocomplete: true,
        }),
      },
      autocomplete: {
        query: ({ focused }) => {
          const f: string = focused;

          return Effect.succeed([{ name: f, value: f }]);
        },
      },
      handler: ({ options }) =>
        Effect.gen(function* () {
          const kind: "only" = options.kind;
          const responder = yield* InitialResponder;
          yield* responder.reply(kind);
        }),
    });

    expect(sub.kind).toBe("CommandRoute");

    const registry = await Effect.runPromise(RouteRegistry.make([cmd]));
    const dispatcher = InteractionDispatcher.make(registry);

    const interaction = decodeInteraction({
      id: "100000000000000099",
      application_id: "200000000000000002",
      type: InteractionType.enums.ApplicationCommand,
      token: "test-choices-token",
      version: 1,
      data: {
        id: "300000000000000099",
        name: "choose",
        type: ApplicationCommandType.enums.ChatInput,
        options: [
          { name: "mode", type: ApplicationCommandOptionType.enums.String, value: "fast" },
          { name: "tier", type: ApplicationCommandOptionType.enums.Integer, value: 2 },
          { name: "ratio", type: ApplicationCommandOptionType.enums.Number, value: 1.5 },
          { name: "empty_str", type: ApplicationCommandOptionType.enums.String, value: "freeform" },
        ],
      },
    });

    const res = await Effect.runPromise(dispatcher.dispatch(interaction));
    expect(res.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(captured).toEqual([
      {
        mode: "fast",
        optMode: Option.none(),
        tier: 2,
        optTier: Option.none(),
        ratio: 1.5,
        optRatio: Option.none(),
        emptyStr: "freeform",
        emptyNum: Option.none(),
      },
    ]);
  });
});
