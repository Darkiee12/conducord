import { spawn, type ChildProcess } from "node:child_process";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { Cause, Config, Console, Data, Effect, Match, Option, Ref, Schema } from "effect";
import { diffApplicationCommands } from "effecord/interactions";
import { ApplicationId } from "effecord/model/application";
import { GuildId } from "effecord/model/guild";
import type { DiscordRest } from "effecord/rest";
import type { ConducordApp } from "#app";
import { CommandSync, type CommandSyncResult } from "#bot/sync";
import type { CommandHierarchyError, RouteCollisionError } from "#errors";
import { type CodegenIoError, RouteCodegen, type RouteCodegenWatchOptions } from "./generate";
import { HmrCliError, HmrRunner } from "./hmr";
import { CommandSyncCli } from "./sync";

export const DevTarget = Schema.Literals(["vps", "worker"]);

export type DevTarget = typeof DevTarget.Type;

export class DevCliError extends Data.TaggedError("DevCliError")<{
  readonly reason: string;
}> {}

export interface DevSpawnSpec {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export interface DevSpawnSpecOptions {
  readonly target: DevTarget;
  readonly entry?: Option.Option<string>;
}

export interface DevRunnerOptions {
  readonly routesDir: string;
  readonly outDir: string;
  readonly entry: Option.Option<string>;
  readonly target: Option.Option<string>;
  readonly hmr?: boolean;
  readonly syncGuild?: Option.Option<string>;
  readonly hmrDrainTimeoutMs?: number;
  readonly cwd?: string;
  readonly debounceMs?: number;
}

const DEFAULT_VPS_ENTRY = "./src/index.ts";
const WRANGLER_CONFIG_FILES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"] as const;

const decodeApplicationId = Schema.decodeUnknownEffect(ApplicationId);
const decodeGuildId = Schema.decodeUnknownEffect(GuildId);

const fileExists = (filePath: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    access(filePath).then(
      () => true,
      () => false,
    ),
  );

export const detectDevTarget = (cwd?: string): Effect.Effect<DevTarget> =>
  Effect.gen(function* () {
    const resolvedCwd = Option.getOrElse(Option.fromUndefinedOr(cwd), () => process.cwd());

    for (const filename of WRANGLER_CONFIG_FILES) {
      if (yield* fileExists(resolve(resolvedCwd, filename))) {
        return "worker";
      }
    }

    return "vps";
  });

export const parseDevTarget = (raw: string): Effect.Effect<DevTarget, DevCliError> =>
  Schema.decodeUnknownEffect(DevTarget)(raw).pipe(
    Effect.mapError(
      () =>
        new DevCliError({
          reason: `Invalid --target "${raw}". Expected "vps" or "worker".`,
        }),
    ),
  );

export const resolveDevSpawnSpec = (options: DevSpawnSpecOptions): DevSpawnSpec => {
  const entry = Option.getOrElse(Option.fromUndefinedOr(options.entry), () => Option.none());

  return Match.value(options.target).pipe(
    Match.when("vps", () => ({
      command: "bun",
      args: ["--watch", Option.getOrElse(entry, () => DEFAULT_VPS_ENTRY)],
    })),
    Match.when("worker", () => ({
      command: "wrangler",
      args: Option.match(entry, {
        onNone: () => ["dev"],
        onSome: (entryPath) => ["dev", entryPath],
      }),
    })),
    Match.exhaustive,
  );
};

interface ValidatedGuildSyncConfig {
  readonly guildId: GuildId;
  readonly applicationId: ApplicationId;
  readonly token: string;
}

const validateGuildSyncConfig = (
  rawGuildId: string,
): Effect.Effect<ValidatedGuildSyncConfig, DevCliError> =>
  Effect.gen(function* () {
    const guildId = yield* decodeGuildId(rawGuildId).pipe(
      Effect.mapError(
        () =>
          new DevCliError({
            reason: `Invalid --sync-guild ID "${rawGuildId}". Expected a Discord snowflake.`,
          }),
      ),
    );

    const token = yield* Config.String("DISCORD_TOKEN").pipe(
      Effect.mapError(
        () =>
          new DevCliError({
            reason: "Missing DISCORD_TOKEN environment variable required by --sync-guild.",
          }),
      ),
    );

    const rawAppId = yield* Config.String("DISCORD_APPLICATION_ID").pipe(
      Effect.mapError(
        () =>
          new DevCliError({
            reason: "Missing DISCORD_APPLICATION_ID environment variable required by --sync-guild.",
          }),
      ),
    );

    const applicationId = yield* decodeApplicationId(rawAppId).pipe(
      Effect.mapError(
        () =>
          new DevCliError({
            reason: `Invalid DISCORD_APPLICATION_ID "${rawAppId}". Expected a Discord snowflake.`,
          }),
      ),
    );

    return { guildId, applicationId, token };
  });

type SyncedCommands = CommandSyncResult["commands"];

const syncGuildWithSnapshot = (
  app: ConducordApp<unknown, never, never, unknown, unknown, unknown>,
  config: ValidatedGuildSyncConfig,
  lastSyncedRef: Ref.Ref<Option.Option<SyncedCommands>>,
): Effect.Effect<void, never, DiscordRest> =>
  Effect.gen(function* () {
    const desired = app.registry.toApplicationCommands();
    const lastSynced = yield* Ref.get(lastSyncedRef);

    if (Option.isSome(lastSynced)) {
      const localDiff = diffApplicationCommands(desired, lastSynced.value);

      if (!localDiff.hasChanges) {
        return;
      }
    }

    const result = yield* CommandSync.syncGuild(app, config.guildId, {
      applicationId: config.applicationId,
      includeGlobal: true,
    });

    yield* Ref.set(lastSyncedRef, Option.some(result.commands));
    yield* Console.log(
      `Synced ${String(result.commands.length)} command(s) to guild ${String(config.guildId)} (updated=${String(result.updated)}):`,
    );
    yield* Console.log(CommandSyncCli.formatDiff(result.diff));
  }).pipe(
    Effect.catchCause((cause) =>
      Console.error(`Guild command sync failed: ${Cause.pretty(cause)}`),
    ),
  );

const awaitChildProcess = (
  child: ChildProcess,
  command: string,
): Effect.Effect<void, DevCliError> =>
  Effect.callback<void, DevCliError>((resume) => {
    const onError = (err: Error): void => {
      child.off("exit", onExit);
      resume(
        Effect.fail(
          new DevCliError({
            reason: `Failed to spawn "${command}": ${err.message}`,
          }),
        ),
      );
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      child.off("error", onError);

      if (Option.isSome(Option.fromNullOr(signal))) {
        resume(Effect.void);

        return;
      }

      const exitCode = Option.fromNullOr(code);

      if (Option.isSome(exitCode) && exitCode.value !== 0) {
        resume(
          Effect.fail(
            new DevCliError({
              reason: `Process "${command}" exited with code ${String(exitCode.value)}`,
            }),
          ),
        );

        return;
      }

      resume(Effect.void);
    };

    child.once("error", onError);
    child.once("exit", onExit);

    return Effect.sync(() => {
      child.off("error", onError);
      child.off("exit", onExit);
    });
  });

const spawnManagedProcess = (spec: DevSpawnSpec, cwd: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(spec.command, [...spec.args], {
        cwd,
        stdio: "inherit",
      });

      const onSigInt = (): void => {
        if (!child.killed) {
          child.kill("SIGINT");
        }
      };

      const onSigTerm = (): void => {
        if (!child.killed) {
          child.kill("SIGTERM");
        }
      };

      process.on("SIGINT", onSigInt);
      process.on("SIGTERM", onSigTerm);

      return { child, onSigInt, onSigTerm };
    }),
    ({ child, onSigInt, onSigTerm }) =>
      Effect.sync(() => {
        process.off("SIGINT", onSigInt);
        process.off("SIGTERM", onSigTerm);

        if (Option.isNone(Option.fromNullOr(child.exitCode)) && !child.killed) {
          child.kill("SIGTERM");
        }
      }),
  );

