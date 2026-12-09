import { resolve } from "node:path";
import {
  Cause,
  Data,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Predicate,
  Redacted,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { DiscordClient, type DiscordClientLayerOptions } from "effecord";
import { DiscordGateway } from "effecord/gateway";
import {
  GatewayIntentBitSet,
  type GatewayEventTag,
  type GatewayIntent,
} from "effecord/model/gateway";
import { DiscordRest } from "effecord/rest";
import type { ConducordApp } from "#app";
import { InteractionDispatcher } from "#bot/lifecycle";
import { dispatchGatewayEvent, dispatchGatewayInteraction } from "#bot/runner";
import { GatewayCapability } from "#runtime/context";

export class HmrCliError extends Data.TaggedError("HmrCliError")<{
  readonly reason: string;
}> {}

export interface HmrClientOptions {
  readonly token?: DiscordClientLayerOptions["token"];
  readonly intents?: GatewayIntentBitSet;
  readonly cache?: DiscordClientLayerOptions["cache"];
  readonly shardState?: DiscordClientLayerOptions["shardState"];
}

export interface HmrLoadedEntry {
  readonly app: ConducordApp<unknown, never, never, unknown, unknown, unknown>;
  readonly clientOptions: Option.Option<HmrClientOptions>;
}

export interface HmrGeneration {
  readonly id: number;
  readonly scope: Scope.Closeable;
  readonly fiberSet: FiberSet.FiberSet<void, never>;
  readonly dispatchInteraction: (
    event: Parameters<typeof dispatchGatewayInteraction>[2],
  ) => Effect.Effect<void, never, DiscordRest>;
  readonly dispatchEvent: (
    event: Parameters<typeof dispatchGatewayEvent>[1],
  ) => Effect.Effect<void>;
}

export interface HmrRunnerOptions {
  readonly entryPath: string;
  readonly cwd?: string;
  readonly hmrDrainTimeoutMs?: number;
  readonly onAppLoaded?: (
    app: ConducordApp<unknown, never, never, unknown, unknown, unknown>,
  ) => Effect.Effect<void, never, DiscordRest>;
}

const DEFAULT_HMR_DRAIN_TIMEOUT_MS = 5_000;

const EVENT_REQUIRED_INTENTS: ReadonlyMap<GatewayEventTag, ReadonlyArray<GatewayIntent>> = new Map([
  ["GuildCreate", ["Guilds"]],
  ["GuildUpdate", ["Guilds"]],
  ["GuildDelete", ["Guilds"]],
  ["ChannelCreate", ["Guilds"]],
  ["ChannelUpdate", ["Guilds"]],
  ["ChannelDelete", ["Guilds"]],
  ["GuildRoleCreate", ["Guilds"]],
  ["GuildRoleUpdate", ["Guilds"]],
  ["GuildRoleDelete", ["Guilds"]],
  ["GuildMemberAdd", ["GuildMembers"]],
  ["GuildMemberRemove", ["GuildMembers"]],
  ["GuildMemberUpdate", ["GuildMembers"]],
  ["GuildBanAdd", ["GuildModeration"]],
  ["GuildBanRemove", ["GuildModeration"]],
  ["VoiceStateUpdate", ["GuildVoiceStates"]],
  ["PresenceUpdate", ["GuildPresences"]],
  ["MessageCreate", ["GuildMessages", "DirectMessages"]],
  ["MessageUpdate", ["GuildMessages", "DirectMessages"]],
  ["MessageDelete", ["GuildMessages", "DirectMessages"]],
  ["MessageReactionAdd", ["GuildMessageReactions", "DirectMessageReactions"]],
  ["MessageReactionRemove", ["GuildMessageReactions", "DirectMessageReactions"]],
  ["TypingStart", ["GuildMessageTyping", "DirectMessageTyping"]],
]);

export interface MissingEventIntentWarning {
  readonly event: GatewayEventTag;
  readonly requiredAnyOf: ReadonlyArray<GatewayIntent>;
}

export const checkMissingEventIntents = (
  events: ReadonlyArray<GatewayEventTag>,
  configuredIntents: GatewayIntentBitSet,
): ReadonlyArray<MissingEventIntentWarning> => {
  const warnings: Array<MissingEventIntentWarning> = [];

  for (const eventTag of events) {
    const required = EVENT_REQUIRED_INTENTS.get(eventTag);

    if (required === undefined) {
      continue;
    }

    const satisfied = required.some((intent) => configuredIntents.has(intent));

    if (!satisfied) {
      warnings.push({ event: eventTag, requiredAnyOf: required });
    }
  }

  return warnings;
};

const ConducordAppModuleSchema = Schema.Struct({
  app: Schema.optionalKey(Schema.Unknown),
  default: Schema.optionalKey(Schema.Unknown),
  clientOptions: Schema.optionalKey(Schema.Unknown),
});

const decodeAppModuleSync = Schema.decodeUnknownSync(ConducordAppModuleSchema);

const ConducordAppModuleValueSchema = Schema.Struct({
  kind: Schema.Literal("ConducordApp"),
  registry: Schema.Struct({
    events: Schema.Array(Schema.Unknown),
    eventsByTag: Schema.Unknown,
    toApplicationCommands: Schema.declare((input): input is () => ReadonlyArray<object> =>
      Predicate.isFunction(input),
    ),
  }),
  appLayer: Schema.Unknown,
  onError: Schema.Unknown,
  defaultAllowedMentions: Schema.Unknown,
});

const isConducordAppRecord = Schema.is(ConducordAppModuleValueSchema);

const isConducordApp = (
  value: unknown,
): value is ConducordApp<unknown, never, never, unknown, unknown, unknown> =>
  isConducordAppRecord(value);

const RunnableAppEffectSchema = Schema.declare(
  (input): input is Effect.Effect<unknown, Error, never> => Effect.isEffect(input),
);

const isRunnableAppEffect = Schema.is(RunnableAppEffectSchema);

const isHmrClientOptions = (value: unknown): value is HmrClientOptions => Predicate.isObject(value);

type DecodedAppModule = typeof ConducordAppModuleSchema.Type;

const extractEntryExports = (
  decodedModule: DecodedAppModule,
  entryPath: string,
): Effect.Effect<HmrLoadedEntry, HmrCliError> =>
  Effect.gen(function* () {
    const candidate = Option.orElse(Option.fromUndefinedOr(decodedModule.app), () =>
      Option.fromUndefinedOr(decodedModule.default),
    );

    if (Option.isNone(candidate)) {
      return yield* new HmrCliError({
        reason: `Dev entry "${entryPath}" must export "app" or a default ConducordApp (or Effect<ConducordApp>).`,
      });
    }

    const rawValue = candidate.value;

    const resolvedValue = yield* isRunnableAppEffect(rawValue)
      ? rawValue.pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new HmrCliError({
                reason: Cause.pretty(cause),
              }),
            ),
          ),
        )
      : Effect.succeed(rawValue);

    if (!isConducordApp(resolvedValue)) {
      return yield* new HmrCliError({
        reason: `Exported app from "${entryPath}" is not a valid ConducordApp.`,
      });
    }

    const clientOptions = Option.fromUndefinedOr(decodedModule.clientOptions).pipe(
      Option.filter(isHmrClientOptions),
    );

    return {
      app: resolvedValue,
      clientOptions,
    };
  });

