import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import {
  Cause,
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Match,
  Option,
  Predicate,
  Queue,
  Redacted,
  Ref,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import {
  decodeGatewayEvent,
  type GatewayEvent,
  type GatewayEventTag,
} from "effecord/model/gateway";
import {
  ApplicationCommandType,
  InteractionType,
  type ApplicationCommandInteraction,
  type MessageComponentInteraction,
} from "effecord/model/interaction";
import { DiscordRest } from "effecord/rest";
import { runConducordCli } from "../src/cli/bin";
import { CommandSyncCli } from "../src/cli/sync";
import {
  Action,
  BotRunner,
  Command,
  CommandHierarchyError,
  Conducord,
  DeferredResponder,
  Event,
  GatewayCapability,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  Plugin,
  PluginCollisionError,
  RouteCollisionError,
  type AckPolicyViolationError,
  type ConducordApp,
  type ResponderError,
} from "../src/index";

class AppConfig extends Context.Service<AppConfig, { readonly prefix: string }>()(
  "test/PluginAppConfig",
) {}

class MetricsService extends Context.Service<
  MetricsService,
  { readonly record: (name: string) => Effect.Effect<void> }
>()("test/MetricsService") {}

class AuditService extends Context.Service<AuditService, { readonly label: string }>()(
  "test/AuditService",
) {}

class RequestTenant extends Context.Service<RequestTenant, { readonly tenantId: string }>()(
  "test/RequestTenant",
) {}

class MissingDependency extends Context.Service<MissingDependency, { readonly id: string }>()(
  "test/MissingDependency",
) {}

class PluginAuthError extends Data.TaggedError("PluginAuthError")<{
  readonly reason: string;
}> {}

const makeSlashGatewayEvent = (name: string) =>
  decodeGatewayEvent("INTERACTION_CREATE", {
    id: "100000000000000010",
    application_id: "200000000000000020",
    type: InteractionType.enums.ApplicationCommand,
    token: "plugin-test-token",
    version: 1,
    data: {
      id: "300000000000000030",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

const makeSlashInteraction = (name: string): Effect.Effect<ApplicationCommandInteraction> =>
  makeSlashGatewayEvent(name).pipe(
    Effect.flatMap((event) =>
      Match.value(event).pipe(
        Match.tag("InteractionCreate", (interactionEvent) =>
          interactionEvent.data.type === InteractionType.enums.ApplicationCommand
            ? Effect.succeed(interactionEvent.data)
            : Effect.die("Expected ApplicationCommand interaction"),
        ),
        Match.orElse(() => Effect.die("Expected InteractionCreate event")),
      ),
    ),
    Effect.orDie,
  );

const makeComponentInteraction = (customId: string): Effect.Effect<MessageComponentInteraction> =>
  decodeGatewayEvent("INTERACTION_CREATE", {
    id: "100000000000000011",
    application_id: "200000000000000020",
    type: InteractionType.enums.MessageComponent,
    token: "plugin-comp-token",
    version: 1,
    message: {
      id: "400000000000000004",
      channel_id: "500000000000000005",
      author: {
        id: "600000000000000006",
        username: "conducord-bot",
        discriminator: "0",
        global_name: null,
        avatar: null,
      },
      content: "button message",
      timestamp: "2026-12-08T00:00:00.000Z",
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
  }).pipe(
    Effect.flatMap((event) =>
      Match.value(event).pipe(
        Match.tag("InteractionCreate", (interactionEvent) =>
          interactionEvent.data.type === InteractionType.enums.MessageComponent
            ? Effect.succeed(interactionEvent.data)
            : Effect.die("Expected MessageComponent interaction"),
        ),
        Match.orElse(() => Effect.die("Expected InteractionCreate event")),
      ),
    ),
    Effect.orDie,
  );

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("plugin-test-bot-token")).pipe(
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

const withTempSyncDir = <A, E>(fn: (dir: string) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(() => mkdtemp(join(process.cwd(), ".tmp-sync-app-"))),
      fn,
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

describe("Plugin.make and Conducord.make({ plugins })", () => {
  it("composes heterogeneous plugins, provides services to routes, and runs scoped layer finalizers on BotRunner shutdown", async () => {
    const lifecycleEvents = await Effect.runPromise(Ref.make<ReadonlyArray<string>>([]));
    const recorded = await Effect.runPromise(Ref.make<ReadonlyArray<string>>([]));
    const statsReplied = await Effect.runPromise(Deferred.make<string>());

    const metricsPlugin = Plugin.make({
      name: "metrics",
      layer: Layer.effect(
        MetricsService,
        Effect.acquireRelease(
          Ref.update(lifecycleEvents, (list) => [...list, "metrics:start"]).pipe(
            Effect.as({
              record: (name: string) => Ref.update(recorded, (list) => [...list, name]),
            }),
          ),
          () => Ref.update(lifecycleEvents, (list) => [...list, "metrics:stop"]),
        ),
      ),
      routes: [
        Command.slash({
          name: "stats",
          description: "Show plugin stats",
          handler: () =>
            Effect.gen(function* () {
              const metrics = yield* MetricsService;
              const config = yield* AppConfig;
              const responder = yield* InitialResponder;

              yield* metrics.record("stats");
              yield* Deferred.succeed(statsReplied, `${config.prefix}:stats`);
              yield* responder.reply("ok");
            }),
        }),
      ],
    });

    const auditPlugin = Plugin.make({
      name: "audit",
      layer: Layer.effect(
        AuditService,
        Effect.gen(function* () {
          const config = yield* AppConfig;

          return { label: `audit(${config.prefix})` };
        }),
      ),
    });

    const ping = Command.slash({
      name: "ping",
      description: "Ping using both plugin services",
      handler: () =>
        Effect.gen(function* () {
          const metrics = yield* MetricsService;
          const audit = yield* AuditService;
          const responder = yield* InitialResponder;

          yield* metrics.record(`ping:${audit.label}`);
          yield* responder.reply(audit.label);
        }),
    });

    const appEffect = Conducord.make({
      routes: [ping],
      plugins: [metricsPlugin, auditPlugin],
      appLayer: Layer.succeed(AppConfig, { prefix: "v2" }),
    });

    const typedAppEffect: Effect.Effect<
      ConducordApp<
        AckPolicyViolationError,
        AppConfig | MetricsService | AuditService,
        AppConfig | MetricsService | AuditService,
        never
      >,
      RouteCollisionError | CommandHierarchyError | PluginCollisionError
    > = appEffect;

    const app = await Effect.runPromise(typedAppEffect);

    expect(app.registry.toApplicationCommands().map((cmd) => cmd.name)).toEqual(["ping", "stats"]);

    const runner = BotRunner.make(app);

    await Effect.runPromise(
      Effect.gen(function* () {
        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const runtimeLayer = Layer.merge(makeMockGatewayLayer(eventsQueue), makeMockRestLayer());

        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(runtimeLayer)),
        );

        const statsEvent = yield* makeSlashGatewayEvent("stats");
        yield* Queue.offer(eventsQueue, statsEvent);

        const observed = yield* Deferred.await(statsReplied);
        expect(observed).toBe("v2:stats");

        yield* Fiber.interrupt(runnerFiber);
      }),
    );

    expect(await Effect.runPromise(Ref.get(lifecycleEvents))).toEqual([
      "metrics:start",
      "metrics:stop",
    ]);
    expect(await Effect.runPromise(Ref.get(recorded))).toEqual(["stats"]);

    const dispatcher = InteractionDispatcher.make(app.registry);
    const pingInteraction = await Effect.runPromise(makeSlashInteraction("ping"));

    const pingResponse = await Effect.runPromise(
      dispatcher.dispatch(pingInteraction).pipe(Effect.provide(app.appLayer)),
    );

    expect(pingResponse).toBeDefined();
    expect(await Effect.runPromise(Ref.get(recorded))).toEqual(["stats", "ping:audit(v2)"]);
  });

  it("preserves RouteCollisionError-only error channel when plugins is omitted and enforces type safety", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Simple ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("pong");
        }),
    });

    const appWithoutPlugins: Effect.Effect<
      ConducordApp<AckPolicyViolationError, never, never, never>,
      RouteCollisionError | CommandHierarchyError
    > = Conducord.make({
      routes: [ping],
      appLayer: Layer.empty,
    });

    const app = await Effect.runPromise(appWithoutPlugins);
    expect(app.registry.toApplicationCommands()).toHaveLength(1);

    const typeChecks = () => {
      const responderMiddleware = Middleware.make<never, AckPolicyViolationError, InitialResponder>(
        {
          name: "bad-responder-mw",
          scope: "execute",
          run: (_invocation, next) =>
            Effect.gen(function* () {
              const responder = yield* InitialResponder;
              yield* responder.reply("nope");
              yield* next;
            }),
        },
      );

      const deferredResponderMiddleware = Middleware.make<never, ResponderError, DeferredResponder>(
        {
          name: "bad-deferred-mw",
          scope: "execute",
          run: (_invocation, next) =>
            Effect.gen(function* () {
              const responder = yield* DeferredResponder;
              yield* responder.editReply("nope");
              yield* next;
            }),
        },
      );

      Plugin.make({
        name: "bad-mw-plugin",
        // @ts-expect-error global plugin middleware cannot require InitialResponder
        middleware: [responderMiddleware],
      });

      Plugin.make({
        name: "bad-deferred-plugin",
        // @ts-expect-error global plugin middleware cannot require DeferredResponder
        middleware: [deferredResponderMiddleware],
      });

      const unsatisfiedPlugin = Plugin.make({
        name: "needs-missing",
        layer: Layer.effect(
          AuditService,
          Effect.gen(function* () {
            const missing = yield* MissingDependency;

            return { label: missing.id };
          }),
        ),
      });

      const invalidApp = Conducord.make({
        routes: [],
        // @ts-expect-error plugin LayerR dependency MissingDependency is not provided by appLayer
        plugins: [unsatisfiedPlugin],
        appLayer: Layer.empty,
      });

      return invalidApp;
    };

    expect(typeChecks).toBeFunction();
  });

  it("fails with PluginCollisionError on duplicate plugin names and RouteCollisionError on colliding plugin routes", async () => {
    const pluginA = Plugin.make({ name: "dup" });
    const pluginB = Plugin.make({ name: "dup" });

    const duplicatePluginExit = await Effect.runPromiseExit(
      Conducord.make({
        routes: [],
        plugins: [pluginA, pluginB],
        appLayer: Layer.empty,
      }),
    );

    expect(Exit.isFailure(duplicatePluginExit)).toBe(true);

    if (Exit.isFailure(duplicatePluginExit)) {
      const error = Cause.squash(duplicatePluginExit.cause);
      expect(error).toBeInstanceOf(PluginCollisionError);

      if (error instanceof PluginCollisionError) {
        expect(error.pluginName).toBe("dup");
      }
    }

    const makePingCommand = () =>
      Command.slash({
        name: "ping",
        description: "Ping command",
        handler: () =>
          Effect.gen(function* () {
            const responder = yield* InitialResponder;
            yield* responder.reply("pong");
          }),
      });

    const appRouteCollisionExit = await Effect.runPromiseExit(
      Conducord.make({
        routes: [makePingCommand()],
        plugins: [Plugin.make({ name: "p1", routes: [makePingCommand()] })],
        appLayer: Layer.empty,
      }),
    );

    expect(Exit.isFailure(appRouteCollisionExit)).toBe(true);

    if (Exit.isFailure(appRouteCollisionExit)) {
      const error = Cause.squash(appRouteCollisionExit.cause);
      expect(error).toBeInstanceOf(RouteCollisionError);

      if (error instanceof RouteCollisionError) {
        expect(error.routeKey).toBe("slash:ping");
      }
    }

    const crossPluginCollisionExit = await Effect.runPromiseExit(
      Conducord.make({
        routes: [],
        plugins: [
          Plugin.make({ name: "p1", routes: [makePingCommand()] }),
          Plugin.make({ name: "p2", routes: [makePingCommand()] }),
        ],
        appLayer: Layer.empty,
      }),
    );

    expect(Exit.isFailure(crossPluginCollisionExit)).toBe(true);

    if (Exit.isFailure(crossPluginCollisionExit)) {
      const error = Cause.squash(crossPluginCollisionExit.cause);
      expect(error).toBeInstanceOf(RouteCollisionError);

      if (error instanceof RouteCollisionError) {
        expect(error.routeKey).toBe("slash:ping");
      }
    }
  });

  it("runs global middleware outer-to-inner before route-local middleware, provisions services, formats typed short-circuits via onError, and skips EventRoutes", async () => {
    const trace = await Effect.runPromise(Ref.make<ReadonlyArray<string>>([]));

    const globalMwA = Middleware.make<RequestTenant>({
      name: "global-a",
      run: (_invocation, next) =>
        Ref.update(trace, (list) => [...list, "globalA:before"]).pipe(
          Effect.andThen(Effect.provideService(next, RequestTenant, { tenantId: "tenant-42" })),
          Effect.tap(() => Ref.update(trace, (list) => [...list, "globalA:after"])),
        ),
    });

    const globalMwB = Middleware.make<never, PluginAuthError>({
      name: "global-b",
      run: (invocation, next) =>
        Effect.gen(function* () {
          yield* Ref.update(trace, (list) => [...list, "globalB:before"]);

          const isBlocked = Match.value(invocation).pipe(
            Match.tag("SlashInvocation", (slash) => slash.commandName === "blocked"),
            Match.orElse(() => false),
          );

          if (isBlocked) {
            return yield* new PluginAuthError({ reason: "denied-by-plugin" });
          }

          yield* next;
          yield* Ref.update(trace, (list) => [...list, "globalB:after"]);
        }),
    });

    const localMw = Middleware.make<never, never, RequestTenant>({
      name: "local-mw",
      run: (_invocation, next) =>
        Effect.gen(function* () {
          const tenant = yield* RequestTenant;
          yield* Ref.update(trace, (list) => [...list, `local:${tenant.tenantId}`]);
          yield* next;
        }),
    });

    const helloCmd = Command.slash({
      name: "hello",
      description: "Hello command with local middleware",
      middleware: [localMw],
      handler: () =>
        Effect.gen(function* () {
          const tenant = yield* RequestTenant;
          const responder = yield* InitialResponder;

          yield* Ref.update(trace, (list) => [...list, `handler:${tenant.tenantId}`]);
          yield* responder.reply(`hello ${tenant.tenantId}`);
        }),
    });

    const blockedCmd = Command.slash({
      name: "blocked",
      description: "Blocked by global middleware",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* Ref.update(trace, (list) => [...list, "blocked:handler"]);
          yield* responder.reply("unreachable");
        }),
    });

    const confirmAction = Action.button({
      id: "confirm",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const tenant = yield* RequestTenant;
          const responder = yield* InitialResponder;

          yield* Ref.update(trace, (list) => [...list, `action:${tenant.tenantId}`]);
          yield* responder.reply(`confirmed:${tenant.tenantId}`);
        }),
    });

    const eventRan = await Effect.runPromise(Ref.make(false));

    const messageEvent = Event.make({
      event: "MessageCreate",
      handler: () => Ref.set(eventRan, true),
    });

    const pluginA = Plugin.make({
      name: "plugin-a",
      middleware: [globalMwA],
    });

    const pluginB = Plugin.make({
      name: "plugin-b",
      middleware: [globalMwB],
      routes: [confirmAction, messageEvent],
    });

    const formattedErrors = await Effect.runPromise(Ref.make<ReadonlyArray<string>>([]));

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [helloCmd, blockedCmd],
        plugins: [pluginA, pluginB],
        appLayer: Layer.empty,
        onError: ({ cause }) => {
          const err = Cause.squash(cause);
          const msg = err instanceof PluginAuthError ? `AUTH:${err.reason}` : `ERR:${String(err)}`;

          return msg;
        },
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, {
      onError: (ctx) =>
        Option.match(app.onError, {
          onNone: () => "fallback",
          onSome: (formatter) => {
            const msg = formatter(ctx);
            const label = Predicate.isString(msg) ? msg : "non-string";

            Effect.runSync(Ref.update(formattedErrors, (list) => [...list, label]));

            return msg;
          },
        }),
    });

    const helloInteraction = await Effect.runPromise(makeSlashInteraction("hello"));
    await Effect.runPromise(dispatcher.dispatch(helloInteraction));

    expect(await Effect.runPromise(Ref.get(trace))).toEqual([
      "globalA:before",
      "globalB:before",
      "local:tenant-42",
      "handler:tenant-42",
      "globalB:after",
      "globalA:after",
    ]);

    await Effect.runPromise(Ref.set(trace, []));
    const customId = await Effect.runPromise(confirmAction.customId([]));
    const compInteraction = await Effect.runPromise(makeComponentInteraction(customId));
    await Effect.runPromise(dispatcher.dispatch(compInteraction));

    expect(await Effect.runPromise(Ref.get(trace))).toEqual([
      "globalA:before",
      "globalB:before",
      "action:tenant-42",
      "globalB:after",
      "globalA:after",
    ]);

    await Effect.runPromise(Ref.set(trace, []));
    const blockedInteraction = await Effect.runPromise(makeSlashInteraction("blocked"));
    const blockedBody = await Effect.runPromise(dispatcher.dispatch(blockedInteraction));

    expect(blockedBody).toBeDefined();
    expect(await Effect.runPromise(Ref.get(trace))).toEqual(["globalA:before", "globalB:before"]);
    expect(await Effect.runPromise(Ref.get(formattedErrors))).toEqual(["AUTH:denied-by-plugin"]);

    await Effect.runPromise(Ref.set(trace, []));

    const readyEvent = await Effect.runPromise(
      decodeGatewayEvent("MESSAGE_CREATE", {
        id: "500000000000000001",
        channel_id: "500000000000000002",
        author: {
          id: "500000000000000003",
          username: "tester",
          discriminator: "0",
          global_name: null,
          avatar: null,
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
      }),
    );

    const registeredEvent = Option.fromUndefinedOr(app.registry.events[0]);
    expect(Option.isSome(registeredEvent)).toBe(true);

    if (Option.isSome(registeredEvent)) {
      await Effect.runPromise(
        registeredEvent.value.execute(readyEvent).pipe(Effect.provide(GatewayCapability.live)),
      );
    }

    expect(await Effect.runPromise(Ref.get(eventRan))).toBe(true);
    expect(await Effect.runPromise(Ref.get(trace))).toEqual([]);
  });
});

