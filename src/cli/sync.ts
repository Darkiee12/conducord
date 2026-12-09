import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Cause, Config, Data, Effect, Option, Predicate, Schema } from "effect";
import {
  diffApplicationCommands,
  syncGlobalIfChanged,
  syncGuildIfChanged,
  type CommandSyncDiff,
} from "effecord/interactions";
import { ApplicationId } from "effecord/model/application";
import { GuildId } from "effecord/model/guild";
import { DiscordRest, type CreateApplicationCommandBody } from "effecord/rest";
import type { AnyBotRoute } from "#bot/primitives";
import type { CommandHierarchyError, RouteCollisionError } from "#errors";
import { RouteRegistry } from "#registry";

export class CommandSyncCliError extends Data.TaggedError("CommandSyncCliError")<{
  readonly reason: string;
}> {}

export interface CommandSyncOptions {
  readonly manifestPath?: string;
  readonly appPath?: Option.Option<string>;
  readonly dryRun: boolean;
  readonly global: boolean;
  readonly guildId: Option.Option<string>;
  readonly allowEmpty: boolean;
}

export interface CommandSyncReport {
  readonly commandCount: number;
  readonly updated: boolean;
  readonly dryRun: boolean;
  readonly scope: string;
  readonly summary: string;
}

const DEFAULT_MANIFEST_PATH = "./src/conducord.bot.gen.ts";

const decodeApplicationId = Schema.decodeUnknownEffect(ApplicationId);

const decodeGuildId = Schema.decodeUnknownEffect(GuildId);

const BotRouteTagSchema = Schema.Struct({
  kind: Schema.Literals(["CommandRoute", "CommandGroupRoute", "ActionRoute", "EventRoute"]),
});

const isBotRouteRecord = Schema.is(BotRouteTagSchema);

const AnyBotRouteSchema = Schema.declare((input): input is AnyBotRoute => isBotRouteRecord(input));

const ManifestModuleSchema = Schema.Struct({
  botRoutes: Schema.Array(AnyBotRouteSchema),
});

const decodeManifestModuleSync = Schema.decodeUnknownSync(ManifestModuleSchema);

const AppModuleSchema = Schema.Struct({
  app: Schema.optionalKey(Schema.Unknown),
  default: Schema.optionalKey(Schema.Unknown),
});

const decodeAppModuleSync = Schema.decodeUnknownSync(AppModuleSchema);

const ConducordAppSchema = Schema.Struct({
  kind: Schema.Literal("ConducordApp"),
  registry: Schema.Struct({
    toApplicationCommands: Schema.declare(
      (input): input is () => ReadonlyArray<CreateApplicationCommandBody> =>
        Predicate.isFunction(input),
    ),
  }),
});

const decodeConducordAppSync = Schema.decodeUnknownSync(ConducordAppSchema);

const RunnableAppEffectSchema = Schema.declare(
  (input): input is Effect.Effect<typeof ConducordAppSchema.Type, Error, never> =>
    Effect.isEffect(input),
);

const isRunnableAppEffect = Schema.is(RunnableAppEffectSchema);

const loadManifestRoutes = (
  manifestPath: string,
): Effect.Effect<ReadonlyArray<AnyBotRoute>, CommandSyncCliError> =>
  Effect.tryPromise({
    try: async () => {
      const moduleUrl = pathToFileURL(resolve(manifestPath)).href;
      const decoded = decodeManifestModuleSync(await import(moduleUrl));

      return decoded.botRoutes;
    },
    catch: (err) =>
      new CommandSyncCliError({
        reason: err instanceof Error ? err.message : String(err),
      }),
  });

const loadAppCommands = (
  appPath: string,
): Effect.Effect<ReadonlyArray<CreateApplicationCommandBody>, CommandSyncCliError> =>
  Effect.gen(function* () {
    const decodedModule = yield* Effect.tryPromise({
      try: async () => {
        const moduleUrl = pathToFileURL(resolve(appPath)).href;

        return decodeAppModuleSync(await import(moduleUrl));
      },
      catch: (err) =>
        new CommandSyncCliError({
          reason: err instanceof Error ? err.message : String(err),
        }),
    });

    const candidate = Option.orElse(Option.fromUndefinedOr(decodedModule.app), () =>
      Option.fromUndefinedOr(decodedModule.default),
    );

    if (Option.isNone(candidate)) {
      return yield* new CommandSyncCliError({
        reason: `App module "${appPath}" must export "app" or a default ConducordApp (or Effect<ConducordApp>).`,
      });
    }

    const rawValue = candidate.value;

    const resolvedApp = yield* isRunnableAppEffect(rawValue)
      ? rawValue.pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new CommandSyncCliError({
                reason: Cause.pretty(cause),
              }),
            ),
          ),
        )
      : Effect.succeed(rawValue);

    const decodedApp = yield* Effect.try({
      try: () => decodeConducordAppSync(resolvedApp),
      catch: (err) =>
        new CommandSyncCliError({
          reason: err instanceof Error ? err.message : String(err),
        }),
    });

    return decodedApp.registry.toApplicationCommands();
  });