export const buildHmrGeneration = <
  E,
  AppR,
  AppE,
  HttpR,
  HttpE,
  RouteR extends AppR | GatewayCapability = AppR | GatewayCapability,
>(
  id: number,
  app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE>,
): Effect.Effect<HmrGeneration, HmrCliError> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();

    return yield* Effect.gen(function* () {
      const mergedLayer = Layer.merge(app.appLayer, GatewayCapability.live);

      const context = yield* Layer.buildWithScope(mergedLayer, scope).pipe(
        Effect.catchCause((cause) =>
          Effect.fail(
            new HmrCliError({
              reason: `Failed to initialize app layer: ${Cause.pretty(cause)}`,
            }),
          ),
        ),
      );

      const fiberSet = yield* FiberSet.make<void, never>().pipe(Scope.provide(scope));

      const dispatcher = InteractionDispatcher.make(
        app.registry,
        Option.match(app.onError, {
          onNone: () => ({ defaultAllowedMentions: app.defaultAllowedMentions }),
          onSome: (formatter) => ({
            onError: formatter,
            defaultAllowedMentions: app.defaultAllowedMentions,
          }),
        }),
      );

      const generation: HmrGeneration = {
        id,
        scope,
        fiberSet,
        dispatchInteraction: (event) =>
          dispatchGatewayInteraction(dispatcher, fiberSet, event).pipe(
            Effect.provideContext(context),
          ),
        dispatchEvent: (event) =>
          dispatchGatewayEvent(app.registry.eventsByTag, event).pipe(
            Effect.provideContext(context),
          ),
      };

      return generation;
    }).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));
  });

