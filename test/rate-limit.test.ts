import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import {
  Cause,
  Context,
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  Logger,
  Option,
  Predicate,
  References,
  Schema,
} from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { ChannelId } from "effecord/model/channel";
import { GuildId } from "effecord/model/guild";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
  interactionGuildId,
} from "effecord/model/interaction";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";
import {
  Action,
  Command,
  CommandGroup,
  CommandOption,
  Conducord,
  GuardError,
  InitialResponder,
  InteractionDispatcher,
  UpdateResponder,
  type InitialResponsePayload,
} from "../src/index";
import { HttpEdge } from "../src/http/index";
import {
  HttpProxyTrust,
  RateLimit,
  RateLimitDecision,
  RateLimitKey,
  RateLimitOverride,
  RateLimitPlugin,
  RateLimitResult,
  RateLimitStore,
  RateLimitStoreError,
  extractHttpClientKey,
  type RedisRateLimitClient,
} from "../src/rate-limit/index";

const decodeUserId = Schema.decodeUnknownSync(UserId);
const decodeRoleId = Schema.decodeUnknownSync(RoleId);
const decodeGuildId = Schema.decodeUnknownSync(GuildId);
const decodeChannelId = Schema.decodeUnknownSync(ChannelId);
const decodeInteraction = Schema.decodeUnknownSync(Interaction);

const USER_A = decodeUserId("100000000000000001");
const USER_B = decodeUserId("100000000000000002");
const ROLE_VIP = decodeRoleId("600000000000000001");
const ROLE_BOOSTER = decodeRoleId("600000000000000002");
const ROLE_MOD = decodeRoleId("600000000000000003");
const GUILD_A = decodeGuildId("500000000000000001");
const GUILD_B = decodeGuildId("500000000000000002");
const CHANNEL_A = decodeChannelId("700000000000000001");
const CHANNEL_B = decodeChannelId("700000000000000002");

const MANAGE_GUILD_BIT = String(1n << 5n);

const makeSlashInteraction = (options?: {
  readonly name?: string;
  readonly subcommand?: string;
  readonly guildId?: GuildId;
  readonly channelId?: ChannelId;
  readonly userId?: UserId;
  readonly roles?: ReadonlyArray<RoleId>;
  readonly permissions?: string;
}): Interaction => {
  const userId = String(options?.userId ?? USER_A);
  const name = options?.name ?? "ping";

  const baseUser = {
    id: userId,
    username: "tester",
    discriminator: "0",
    avatar: null,
    global_name: null,
  };

  const data =
    options?.subcommand !== undefined
      ? {
          id: "400000000000000001",
          name,
          type: ApplicationCommandType.enums.ChatInput,
          options: [
            {
              name: options.subcommand,
              type: ApplicationCommandOptionType.enums.SubCommand,
              options: [],
            },
          ],
        }
      : {
          id: "400000000000000001",
          name,
          type: ApplicationCommandType.enums.ChatInput,
        };

  if (options?.guildId !== undefined) {
    return decodeInteraction({
      id: "200000000000000001",
      application_id: "300000000000000001",
      type: InteractionType.enums.ApplicationCommand,
      token: "tok",
      version: 1,
      guild_id: String(options.guildId),
      channel_id: String(options.channelId ?? CHANNEL_A),
      member: {
        user: baseUser,
        roles: (options.roles ?? []).map((role) => String(role)),
        joined_at: "2026-01-01T00:00:00.000Z",
        deaf: false,
        mute: false,
        flags: 0,
        permissions: options.permissions ?? "0",
      },
      data,
    });
  }

  return decodeInteraction({
    id: "200000000000000001",
    application_id: "300000000000000001",
    type: InteractionType.enums.ApplicationCommand,
    token: "tok",
    version: 1,
    channel_id: String(options?.channelId ?? CHANNEL_A),
    user: baseUser,
    data,
  });
};

const makeAutocompleteInteraction = (name: string, guildId: GuildId): Interaction =>
  decodeInteraction({
    id: "200000000000000009",
    application_id: "300000000000000001",
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    token: "tok",
    version: 1,
    guild_id: String(guildId),
    channel_id: String(CHANNEL_A),
    member: {
      user: {
        id: String(USER_A),
        username: "tester",
        discriminator: "0",
        avatar: null,
        global_name: null,
      },
      roles: [],
      joined_at: "2026-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
      permissions: "0",
    },
    data: {
      id: "400000000000000001",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: "query",
          type: ApplicationCommandOptionType.enums.String,
          value: "abc",
          focused: true,
        },
      ],
    },
  });

const makeButtonInteraction = (customId: string, guildId: GuildId, userId: UserId): Interaction =>
  decodeInteraction({
    id: "200000000000000010",
    application_id: "300000000000000001",
    type: InteractionType.enums.MessageComponent,
    token: "tok",
    version: 1,
    guild_id: String(guildId),
    channel_id: String(CHANNEL_A),
    member: {
      user: {
        id: String(userId),
        username: "tester",
        discriminator: "0",
        avatar: null,
        global_name: null,
      },
      roles: [],
      joined_at: "2026-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
      permissions: "0",
    },
    message: {
      id: "800000000000000001",
      channel_id: String(CHANNEL_A),
      author: {
        id: "300000000000000001",
        username: "bot",
        discriminator: "0",
        avatar: null,
        global_name: null,
      },
      content: "",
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

const replyContentOf = (body: InitialResponsePayload): string | undefined => {
  if ("type" in body && body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
    return body.data.content;
  }

  return undefined;
};

describe("RateLimitStore.memory (TestClock)", () => {
  it("enforces single-use cooldowns and resets after window expiry", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;

      const first = yield* store.consume("k1", 1, 5_000);
      expect(RateLimitResult.$is("Allowed")(first)).toBe(true);

      if (RateLimitResult.$is("Allowed")(first)) {
        expect(first.remaining).toBe(0);
      }

      yield* TestClock.adjust("2 seconds");

      const second = yield* store.consume("k1", 1, 5_000);
      expect(RateLimitResult.$is("Limited")(second)).toBe(true);

      if (RateLimitResult.$is("Limited")(second)) {
        expect(second.retryAfterMs).toBe(3_000);
      }

      yield* TestClock.adjust("3 seconds");

      const third = yield* store.consume("k1", 1, 5_000);
      expect(RateLimitResult.$is("Allowed")(third)).toBe(true);
    }).pipe(Effect.provide(Layer.mergeAll(TestClock.layer(), RateLimitStore.memory())));

    await Effect.runPromise(program);
  });

  it("tracks multi-use fixed windows, peek without consuming, and reset", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;

      const r1 = yield* store.consume("k2", 3, 10_000);
      const r2 = yield* store.consume("k2", 3, 10_000);
      const peeked = yield* store.peek("k2", 3);
      const r3 = yield* store.consume("k2", 3, 10_000);
      const r4 = yield* store.consume("k2", 3, 10_000);

      expect(RateLimitResult.$is("Allowed")(r1) && r1.remaining === 2).toBe(true);
      expect(RateLimitResult.$is("Allowed")(r2) && r2.remaining === 1).toBe(true);
      expect(RateLimitResult.$is("Allowed")(peeked) && peeked.remaining === 1).toBe(true);
      expect(RateLimitResult.$is("Allowed")(r3) && r3.remaining === 0).toBe(true);
      expect(RateLimitResult.$is("Limited")(r4) && r4.retryAfterMs === 10_000).toBe(true);

      yield* store.reset("k2");

      const afterReset = yield* store.consume("k2", 3, 10_000);
      expect(RateLimitResult.$is("Allowed")(afterReset) && afterReset.remaining === 2).toBe(true);
    }).pipe(Effect.provide(Layer.mergeAll(TestClock.layer(), RateLimitStore.memory())));

    await Effect.runPromise(program);
  });

  it("handles non-positive and non-finite inputs safely in consume and peek", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;

      const zeroWin = yield* store.consume("bad", 1, 0);
      const nanWin = yield* store.consume("bad", 1, Number.NaN);
      const infLimit = yield* store.consume("bad", Number.POSITIVE_INFINITY, 5_000);
      const zeroPeek = yield* store.peek("bad", 0);
      const nanPeek = yield* store.peek("bad", Number.NaN);

      expect(RateLimitResult.$is("Allowed")(zeroWin)).toBe(true);
      expect(RateLimitResult.$is("Allowed")(nanWin)).toBe(true);
      expect(RateLimitResult.$is("Allowed")(infLimit)).toBe(true);
      expect(RateLimitResult.$is("Allowed")(zeroPeek)).toBe(true);
      expect(RateLimitResult.$is("Allowed")(nanPeek)).toBe(true);

      const validAfter = yield* store.consume("bad", 1, 5_000);
      expect(RateLimitResult.$is("Allowed")(validAfter)).toBe(true);
    }).pipe(Effect.provide(Layer.mergeAll(TestClock.layer(), RateLimitStore.memory())));

    await Effect.runPromise(program);
  });

  it("enforces maxCapacity via expired sweep and oldest-expiry batch eviction", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;

      yield* store.consume("a", 1, 1_000);
      yield* store.consume("b", 1, 5_000);
      yield* store.consume("c", 1, 10_000);

      const aPeekBefore = yield* store.peek("a", 1);
      expect(RateLimitResult.$is("Limited")(aPeekBefore)).toBe(true);

      yield* store.consume("d", 1, 15_000);

      const aPeekAfter = yield* store.peek("a", 1);
      const dPeekAfter = yield* store.peek("d", 1);
      expect(RateLimitResult.$is("Allowed")(aPeekAfter)).toBe(true);
      expect(RateLimitResult.$is("Limited")(dPeekAfter)).toBe(true);
    }).pipe(
      Effect.provide(Layer.mergeAll(TestClock.layer(), RateLimitStore.memory({ maxCapacity: 3 }))),
    );

    await Effect.runPromise(program);
  });

  it("supports optional scoped sweepInterval fiber with TestClock", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;

      yield* store.consume("temp", 1, 2_000);
      yield* TestClock.adjust("5 seconds");

      const peeked = yield* store.peek("temp", 1);
      expect(RateLimitResult.$is("Allowed")(peeked)).toBe(true);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(TestClock.layer(), RateLimitStore.memory({ sweepInterval: "2 seconds" })),
      ),
    );

    await Effect.runPromise(program);
  });
});