const formatDesiredList = (commands: ReadonlyArray<CreateApplicationCommandBody>): string => {
  if (commands.length === 0) {
    return "0 commands (empty)";
  }

  return commands.map((cmd) => `+ ${cmd.name}`).join("\n");
};

export const CommandSyncCli = {
  formatDiff: (diff: CommandSyncDiff): string => {
    const lines: Array<string> = [];

    for (const cmd of diff.toCreate) {
      lines.push(`+ ${cmd.name}`);
    }

    for (const cmd of diff.toUpdate) {
      lines.push(`~ ${cmd.name}`);
    }

    for (const cmd of diff.toDelete) {
      lines.push(`- ${cmd.name}`);
    }

    if (lines.length === 0) {
      return `No changes (${String(diff.unchanged.length)} unchanged)`;
    }

    lines.push(
      `Summary: +${String(diff.toCreate.length)} ~${String(diff.toUpdate.length)} -${String(diff.toDelete.length)} (${String(diff.unchanged.length)} unchanged)`,
    );

    return lines.join("\n");
  },

  run: (
    options: CommandSyncOptions,
  ): Effect.Effect<
    CommandSyncReport,
    CommandSyncCliError | RouteCollisionError | CommandHierarchyError
  > =>
    Effect.gen(function* () {
      const appPath = Option.flatten(Option.fromUndefinedOr(options.appPath));
      const manifestPath = Option.fromUndefinedOr(options.manifestPath);

      if (Option.isSome(appPath) && Option.isSome(manifestPath)) {
        return yield* new CommandSyncCliError({
          reason: "Cannot specify both --manifest and --app. Choose one source.",
        });
      }

      const commands = yield* Option.match(appPath, {
        onSome: (path) => loadAppCommands(path),
        onNone: () =>
          Effect.gen(function* () {
            yield* Effect.logWarning(
              "Syncing from raw --manifest without --app: commandDefaults and plugin-contributed commands are not applied. Prefer --app <path> for full application sync.",
            );

            const routes = yield* loadManifestRoutes(
              Option.getOrElse(manifestPath, () => DEFAULT_MANIFEST_PATH),
            );

            const registry = yield* RouteRegistry.make(routes);

            return registry.toApplicationCommands();
          }),
      });

      if (commands.length === 0 && !options.allowEmpty) {
        return yield* new CommandSyncCliError({
          reason:
            "Refusing to sync 0 application commands. Pass --allow-empty to intentionally clear commands.",
        });
      }

      const scope = Option.match(options.guildId, {
        onNone: () => "global",
        onSome: (id) => `guild:${id}`,
      });

      if (options.dryRun) {
        return {
          commandCount: commands.length,
          updated: false,
          dryRun: true,
          scope,
          summary: formatDesiredList(commands),
        };
      }

      if (!options.global && Option.isNone(options.guildId)) {
        return yield* new CommandSyncCliError({
          reason: "Specify either --global or --guild <id> to sync commands.",
        });
      }

      const token = yield* Config.Redacted("DISCORD_TOKEN").pipe(
        Config.orElse(() => Config.Redacted("DISCORD_BOT_TOKEN")),
        Effect.mapError(
          () =>
            new CommandSyncCliError({
              reason: "Missing DISCORD_TOKEN (or DISCORD_BOT_TOKEN) environment variable.",
            }),
        ),
      );

      const rawAppId = yield* Config.String("DISCORD_APPLICATION_ID").pipe(
        Effect.mapError(
          () =>
            new CommandSyncCliError({
              reason: "Missing DISCORD_APPLICATION_ID environment variable.",
            }),
        ),
      );

      const applicationId = yield* decodeApplicationId(rawAppId).pipe(
        Effect.mapError(
          (err) =>
            new CommandSyncCliError({
              reason: `Invalid DISCORD_APPLICATION_ID: ${String(err)}`,
            }),
        ),
      );

      const restLayer = DiscordRest.layerFetch(token);

      if (Option.isSome(options.guildId)) {
        const guildId = yield* decodeGuildId(options.guildId.value).pipe(
          Effect.mapError(
            (err) =>
              new CommandSyncCliError({
                reason: `Invalid --guild ID: ${String(err)}`,
              }),
          ),
        );

        const syncResult = yield* syncGuildIfChanged(commands, applicationId, guildId).pipe(
          Effect.provide(restLayer),
          Effect.mapError(
            (err) =>
              new CommandSyncCliError({
                reason: `Discord guild command sync failed: ${String(err)}`,
              }),
          ),
        );

        return {
          commandCount: commands.length,
          updated: syncResult.updated,
          dryRun: false,
          scope,
          summary: CommandSyncCli.formatDiff(syncResult.diff),
        };
      }

      const syncResult = yield* syncGlobalIfChanged(commands, applicationId).pipe(
        Effect.provide(restLayer),
        Effect.mapError(
          (err) =>
            new CommandSyncCliError({
              reason: `Discord global command sync failed: ${String(err)}`,
            }),
        ),
      );

      return {
        commandCount: commands.length,
        updated: syncResult.updated,
        dryRun: false,
        scope,
        summary: CommandSyncCli.formatDiff(syncResult.diff),
      };
    }),

  diff: diffApplicationCommands,
} as const;