export const drainAndCloseGeneration = (
  generation: HmrGeneration,
  drainTimeoutMs: number,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const drained = yield* FiberSet.awaitEmpty(generation.fiberSet).pipe(
      Effect.timeoutOption(Duration.millis(drainTimeoutMs)),
    );

    if (Option.isNone(drained)) {
      const remaining = yield* FiberSet.size(generation.fiberSet);

      if (remaining > 0) {
        yield* Effect.logWarning(
          `HMR drain timed out after ${String(drainTimeoutMs)}ms; interrupting ${String(remaining)} in-flight Phase 2 fiber(s) from generation ${String(generation.id)}`,
        );
      }
    }

    yield* Scope.close(generation.scope, Exit.void);
  });

export const reloadHmrGeneration = <
  E,
  AppR,
  AppE,
  HttpR,
  HttpE,
  RouteR extends AppR | GatewayCapability = AppR | GatewayCapability,
>(
  generationRef: Ref.Ref<HmrGeneration>,
  nextApp: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE>,
  drainTimeoutMs: number,
): Effect.Effect<HmrGeneration, HmrCliError> =>
  Effect.gen(function* () {
    const previous = yield* Ref.get(generationRef);
    const nextGeneration = yield* buildHmrGeneration(previous.id + 1, nextApp);

    yield* Ref.set(generationRef, nextGeneration);
    yield* drainAndCloseGeneration(previous, drainTimeoutMs);

    return nextGeneration;
  });

const logIntentWarnings = (
  app: ConducordApp<unknown, never, never, unknown, unknown, unknown>,
  configuredIntents: GatewayIntentBitSet,
): Effect.Effect<void> => {
  const eventTags = app.registry.events.map((route) => route.event);
  const warnings = checkMissingEventIntents(eventTags, configuredIntents);

  return Effect.forEach(
    warnings,
    (warning) =>
      Effect.logWarning(
        `Registered event "${warning.event}" requires one of [${warning.requiredAnyOf.join(", ")}] intent(s), which are not enabled in clientOptions.intents.`,
      ),
    { discard: true },
  );
};

export const isViteAvailable: Effect.Effect<boolean> = Effect.promise(() =>
  import("vite").then(
    () => true,
    () => false,
  ),
);