describe("CommandSync --app <path>", () => {
  it("syncs plugin-contributed commands in --dry-run from exported Effect<ConducordApp> and direct ConducordApp", async () => {
    await withTempSyncDir((dir) =>
      Effect.gen(function* () {
        const conducordEntry = join(process.cwd(), "src", "index.ts");
        const effectAppPath = join(dir, "effect-app.ts");
        const directAppPath = join(dir, "direct-app.ts");

        yield* Effect.promise(async () => {
          await writeFile(
            effectAppPath,
            `import { Effect, Layer } from "effect";
import { Command, Conducord, InitialResponder, Plugin } from ${JSON.stringify(conducordEntry)};

const ping = Command.slash({
  name: "ping",
  description: "App ping command",
  handler: () =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply("pong");
    }),
});

const statsPlugin = Plugin.make({
  name: "stats-plugin",
  routes: [
    Command.slash({
      name: "stats",
      description: "Plugin stats command",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          yield* responder.reply("stats");
        }),
    }),
  ],
});

export const app = Conducord.make({
  routes: [ping],
  plugins: [statsPlugin],
  appLayer: Layer.empty,
});
`,
          );

          await writeFile(
            directAppPath,
            `import { Effect, Layer } from "effect";
import { Command, Conducord, InitialResponder, Plugin } from ${JSON.stringify(conducordEntry)};

const healthPlugin = Plugin.make({
  name: "health-plugin",
  routes: [
    Command.slash({
      name: "health",
      description: "Plugin health command",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          yield* responder.reply("healthy");
        }),
    }),
  ],
});

const built = await Effect.runPromise(
  Conducord.make({
    routes: [],
    plugins: [healthPlugin],
    appLayer: Layer.empty,
  }),
);

export default built;
`,
          );
        });

        const effectReport = yield* CommandSyncCli.run({
          appPath: Option.some(effectAppPath),
          dryRun: true,
          global: true,
          guildId: Option.none(),
          allowEmpty: false,
        });

        expect(effectReport.commandCount).toBe(2);
        expect(effectReport.dryRun).toBe(true);
        expect(effectReport.updated).toBe(false);
        expect(effectReport.summary).toContain("+ ping");
        expect(effectReport.summary).toContain("+ stats");

        const directReport = yield* CommandSyncCli.run({
          appPath: Option.some(directAppPath),
          dryRun: true,
          global: false,
          guildId: Option.some("123456789012345678"),
          allowEmpty: false,
        });

        expect(directReport.commandCount).toBe(1);
        expect(directReport.scope).toBe("guild:123456789012345678");
        expect(directReport.summary).toContain("+ health");

        const bothPassedExit = yield* Effect.exit(
          CommandSyncCli.run({
            manifestPath: effectAppPath,
            appPath: Option.some(effectAppPath),
            dryRun: true,
            global: true,
            guildId: Option.none(),
            allowEmpty: false,
          }),
        );

        expect(bothPassedExit._tag).toBe("Failure");

        yield* runConducordCli(["sync", "--app", effectAppPath, "--dry-run"]);

        const cliBothExit = yield* Effect.exit(
          runConducordCli([
            "sync",
            "--manifest",
            effectAppPath,
            "--app",
            effectAppPath,
            "--dry-run",
          ]),
        );

        expect(cliBothExit._tag).toBe("Failure");
      }),
    );
  });
});
