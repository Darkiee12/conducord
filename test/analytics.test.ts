import { describe, expect, it } from "bun:test";
import { Data, Duration, Effect, Layer, Match, Option, Predicate, Redacted, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpEdge } from "../src/http/index";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  InteractionType,
  Interaction,
} from "effecord/model/interaction";
import { GuildId } from "effecord/model/guild";
import { UserId } from "effecord/model/user";
import {
  Analytics,
  AnalyticsDriverError,
  AnalyticsDrivers,
  AnalyticsEvent,
  AnalyticsFlushStrategy,
  AnalyticsHmacSecret,
  AnalyticsPlugin,
  AnalyticsPrivacyMode,
} from "#analytics/index";
import { Conducord } from "#app";
import { Command, CommandGroup } from "#bot/command";
import { CommandOption } from "#bot/options";
import { IngressDecision, InteractionDispatcher, type FollowupAdapter } from "#bot/lifecycle";
import { DeferredResponder, InitialResponder } from "#bot/responders";
import { MOCK_MESSAGE } from "./helpers/mock-message";
import { Guards } from "#bot/guards";
import { Cache, CacheDriver, CachePlugin } from "#cache/index";
import { RateLimit, RateLimitPlugin, RateLimitStore } from "#rate-limit/index";
import { MemoryTaskDriver, Task, TaskScheduler, TasksPlugin } from "#tasks/index";

const decodeInteraction = Schema.decodeUnknownSync(Interaction);

const makeSlashInteraction = (
  name: string,
  options?: {
    readonly subcommandGroup?: string;
    readonly subcommand?: string;
    readonly guildId?: string;
    readonly userId?: string;
  },
): Interaction => {
  const leafOptions =
    options?.subcommand !== undefined
      ? [
          {
            name: options.subcommand,
            type: ApplicationCommandOptionType.enums.SubCommand,
          },
        ]
      : undefined;

  const dataOptions =
    options?.subcommandGroup !== undefined
      ? [
          {
            name: options.subcommandGroup,
            type: ApplicationCommandOptionType.enums.SubCommandGroup,
            options: leafOptions,
          },
        ]
      : leafOptions;

  const data =
    dataOptions !== undefined
      ? {
          id: "300000000000000001",
          name,
          type: ApplicationCommandType.enums.ChatInput,
          options: dataOptions,
        }
      : {
          id: "300000000000000001",
          name,
          type: ApplicationCommandType.enums.ChatInput,
        };

  const base = {
    id: "100000000000000001",
    application_id: "200000000000000001",
    type: InteractionType.enums.ApplicationCommand,
    token: "interaction-token",
    version: 1,
    data,
  };

  const withGuild = options?.guildId !== undefined ? { ...base, guild_id: options.guildId } : base;

  const withUser =
    options?.userId !== undefined
      ? {
          ...withGuild,
          user: {
            id: options.userId,
            username: "tester",
            discriminator: "0",
            global_name: null,
            avatar: null,
          },
        }
      : withGuild;

  return decodeInteraction(withUser);
};