describe("RateLimitPlugin & SCUtilities parity", () => {
  it("enforces User > Role > default overrides, min-window selection, tie-breaking, and penalty/bypass overrides", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Ping command",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("pong");
        }),
    });

    const plugin = RateLimitPlugin.make({
      defaultPolicy: {
        window: "30 seconds",
        limit: 1,
        overrides: [
          RateLimitOverride.Role({ roleId: ROLE_VIP, window: "10 seconds", limit: 1 }),
          RateLimitOverride.Role({ roleId: ROLE_BOOSTER, window: "10 seconds", limit: 2 }),
          RateLimitOverride.User({ userId: USER_A, window: "0 seconds" }),
          RateLimitOverride.User({ userId: USER_B, window: "60 seconds" }),
        ],
      },
    });

    const program = Effect.gen(function* () {
      const app = yield* Conducord.make({
        routes: [ping],
        plugins: [plugin],
        appLayer: Layer.empty,
      });

      const dispatcher = InteractionDispatcher.make(app.registry);
      const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

      yield* Effect.gen(function* () {
        const vipA1 = yield* dispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_A, roles: [ROLE_VIP] }),
        );

        const vipA2 = yield* dispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_A, roles: [ROLE_VIP] }),
        );

        expect(replyContentOf(vipA1.body)).toBe("pong");
        expect(replyContentOf(vipA2.body)).toBe("pong");

        const slowB1 = yield* dispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_B, roles: [ROLE_VIP] }),
        );

        const slowB2 = yield* dispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_B, roles: [ROLE_VIP] }),
        );

        expect(replyContentOf(slowB1.body)).toBe("pong");
        expect(replyContentOf(slowB2.body)).toBe("You are being rate limited. Try again in 60s.");

        const userC = decodeUserId("100000000000000003");

        const roleC1 = yield* dispatch(
          makeSlashInteraction({
            guildId: GUILD_A,
            userId: userC,
            roles: [ROLE_VIP, ROLE_BOOSTER],
          }),
        );

        const roleC2 = yield* dispatch(
          makeSlashInteraction({
            guildId: GUILD_A,
            userId: userC,
            roles: [ROLE_VIP, ROLE_BOOSTER],
          }),
        );

        const roleC3 = yield* dispatch(
          makeSlashInteraction({
            guildId: GUILD_A,
            userId: userC,
            roles: [ROLE_VIP, ROLE_BOOSTER],
          }),
        );

        expect(replyContentOf(roleC1.body)).toBe("pong");
        expect(replyContentOf(roleC2.body)).toBe("pong");
        expect(replyContentOf(roleC3.body)).toBe("You are being rate limited. Try again in 10s.");
      }).pipe(Effect.provide(app.appLayer));
    }).pipe(Effect.provide(TestClock.layer()));

    await Effect.runPromise(program);
  });

  it("supports permission, role, user, and effectful predicate bypass", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Ping command",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("pong");
        }),
    });

    const plugin = RateLimitPlugin.make({
      defaultPolicy: { window: "10 seconds" },
      bypass: {
        permissions: ["ManageGuild"],
        roleIds: [ROLE_MOD],
        userIds: [USER_B],
      },
    });

    const program = Effect.gen(function* () {
      const app = yield* Conducord.make({
        routes: [ping],
        plugins: [plugin],
        appLayer: Layer.empty,
      });

      const dispatcher = InteractionDispatcher.make(app.registry);
      const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

      yield* Effect.gen(function* () {
        const admin1 = yield* dispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_A, permissions: MANAGE_GUILD_BIT }),
        );

        const admin2 = yield* dispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_A, permissions: MANAGE_GUILD_BIT }),
        );

        expect(replyContentOf(admin1.body)).toBe("pong");
        expect(replyContentOf(admin2.body)).toBe("pong");

        const mod1 = yield* dispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_A, roles: [ROLE_MOD] }),
        );

        const mod2 = yield* dispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_A, roles: [ROLE_MOD] }),
        );

        expect(replyContentOf(mod1.body)).toBe("pong");
        expect(replyContentOf(mod2.body)).toBe("pong");

        const owner1 = yield* dispatch(makeSlashInteraction({ guildId: GUILD_A, userId: USER_B }));
        const owner2 = yield* dispatch(makeSlashInteraction({ guildId: GUILD_A, userId: USER_B }));

        expect(replyContentOf(owner1.body)).toBe("pong");
        expect(replyContentOf(owner2.body)).toBe("pong");
      }).pipe(Effect.provide(app.appLayer));
    }).pipe(Effect.provide(TestClock.layer()));

    await Effect.runPromise(program);
  });

  it("supports dynamic Effectful resolvePolicy with guild config service and subcommand routeKeys", async () => {
    class GuildCooldownConfig extends Context.Service<
      GuildCooldownConfig,
      {
        readonly getCooldownSeconds: (guildId: GuildId, routeKey: string) => Effect.Effect<number>;
      }
    >()("test/GuildCooldownConfig") {}

    const lfgPost = Command.subcommand({
      name: "post",
      description: "Post LFG",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("posted");
        }),
    });

    const lfgGroup = CommandGroup.make({
      name: "lfg",
      description: "LFG commands",
      subcommands: [lfgPost],
    });

    const resetCmd = Command.slash({
      name: "reset-cooldown",
      description: "Reset a user cooldown",
      handler: () =>
        Effect.gen(function* () {
          const store = yield* RateLimitStore;
          const responder = yield* InitialResponder;

          yield* store.reset(RateLimitKey.guildUser("slash:lfg post", GUILD_A, USER_A));
          yield* responder.reply("reset");
        }),
    });

    const plugin = RateLimitPlugin.make({
      resolvePolicy: (invocation) =>
        Effect.gen(function* () {
          const guildId = interactionGuildId(invocation.interaction);

          if (Option.isNone(guildId)) {
            return RateLimitDecision.Bypass();
          }

          const config = yield* GuildCooldownConfig;
          const seconds = yield* config.getCooldownSeconds(guildId.value, invocation.routeKey);

          if (seconds <= 0) {
            return RateLimitDecision.Bypass();
          }

          return RateLimitDecision.Enforce({
            policy: {
              window: Duration.seconds(seconds),
              scope: "guild-user",
            },
          });
        }),
    });

    const configLayer = Layer.succeed(GuildCooldownConfig, {
      getCooldownSeconds: (guildId, routeKey) =>
        Effect.succeed(guildId === GUILD_A && routeKey === "slash:lfg post" ? 15 : 0),
    });

    const program = Effect.gen(function* () {
      const app = yield* Conducord.make({
        routes: [lfgGroup, resetCmd],
        plugins: [plugin],
        appLayer: configLayer,
      });

      const dispatcher = InteractionDispatcher.make(app.registry);
      const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

      yield* Effect.gen(function* () {
        const r1 = yield* dispatch(
          makeSlashInteraction({
            name: "lfg",
            subcommand: "post",
            guildId: GUILD_A,
            userId: USER_A,
          }),
        );

        const r2 = yield* dispatch(
          makeSlashInteraction({
            name: "lfg",
            subcommand: "post",
            guildId: GUILD_A,
            userId: USER_A,
          }),
        );

        const otherGuild = yield* dispatch(
          makeSlashInteraction({
            name: "lfg",
            subcommand: "post",
            guildId: GUILD_B,
            userId: USER_A,
          }),
        );

        expect(replyContentOf(r1.body)).toBe("posted");
        expect(replyContentOf(r2.body)).toBe("You are being rate limited. Try again in 15s.");
        expect(replyContentOf(otherGuild.body)).toBe("posted");

        const resetRes = yield* dispatch(
          makeSlashInteraction({ name: "reset-cooldown", guildId: GUILD_A, userId: USER_B }),
        );

        expect(replyContentOf(resetRes.body)).toBe("reset");

        const r3 = yield* dispatch(
          makeSlashInteraction({
            name: "lfg",
            subcommand: "post",
            guildId: GUILD_A,
            userId: USER_A,
          }),
        );

        expect(replyContentOf(r3.body)).toBe("posted");
      }).pipe(Effect.provide(app.appLayer));
    }).pipe(Effect.provide(TestClock.layer()));

    await Effect.runPromise(program);
  });

  it("isolates stacked global defaultPolicy and per-route RateLimit.guard without double-counting", async () => {
    const guarded = Command.slash({
      name: "heavy",
      description: "Heavy command",
      middleware: [RateLimit.guard({ window: "30 seconds", limit: 1 })],
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const bypassedRoute = Command.slash({
      name: "free",
      description: "Bypassed route",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("free-ok");
        }),
    });

    const plugin = RateLimitPlugin.make({
      defaultPolicy: { window: "5 seconds", limit: 1 },
      routes: {
        "slash:free": RateLimitDecision.Bypass(),
      },
    });

    const program = Effect.gen(function* () {
      const app = yield* Conducord.make({
        routes: [guarded, bypassedRoute],
        plugins: [plugin],
        appLayer: Layer.empty,
      });

      const dispatcher = InteractionDispatcher.make(app.registry);
      const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

      yield* Effect.gen(function* () {
        const first = yield* dispatch(
          makeSlashInteraction({ name: "heavy", guildId: GUILD_A, userId: USER_A }),
        );

        expect(replyContentOf(first.body)).toBe("ok");

        yield* TestClock.adjust("6 seconds");

        const second = yield* dispatch(
          makeSlashInteraction({ name: "heavy", guildId: GUILD_A, userId: USER_A }),
        );

        expect(replyContentOf(second.body)).toBe("You are being rate limited. Try again in 24s.");

        const free1 = yield* dispatch(
          makeSlashInteraction({ name: "free", guildId: GUILD_A, userId: USER_A }),
        );

        const free2 = yield* dispatch(
          makeSlashInteraction({ name: "free", guildId: GUILD_A, userId: USER_A }),
        );

        expect(replyContentOf(free1.body)).toBe("free-ok");
        expect(replyContentOf(free2.body)).toBe("free-ok");
      }).pipe(Effect.provide(app.appLayer));
    }).pipe(Effect.provide(TestClock.layer()));

    await Effect.runPromise(program);
  });

  it("supports storeOnly plugin with per-route RateLimit.guard on buttons and skips autocomplete", async () => {
    const search = Command.slash({
      name: "search",
      description: "Search with autocomplete",
      options: {
        query: CommandOption.string({ description: "Query", autocomplete: true }),
      },
      autocomplete: {
        query: () => Effect.succeed([{ name: "One", value: "one" }]),
      },
      middleware: [RateLimit.guard({ window: "10 seconds", limit: 1 })],
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("searched");
        }),
    });

    const refreshBtn = Action.button({
      id: "refresh",
      ackPolicy: "Immediate",
      middleware: [RateLimit.guard({ window: "10 seconds", limit: 1 })],
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* UpdateResponder;

          yield* responder.update("refreshed");
        }),
    });

    const program = Effect.gen(function* () {
      const app = yield* Conducord.make({
        routes: [search, refreshBtn],
        plugins: [RateLimitPlugin.storeOnly()],
        appLayer: Layer.empty,
      });

      const dispatcher = InteractionDispatcher.make(app.registry);
      const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

      yield* Effect.gen(function* () {
        const auto1 = yield* dispatch(makeAutocompleteInteraction("search", GUILD_A));
        const auto2 = yield* dispatch(makeAutocompleteInteraction("search", GUILD_A));

        expect(auto1.body.type).toBe(
          InteractionCallbackType.enums.ApplicationCommandAutocompleteResult,
        );
        expect(auto2.body.type).toBe(
          InteractionCallbackType.enums.ApplicationCommandAutocompleteResult,
        );

        const customId = yield* refreshBtn.customId([]);
        const btn1 = yield* dispatch(makeButtonInteraction(customId, GUILD_A, USER_A));
        const btn2 = yield* dispatch(makeButtonInteraction(customId, GUILD_A, USER_A));

        expect(btn1.body.type).toBe(InteractionCallbackType.enums.UpdateMessage);
        expect(replyContentOf(btn2.body)).toBe("You are being rate limited. Try again in 10s.");
      }).pipe(Effect.provide(app.appLayer));
    }).pipe(Effect.provide(TestClock.layer()));

    await Effect.runPromise(program);
  });

  it("handles DM fallback policies and channel scopes accurately", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("pong");
        }),
    });

    const runScenario = (
      scope: "guild-user" | "channel",
      dmFallback: "user" | "bypass" | "global",
      interactions: ReadonlyArray<Interaction>,
    ) =>
      Effect.gen(function* () {
        const app = yield* Conducord.make({
          routes: [ping],
          plugins: [
            RateLimitPlugin.make({
              defaultPolicy: { window: "10 seconds", scope, dmFallback },
            }),
          ],
          appLayer: Layer.empty,
        });

        const dispatcher = InteractionDispatcher.make(app.registry);
        const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

        return yield* Effect.forEach(interactions, (interaction) =>
          dispatch(interaction).pipe(Effect.map((res) => replyContentOf(res.body))),
        ).pipe(Effect.provide(app.appLayer));
      });

    const program = Effect.gen(function* () {
      const dmBypass = yield* runScenario("guild-user", "bypass", [
        makeSlashInteraction({ userId: USER_A }),
        makeSlashInteraction({ userId: USER_A }),
      ]);

      expect(dmBypass).toEqual(["pong", "pong"]);

      const dmUser = yield* runScenario("guild-user", "user", [
        makeSlashInteraction({ userId: USER_A }),
        makeSlashInteraction({ userId: USER_A }),
        makeSlashInteraction({ userId: USER_B }),
      ]);

      expect(dmUser).toEqual(["pong", "You are being rate limited. Try again in 10s.", "pong"]);

      const channelScoped = yield* runScenario("channel", "user", [
        makeSlashInteraction({ guildId: GUILD_A, channelId: CHANNEL_A, userId: USER_A }),
        makeSlashInteraction({ guildId: GUILD_A, channelId: CHANNEL_A, userId: USER_B }),
        makeSlashInteraction({ guildId: GUILD_A, channelId: CHANNEL_B, userId: USER_B }),
      ]);

      expect(channelScoped).toEqual([
        "pong",
        "You are being rate limited. Try again in 10s.",
        "pong",
      ]);
    }).pipe(Effect.provide(TestClock.layer()));

    await Effect.runPromise(program);
  });

  it("supports fail-open and fail-closed on RateLimitStoreError and emits Debug rate_limited telemetry", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("pong");
        }),
    });

    const failingStore = Layer.succeed(RateLimitStore, {
      consume: (key) =>
        Effect.fail(
          new RateLimitStoreError({
            operation: "consume",
            key,
            reason: "redis connection refused",
          }),
        ),
      peek: (key) =>
        Effect.fail(
          new RateLimitStoreError({
            operation: "peek",
            key,
            reason: "redis connection refused",
          }),
        ),
      reset: (key) =>
        Effect.fail(
          new RateLimitStoreError({
            operation: "reset",
            key,
            reason: "redis connection refused",
          }),
        ),
    });

    const program = Effect.gen(function* () {
      const openApp = yield* Conducord.make({
        routes: [ping],
        plugins: [
          RateLimitPlugin.withExternalStore({
            defaultPolicy: { window: "10 seconds" },
            onStoreError: "fail-open",
          }),
        ],
        appLayer: failingStore,
      });

      const openDispatcher = InteractionDispatcher.make(openApp.registry);

      const openDispatch = Option.getOrThrow(
        Option.fromUndefinedOr(openDispatcher.dispatchWithFollowup),
      );

      const openRes = yield* openDispatch(
        makeSlashInteraction({ guildId: GUILD_A, userId: USER_A }),
      ).pipe(Effect.provide(openApp.appLayer));

      expect(replyContentOf(openRes.body)).toBe("pong");

      const closedApp = yield* Conducord.make({
        routes: [ping],
        plugins: [
          RateLimitPlugin.withExternalStore({
            defaultPolicy: { window: "10 seconds" },
            onStoreError: "fail-closed",
          }),
        ],
        appLayer: failingStore,
      });

      const closedDispatcher = InteractionDispatcher.make(closedApp.registry);

      const closedDispatch = Option.getOrThrow(
        Option.fromUndefinedOr(closedDispatcher.dispatchWithFollowup),
      );

      const closedRes = yield* closedDispatch(
        makeSlashInteraction({ guildId: GUILD_A, userId: USER_A }),
      ).pipe(Effect.provide(closedApp.appLayer));

      expect(replyContentOf(closedRes.body)).toBe("Rate limit service is temporarily unavailable.");

      const capturedGuardErrors: Array<GuardError> = [];

      const telemetryApp = yield* Conducord.make({
        routes: [ping],
        plugins: [
          RateLimitPlugin.make({
            defaultPolicy: {
              window: "10 seconds",
              message: ({ retryAfterMs }) => `Slow down (${String(retryAfterMs)}ms)`,
            },
          }),
        ],
        appLayer: Layer.empty,
        onError: ({ cause }) => {
          const err = Cause.findErrorOption(cause);

          if (Option.isSome(err) && Predicate.isTagged(err.value, "GuardError")) {
            capturedGuardErrors.push(err.value);
          }

          return "custom-rate-limit";
        },
      });

      const telemetryDispatcher = Option.isSome(telemetryApp.onError)
        ? InteractionDispatcher.make(telemetryApp.registry, {
            onError: telemetryApp.onError.value,
          })
        : InteractionDispatcher.make(telemetryApp.registry);

      const telemetryDispatch = Option.getOrThrow(
        Option.fromUndefinedOr(telemetryDispatcher.dispatchWithFollowup),
      );

      yield* Effect.gen(function* () {
        yield* telemetryDispatch(makeSlashInteraction({ guildId: GUILD_A, userId: USER_A }));

        const deniedRes = yield* telemetryDispatch(
          makeSlashInteraction({ guildId: GUILD_A, userId: USER_A }),
        );

        expect(replyContentOf(deniedRes.body)).toBe("custom-rate-limit");
      }).pipe(Effect.provide(telemetryApp.appLayer));

      expect(capturedGuardErrors.length).toBe(1);
      expect(capturedGuardErrors[0]?.code).toBe("RATE_LIMITED");
      expect(capturedGuardErrors[0]?.message).toBe("Slow down (10000ms)");
      expect(Option.getOrUndefined(capturedGuardErrors[0]?.retryAfterMs ?? Option.none())).toBe(
        10_000,
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          Logger.layer([Logger.make(() => undefined)]),
          Layer.succeed(References.MinimumLogLevel, "Debug"),
        ),
      ),
    );

    await Effect.runPromise(program);
  });

  it("enforces compile-time service requirements for external store and dynamic resolvePolicy", () => {
    class MissingGuildConfig extends Context.Service<
      MissingGuildConfig,
      { readonly cooldown: number }
    >()("test/MissingGuildConfig") {}

    const ping = Command.slash({
      name: "ping",
      description: "Ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("pong");
        }),
    });

    const externalPlugin = RateLimitPlugin.withExternalStore({
      defaultPolicy: { window: "5 seconds" },
    });

    const dynamicPlugin = RateLimitPlugin.make({
      resolvePolicy: () =>
        Effect.gen(function* () {
          const cfg = yield* MissingGuildConfig;

          return RateLimitDecision.Enforce({
            policy: { window: Duration.seconds(cfg.cooldown) },
          });
        }),
    });

    const checkExternalMissingStore = () =>
      Conducord.make({
        routes: [ping],
        plugins: [externalPlugin],
        appLayer: Layer.empty,
      });

    const checkDynamicMissingService = () =>
      Conducord.make({
        routes: [ping],
        plugins: [dynamicPlugin],
        appLayer: Layer.empty,
      });

    const dispatchExternal = () =>
      Effect.gen(function* () {
        const app = yield* checkExternalMissingStore();
        const dispatcher = InteractionDispatcher.make(app.registry);
        const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

        return yield* dispatch(makeSlashInteraction()).pipe(Effect.provide(app.appLayer));
      });

    const dispatchDynamic = () =>
      Effect.gen(function* () {
        const app = yield* checkDynamicMissingService();
        const dispatcher = InteractionDispatcher.make(app.registry);
        const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

        return yield* dispatch(makeSlashInteraction()).pipe(Effect.provide(app.appLayer));
      });

    type AssertNever<T extends never> = T;

    // @ts-expect-error RateLimitStore is required by externalPlugin but omitted from appLayer
    type _CheckExternal = AssertNever<Effect.Services<ReturnType<typeof dispatchExternal>>>;

    // @ts-expect-error MissingGuildConfig is required by resolvePolicy but omitted from appLayer
    type _CheckDynamic = AssertNever<Effect.Services<ReturnType<typeof dispatchDynamic>>>;

    expect(Predicate.isFunction(dispatchExternal)).toBe(true);
    expect(Predicate.isFunction(dispatchDynamic)).toBe(true);
  });
});

