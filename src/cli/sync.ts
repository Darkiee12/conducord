import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Config, Data, Effect, Option, Schema } from "effect";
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
import type { RouteCollisionError } from "#errors";
import { RouteRegistry } from "#registry";

export class CommandSyncCliError extends Data.TaggedError("CommandSyncCliError")<{
  readonly reason: string;
}> {}

export interface CommandSyncOptions {
  readonly manifestPath: string;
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

const decodeApplicationId = Schema.decodeUnknownEffect(ApplicationId);

const decodeGuildId = Schema.decodeUnknownEffect(GuildId);

const BotRouteTagSchema = Schema.Struct({
  kind: Schema.Literals(["CommandRoute", "ActionRoute", "EventRoute"]),
});

const isBotRouteRecord = Schema.is(BotRouteTagSchema);

const AnyBotRouteSchema = Schema.declare((input): input is AnyBotRoute => isBotRouteRecord(input));

const ManifestModuleSchema = Schema.Struct({
  botRoutes: Schema.Array(AnyBotRouteSchema),
});

const decodeManifestModuleSync = Schema.decodeUnknownSync(ManifestModuleSchema);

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

const formatDesiredList = (commands: ReadonlyArray<CreateApplicationCommandBody>): string => {
  if (commands.length === 0) {
    return "0 commands (empty)";
  }

  return commands.map((cmd) => `+ ${cmd.name}`).join("\n");
};

export const CommandSync = {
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
  ): Effect.Effect<CommandSyncReport, CommandSyncCliError | RouteCollisionError> =>
    Effect.gen(function* () {
      const routes = yield* loadManifestRoutes(options.manifestPath);
      const registry = yield* RouteRegistry.make(routes);
      const commands = registry.toApplicationCommands();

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

      const token = yield* Config.Redacted("DISCORD_BOT_TOKEN").pipe(
        Effect.mapError(
          () =>
            new CommandSyncCliError({
              reason: "Missing DISCORD_BOT_TOKEN environment variable.",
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
          summary: CommandSync.formatDiff(syncResult.diff),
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
        summary: CommandSync.formatDiff(syncResult.diff),
      };
    }),

  diff: diffApplicationCommands,
} as const;