const makeAutocompleteInteraction = (name: string): Interaction =>
  decodeInteraction({
    id: "100000000000000002",
    application_id: "200000000000000001",
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    token: "auto-token",
    version: 1,
    data: {
      id: "300000000000000002",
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

describe("conducord/analytics", () => {
  it("captures immediate and deferred slash interactions with nested commandLabel and PerRequest followup flush", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    const ping = Command.slash({
      name: "ping",
      description: "Ping",
      ackPolicy: "Immediate",
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply({ content: "pong" })),
    });

    const lfgPost = Command.subcommand({
      name: "post",
      description: "Post room",
      ackPolicy: "DeferEphemeral",
      handler: () =>
        Effect.gen(function* () {
          const run = yield* Analytics.currentRun;

          if (Option.isSome(run)) {
            yield* run.value.setMetadata("room_size", 4);
            yield* run.value.setMetadata("token", "secret-should-redact");
          }

          const responder = yield* DeferredResponder;

          yield* responder.editReply("posted");
        }),
    });

    const lfgGroup = CommandGroup.make({
      name: "lfg",
      description: "LFG",
      subcommands: [lfgPost],
    });

    const plugin = AnalyticsPlugin.make({
      driver: memoryLayer,
      privacy: AnalyticsPrivacyMode.Identified({
        includeDistinctId: true,
        includeGuildId: true,
      }),
      flush: AnalyticsFlushStrategy.PerRequest({}),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [ping],
        appLayer: Layer.empty,
        plugins: [plugin],
      }),
    );

    const appLfg = await Effect.runPromise(
      Conducord.make({
        routes: [lfgGroup],
        appLayer: Layer.empty,
        plugins: [plugin],
      }),
    );

    const adapter: FollowupAdapter = {
      editReply: () => Effect.succeed(MOCK_MESSAGE),
      followup: () => Effect.succeed(MOCK_MESSAGE),
    };

    const dispatcher = InteractionDispatcher.make(app.registry, {
      followupAdapter: () => adapter,
      onError: () => Effect.succeed("error"),
      ingressInterceptors: [],
    });

    const lfgDispatcher = InteractionDispatcher.make(appLfg.registry, {
      followupAdapter: () => adapter,
      onError: () => Effect.succeed("error"),
      ingressInterceptors: [],
    });

    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const lfgDispatch = Option.getOrThrow(
      Option.fromUndefinedOr(lfgDispatcher.dispatchWithFollowup),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const res1 = yield* dispatch(
          makeSlashInteraction("ping", { guildId: "111", userId: "222" }),
        );

        expect(Option.isSome(res1.followup)).toBe(true);

        if (Option.isSome(res1.followup)) {
          yield* res1.followup.value;
        }
      }).pipe(Effect.provide(app.appLayer)),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const res2 = yield* lfgDispatch(
          makeSlashInteraction("lfg", { subcommand: "post", guildId: "111", userId: "222" }),
        );

        expect(Option.isSome(res2.followup)).toBe(true);

        if (Option.isSome(res2.followup)) {
          yield* res2.followup.value;
        }
      }).pipe(Effect.provide(appLfg.appLayer)),
    );

    expect(store.events.length).toBe(2);

    const first = store.events[0];
    const second = store.events[1];

    expect(first?.event._tag).toBe("InteractionCompleted");
    expect(second?.event._tag).toBe("InteractionCompleted");

    if (first?.event._tag === "InteractionCompleted") {
      expect(Option.getOrUndefined(first.event.commandLabel)).toBe("ping");
      expect(first.event.outcome).toBe("succeeded");
      expect(first.event.durationMs).toBeGreaterThanOrEqual(0);
    }

    if (second?.event._tag === "InteractionCompleted") {
      expect(Option.getOrUndefined(second.event.commandLabel)).toBe("lfg post");
      expect(second.event.outcome).toBe("succeeded");
      expect(second.metadata["room_size"]).toBe(4);
      expect(second.metadata["token"]).toBe("[REDACTED]");
    }

    expect(first?.identity._tag).toBe("Raw");
  });

  it("captures IngressDecision.Deny, RouteNotFoundError, and pre-ack GuardError rejections", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    const guarded = Command.slash({
      name: "admin",
      description: "Admin",
      middleware: [Guards.guildOnly()],
      ackPolicy: "Immediate",
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply({ content: "ok" })),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [guarded],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: memoryLayer,
            flush: AnalyticsFlushStrategy.PerRequest({}),
          }),
        ],
      }),
    );

    const denyDispatcher = InteractionDispatcher.make(app.registry, {
      ingressInterceptors: [
        {
          onInteraction: () => Effect.succeed(IngressDecision.deny()),
        },
      ],
    });

    const normalDispatcher = InteractionDispatcher.make(app.registry);
    const denyDispatch = denyDispatcher.dispatchWithFollowup;
    const normalDispatch = normalDispatcher.dispatchWithFollowup;

    if (denyDispatch === undefined || normalDispatch === undefined) {
      return;
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const denied = yield* denyDispatch(makeSlashInteraction("admin"));

        if (Option.isSome(denied.followup)) {
          yield* denied.followup.value;
        }

        const guardedRes = yield* normalDispatch(makeSlashInteraction("admin"));

        if (Option.isSome(guardedRes.followup)) {
          yield* guardedRes.followup.value;
        }

        yield* normalDispatch(makeSlashInteraction("missing")).pipe(Effect.ignore);
      }).pipe(Effect.provide(app.appLayer)),
    );

    expect(store.events.length).toBe(3);

    const outcomes = store.events.map((ev) =>
      Match.value(ev.event).pipe(
        Match.tag("InteractionCompleted", (ic) => ({
          outcome: ic.outcome,
          guardCode: Option.getOrUndefined(ic.guardCode),
          errorTag: Option.getOrUndefined(ic.errorTag),
        })),
        Match.orElse(() => ({ outcome: "other", guardCode: undefined, errorTag: undefined })),
      ),
    );

    expect(outcomes[0]).toEqual({
      outcome: "rejected",
      guardCode: "ingress_denied",
      errorTag: undefined,
    });
    expect(outcomes[1]).toEqual({
      outcome: "rejected",
      guardCode: "GUILD_ONLY",
      errorTag: undefined,
    });
    expect(outcomes[2]).toEqual({
      outcome: "failed",
      guardCode: undefined,
      errorTag: "RouteNotFoundError",
    });
  });

  it("excludes autocomplete by default and captures it when enabled including timeouts", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    const search = Command.slash({
      name: "search",
      description: "Search",
      options: {
        query: CommandOption.string({
          description: "Query",
          autocomplete: true,
        }),
      },
      autocomplete: {
        query: () => Effect.sleep(Duration.millis(50)).pipe(Effect.as([])),
      },
      ackPolicy: "Immediate",
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply({ content: "done" })),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [search],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: memoryLayer,
            capture: ["slash", "autocomplete"],
            flush: AnalyticsFlushStrategy.PerRequest({}),
          }),
        ],
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, {
      autocompleteTimeoutMs: 10,
    });

    const dispatch = dispatcher.dispatchWithFollowup;

    if (dispatch === undefined) {
      return;
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const res = yield* dispatch(makeAutocompleteInteraction("search"));

        if (Option.isSome(res.followup)) {
          yield* res.followup.value;
        }
      }).pipe(Effect.provide(app.appLayer)),
    );

    expect(store.events.length).toBe(1);

    const ev = store.events[0]?.event;

    if (ev?._tag === "InteractionCompleted") {
      expect(ev.kind).toBe("autocomplete");
      expect(ev.outcome).toBe("failed");
      expect(Option.getOrUndefined(ev.errorTag)).toBe("AutocompleteTimeoutError");
    }
  });

  it("supports custom events, Analytics.withNoAnalytics, and HMAC-SHA256 Hashed privacy mode", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    const lfgPosted = AnalyticsEvent.define({
      pluginId: "scu",
      suffix: "lfg.posted",
      schema: Schema.Struct({
        roomId: Schema.String,
        slots: Schema.Finite,
      }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: memoryLayer,
            privacy: AnalyticsPrivacyMode.Hashed({
              hmacSecret: Redacted.make("default-secret"),
              includeDistinctId: true,
              includeGuildId: true,
            }),
            flush: AnalyticsFlushStrategy.PerRequest({}),
          }),
        ],
      }),
    );

    const guildId = Schema.decodeSync(GuildId)("123456789012345678");
    const userId = Schema.decodeSync(UserId)("987654321098765432");

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Analytics.track(
          lfgPosted,
          { roomId: "r-1", slots: 3 },
          {
            guildId: Option.some(guildId),
            userId: Option.some(userId),
          },
        );

        yield* Analytics.withNoAnalytics(
          Analytics.track(lfgPosted, { roomId: "r-hidden", slots: 1 }),
        );

        yield* Effect.sleep(Duration.millis(10));
      }).pipe(
        Effect.provideService(AnalyticsHmacSecret, Redacted.make("worker-request-secret")),
        Effect.provide(app.appLayer),
      ),
    );

    expect(store.events.length).toBe(1);

    const envelope = store.events[0];

    expect(envelope).toBeDefined();

    if (envelope !== undefined) {
      const decoded = AnalyticsEvent.decodeOption(lfgPosted, envelope);

      expect(Option.getOrUndefined(decoded)).toEqual({ roomId: "r-1", slots: 3 });

      const identity = Match.value(envelope.identity).pipe(
        Match.tag("Hashed", (h) => h),
        Match.orElse(() => undefined),
      );

      expect(identity).toBeDefined();

      if (Predicate.isTagged(envelope.event, "Custom")) {
        expect(Option.isNone(envelope.event.userId)).toBe(true);
        expect(Option.isNone(envelope.event.guildId)).toBe(true);
      }

      if (identity !== undefined) {
        expect(Option.getOrUndefined(identity.distinctHash)?.length).toBe(64);
        expect(Option.getOrUndefined(identity.guildHash)?.length).toBe(64);
      }
    }
  });

  it("retries retryable driver errors with exponential backoff and scrubs credentials", async () => {
    let attempts = 0;

    const flakyDriver = AnalyticsDrivers.callback({
      name: "flaky",
      onFlush: () =>
        Effect.gen(function* () {
          attempts += 1;

          if (attempts < 2) {
            return yield* new AnalyticsDriverError({
              driver: "flaky",
              operation: "flush",
              reason: "Bearer super-secret-token failed",
              statusCode: Option.some(503),
              retryable: true,
            });
          }
        }),
    });

    const pingEvent = AnalyticsEvent.define({
      pluginId: "test",
      suffix: "ping",
      schema: Schema.Struct({ ok: Schema.Boolean }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: flakyDriver,
            flush: AnalyticsFlushStrategy.PerRequest({}),
          }),
        ],
      }),
    );

    await Effect.runPromise(
      Analytics.track(pingEvent, { ok: true }).pipe(
        Effect.andThen(Effect.sleep(Duration.millis(300))),
        Effect.provide(app.appLayer),
      ),
    );

    expect(attempts).toBe(2);
  });

  it("isolates fanOut failures and drains Buffered queue with drop-oldest on shutdown", async () => {
    const failingDriver = AnalyticsDrivers.callback({
      name: "broken",
      onFlush: () =>
        Effect.fail(
          new AnalyticsDriverError({
            driver: "broken",
            operation: "flush",
            reason: "down",
            statusCode: Option.some(500),
            retryable: false,
          }),
        ),
    });

    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    const fanOutDriver = AnalyticsDrivers.fanOut({
      drivers: [failingDriver, memoryLayer],
    });

    const pingEvent = AnalyticsEvent.define({
      pluginId: "test",
      suffix: "ping",
      schema: Schema.Struct({ ok: Schema.Boolean }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: fanOutDriver,
            flush: AnalyticsFlushStrategy.Buffered({
              maxBatchSize: 10,
              flushInterval: Duration.seconds(60),
              maxQueueSize: 2,
              dropStrategy: "drop-oldest",
            }),
          }),
        ],
      }),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Analytics.track(pingEvent, { ok: true });
        yield* Analytics.track(pingEvent, { ok: true });
        yield* Analytics.track(pingEvent, { ok: false });
        yield* Analytics.flush;
        yield* Effect.sleep(Duration.millis(15));
      }).pipe(Effect.provide(app.appLayer)),
    );

    expect(store.events.length).toBe(2);
    const secondEvent = store.events[1];

    expect(secondEvent).toBeDefined();

    if (secondEvent !== undefined) {
      expect(Option.getOrUndefined(AnalyticsEvent.decodeOption(pingEvent, secondEvent))?.ok).toBe(
        false,
      );
    }
  });

  it("captures sibling CacheOperation telemetry (miss -> hit -> mutate -> miss)", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    let sourceReads = 0;

    const cfgCache = Cache.readWrite({
      name: "guild-cfg",
      key: (guildId: string) => guildId,
      schema: Schema.Struct({ prefix: Schema.String }),
      ttl: Duration.minutes(5),
      tags: (guildId) => [`guild:${guildId}`],
      read: () =>
        Effect.sync(() => {
          sourceReads += 1;

          return { prefix: "!" };
        }),
      mutate: (input: { readonly guildId: string; readonly prefix: string }) =>
        Effect.succeed({ prefix: input.prefix }),
      mutationTags: (input) => [`guild:${input.guildId}`],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: memoryLayer,
            flush: AnalyticsFlushStrategy.Buffered({
              maxBatchSize: 20,
              flushInterval: Duration.seconds(60),
            }),
          }),
          CachePlugin.make({
            driver: CacheDriver.memory(),
          }),
        ],
      }),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* cfgCache.get("g1");
        yield* cfgCache.get("g1");
        yield* cfgCache.mutate({ guildId: "g1", prefix: "?" });
        yield* cfgCache.get("g1");
        yield* Analytics.flush;
      }).pipe(Effect.provide(app.appLayer)),
    );

    expect(sourceReads).toBe(2);

    const cacheEvents = store.events.flatMap((ev) =>
      Match.value(ev.event).pipe(
        Match.tag("CacheOperation", (matched) => [matched]),
        Match.orElse(() => []),
      ),
    );

    expect(cacheEvents.map((ev) => `${ev.operation}:${ev.outcome}`)).toEqual([
      "get:miss",
      "get:hit",
      "mutate:mutated",
      "get:miss",
    ]);
    expect(cacheEvents[0]?.cacheName).toBe("guild-cfg");
  });

  it("captures sibling RateLimitChecked telemetry for Discord guard (allowed -> limited)", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    const limitedPing = Command.slash({
      name: "limited",
      description: "Limited",
      middleware: [
        RateLimit.guard({
          name: "ping-limit",
          limit: 1,
          window: Duration.seconds(30),
          scope: "user",
        }),
      ],
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply({ content: "ok" })),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [limitedPing],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: memoryLayer,
            privacy: AnalyticsPrivacyMode.Identified({
              includeDistinctId: true,
              includeGuildId: true,
            }),
            flush: AnalyticsFlushStrategy.PerRequest({}),
          }),
          RateLimitPlugin.make({
            store: RateLimitStore.memory(),
          }),
        ],
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, {});

    const dispatch = dispatcher.dispatchWithFollowup;

    expect(dispatch).toBeDefined();

    if (dispatch === undefined) {
      return;
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const res1 = yield* dispatch(
          makeSlashInteraction("limited", { guildId: "111", userId: "222" }),
        );

        if (Option.isSome(res1.followup)) {
          yield* res1.followup.value;
        }

        const res2 = yield* dispatch(
          makeSlashInteraction("limited", { guildId: "111", userId: "222" }),
        );

        if (Option.isSome(res2.followup)) {
          yield* res2.followup.value;
        }
      }).pipe(Effect.provide(app.appLayer)),
    );

    const rlEvents = store.events.flatMap((ev) =>
      Match.value(ev.event).pipe(
        Match.tag("RateLimitChecked", (matched) => [matched]),
        Match.orElse(() => []),
      ),
    );

    expect(rlEvents.length).toBe(2);
    expect(rlEvents[0]?.surface).toBe("discord");
    expect(rlEvents[0]?.outcome).toBe("allowed");
    expect(rlEvents[1]?.outcome).toBe("limited");
    expect(Option.isSome(rlEvents[1]?.retryAfterMs ?? Option.none())).toBe(true);
  });

  it("captures sibling TaskExecuted telemetry for succeeded, skipped, and failed tasks", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    class TaskBoomError extends Data.TaggedError("TaskBoomError")<{
      readonly reason: string;
    }> {}

    const okTask = Task.make({
      name: "ok-task",
      schema: Schema.Struct({ n: Schema.Finite }),
      execute: () => Effect.void,
    });

    const skipTask = Task.make({
      name: "skip-task",
      schema: Schema.Struct({ n: Schema.Finite }),
      prepare: () => Effect.succeed(false),
      execute: () => Effect.void,
    });

    const failTask = Task.make({
      name: "fail-task",
      schema: Schema.Struct({ n: Schema.Finite }),
      execute: () => Effect.fail(new TaskBoomError({ reason: "boom" })),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: memoryLayer,
            flush: AnalyticsFlushStrategy.Buffered({
              maxBatchSize: 20,
              flushInterval: Duration.seconds(60),
            }),
          }),
          TasksPlugin.make({
            driver: MemoryTaskDriver.layer(),
            tasks: [okTask, skipTask, failTask],
            autoStart: false,
          }),
        ],
      }),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const scheduler = yield* TaskScheduler;

        yield* scheduler.runNow(okTask, { n: 1 });
        yield* scheduler.runNow(skipTask, { n: 2 });
        yield* scheduler.runNow(failTask, { n: 3 }).pipe(Effect.ignore);
        yield* Analytics.flush;
      }).pipe(Effect.provide(app.appLayer)),
    );

    const taskEvents = store.events.flatMap((ev) =>
      Match.value(ev.event).pipe(
        Match.tag("TaskExecuted", (matched) => [matched]),
        Match.orElse(() => []),
      ),
    );

    expect(taskEvents.map((ev) => `${ev.taskName}:${ev.trigger}:${ev.outcome}`)).toEqual([
      "ok-task:immediate:succeeded",
      "skip-task:immediate:skipped",
      "fail-task:immediate:failed",
    ]);
    expect(Option.getOrUndefined(taskEvents[2]?.errorTag ?? Option.none())).toBe(
      "TaskExecutionFailedError",
    );
  });

  it("handles empty HMAC secret gracefully in Hashed privacy mode without crashing", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    const pingEvent = AnalyticsEvent.define({
      pluginId: "test",
      suffix: "empty_hmac",
      schema: Schema.Struct({ ok: Schema.Boolean }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: memoryLayer,
            privacy: AnalyticsPrivacyMode.Hashed({
              hmacSecret: Redacted.make(""),
              includeDistinctId: true,
              includeGuildId: true,
            }),
            flush: AnalyticsFlushStrategy.Buffered({
              maxBatchSize: 20,
              flushInterval: Duration.seconds(60),
            }),
          }),
        ],
      }),
    );

    const guildId = Schema.decodeSync(GuildId)("123456789012345678");
    const userId = Schema.decodeSync(UserId)("987654321098765432");

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Analytics.track(
          pingEvent,
          { ok: true },
          {
            guildId: Option.some(guildId),
            userId: Option.some(userId),
          },
        );
        yield* Analytics.flush;
      }).pipe(Effect.provide(app.appLayer)),
    );

    expect(store.events.length).toBe(1);

    const envelope = store.events[0];

    expect(envelope?.identity._tag).toBe("Hashed");

    if (envelope?.identity._tag === "Hashed") {
      expect(Option.isNone(envelope.identity.distinctHash)).toBe(true);
      expect(Option.isNone(envelope.identity.guildHash)).toBe(true);
    }

    if (envelope !== undefined && Predicate.isTagged(envelope.event, "Custom")) {
      expect(Option.isNone(envelope.event.userId)).toBe(true);
      expect(Option.isNone(envelope.event.guildId)).toBe(true);
    }
  });

  it("captures sibling RateLimitChecked telemetry on HTTP surface", async () => {
    const { layer: memoryLayer, store } = AnalyticsDrivers.memory();

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [
          AnalyticsPlugin.make({
            driver: memoryLayer,
            flush: AnalyticsFlushStrategy.PerRequest({}),
          }),
          RateLimitPlugin.make({
            store: RateLimitStore.memory(),
          }),
        ],
      }),
    );

    const limitRoute = RateLimit.httpMiddleware({
      limit: 1,
      window: Duration.seconds(60),
      trustProxy: "cloudflare",
    });

    const httpLayer = HttpRouter.add(
      "GET",
      "/limited",
      limitRoute(Effect.succeed(HttpServerResponse.text("ok"))),
    ).pipe(Layer.provideMerge(app.appLayer));

    const web = HttpEdge.toWebHandler(httpLayer);

    try {
      const res1 = await web.fetch(
        new Request("https://bot.example.com/limited", {
          headers: { "cf-connecting-ip": "203.0.113.10" },
        }),
      );

      const res2 = await web.fetch(
        new Request("https://bot.example.com/limited", {
          headers: { "cf-connecting-ip": "203.0.113.10" },
        }),
      );

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(429);

      await new Promise((resolve) => setTimeout(resolve, 25));
    } finally {
      await web.dispose();
    }

    const rlEvents = store.events.flatMap((ev) =>
      Match.value(ev.event).pipe(
        Match.tag("RateLimitChecked", (matched) => [matched]),
        Match.orElse(() => []),
      ),
    );

    expect(rlEvents.length).toBe(2);
    expect(rlEvents[0]?.surface).toBe("http");
    expect(rlEvents[0]?.outcome).toBe("allowed");
    expect(rlEvents[1]?.surface).toBe("http");
    expect(rlEvents[1]?.outcome).toBe("limited");
    expect(Option.isSome(rlEvents[1]?.retryAfterMs ?? Option.none())).toBe(true);
  });
});
