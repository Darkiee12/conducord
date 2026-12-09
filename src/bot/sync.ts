import { Effect, Option } from "effect";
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

export interface SyncGuildOptions {
  readonly applicationId?: ApplicationId;
  readonly includeGlobal?: boolean;
  readonly filter?: (command: CreateApplicationCommandBody) => boolean;
  readonly allowEmpty?: boolean;
  readonly withLocalizations?: boolean;
}

const resolveApplicationId = (
  explicit: Option.Option<ApplicationId>,
): Effect.Effect<ApplicationId, CommandSyncError, DiscordRest> =>
  Option.match(explicit, {
    onSome: (id) => Effect.succeed(id),
    onNone: () =>
      Effect.gen(function* () {
        const rest = yield* DiscordRest;
        const app = yield* rest.oauth2.getCurrentApplication;

        return app.id;
      }),
  });

const buildEffecordSyncOptions = (
  withLocalizations: Option.Option<boolean>,
): EffecordCommandSyncOptions | undefined =>
  Option.match(withLocalizations, {
    onNone: () => undefined,
    onSome: (flag) => ({ withLocalizations: flag }),
  });

export const CommandSync = {
  syncGlobal: <E, RouteR, AppR, AppE, HttpR, HttpE>(
    app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE>,
    options: SyncGlobalOptions = {},
  ): Effect.Effect<CommandSyncResult, CommandSyncError | CommandSyncEmptyError, DiscordRest> =>
    Effect.gen(function* () {
      const scopedCommands = app.registry.toApplicationCommands(
        (entry) => entry.registration !== "guild",
      );

      const filtered = Option.match(Option.fromUndefinedOr(options.filter), {
        onNone: () => scopedCommands,
        onSome: (predicate) => scopedCommands.filter(predicate),
      });

      if (filtered.length === 0 && options.allowEmpty !== true) {
        return yield* new CommandSyncEmptyError({
          scope: "global",
          reason:
            "Refusing to sync 0 global application commands. Pass allowEmpty: true to intentionally clear commands.",
        });
      }

      const applicationId = yield* resolveApplicationId(
        Option.fromUndefinedOr(options.applicationId),
      );

      return yield* syncGlobalIfChanged(
        filtered,
        applicationId,
        buildEffecordSyncOptions(Option.fromUndefinedOr(options.withLocalizations)),
      );
    }),

  syncGuild: <E, RouteR, AppR, AppE, HttpR, HttpE>(
    app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE>,
    guildId: GuildId,
    options: SyncGuildOptions = {},
  ): Effect.Effect<CommandSyncResult, CommandSyncError | CommandSyncEmptyError, DiscordRest> =>
    Effect.gen(function* () {
      const includeGlobal = options.includeGlobal === true;

      const scopedCommands = app.registry.toApplicationCommands((entry) =>
        includeGlobal ? true : entry.registration === "guild",
      );

      const filtered = Option.match(Option.fromUndefinedOr(options.filter), {
        onNone: () => scopedCommands,
        onSome: (predicate) => scopedCommands.filter(predicate),
      });

      if (filtered.length === 0 && options.allowEmpty !== true) {
        return yield* new CommandSyncEmptyError({
          scope: `guild:${String(guildId)}`,
          reason:
            "Refusing to sync 0 guild application commands. Pass allowEmpty: true to intentionally clear commands.",
        });
      }

      const applicationId = yield* resolveApplicationId(
        Option.fromUndefinedOr(options.applicationId),
      );

      return yield* syncGuildIfChanged(
        filtered,
        applicationId,
        guildId,
        buildEffecordSyncOptions(Option.fromUndefinedOr(options.withLocalizations)),
      );
    }),
} as const;