describe("RateLimitStore.redis and HTTP rate-limit helpers", () => {
  interface FakeRedisState {
    readonly entries: Map<string, { count: number; expiresAtMs: number | undefined }>;
    readonly pexpireCalls: Array<{ readonly key: string; readonly ms: number }>;
    readonly delCalls: Array<string>;
    nowMs: number;
  }

  const makeFakeRedisClient = (options?: { readonly numericGet?: boolean }) => {
    const state: FakeRedisState = {
      entries: new Map(),
      pexpireCalls: [],
      delCalls: [],
      nowMs: 1_000_000,
    };

    const readLive = (key: string) => {
      const entry = state.entries.get(key);

      if (entry === undefined) {
        return undefined;
      }

      if (entry.expiresAtMs !== undefined && entry.expiresAtMs <= state.nowMs) {
        state.entries.delete(key);

        return undefined;
      }

      return entry;
    };

    const client: RedisRateLimitClient = {
      incr: (key) => {
        const existing = readLive(key);

        if (existing === undefined) {
          state.entries.set(key, { count: 1, expiresAtMs: undefined });

          return Promise.resolve(1);
        }

        existing.count += 1;

        return Promise.resolve(existing.count);
      },
      pexpire: (key, milliseconds) => {
        state.pexpireCalls.push({ key, ms: milliseconds });
        const existing = readLive(key);

        if (existing === undefined) {
          return Promise.resolve(0);
        }

        existing.expiresAtMs = state.nowMs + milliseconds;

        return Promise.resolve(1);
      },
      pttl: (key) => {
        const existing = readLive(key);

        if (existing === undefined) {
          return Promise.resolve(-2);
        }

        if (existing.expiresAtMs === undefined) {
          return Promise.resolve(-1);
        }

        return Promise.resolve(Math.max(0, existing.expiresAtMs - state.nowMs));
      },
      get: (key) => {
        const existing = readLive(key);

        if (existing === undefined) {
          return Promise.resolve(null);
        }

        return Promise.resolve(
          options?.numericGet === true ? existing.count : String(existing.count),
        );
      },
      del: (key) => {
        state.delCalls.push(key);
        const existed = state.entries.delete(key);

        return Promise.resolve(existed ? 1 : 0);
      },
    };

    return { client, state };
  };

  it("enforces fixed-window allow/limit, calls pexpire on first hit, supports peek and reset", async () => {
    const { client, state } = makeFakeRedisClient();

    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;
      const now = yield* Clock.currentTimeMillis;

      const beforePeek = yield* store.peek("api:user:1", 2);
      expect(beforePeek).toEqual(
        RateLimitResult.Allowed({ limit: 2, remaining: 2, resetAtMs: now }),
      );

      const first = yield* store.consume("api:user:1", 2, 10_000);
      expect(first).toEqual(
        RateLimitResult.Allowed({ limit: 2, remaining: 1, resetAtMs: now + 10_000 }),
      );
      expect(state.pexpireCalls).toEqual([{ key: "conducord:rl:api:user:1", ms: 10_000 }]);

      state.nowMs += 3_000;

      const midPeek = yield* store.peek("api:user:1", 2);
      expect(midPeek).toEqual(
        RateLimitResult.Allowed({ limit: 2, remaining: 1, resetAtMs: now + 7_000 }),
      );

      const second = yield* store.consume("api:user:1", 2, 10_000);
      expect(second).toEqual(
        RateLimitResult.Allowed({ limit: 2, remaining: 0, resetAtMs: now + 7_000 }),
      );
      expect(state.pexpireCalls).toHaveLength(1);

      const atLimitPeek = yield* store.peek("api:user:1", 2);
      expect(atLimitPeek).toEqual(
        RateLimitResult.Limited({
          limit: 2,
          remaining: 0,
          retryAfterMs: 7_000,
          resetAtMs: now + 7_000,
        }),
      );

      const third = yield* store.consume("api:user:1", 2, 10_000);
      expect(third).toEqual(
        RateLimitResult.Limited({
          limit: 2,
          remaining: 0,
          retryAfterMs: 7_000,
          resetAtMs: now + 7_000,
        }),
      );

      yield* store.reset("api:user:1");
      expect(state.delCalls).toEqual(["conducord:rl:api:user:1"]);

      const afterReset = yield* store.consume("api:user:1", 2, 10_000);
      expect(afterReset).toEqual(
        RateLimitResult.Allowed({ limit: 2, remaining: 1, resetAtMs: now + 10_000 }),
      );
      expect(state.pexpireCalls).toHaveLength(2);
    }).pipe(Effect.provide(Layer.mergeAll(RateLimitStore.redis(client), TestClock.layer())));

    await Effect.runPromise(program);
  });

  it("self-heals missing TTL (pttl < 0), supports numeric get replies and custom keyPrefix", async () => {
    const { client, state } = makeFakeRedisClient({ numericGet: true });
    state.entries.set("app:rl:orphan", { count: 1, expiresAtMs: undefined });

    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;
      const now = yield* Clock.currentTimeMillis;

      const healed = yield* store.consume("orphan", 3, 5_000);
      expect(healed).toEqual(
        RateLimitResult.Allowed({ limit: 3, remaining: 1, resetAtMs: now + 5_000 }),
      );
      expect(state.pexpireCalls).toEqual([{ key: "app:rl:orphan", ms: 5_000 }]);

      const peeked = yield* store.peek("orphan", 3);
      expect(peeked).toEqual(
        RateLimitResult.Allowed({ limit: 3, remaining: 1, resetAtMs: now + 5_000 }),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(RateLimitStore.redis(client, { keyPrefix: "app:rl" }), TestClock.layer()),
      ),
    );

    await Effect.runPromise(program);
  });

  it("maps rejected Redis promises to RateLimitStoreError for consume, peek, and reset", async () => {
    const failingClient: RedisRateLimitClient = {
      incr: () => Promise.reject(new Error("ECONNREFUSED")),
      pexpire: () => Promise.reject(new Error("ECONNREFUSED")),
      pttl: () => Promise.reject(new Error("ECONNREFUSED")),
      get: () => Promise.reject(new Error("read timeout")),
      del: () => Promise.reject(new Error("write timeout")),
    };

    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;

      const consumeExit = yield* Effect.exit(store.consume("k1", 5, 1_000));
      expect(Exit.isFailure(consumeExit)).toBe(true);

      if (Exit.isFailure(consumeExit)) {
        const err = Cause.findErrorOption(consumeExit.cause);
        expect(Option.isSome(err)).toBe(true);

        if (Option.isSome(err)) {
          expect(err.value).toEqual(
            new RateLimitStoreError({
              operation: "consume",
              key: "k1",
              reason: "ECONNREFUSED",
            }),
          );
        }
      }

      const peekExit = yield* Effect.exit(store.peek("k2", 5));
      expect(Exit.isFailure(peekExit)).toBe(true);

      if (Exit.isFailure(peekExit)) {
        const err = Cause.findErrorOption(peekExit.cause);

        if (Option.isSome(err)) {
          expect(err.value).toEqual(
            new RateLimitStoreError({
              operation: "peek",
              key: "k2",
              reason: "read timeout",
            }),
          );
        }
      }

      const resetExit = yield* Effect.exit(store.reset("k3"));
      expect(Exit.isFailure(resetExit)).toBe(true);

      if (Exit.isFailure(resetExit)) {
        const err = Cause.findErrorOption(resetExit.cause);

        if (Option.isSome(err)) {
          expect(err.value).toEqual(
            new RateLimitStoreError({
              operation: "reset",
              key: "k3",
              reason: "write timeout",
            }),
          );
        }
      }
    }).pipe(Effect.provide(RateLimitStore.redis(failingClient)));

    await Effect.runPromise(program);
  });

  it("supports RateLimit.check, RateLimit.headers, and RateLimit.httpMiddleware with 429 headers", async () => {
    const { client } = makeFakeRedisClient();
    const storeLayer = RateLimitStore.redis(client);

    const directResults = await Effect.runPromise(
      Effect.gen(function* () {
        const r1 = yield* RateLimit.check("session:abc", {
          window: "30 seconds",
          limit: 1,
          keyPrefix: "rpc",
        });

        const r2 = yield* RateLimit.check("session:abc", {
          window: "30 seconds",
          limit: 1,
          keyPrefix: "rpc",
        });

        return { r1, r2 };
      }).pipe(Effect.provide(Layer.mergeAll(storeLayer, TestClock.layer()))),
    );

    expect(RateLimitResult.$is("Allowed")(directResults.r1)).toBe(true);
    expect(RateLimitResult.$is("Limited")(directResults.r2)).toBe(true);
    expect(RateLimit.headers(directResults.r1)["X-RateLimit-Limit"]).toBe("1");
    expect(RateLimit.headers(directResults.r1)["X-RateLimit-Remaining"]).toBe("0");
    expect(RateLimit.headers(directResults.r2)["Retry-After"]).toBe("30");

    const limitPing = RateLimit.httpMiddleware({
      window: "10 seconds",
      limit: 2,
      trustProxy: "cloudflare",
    });

    const httpLayer = HttpRouter.add(
      "GET",
      "/api/ping",
      limitPing(Effect.succeed(HttpServerResponse.text("pong"))),
    ).pipe(Layer.provideMerge(RateLimitStore.memory()));

    const web = HttpEdge.toWebHandler(httpLayer);

    try {
      const req1 = await web.fetch(
        new Request("https://example.com/api/ping", {
          headers: { "cf-connecting-ip": "203.0.113.10" },
        }),
      );

      expect(req1.status).toBe(200);
      expect(await req1.text()).toBe("pong");
      expect(req1.headers.get("x-ratelimit-limit")).toBe("2");
      expect(req1.headers.get("x-ratelimit-remaining")).toBe("1");

      const req2 = await web.fetch(
        new Request("https://example.com/api/ping", {
          headers: { "cf-connecting-ip": "203.0.113.10" },
        }),
      );

      expect(req2.status).toBe(200);
      expect(req2.headers.get("x-ratelimit-remaining")).toBe("0");

      const req3 = await web.fetch(
        new Request("https://example.com/api/ping", {
          headers: { "cf-connecting-ip": "203.0.113.10" },
        }),
      );

      expect(req3.status).toBe(429);
      expect(req3.headers.get("x-ratelimit-limit")).toBe("2");
      expect(req3.headers.get("x-ratelimit-remaining")).toBe("0");
      expect(Number(req3.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

      const otherIp = await web.fetch(
        new Request("https://example.com/api/ping", {
          headers: { "cf-connecting-ip": "198.51.100.7" },
        }),
      );

      expect(otherIp.status).toBe(200);
      expect(otherIp.headers.get("x-ratelimit-remaining")).toBe("1");
    } finally {
      await web.dispose();
    }
  });

  it("supports custom keyResolver bypass and fail-open / fail-closed modes in RateLimit.httpMiddleware", async () => {
    const failingStore = Layer.succeed(RateLimitStore, {
      consume: (key) =>
        Effect.fail(
          new RateLimitStoreError({
            operation: "consume",
            key,
            reason: "redis offline",
          }),
        ),
      peek: (key) =>
        Effect.fail(
          new RateLimitStoreError({
            operation: "peek",
            key,
            reason: "redis offline",
          }),
        ),
      reset: (key) =>
        Effect.fail(
          new RateLimitStoreError({
            operation: "reset",
            key,
            reason: "redis offline",
          }),
        ),
    });

    const openLimit = RateLimit.httpMiddleware({
      window: "10 seconds",
      limit: 1,
      onStoreError: "fail-open",
    });

    const closedLimit = RateLimit.httpMiddleware({
      window: "10 seconds",
      limit: 1,
      onStoreError: "fail-closed",
      keyResolver: (request) =>
        request.headers["x-bypass"] === "1"
          ? Option.none()
          : Option.some(request.headers["x-user-id"] ?? "anon"),
    });

    const openWeb = HttpEdge.toWebHandler(
      HttpRouter.add(
        "GET",
        "/api/data",
        openLimit(Effect.succeed(HttpServerResponse.text("ok"))),
      ).pipe(Layer.provideMerge(failingStore)),
      { disableLogger: true },
    );

    const closedWeb = HttpEdge.toWebHandler(
      HttpRouter.add(
        "GET",
        "/api/data",
        closedLimit(Effect.succeed(HttpServerResponse.text("ok"))),
      ).pipe(Layer.provideMerge(failingStore)),
      { disableLogger: true },
    );

    try {
      const openRes = await openWeb.fetch(new Request("https://example.com/api/data"));
      expect(openRes.status).toBe(200);

      const bypassRes = await closedWeb.fetch(
        new Request("https://example.com/api/data", {
          headers: { "x-bypass": "1" },
        }),
      );

      expect(bypassRes.status).toBe(200);

      const closedRes = await closedWeb.fetch(
        new Request("https://example.com/api/data", {
          headers: { "x-user-id": "user-42" },
        }),
      );

      expect(closedRes.status).toBe(503);
    } finally {
      await openWeb.dispose();
      await closedWeb.dispose();
    }
  });

  it("uses atomic Lua EVAL path when Redis client provides eval and validates reply", async () => {
    const evalCalls: Array<{
      readonly script: string;
      readonly numKeys: number;
      readonly args: ReadonlyArray<string>;
    }> = [];

    let fallbackCalled = false;
    let hitCount = 0;

    const evalClient: RedisRateLimitClient = {
      incr: () => {
        fallbackCalled = true;

        return Promise.resolve(1);
      },
      pexpire: () => {
        fallbackCalled = true;

        return Promise.resolve(1);
      },
      pttl: () => {
        fallbackCalled = true;

        return Promise.resolve(10_000);
      },
      get: () => Promise.resolve(null),
      del: () => Promise.resolve(1),
      eval: (script, numKeys, ...args) => {
        evalCalls.push({ script, numKeys, args });
        hitCount += 1;

        if (hitCount === 1) {
          return Promise.resolve([1, 10_000]);
        }

        if (hitCount === 2) {
          return Promise.resolve(["2", "7500"]);
        }

        return Promise.resolve("invalid-reply");
      },
    };

    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;
      const now = yield* Clock.currentTimeMillis;

      const first = yield* store.consume("atomic:1", 1, 10_000);
      expect(first).toEqual(
        RateLimitResult.Allowed({ limit: 1, remaining: 0, resetAtMs: now + 10_000 }),
      );

      const second = yield* store.consume("atomic:1", 1, 10_000);
      expect(second).toEqual(
        RateLimitResult.Limited({
          limit: 1,
          remaining: 0,
          retryAfterMs: 7_500,
          resetAtMs: now + 7_500,
        }),
      );

      const badExit = yield* Effect.exit(store.consume("atomic:1", 1, 10_000));
      expect(Exit.isFailure(badExit)).toBe(true);

      if (Exit.isFailure(badExit)) {
        const err = Cause.findErrorOption(badExit.cause);
        expect(Option.isSome(err)).toBe(true);

        if (Option.isSome(err)) {
          expect(err.value.operation).toBe("consume");
          expect(err.value.key).toBe("atomic:1");
        }
      }
    }).pipe(Effect.provide(Layer.mergeAll(RateLimitStore.redis(evalClient), TestClock.layer())));

    await Effect.runPromise(program);

    expect(fallbackCalled).toBe(false);
    expect(evalCalls).toHaveLength(3);
    expect(evalCalls[0]?.numKeys).toBe(1);
    expect(evalCalls[0]?.args).toEqual(["conducord:rl:atomic:1", "10000"]);
  });

  it("recovers from pttl === -2 race without calling pexpire on a dead key and clamps peek retryAfterMs >= 1 on pttl === -1", async () => {
    const ops: Array<string> = [];
    let incrCall = 0;

    const racingClient: RedisRateLimitClient = {
      incr: (key) => {
        incrCall += 1;
        ops.push(`incr:${key}#${String(incrCall)}`);

        return Promise.resolve(incrCall === 1 ? 2 : 1);
      },
      pttl: (key) => {
        ops.push(`pttl:${key}`);

        return Promise.resolve(incrCall === 1 ? -2 : -1);
      },
      pexpire: (key, ms) => {
        ops.push(`pexpire:${key}:${String(ms)}`);

        return Promise.resolve(1);
      },
      get: (key) => {
        ops.push(`get:${key}`);

        return Promise.resolve("3");
      },
      del: () => Promise.resolve(1),
    };

    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;
      const now = yield* Clock.currentTimeMillis;

      const recovered = yield* store.consume("race:k", 2, 8_000);
      expect(recovered).toEqual(
        RateLimitResult.Allowed({ limit: 2, remaining: 1, resetAtMs: now + 8_000 }),
      );

      const peekNoTtl = yield* store.peek("race:k", 2);
      expect(RateLimitResult.$is("Limited")(peekNoTtl)).toBe(true);

      if (RateLimitResult.$is("Limited")(peekNoTtl)) {
        expect(peekNoTtl.retryAfterMs).toBeGreaterThanOrEqual(1);
      }
    }).pipe(Effect.provide(Layer.mergeAll(RateLimitStore.redis(racingClient), TestClock.layer())));

    await Effect.runPromise(program);

    expect(ops).toEqual([
      "incr:conducord:rl:race:k#1",
      "pttl:conducord:rl:race:k",
      "incr:conducord:rl:race:k#2",
      "pexpire:conducord:rl:race:k:8000",
      "get:conducord:rl:race:k",
      "pttl:conducord:rl:race:k",
    ]);
  });

  it("omits rate-limit headers on both 200 and 429 responses when includeHeaders is false", async () => {
    const limitNoHeaders = RateLimit.httpMiddleware({
      window: "10 seconds",
      limit: 1,
      includeHeaders: false,
      trustProxy: "cloudflare",
    });

    const web = HttpEdge.toWebHandler(
      HttpRouter.add(
        "GET",
        "/api/silent",
        limitNoHeaders(Effect.succeed(HttpServerResponse.text("ok"))),
      ).pipe(Layer.provideMerge(RateLimitStore.memory())),
    );

    try {
      const first = await web.fetch(
        new Request("https://example.com/api/silent", {
          headers: { "cf-connecting-ip": "198.51.100.42" },
        }),
      );

      expect(first.status).toBe(200);
      expect(first.headers.get("x-ratelimit-limit")).toBeNull();
      expect(first.headers.get("x-ratelimit-remaining")).toBeNull();
      expect(first.headers.get("x-ratelimit-reset")).toBeNull();

      const second = await web.fetch(
        new Request("https://example.com/api/silent", {
          headers: { "cf-connecting-ip": "198.51.100.42" },
        }),
      );

      expect(second.status).toBe(429);
      expect(await second.text()).toBe("Too Many Requests");
      expect(second.headers.get("x-ratelimit-limit")).toBeNull();
      expect(second.headers.get("x-ratelimit-remaining")).toBeNull();
      expect(second.headers.get("x-ratelimit-reset")).toBeNull();
      expect(second.headers.get("retry-after")).toBeNull();
    } finally {
      await web.dispose();
    }
  });

  it("validates HttpProxyTrust literals with Schema.is", () => {
    const isHttpProxyTrust = Schema.is(HttpProxyTrust);

    expect(isHttpProxyTrust("none")).toBe(true);
    expect(isHttpProxyTrust("cloudflare")).toBe(true);
    expect(isHttpProxyTrust("x-forwarded-for")).toBe(true);
    expect(isHttpProxyTrust("x-real-ip")).toBe(true);
    expect(isHttpProxyTrust("forwarded")).toBe(false);
    expect(isHttpProxyTrust("")).toBe(false);
    expect(isHttpProxyTrust(42)).toBe(false);
  });

  it("extracts HTTP client keys securely across HttpProxyTrust modes and trustedProxyHops", () => {
    const makeRequest = (
      headers: Record<string, string>,
      remoteAddress: Option.Option<string> = Option.none(),
    ) =>
      HttpServerRequest.fromWeb(new Request("https://example.com/api/test", { headers })).modify({
        remoteAddress,
      });

    const spoofedWithRemote = makeRequest(
      {
        "cf-connecting-ip": "203.0.113.10",
        "x-forwarded-for": "203.0.113.11, 198.51.100.20",
        "x-real-ip": "203.0.113.12",
      },
      Option.some(" 192.0.2.50 "),
    );

    expect(extractHttpClientKey(spoofedWithRemote)).toEqual(Option.some("192.0.2.50"));
    expect(extractHttpClientKey(spoofedWithRemote, { trustProxy: "none" })).toEqual(
      Option.some("192.0.2.50"),
    );

    const blankRemote = makeRequest(
      {
        "cf-connecting-ip": "203.0.113.10",
        "x-forwarded-for": "203.0.113.11",
        "x-real-ip": "203.0.113.12",
      },
      Option.some("   "),
    );

    expect(extractHttpClientKey(blankRemote)).toEqual(Option.none());
    expect(extractHttpClientKey(makeRequest({ "cf-connecting-ip": "203.0.113.10" }))).toEqual(
      Option.none(),
    );

    expect(extractHttpClientKey(spoofedWithRemote, { trustProxy: "cloudflare" })).toEqual(
      Option.some("203.0.113.10"),
    );

    const noCfHeader = makeRequest(
      {
        "x-forwarded-for": "203.0.113.11",
        "x-real-ip": "203.0.113.12",
      },
      Option.some("192.0.2.51"),
    );

    expect(extractHttpClientKey(noCfHeader, { trustProxy: "cloudflare" })).toEqual(
      Option.some("192.0.2.51"),
    );
    expect(
      extractHttpClientKey(makeRequest({ "x-forwarded-for": "203.0.113.11" }), {
        trustProxy: "cloudflare",
      }),
    ).toEqual(Option.none());

    const xffChain = makeRequest(
      {
        "cf-connecting-ip": "203.0.113.99",
        "x-forwarded-for": "198.51.100.1, 203.0.113.20, 198.51.100.30",
        "x-real-ip": "203.0.113.98",
      },
      Option.some("192.0.2.52"),
    );

    expect(extractHttpClientKey(xffChain, { trustProxy: "x-forwarded-for" })).toEqual(
      Option.some("198.51.100.30"),
    );
    expect(
      extractHttpClientKey(xffChain, { trustProxy: "x-forwarded-for", trustedProxyHops: 2 }),
    ).toEqual(Option.some("203.0.113.20"));
    expect(
      extractHttpClientKey(xffChain, { trustProxy: "x-forwarded-for", trustedProxyHops: 4 }),
    ).toEqual(Option.some("192.0.2.52"));
    expect(
      extractHttpClientKey(makeRequest({ "x-forwarded-for": "198.51.100.1" }), {
        trustProxy: "x-forwarded-for",
        trustedProxyHops: 2,
      }),
    ).toEqual(Option.none());

    for (const invalidHops of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        extractHttpClientKey(xffChain, {
          trustProxy: "x-forwarded-for",
          trustedProxyHops: invalidHops,
        }),
      ).toEqual(Option.some("192.0.2.52"));
      expect(
        extractHttpClientKey(makeRequest({ "x-forwarded-for": "198.51.100.1" }), {
          trustProxy: "x-forwarded-for",
          trustedProxyHops: invalidHops,
        }),
      ).toEqual(Option.none());
    }

    expect(extractHttpClientKey(spoofedWithRemote, { trustProxy: "x-real-ip" })).toEqual(
      Option.some("203.0.113.12"),
    );

    const noRealIpHeader = makeRequest(
      {
        "cf-connecting-ip": "203.0.113.10",
        "x-forwarded-for": "203.0.113.11",
      },
      Option.some("192.0.2.53"),
    );

    expect(extractHttpClientKey(noRealIpHeader, { trustProxy: "x-real-ip" })).toEqual(
      Option.some("192.0.2.53"),
    );
  });

  it("ignores rotating spoofed proxy headers by default and enforces shared bucket", async () => {
    const defaultLimit = RateLimit.httpMiddleware({
      window: "10 seconds",
      limit: 2,
    });

    const web = HttpEdge.toWebHandler(
      HttpRouter.add(
        "GET",
        "/api/default-trust",
        defaultLimit(Effect.succeed(HttpServerResponse.text("ok"))),
      ).pipe(Layer.provideMerge(RateLimitStore.memory())),
      { disableLogger: true },
    );

    try {
      const req1 = await web.fetch(
        new Request("https://example.com/api/default-trust", {
          headers: {
            "cf-connecting-ip": "203.0.113.1",
            "x-forwarded-for": "203.0.113.1",
            "x-real-ip": "203.0.113.1",
          },
        }),
      );

      const req2 = await web.fetch(
        new Request("https://example.com/api/default-trust", {
          headers: {
            "cf-connecting-ip": "203.0.113.2",
            "x-forwarded-for": "203.0.113.2",
            "x-real-ip": "203.0.113.2",
          },
        }),
      );

      const req3 = await web.fetch(
        new Request("https://example.com/api/default-trust", {
          headers: {
            "cf-connecting-ip": "203.0.113.3",
            "x-forwarded-for": "203.0.113.3",
            "x-real-ip": "203.0.113.3",
          },
        }),
      );

      expect(req1.status).toBe(200);
      expect(req2.status).toBe(200);
      expect(req3.status).toBe(429);
    } finally {
      await web.dispose();
    }
  });

  it("ignores spoofed leftmost x-forwarded-for entries and buckets on rightmost untrusted IP", async () => {
    const xffLimit = RateLimit.httpMiddleware({
      window: "10 seconds",
      limit: 1,
      trustProxy: "x-forwarded-for",
    });

    const web = HttpEdge.toWebHandler(
      HttpRouter.add(
        "GET",
        "/api/xff",
        xffLimit(Effect.succeed(HttpServerResponse.text("ok"))),
      ).pipe(Layer.provideMerge(RateLimitStore.memory())),
      { disableLogger: true },
    );

    try {
      const req1 = await web.fetch(
        new Request("https://example.com/api/xff", {
          headers: { "x-forwarded-for": "198.51.100.1, 203.0.113.77" },
        }),
      );

      const req2 = await web.fetch(
        new Request("https://example.com/api/xff", {
          headers: { "x-forwarded-for": "198.51.100.2, 203.0.113.77" },
        }),
      );

      const req3 = await web.fetch(
        new Request("https://example.com/api/xff", {
          headers: { "x-forwarded-for": "198.51.100.2, 203.0.113.88" },
        }),
      );

      expect(req1.status).toBe(200);
      expect(req2.status).toBe(429);
      expect(req3.status).toBe(200);
    } finally {
      await web.dispose();
    }
  });

  it("logs a warning and enforces shared unknown bucket when remoteAddress is missing", async () => {
    const capturedLogs: Array<{
      readonly message: string;
      readonly trustProxy: unknown;
    }> = [];

    const captureLogger = Logger.make((options) => {
      const message = Array.isArray(options.message)
        ? options.message.map(String).join(" ")
        : String(options.message);

      const annotations = options.fiber.getRef(References.CurrentLogAnnotations);

      capturedLogs.push({
        message,
        trustProxy: annotations.trust_proxy,
      });
    });

    const middleware = RateLimit.httpMiddleware({
      window: "10 seconds",
      limit: 1,
    });

    const requestWithoutRemote = HttpServerRequest.fromWeb(
      new Request("https://example.com/api/no-remote"),
    ).modify({ remoteAddress: Option.none() });

    const program = Effect.gen(function* () {
      const first = yield* middleware(Effect.succeed(HttpServerResponse.text("ok")));
      const second = yield* middleware(Effect.succeed(HttpServerResponse.text("ok")));

      return { first, second };
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          RateLimitStore.memory(),
          Layer.succeed(HttpServerRequest.HttpServerRequest, requestWithoutRemote),
          Logger.layer([captureLogger]),
        ),
      ),
    );

    const { first, second } = await Effect.runPromise(program);

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(
      capturedLogs.some(
        (entry) =>
          entry.message.includes(
            "HTTP rate limit could not resolve client IP; falling back to shared unknown key",
          ) && entry.trustProxy === "none",
      ),
    ).toBe(true);
  });

  it("keeps src/rate-limit/* 100% edge-safe with zero node:* imports", async () => {
    const rateLimitDir = resolve(process.cwd(), "src", "rate-limit");
    const files = (await readdir(rateLimitDir)).filter((name) => name.endsWith(".ts"));

    expect(files.length).toBeGreaterThan(0);

    const sources = await Promise.all(
      files.map((file) => readFile(join(rateLimitDir, file), "utf8")),
    );

    for (const source of sources) {
      expect(source).not.toMatch(/from\s+["']node:/);
      expect(source).not.toMatch(/import\s+["']node:/);
    }
  });
});
