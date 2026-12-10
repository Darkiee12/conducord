import { describe, expect, it } from "bun:test";
import { Context, Data, Effect, HashMap, Layer, Option, Predicate, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChannelId } from "effecord/model/channel";
import { decodeGatewayEvent, type GatewayEvent } from "effecord/model/gateway";
import { GuildId } from "effecord/model/guild";
import { makeMessageFlags, MessageFlag, MessageId, MessageType } from "effecord/model/message";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";
import { DiscordRest } from "effecord/rest";
import { dispatchGatewayEvent } from "../src/bot/runner";
import {
  UiSerializeSymbol,
  type SerializedUiPayload,
  type UiSerializable,
  type UiSerializerHandle,
} from "../src/bot/ui-protocol";
import {
  AllowedMentionsPolicy,
  Conducord,
  GatewayCapability,
  GuardError,
  UiValidationError,
  type ConducordApp,
} from "../src/index";
import {
  PrefixArgumentError,
  PrefixCommand,
  PrefixGuards,
  PrefixInvocation,
  PrefixMiddleware,
  PrefixOption,
  PrefixPlugin,
  PrefixResponder,
  validatePrefixArgs,
  type PrefixInvocationData,
} from "../src/prefix/index";

const decodeUserId = Schema.decodeUnknownSync(UserId);
const decodeGuildId = Schema.decodeUnknownSync(GuildId);
const decodeChannelId = Schema.decodeUnknownSync(ChannelId);
const decodeRoleId = Schema.decodeUnknownSync(RoleId);
const decodeMessageId = Schema.decodeUnknownSync(MessageId);

const BOT_ID = decodeUserId("900000000000000001");
const USER_A = decodeUserId("100000000000000001");
const USER_B = decodeUserId("100000000000000002");
const OWNER_ID = decodeUserId("100000000000000099");
const GUILD_A = decodeGuildId("500000000000000001");
const GUILD_B = decodeGuildId("500000000000000002");
const CHANNEL_A = decodeChannelId("700000000000000001");
const ROLE_A = decodeRoleId("600000000000000001");
const MESSAGE_ID = decodeMessageId("800000000000000001");
const REPLY_MESSAGE_ID = decodeMessageId("800000000000000099");

interface RecordedRestRequest {
  readonly method: string;
  readonly url: string;
  readonly body: string | undefined;
}

type RawTestAuthor = {
  readonly id: string;
  readonly username: string;
  readonly discriminator: string;
  readonly avatar: null;
  readonly global_name: null;
  bot?: boolean;
};

type RawTestMessage = {
  readonly id: string;
  readonly channel_id: string;
  readonly author: RawTestAuthor;
  readonly content: string;
  readonly timestamp: string;
  readonly edited_timestamp: null;
  readonly tts: false;
  readonly mention_everyone: false;
  readonly mentions: ReadonlyArray<never>;
  readonly mention_roles: ReadonlyArray<never>;
  readonly attachments: ReadonlyArray<never>;
  readonly embeds: ReadonlyArray<never>;
  readonly pinned: false;
  readonly type: number;
  guild_id?: string;
  webhook_id?: string;
};

