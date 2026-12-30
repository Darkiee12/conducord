import { Array as Arr, Effect, Predicate } from "effect";
import {
  syncGlobalIfChanged,
  syncGuildIfChanged,
  type CommandSyncError,
  type CommandSyncOptions as EffecordCommandSyncOptions,
  type CommandSyncResult,
} from "effecord/interactions";
import type { ApplicationId } from "effecord/model/application";
import type { GuildId } from "effecord/model/guild";
import { DiscordRest, type CreateApplicationCommandBody } from "effecord/rest";
import type { ConducordApp } from "#app";
import { CommandSyncEmptyError } from "#errors";

export type { CommandSyncResult };

export interface SyncGlobalOptions {
  readonly applicationId?: ApplicationId;
  readonly filter?: (command: CreateApplicationCommandBody) => boolean;
  readonly allowEmpty?: boolean;
  readonly withLocalizations?: boolean;
}

export interface SyncGuildOptions extends SyncGlobalOptions {
  readonly includeGlobal?: boolean;
}

const resolveApplicationId = (
  explicit: ApplicationId | undefined,
): Effect.Effect<ApplicationId, CommandSyncError, DiscordRest> =>
  Predicate.isNotUndefined(explicit)
    ? Effect.succeed(explicit)
    : Effect.gen(function* () {
        const rest = yield* DiscordRest;
        const app = yield* rest.oauth2.getCurrentApplication;

        return app.id;
      });

const runCommandSync = (
  scopedCommands: ReadonlyArray<CreateApplicationCommandBody>,
  options: SyncGlobalOptions,
  scope: string,
  emptyReason: string,
  performSync: (
    commands: ReadonlyArray<CreateApplicationCommandBody>,
    applicationId: ApplicationId,
    syncOptions: EffecordCommandSyncOptions | undefined,
  ) => Effect.Effect<CommandSyncResult, CommandSyncError, DiscordRest>,
): Effect.Effect<CommandSyncResult, CommandSyncError | CommandSyncEmptyError, DiscordRest> =>
  Effect.gen(function* () {
    const filtered = Predicate.isNotUndefined(options.filter)
      ? Arr.filter(scopedCommands, options.filter)
      : scopedCommands;

    if (Arr.isReadonlyArrayEmpty(filtered) && options.allowEmpty !== true) {
      return yield* new CommandSyncEmptyError({
        scope,
        reason: emptyReason,
      });
    }

    const applicationId = yield* resolveApplicationId(options.applicationId);

    const syncOptions: EffecordCommandSyncOptions | undefined = Predicate.isBoolean(
      options.withLocalizations,
    )
      ? { withLocalizations: options.withLocalizations }
      : undefined;

    return yield* performSync(filtered, applicationId, syncOptions);
  });

export const CommandSync = {
  syncGlobal: <E, RouteR, AppR, AppE, HttpR, HttpE, RuntimeOut = never>(
    app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE, RuntimeOut, unknown>,
    options: SyncGlobalOptions = {},
  ): Effect.Effect<CommandSyncResult, CommandSyncError | CommandSyncEmptyError, DiscordRest> =>
    runCommandSync(
      app.registry.toApplicationCommands((entry) => entry.registration !== "guild"),
      options,
      "global",
      "Refusing to sync 0 global application commands. Pass allowEmpty: true to intentionally clear commands.",
      syncGlobalIfChanged,
    ),

  syncGuild: <E, RouteR, AppR, AppE, HttpR, HttpE, RuntimeOut = never>(
    app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE, RuntimeOut, unknown>,
    guildId: GuildId,
    options: SyncGuildOptions = {},
  ): Effect.Effect<CommandSyncResult, CommandSyncError | CommandSyncEmptyError, DiscordRest> => {
    const includeGlobal = options.includeGlobal === true;

    return runCommandSync(
      app.registry.toApplicationCommands((entry) =>
        includeGlobal ? true : entry.registration === "guild",
      ),
      options,
      `guild:${String(guildId)}`,
      "Refusing to sync 0 guild application commands. Pass allowEmpty: true to intentionally clear commands.",
      (commands, applicationId, syncOptions) =>
        syncGuildIfChanged(commands, applicationId, guildId, syncOptions),
    );
  },
} as const;