const buildClientLayer = (clientOptions: Option.Option<HmrClientOptions>) =>
  Effect.gen(function* () {
    const token = Option.flatMap(clientOptions, (opts) => Option.fromUndefinedOr(opts.token));

    const intents = Option.getOrElse(
      Option.flatMap(clientOptions, (opts) => Option.fromUndefinedOr(opts.intents)),
      () => GatewayIntentBitSet.of("Guilds"),
    );

    const envToken = Option.fromUndefinedOr(process.env["DISCORD_TOKEN"]).pipe(
      Option.map((value) => value.trim()),
      Option.filter((value) => value.length > 0),
      Option.map((value) => Redacted.make(value)),
    );

    const resolvedToken = Option.orElse(token, () => envToken);

    if (Option.isNone(resolvedToken)) {
      return yield* new HmrCliError({
        reason:
          "Missing DISCORD_TOKEN environment variable (or clientOptions.token) for HMR dev mode.",
      });
    }

    const baseOptions: DiscordClientLayerOptions = {
      token: resolvedToken.value,
      intents,
    };

    const withCache: DiscordClientLayerOptions =
      Option.isSome(clientOptions) && clientOptions.value.cache !== undefined
        ? { ...baseOptions, cache: clientOptions.value.cache }
        : baseOptions;

    const finalOptions: DiscordClientLayerOptions =
      Option.isSome(clientOptions) && clientOptions.value.shardState !== undefined
        ? { ...withCache, shardState: clientOptions.value.shardState }
        : withCache;

    return DiscordClient.layer(finalOptions).pipe(Layer.provide(FetchHttpClient.layer));
  });