const RecordedMessageBody = Schema.Struct({
  content: Schema.optionalKey(Schema.String),
  flags: Schema.optionalKey(Schema.Finite),
  ephemeral: Schema.optionalKey(Schema.Boolean),
  allowed_mentions: Schema.optionalKey(
    Schema.Struct({
      parse: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  message_reference: Schema.optionalKey(
    Schema.Struct({
      message_id: Schema.optionalKey(Schema.String),
      channel_id: Schema.optionalKey(Schema.String),
    }),
  ),
});

const decodeRecordedBody = Schema.decodeUnknownSync(RecordedMessageBody);

const parseRecordedBody = (raw: string | undefined) => {
  if (raw === undefined) {
    throw new Error("Expected request body to be defined.");
  }

  return decodeRecordedBody(JSON.parse(raw));
};

const makeRawMessageJson = (content: string) => ({
  id: String(REPLY_MESSAGE_ID),
  channel_id: String(CHANNEL_A),
  author: {
    id: String(BOT_ID),
    username: "conducord-bot",
    discriminator: "0",
    avatar: null,
    global_name: null,
    bot: true,
  },
  content,
  timestamp: "2026-12-10T00:00:00.000Z",
  edited_timestamp: null,
  tts: false,
  mention_everyone: false,
  mentions: [],
  mention_roles: [],
  attachments: [],
  embeds: [],
  pinned: false,
  type: MessageType.enums.Default,
});

const extractRequestBodyText = (body: { readonly _tag: string }): string | undefined => {
  if (
    Predicate.isTagged("Uint8Array")(body) &&
    Predicate.hasProperty(body, "body") &&
    body.body instanceof Uint8Array
  ) {
    return new TextDecoder().decode(body.body);
  }

  return undefined;
};

const makeRecordingRestLayer = (recorded: Array<RecordedRestRequest>): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) => {
    const bodyText = extractRequestBodyText(request.body);

    recorded.push({
      method: request.method,
      url: request.url,
      body: bodyText,
    });

    if (request.method === "PUT" && request.url.includes("/reactions/")) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
      );
    }

    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(makeRawMessageJson("ok")), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });

  return DiscordRest.layer(Redacted.make("prefix-test-bot-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const makeReadyEvent = (botId: UserId = BOT_ID): GatewayEvent =>
  Effect.runSync(
    decodeGatewayEvent("READY", {
      v: 10,
      user: {
        id: String(botId),
        username: "conducord-bot",
        discriminator: "0",
        avatar: null,
        global_name: null,
        bot: true,
      },
      guilds: [],
      session_id: "session-test-1",
      resume_gateway_url: "wss://gateway.discord.gg",
      application: {
        id: String(botId),
        flags: 0,
      },
    }),
  );

const makeMessageEvent = (options: {
  readonly content: string;
  readonly guildId?: GuildId;
  readonly channelId?: ChannelId;
  readonly authorId?: UserId;
  readonly bot?: boolean;
  readonly webhookId?: string;
}): GatewayEvent => {
  const author: RawTestAuthor = {
    id: String(options.authorId ?? USER_A),
    username: "tester",
    discriminator: "0",
    avatar: null,
    global_name: null,
  };

  if (options.bot !== undefined) {
    author.bot = options.bot;
  }

  const raw: RawTestMessage = {
    id: String(MESSAGE_ID),
    channel_id: String(options.channelId ?? CHANNEL_A),
    author,
    content: options.content,
    timestamp: "2026-12-10T00:00:00.000Z",
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: MessageType.enums.Default,
  };

  if (options.guildId !== undefined) {
    raw.guild_id = String(options.guildId);
  }

  if (options.webhookId !== undefined) {
    raw.webhook_id = options.webhookId;
  }

  return Effect.runSync(decodeGatewayEvent("MESSAGE_CREATE", raw));
};

class TestUiMessage extends Data.TaggedClass("TestUiMessage")<{
  readonly [UiSerializeSymbol]?: UiSerializerHandle;
}> {}

class PrefixStore extends Context.Service<
  PrefixStore,
  {
    readonly getForGuild: (guildId: Option.Option<GuildId>) => Option.Option<string>;
  }
>()("test/PrefixStore") {}

class TenantContext extends Context.Service<TenantContext, { readonly tenantId: string }>()(
  "test/TenantContext",
) {}

class CustomPrefixFailure extends Data.TaggedError("CustomPrefixFailure")<{
  readonly detail: string;
}> {}

const runAppEvents = <E, AppR, AppE, HttpR, HttpE>(
  app: ConducordApp<E, AppR, AppR, AppE, HttpR, HttpE>,
  events: ReadonlyArray<GatewayEvent>,
): Promise<void> =>
  Effect.runPromise(
    Effect.forEach(events, (event) => dispatchGatewayEvent(app.registry.eventsByTag, event), {
      discard: true,
    }).pipe(Effect.provide(Layer.merge(app.appLayer, GatewayCapability.live))),
  );

describe("conducord/prefix", () => {
  it("matches @bot standard and nickname mentions by default and populates PrefixInvocation", async () => {
    const recorded: Array<RecordedRestRequest> = [];
    const invocations: Array<PrefixInvocationData> = [];

    const ping = PrefixCommand.make({
      name: "ping",
      aliases: ["p"],
      description: "Ping command",
      handler: (ctx) =>
        Effect.gen(function* () {
          const fromService = yield* PrefixInvocation;

          expect(fromService).toEqual(ctx.invocation);
          invocations.push(fromService);
          yield* PrefixResponder.reply("pong");
        }),
    });

    const plugin = PrefixPlugin.make({
      commands: [ping],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: makeRecordingRestLayer(recorded),
      }),
    );

    await runAppEvents(app, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({ content: `<@${BOT_ID}> ping extra1 extra2`, guildId: GUILD_A }),
      makeMessageEvent({ content: `<@!${BOT_ID}> P`, guildId: GUILD_A }),
      makeMessageEvent({ content: `<@${BOT_ID}>ping`, guildId: GUILD_A }),
    ]);

    expect(invocations).toHaveLength(2);
    expect(invocations[0]?.commandName).toBe("ping");
    expect(invocations[0]?.matchedPrefix).toBe(`<@${BOT_ID}>`);
    expect(invocations[0]?.isMentionPrefix).toBe(true);
    expect(invocations[0]?.guildId).toEqual(Option.some(GUILD_A));
    expect(invocations[0]?.channelId).toBe(CHANNEL_A);
    expect(invocations[0]?.authorId).toBe(USER_A);
    expect(invocations[0]?.rawArgs).toEqual(["extra1", "extra2"]);

    expect(invocations[1]?.commandName).toBe("ping");
    expect(invocations[1]?.matchedPrefix).toBe(`<@!${BOT_ID}>`);
    expect(invocations[1]?.isMentionPrefix).toBe(true);
    expect(invocations[1]?.rawArgs).toEqual([]);

    expect(recorded).toHaveLength(2);
  });

  it("handles onMentionOnly for trimmed standard and nickname mentions and supports allowMention: false", async () => {
    const recorded: Array<RecordedRestRequest> = [];
    const mentionOnlyCalls: Array<UserId> = [];

    const plugin = PrefixPlugin.make({
      commands: [],
      onMentionOnly: (ctx) =>
        Effect.gen(function* () {
          mentionOnlyCalls.push(ctx.botUserId);
          yield* ctx.responder.reply(`Hello <@${ctx.authorId}>`);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: makeRecordingRestLayer(recorded),
      }),
    );

    await runAppEvents(app, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({ content: `<@${BOT_ID}>`, guildId: GUILD_A }),
      makeMessageEvent({ content: `  <@!${BOT_ID}>  `, guildId: GUILD_A }),
    ]);

    expect(mentionOnlyCalls).toEqual([BOT_ID, BOT_ID]);
    expect(recorded).toHaveLength(2);

    const disabledCalls: Array<string> = [];
    const disabledRecorded: Array<RecordedRestRequest> = [];

    const disabledPlugin = PrefixPlugin.make({
      allowMention: false,
      commands: [
        PrefixCommand.make({
          name: "ping",
          handler: () =>
            Effect.sync(() => {
              disabledCalls.push("ping");
            }),
        }),
      ],
      onMentionOnly: () =>
        Effect.sync(() => {
          disabledCalls.push("mention");
        }),
    });

    const disabledApp = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [disabledPlugin],
        appLayer: makeRecordingRestLayer(disabledRecorded),
      }),
    );

    await runAppEvents(disabledApp, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({ content: `<@${BOT_ID}> ping`, guildId: GUILD_A }),
      makeMessageEvent({ content: `<@${BOT_ID}>`, guildId: GUILD_A }),
    ]);

    expect(disabledCalls).toEqual([]);
  });

  it("resolves per-server prefixes with Option.none, Option.some, multi-prefix longest-first, and empty string filtering", async () => {
    const recorded: Array<RecordedRestRequest> = [];
    const matched: Array<{ readonly prefix: string; readonly isMention: boolean }> = [];

    const ping = PrefixCommand.make({
      name: "ping",
      handler: ({ invocation }) =>
        Effect.sync(() => {
          matched.push({
            prefix: invocation.matchedPrefix,
            isMention: invocation.isMentionPrefix,
          });
        }),
    });

    const plugin = PrefixPlugin.make({
      commands: [ping],
      resolvePrefix: (guildId) =>
        Effect.gen(function* () {
          const store = yield* PrefixStore;

          if (Option.isSome(guildId) && guildId.value === GUILD_B) {
            return ["", "!", "!!", "bot "];
          }

          return store.getForGuild(guildId);
        }),
    });

    const storeLayer = Layer.succeed(PrefixStore, {
      getForGuild: (guildId) =>
        Option.isSome(guildId) && guildId.value === GUILD_A ? Option.some("?") : Option.none(),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: Layer.merge(makeRecordingRestLayer(recorded), storeLayer),
      }),
    );

    await runAppEvents(app, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({ content: "?ping", guildId: GUILD_A }),
      makeMessageEvent({ content: "ping", guildId: GUILD_B }),
      makeMessageEvent({ content: "!!ping", guildId: GUILD_B }),
      makeMessageEvent({ content: "bot ping", guildId: GUILD_B }),
      makeMessageEvent({ content: "!ping", guildId: GUILD_B }),
      makeMessageEvent({ content: "!ping" }),
      makeMessageEvent({ content: `<@${BOT_ID}> ping` }),
    ]);

    expect(matched).toEqual([
      { prefix: "?", isMention: false },
      { prefix: "!!", isMention: false },
      { prefix: "bot ", isMention: false },
      { prefix: "!", isMention: false },
      { prefix: `<@${BOT_ID}>`, isMention: true },
    ]);
  });

  it("short-circuits bots, webhooks, and empty/whitespace content before calling resolvePrefix", async () => {
    const recorded: Array<RecordedRestRequest> = [];
    let resolveCalls = 0;

    const plugin = PrefixPlugin.make({
      commands: [
        PrefixCommand.make({
          name: "ping",
          handler: () => Effect.void,
        }),
      ],
      resolvePrefix: () =>
        Effect.sync(() => {
          resolveCalls += 1;

          return Option.some("!");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: makeRecordingRestLayer(recorded),
      }),
    );

    await runAppEvents(app, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({ content: "!ping", bot: true, guildId: GUILD_A }),
      makeMessageEvent({ content: "!ping", webhookId: "777000000000000001", guildId: GUILD_A }),
      makeMessageEvent({ content: "", guildId: GUILD_A }),
      makeMessageEvent({ content: "   \t\n  ", guildId: GUILD_A }),
    ]);

    expect(resolveCalls).toBe(0);

    await runAppEvents(app, [makeMessageEvent({ content: "!ping", guildId: GUILD_A })]);

    expect(resolveCalls).toBe(1);
  });

  it("parses all typed positional PrefixOption kinds, optional args, rest args, and reports PrefixArgumentError", async () => {
    const recorded: Array<RecordedRestRequest> = [];

    const captured: Array<{
      readonly label: string;
      readonly count: number;
      readonly ratio: number;
      readonly active: boolean;
      readonly target: UserId;
      readonly channel: ChannelId;
      readonly role: RoleId;
      readonly note: Option.Option<string>;
    }> = [];

    const errors: Array<PrefixArgumentError> = [];

    const fullCmd = PrefixCommand.make({
      name: "audit",
      args: [
        PrefixOption.string("label"),
        PrefixOption.integer("count"),
        PrefixOption.number("ratio"),
        PrefixOption.boolean("active"),
        PrefixOption.user("target"),
        PrefixOption.channel("channel"),
        PrefixOption.role("role"),
        PrefixOption.rest("note", { required: false }),
      ],
      handler: ({ args }) =>
        Effect.sync(() => {
          captured.push(args);
        }),
    });

    const plugin = PrefixPlugin.make({
      commands: [fullCmd],
      resolvePrefix: () => Effect.succeedSome("!"),
      onError: (error) =>
        Effect.sync(() => {
          if (Predicate.isTagged("PrefixArgumentError")(error)) {
            errors.push(error);
          }
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: makeRecordingRestLayer(recorded),
      }),
    );

    await runAppEvents(app, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({
        content: `!audit hello 42 3.14 yes <@!${USER_B}> <#${CHANNEL_A}> <@&${ROLE_A}> multi word   note`,
        guildId: GUILD_A,
      }),
      makeMessageEvent({
        content: `!audit world -7 0.5 false ${USER_B} ${CHANNEL_A} ${ROLE_A}`,
        guildId: GUILD_A,
      }),
      makeMessageEvent({
        content: `!audit bad notanint 1.0 true ${USER_B} ${CHANNEL_A} ${ROLE_A}`,
        guildId: GUILD_A,
      }),
      makeMessageEvent({
        content: "!audit onlyone",
        guildId: GUILD_A,
      }),
    ]);

    expect(captured).toHaveLength(2);
    expect(captured[0]).toEqual({
      label: "hello",
      count: 42,
      ratio: 3.14,
      active: true,
      target: USER_B,
      channel: CHANNEL_A,
      role: ROLE_A,
      note: Option.some("multi word   note"),
    });
    expect(captured[1]).toEqual({
      label: "world",
      count: -7,
      ratio: 0.5,
      active: false,
      target: USER_B,
      channel: CHANNEL_A,
      role: ROLE_A,
      note: Option.none(),
    });

    expect(errors).toHaveLength(2);
    expect(errors[0]?.argName).toBe("count");
    expect(errors[0]?.expected).toBe("integer");
    expect(errors[0]?.raw).toEqual(Option.some("notanint"));
    expect(errors[1]?.argName).toBe("count");
    expect(errors[1]?.raw).toEqual(Option.none());
  });

  it("enforces PrefixOption.rest as final argument at runtime", () => {
    expect(() =>
      validatePrefixArgs([PrefixOption.rest("early"), PrefixOption.string("after")]),
    ).toThrow("must be the final argument");

    expect(() =>
      validatePrefixArgs([PrefixOption.string("before"), PrefixOption.rest("tail")]),
    ).not.toThrow();
  });

  it("runs PrefixMiddleware outer-to-inner with service provision and supports PrefixGuards", async () => {
    const recorded: Array<RecordedRestRequest> = [];
    const trace: Array<string> = [];
    const guardErrors: Array<GuardError> = [];

    const tenantMiddleware = PrefixMiddleware.make<TenantContext>({
      name: "tenant",
      handle: (invocation, next) => {
        trace.push(`plugin-mw:${invocation.commandName}`);

        return next.pipe(Effect.provideService(TenantContext, { tenantId: "tenant-42" }));
      },
    });

    const guildCmd = PrefixCommand.make({
      name: "guildcmd",
      middleware: [PrefixGuards.guildOnly()],
      handler: () =>
        Effect.gen(function* () {
          const tenant = yield* TenantContext;

          trace.push(`guildcmd:${tenant.tenantId}`);
        }),
    });

    const dmCmd = PrefixCommand.make({
      name: "dmcmd",
      middleware: [PrefixGuards.dmOnly()],
      handler: () =>
        Effect.sync(() => {
          trace.push("dmcmd");
        }),
    });

    const ownerCmd = PrefixCommand.make({
      name: "ownercmd",
      middleware: [PrefixGuards.ownersOnly([OWNER_ID])],
      handler: () =>
        Effect.sync(() => {
          trace.push("ownercmd");
        }),
    });

    const plugin = PrefixPlugin.make({
      commands: [guildCmd, dmCmd, ownerCmd],
      resolvePrefix: () => Effect.succeedSome("!"),
      middleware: [tenantMiddleware],
      onError: (error) =>
        Effect.sync(() => {
          if (Predicate.isTagged("GuardError")(error)) {
            guardErrors.push(error);
          }
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: makeRecordingRestLayer(recorded),
      }),
    );

    await runAppEvents(app, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({ content: "!guildcmd", guildId: GUILD_A }),
      makeMessageEvent({ content: "!guildcmd" }),
      makeMessageEvent({ content: "!dmcmd" }),
      makeMessageEvent({ content: "!dmcmd", guildId: GUILD_A }),
      makeMessageEvent({ content: "!ownercmd", authorId: OWNER_ID, guildId: GUILD_A }),
      makeMessageEvent({ content: "!ownercmd", authorId: USER_A, guildId: GUILD_A }),
    ]);

    expect(trace).toEqual([
      "plugin-mw:guildcmd",
      "guildcmd:tenant-42",
      "plugin-mw:guildcmd",
      "plugin-mw:dmcmd",
      "dmcmd",
      "plugin-mw:dmcmd",
      "plugin-mw:ownercmd",
      "ownercmd",
      "plugin-mw:ownercmd",
    ]);

    expect(guardErrors.map((err) => err.code)).toEqual(["GUILD_ONLY", "DM_ONLY", "OWNERS_ONLY"]);
  });

  it("supports PrefixResponder reply, replyUi (stripping ephemeral), send, react, and AllowedMentionsPolicy", async () => {
    const recorded: Array<RecordedRestRequest> = [];
    const uiErrors: Array<UiValidationError> = [];

    const ephemeralUiNode: UiSerializable = new TestUiMessage({
      [UiSerializeSymbol]: {
        toMessage: Effect.succeed<SerializedUiPayload>({
          content: "ui content",
          components: [],
          componentsV2: false,
          ephemeral: true,
          flags: makeMessageFlags("Ephemeral", "SuppressEmbeds"),
        }),
        toModal: Effect.fail(
          new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: "root",
            limit: Option.none(),
            actual: Option.none(),
            message: "not a modal",
          }),
        ),
      },
    });

    const invalidUiNode: UiSerializable = new TestUiMessage({});

    const respondCmd = PrefixCommand.make({
      name: "respond",
      handler: ({ responder }) =>
        Effect.gen(function* () {
          yield* responder.reply("hello reply");
          yield* responder.replyUi(ephemeralUiNode);
          yield* responder.send("plain send");
          yield* responder.react("👍");
          yield* responder.replyUi(invalidUiNode).pipe(
            Effect.catchTag("UiValidationError", (err) =>
              Effect.sync(() => {
                uiErrors.push(err);
              }),
            ),
          );
        }),
    });

    const plugin = PrefixPlugin.make({
      commands: [respondCmd],
      resolvePrefix: () => Effect.succeedSome("!"),
      defaultAllowedMentions: AllowedMentionsPolicy.None(),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: makeRecordingRestLayer(recorded),
      }),
    );

    await runAppEvents(app, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({ content: "!respond", guildId: GUILD_A }),
    ]);

    expect(recorded).toHaveLength(4);
    expect(uiErrors).toHaveLength(1);

    const replyBody = parseRecordedBody(recorded[0]?.body);

    expect(replyBody.content).toBe("hello reply");
    expect(replyBody.allowed_mentions).toEqual({ parse: [] });
    expect(replyBody.message_reference).toEqual({
      message_id: String(MESSAGE_ID),
      channel_id: String(CHANNEL_A),
    });

    const replyUiBody = parseRecordedBody(recorded[1]?.body);

    expect(replyUiBody.content).toBe("ui content");
    expect(replyUiBody.allowed_mentions).toEqual({ parse: [] });
    expect(replyUiBody.flags).toBe(HashMap.getUnsafe(MessageFlag, "SuppressEmbeds"));
    expect(replyUiBody.ephemeral).toBeUndefined();

    const sendBody = parseRecordedBody(recorded[2]?.body);

    expect(sendBody.content).toBe("plain send");
    expect(sendBody.message_reference).toBeUndefined();
    expect(sendBody.allowed_mentions).toEqual({ parse: [] });

    expect(recorded[3]?.method).toBe("PUT");
    expect(recorded[3]?.url).toContain(`/channels/${CHANNEL_A}/messages/${MESSAGE_ID}/reactions/`);
  });

  it("honors AllowedMentionsPolicy.Custom and routes resolvePrefix / handler errors to onError", async () => {
    const recorded: Array<RecordedRestRequest> = [];
    const caught: Array<string> = [];

    const failCmd = PrefixCommand.make({
      name: "boom",
      handler: () => Effect.fail(new CustomPrefixFailure({ detail: "handler failed" })),
    });

    const plugin = PrefixPlugin.make({
      commands: [failCmd],
      defaultAllowedMentions: AllowedMentionsPolicy.Custom({
        allowedMentions: { parse: ["users"] },
      }),
      resolvePrefix: (guildId) =>
        Option.isSome(guildId) && guildId.value === GUILD_B
          ? Effect.fail(new CustomPrefixFailure({ detail: "db down" }))
          : Effect.succeedSome("!"),
      onError: (error, ctx) =>
        Effect.gen(function* () {
          if (error instanceof CustomPrefixFailure) {
            caught.push(error.detail);
            yield* ctx.responder.reply(`err:${error.detail}`);
          }
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: makeRecordingRestLayer(recorded),
      }),
    );

    await runAppEvents(app, [
      makeReadyEvent(BOT_ID),
      makeMessageEvent({ content: "!boom", guildId: GUILD_A }),
      makeMessageEvent({ content: "!boom", guildId: GUILD_B }),
    ]);

    expect(caught).toEqual(["handler failed", "db down"]);
    expect(recorded).toHaveLength(2);

    const errorReply = parseRecordedBody(recorded[0]?.body);

    expect(errorReply.allowed_mentions).toEqual({ parse: ["users"] });
  });
});