export const runDev = (
  options: DevRunnerOptions,
): Effect.Effect<
  void,
  DevCliError | HmrCliError | CodegenIoError | RouteCollisionError | CommandHierarchyError
> =>
  Effect.gen(function* () {
    const cwd = Option.getOrElse(Option.fromUndefinedOr(options.cwd), () => process.cwd());

    const target = yield* Option.match(options.target, {
      onNone: () => detectDevTarget(cwd),
      onSome: (raw) => parseDevTarget(raw),
    });

    const syncGuildOption = Option.getOrElse(Option.fromUndefinedOr(options.syncGuild), () =>
      Option.none<string>(),
    );

    const validatedSyncConfig = yield* Option.match(syncGuildOption, {
      onNone: () => Effect.succeed(Option.none<ValidatedGuildSyncConfig>()),
      onSome: (rawGuildId) => validateGuildSyncConfig(rawGuildId).pipe(Effect.asSome),
    });

    if (Option.isSome(validatedSyncConfig)) {
      yield* Console.warn(
        `Warning: --sync-guild registers all commands (including global commands) to guild ${String(validatedSyncConfig.value.guildId)}. Avoid running this against a production application that already has global commands registered, or Discord will show duplicate commands.`,
      );
    }

    const initial = yield* RouteCodegen.emit({
      routesDir: options.routesDir,
      outDir: options.outDir,
    });

    yield* Console.log(
      `Generated ${String(initial.botRoutes.length)} bot / ${String(initial.apiRoutes.length)} api route(s)`,
    );

    const hmrRequested = options.hmr === true && target === "vps";
    const viteAvailable = hmrRequested ? yield* HmrRunner.isViteAvailable : false;

    if (hmrRequested && !viteAvailable) {
      yield* Console.warn(
        "Vite is not installed; falling back to `bun --watch`. Install `vite` to enable Gateway HMR.",
      );
    }

    const useHmr = hmrRequested && viteAvailable;

    if (!useHmr && Option.isSome(validatedSyncConfig)) {
      const syncCfg = validatedSyncConfig.value;

      const report = yield* CommandSyncCli.run({
        manifestPath: initial.botManifestPath,
        dryRun: false,
        global: false,
        guildId: Option.some(String(syncCfg.guildId)),
        allowEmpty: false,
      }).pipe(
        Effect.mapError(
          (err) =>
            new DevCliError({
              reason: `Startup guild sync failed: ${err instanceof Error ? err.message : String(err)}`,
            }),
        ),
      );

      yield* Console.log(
        `Startup sync [${report.scope}] (${String(report.commandCount)} command(s), updated=${String(report.updated)}):`,
      );
      yield* Console.log(report.summary);
    }

    const spec = resolveDevSpawnSpec({ target, entry: options.entry });

    yield* Effect.scoped(
      Effect.gen(function* () {
        const debounceOption = Option.fromUndefinedOr(options.debounceMs);

        const baseWatchOptions: RouteCodegenWatchOptions = {
          routesDir: options.routesDir,
          outDir: options.outDir,
          onGenerated: (updated) =>
            updated.botChanged || updated.apiChanged
              ? Console.log(
                  `Regenerated ${String(updated.botRoutes.length)} bot / ${String(updated.apiRoutes.length)} api route(s)`,
                )
              : Effect.void,
          onError: (cause) => Console.error(`Route regeneration failed: ${Cause.pretty(cause)}`),
        };

        const watchOptions: RouteCodegenWatchOptions = Option.match(debounceOption, {
          onNone: () => baseWatchOptions,
          onSome: (debounceMs) => ({ ...baseWatchOptions, debounceMs }),
        });

        yield* RouteCodegen.watch(watchOptions);

        if (useHmr) {
          const entryPath = Option.getOrElse(options.entry, () => DEFAULT_VPS_ENTRY);
          const lastSyncedRef = yield* Ref.make(Option.none<SyncedCommands>());

          const onAppLoaded = Option.match(validatedSyncConfig, {
            onNone: () => undefined,
            onSome:
              (syncCfg) => (app: ConducordApp<unknown, never, never, unknown, unknown, unknown>) =>
                syncGuildWithSnapshot(app, syncCfg, lastSyncedRef),
          });

          yield* Console.log(`Starting conducord dev (vps, vite hmr): ${entryPath}`);

          const baseHmrOptions = { entryPath, cwd };

          const withTimeout =
            options.hmrDrainTimeoutMs !== undefined
              ? { ...baseHmrOptions, hmrDrainTimeoutMs: options.hmrDrainTimeoutMs }
              : baseHmrOptions;

          const hmrOptions =
            onAppLoaded !== undefined ? { ...withTimeout, onAppLoaded } : withTimeout;

          yield* HmrRunner.run(hmrOptions);

          return;
        }

        yield* Console.log(
          `Starting conducord dev (${target}): ${spec.command} ${spec.args.join(" ")}`,
        );

        const managed = yield* spawnManagedProcess(spec, cwd);

        yield* awaitChildProcess(managed.child, spec.command);
      }),
    );
  });

export const DevRunner = {
  detectTarget: detectDevTarget,
  parseTarget: parseDevTarget,
  resolveSpawnSpec: resolveDevSpawnSpec,
  run: runDev,
} as const;
