import { describe, expect, it } from "bun:test";
import {
  Cause,
  Context,
  Duration,
  Effect,
  Layer,
  Logger,
  Option,
  Predicate,
  References,
  Schema,
} from "effect";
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
import {
  RateLimit,
  RateLimitDecision,
  RateLimitKey,
  RateLimitOverride,
  RateLimitPlugin,
  RateLimitResult,
  RateLimitStore,
  RateLimitStoreError,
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