export const runHmrDev = (options: HmrRunnerOptions): Effect.Effect<void, HmrCliError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = Option.getOrElse(Option.fromUndefinedOr(options.cwd), () => process.cwd());
      const absoluteEntry = resolve(cwd, options.entryPath);

      const drainTimeoutMs = Option.getOrElse(
        Option.fromUndefinedOr(options.hmrDrainTimeoutMs),
        () => DEFAULT_HMR_DRAIN_TIMEOUT_MS,
      );

      const vite = yield* Effect.tryPromise({
        try: () => import("vite"),
        catch: (err) =>
          new HmrCliError({
            reason: `Vite is required for --hmr mode: ${err instanceof Error ? err.message : String(err)}`,
          }),
      });

      const server = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            vite.createServer({
              root: cwd,
              appType: "custom",
              server: { middlewareMode: true, hmr: false },
              ssr: {
                external: ["effect", "effecord", "conducord"],
              },
              resolve: {
                builtins: [/^bun:/, "bun"],
              },
              optimizeDeps: {
                noDiscovery: true,
              },
            }),
          catch: (err) =>
            new HmrCliError({
              reason: `Failed to start Vite dev server: ${err instanceof Error ? err.message : String(err)}`,
            }),
        }),
        (viteServer) => Effect.promise(() => viteServer.close()),
      );

      const runner = vite.createServerModuleRunner(server.environments["ssr"]);

      const loadEntry = (): Effect.Effect<HmrLoadedEntry, HmrCliError> =>
        Effect.tryPromise({
          try: async (): Promise<DecodedAppModule> => {
            runner.evaluatedModules.clear();

            const imported: unknown = await runner.import(absoluteEntry);

            return decodeAppModuleSync(imported);
          },
          catch: (err) =>
            new HmrCliError({
              reason: `Failed to load dev entry "${absoluteEntry}": ${err instanceof Error ? err.message : String(err)}`,
            }),
        }).pipe(Effect.flatMap((mod) => extractEntryExports(mod, absoluteEntry)));

      const initial = yield* loadEntry();

      const configuredIntents = Option.getOrElse(
        Option.flatMap(initial.clientOptions, (opts) => Option.fromUndefinedOr(opts.intents)),
        () => GatewayIntentBitSet.of("Guilds"),
      );

      yield* logIntentWarnings(initial.app, configuredIntents);

      const initialGeneration = yield* buildHmrGeneration(1, initial.app);
      const generationRef = yield* Ref.make(initialGeneration);

      yield* Effect.addFinalizer(() =>
        Ref.get(generationRef).pipe(
          Effect.flatMap((current) => drainAndCloseGeneration(current, drainTimeoutMs)),
        ),
      );

      const clientLayer = yield* buildClientLayer(initial.clientOptions);

      const gatewayProgram: Effect.Effect<void, never, DiscordGateway | DiscordRest | Scope.Scope> =
        Effect.gen(function* () {
          const gateway = yield* DiscordGateway;
          const rest = yield* DiscordRest;
          const currentServices = yield* Effect.context<DiscordRest>();
          const runWithServices = Effect.runPromiseWith(currentServices);

          if (options.onAppLoaded !== undefined) {
            yield* options.onAppLoaded(initial.app);
          }

          const interactionsStream = gateway.fromEvent("InteractionCreate").pipe(
            Stream.mapEffect(
              (event) =>
                Ref.get(generationRef).pipe(
                  Effect.flatMap((gen) => gen.dispatchInteraction(event)),
                ),
              { concurrency: "unbounded" },
            ),
            Stream.runDrain,
          );

          const eventsStream = gateway.events.pipe(
            Stream.mapEffect(
              (event) =>
                Ref.get(generationRef).pipe(Effect.flatMap((gen) => gen.dispatchEvent(event))),
              { concurrency: "unbounded" },
            ),
            Stream.runDrain,
          );

          const interactionFiber = yield* Effect.forkChild(interactionsStream);
          const eventFiber = yield* Effect.forkChild(eventsStream);

          const reloadEffect = Effect.gen(function* () {
            const loaded = yield* loadEntry();

            yield* logIntentWarnings(loaded.app, configuredIntents);

            const nextGen = yield* reloadHmrGeneration(generationRef, loaded.app, drainTimeoutMs);

            yield* Effect.logInfo(
              `HMR reloaded generation ${String(nextGen.id)} (${String(loaded.app.registry.toApplicationCommands().length)} commands, ${String(loaded.app.registry.actions.size)} actions, ${String(loaded.app.registry.events.length)} events)`,
            );

            if (options.onAppLoaded !== undefined) {
              yield* options.onAppLoaded(loaded.app).pipe(Effect.provideService(DiscordRest, rest));
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logError(
                `HMR reload failed; keeping previous generation active:\n${Cause.pretty(cause)}`,
              ),
            ),
          );

          let reloadTimer: ReturnType<typeof setTimeout> | undefined = undefined;
          let reloadRunning = false;
          let reloadQueued = false;

          const triggerReload = (): void => {
            if (reloadRunning) {
              reloadQueued = true;

              return;
            }

            reloadRunning = true;

            void runWithServices(reloadEffect).finally(() => {
              reloadRunning = false;

              if (reloadQueued) {
                reloadQueued = false;
                triggerReload();
              }
            });
          };

          const onFileChange = (changedPath: string): void => {
            if (changedPath.includes("node_modules")) {
              return;
            }

            if (reloadTimer !== undefined) {
              clearTimeout(reloadTimer);
            }

            reloadTimer = setTimeout(() => {
              reloadTimer = undefined;
              triggerReload();
            }, 150);
          };

          server.watcher.on("change", onFileChange);
          server.watcher.on("add", onFileChange);

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              server.watcher.off("change", onFileChange);
              server.watcher.off("add", onFileChange);

              if (reloadTimer !== undefined) {
                clearTimeout(reloadTimer);
              }
            }),
          );

          yield* Effect.logInfo("Conducord HMR dev server started").pipe(
            Effect.annotateLogs({
              entry: absoluteEntry,
              commands: initial.app.registry.toApplicationCommands().length,
              actions: initial.app.registry.actions.size,
              events: initial.app.registry.events.length,
              shards: gateway.shardCount,
            }),
          );

          yield* Fiber.joinAll([interactionFiber, eventFiber]);
        });

      yield* gatewayProgram.pipe(
        Effect.provide(clientLayer),
        Effect.catchCause((cause) =>
          Effect.fail(
            new HmrCliError({
              reason: `Gateway runtime error: ${Cause.pretty(cause)}`,
            }),
          ),
        ),
      );
    }),
  );

export const HmrRunner = {
  isViteAvailable,
  checkMissingEventIntents,
  buildGeneration: buildHmrGeneration,
  reloadGeneration: reloadHmrGeneration,
  drainAndCloseGeneration,
  run: runHmrDev,
} as const;
