import { spawn, type ChildProcess } from "node:child_process";
import { watch, type FSWatcher } from "node:fs";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { Config, Data, Effect, Match, Option, Queue, Ref, Schema } from "effect";
import { diffApplicationCommands } from "effecord/interactions";
import { ApplicationId } from "effecord/model/application";
import { GuildId } from "effecord/model/guild";
import type { DiscordRest } from "effecord/rest";
import type { ConducordApp } from "#app";
import { CommandSync, type CommandSyncResult } from "#bot/sync";
import type { CommandHierarchyError, RouteCollisionError } from "#errors";
import type { CodegenPlugin } from "./codegen-plugin.ts";
import {
  type CodegenIoError,
  type CodegenPluginError,
  RouteCodegen,
  type RouteCodegenWatchOptions,
} from "./generate.ts";
import { HmrCliError, HmrRunner, type HmrRunnerOptions } from "./hmr.ts";
import { CliEvent, CliRenderer, type CliRendererService } from "./output/index.ts";
import { CommandSyncCli } from "./sync.ts";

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
  readonly plugins?: ReadonlyArray<CodegenPlugin>;
  readonly configPath?: Option.Option<string>;
}

interface ValidatedGuildSyncConfig {
  readonly guildId: GuildId;
  readonly applicationId: ApplicationId;
  readonly token: string;
}

type DevExecutionMode = Data.TaggedEnum<{
  readonly Hmr: {
    readonly entryPath: string;
    readonly syncConfig: Option.Option<ValidatedGuildSyncConfig>;
    readonly drainTimeoutMs: Option.Option<number>;
  };
  readonly Watch: {
    readonly target: DevTarget;
    readonly spec: DevSpawnSpec;
    readonly syncConfig: Option.Option<ValidatedGuildSyncConfig>;
    readonly botManifestPath: string;
  };
}>;

const DevExecutionMode = Data.taggedEnum<DevExecutionMode>();

const DEFAULT_VPS_ENTRY = "./src/index.ts";
const CONFIG_WATCH_DEBOUNCE_MS = 150;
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
    const resolvedCwd = cwd ?? process.cwd();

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
  const entry = options.entry ?? Option.none<string>();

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
  app: ConducordApp<never, never, never, Error, unknown, unknown, never, unknown>,
  config: ValidatedGuildSyncConfig,
  lastSyncedRef: Ref.Ref<Option.Option<SyncedCommands>>,
  renderer: CliRendererService,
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
    yield* renderer.emit(
      CliEvent.SyncCompleted({
        report: {
          commandCount: result.commands.length,
          updated: result.updated,
          dryRun: false,
          scope: `guild:${String(config.guildId)}`,
          summary: CommandSyncCli.formatDiff(result.diff),
        },
        context: "hmr",
      }),
    );
  }).pipe(Effect.catchCause((cause) => renderer.emitError(cause, "Guild command sync failed")));

const runStartupGuildSync = (
  manifestPath: string,
  syncCfg: ValidatedGuildSyncConfig,
  renderer: CliRendererService,
): Effect.Effect<void, DevCliError> =>
  Effect.gen(function* () {
    const report = yield* CommandSyncCli.run({
      manifestPath,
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

    yield* renderer.emit(CliEvent.SyncCompleted({ report, context: "startup" }));
  });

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

      if (signal !== null) {
        resume(Effect.void);

        return;
      }

      if (code !== null && code !== 0) {
        resume(
          Effect.fail(
            new DevCliError({
              reason: `Process "${command}" exited with code ${String(code)}`,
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

        if (child.exitCode === null && !child.killed) {
          child.kill("SIGTERM");
        }
      }),
  );

const watchConfigFile = (configPath: string, renderer: CliRendererService) =>
  Effect.gen(function* () {
    const devServices = yield* Effect.context<CliRenderer>();
    const runForkWithServices = Effect.runForkWith(devServices);

    const emitWarning = (code: string, message: string): void => {
      runForkWithServices(renderer.emit(CliEvent.CliWarning({ code, message })));
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        let timer: Option.Option<ReturnType<typeof setTimeout>> = Option.none();

        const clearPendingTimer = (): void => {
          if (Option.isSome(timer)) {
            clearTimeout(timer.value);
            timer = Option.none();
          }
        };

        try {
          const watcher: FSWatcher = watch(configPath, () => {
            clearPendingTimer();

            timer = Option.some(
              setTimeout(() => {
                timer = Option.none();
                emitWarning(
                  "config-changed",
                  "conducord.config.ts changed — restart `conducord dev` to apply config/plugin changes.",
                );
              }, CONFIG_WATCH_DEBOUNCE_MS),
            );
          });

          watcher.on("error", (err) => {
            emitWarning(
              "config-watch-error",
              `Failed watching conducord.config.ts: ${err instanceof Error ? err.message : String(err)}`,
            );
          });

          return { watcher: Option.some(watcher), clearPendingTimer };
        } catch (err) {
          emitWarning(
            "config-watch-error",
            `Failed watching conducord.config.ts: ${err instanceof Error ? err.message : String(err)}`,
          );

          return { watcher: Option.none<FSWatcher>(), clearPendingTimer };
        }
      }),
      ({ watcher, clearPendingTimer }) =>
        Effect.sync(() => {
          clearPendingTimer();

          if (Option.isSome(watcher)) {
            watcher.value.close();
          }
        }),
    );
  });

const startRouteWatcher = (
  options: DevRunnerOptions,
  reloadQueue: Option.Option<Queue.Queue<void>>,
  renderer: CliRendererService,
) => {
  const baseWatchOptions: RouteCodegenWatchOptions = {
    routesDir: options.routesDir,
    outDir: options.outDir,
    plugins: options.plugins ?? [],
    onGenerated: (updated) => {
      const changed = updated.botChanged || updated.apiChanged || updated.actionsChanged;

      if (!changed) {
        return Effect.void;
      }

      const emitEffect = renderer.emit(
        CliEvent.GenerateCompleted({ result: updated, regenerated: true }),
      );

      return Option.match(reloadQueue, {
        onNone: () => emitEffect,
        onSome: (queue) =>
          emitEffect.pipe(Effect.andThen(Queue.offer(queue, undefined)), Effect.asVoid),
      });
    },
    onError: (cause) => renderer.emitError(cause, "Route regeneration failed"),
  };

  const watchOptions: RouteCodegenWatchOptions = Option.match(
    Option.fromUndefinedOr(options.debounceMs),
    {
      onNone: () => baseWatchOptions,
      onSome: (debounceMs) => ({ ...baseWatchOptions, debounceMs }),
    },
  );

  return RouteCodegen.watch(watchOptions);
};

const resolveDevExecutionMode = (
  options: DevRunnerOptions,
  target: DevTarget,
  syncConfig: Option.Option<ValidatedGuildSyncConfig>,
  botManifestPath: string,
  renderer: CliRendererService,
): Effect.Effect<DevExecutionMode> =>
  Effect.gen(function* () {
    const hmrRequested = (options.hmr ?? false) && target === "vps";

    if (hmrRequested) {
      const viteAvailable = yield* HmrRunner.isViteAvailable;

      if (viteAvailable) {
        return DevExecutionMode.Hmr({
          entryPath: Option.getOrElse(options.entry, () => DEFAULT_VPS_ENTRY),
          syncConfig,
          drainTimeoutMs: Option.fromUndefinedOr(options.hmrDrainTimeoutMs),
        });
      }

      yield* renderer.emit(
        CliEvent.CliWarning({
          code: "hmr-vite-missing",
          message:
            "Vite is not installed; falling back to `bun --watch`. Install `vite` to enable Gateway HMR.",
        }),
      );
    }

    return DevExecutionMode.Watch({
      target,
      spec: resolveDevSpawnSpec({ target, entry: options.entry }),
      syncConfig,
      botManifestPath,
    });
  });

const executeHmrMode = (
  mode: Extract<DevExecutionMode, { readonly _tag: "Hmr" }>,
  options: DevRunnerOptions,
  cwd: string,
  renderer: CliRendererService,
) =>
  Effect.gen(function* () {
    const reloadQueue = yield* Queue.dropping<void>(1);

    yield* startRouteWatcher(options, Option.some(reloadQueue), renderer);

    const lastSyncedRef = yield* Ref.make(Option.none<SyncedCommands>());

    yield* renderer.emit(
      CliEvent.DevStarted({
        target: "vps",
        mode: "hmr",
        detail: mode.entryPath,
      }),
    );

    const baseHmrOptions: HmrRunnerOptions = {
      entryPath: mode.entryPath,
      cwd,
      reloadTrigger: reloadQueue,
    };

    const withTimeout: HmrRunnerOptions = Option.match(mode.drainTimeoutMs, {
      onNone: () => baseHmrOptions,
      onSome: (hmrDrainTimeoutMs) => ({ ...baseHmrOptions, hmrDrainTimeoutMs }),
    });

    const hmrOptions: HmrRunnerOptions = Option.match(mode.syncConfig, {
      onNone: () => withTimeout,
      onSome: (syncCfg) => ({
        ...withTimeout,
        onAppLoaded: (app) => syncGuildWithSnapshot(app, syncCfg, lastSyncedRef, renderer),
      }),
    });

    yield* HmrRunner.run(hmrOptions);
  });

const executeWatchMode = (
  mode: Extract<DevExecutionMode, { readonly _tag: "Watch" }>,
  options: DevRunnerOptions,
  cwd: string,
  renderer: CliRendererService,
) =>
  Effect.gen(function* () {
    if (Option.isSome(mode.syncConfig)) {
      yield* runStartupGuildSync(mode.botManifestPath, mode.syncConfig.value, renderer);
    }

    yield* startRouteWatcher(options, Option.none(), renderer);

    yield* renderer.emit(
      CliEvent.DevStarted({
        target: mode.target,
        mode: "watch",
        detail: `${mode.spec.command} ${mode.spec.args.join(" ")}`,
      }),
    );

    const managed = yield* spawnManagedProcess(mode.spec, cwd);

    yield* awaitChildProcess(managed.child, mode.spec.command);
  });

export const runDev = (
  options: DevRunnerOptions,
): Effect.Effect<
  void,
  | DevCliError
  | HmrCliError
  | CodegenIoError
  | CodegenPluginError
  | RouteCollisionError
  | CommandHierarchyError,
  CliRenderer
> =>
  Effect.gen(function* () {
    const renderer = yield* CliRenderer;
    const cwd = options.cwd ?? process.cwd();

    const target = yield* Option.match(options.target, {
      onNone: () => detectDevTarget(cwd),
      onSome: (raw) => parseDevTarget(raw),
    });

    const syncGuildOption = options.syncGuild ?? Option.none<string>();

    const syncConfig = yield* Option.match(syncGuildOption, {
      onNone: () => Effect.succeed(Option.none<ValidatedGuildSyncConfig>()),
      onSome: (rawGuildId) => validateGuildSyncConfig(rawGuildId).pipe(Effect.asSome),
    });

    if (Option.isSome(syncConfig)) {
      yield* renderer.emit(
        CliEvent.CliWarning({
          code: "sync-guild-duplicates",
          message: `Warning: --sync-guild registers all commands (including global commands) to guild ${String(syncConfig.value.guildId)}. Avoid running this against a production application that already has global commands registered, or Discord will show duplicate commands.`,
        }),
      );
    }

    const initial = yield* RouteCodegen.emit({
      routesDir: options.routesDir,
      outDir: options.outDir,
      plugins: options.plugins ?? [],
    });

    yield* renderer.emit(CliEvent.GenerateCompleted({ result: initial, regenerated: false }));

    const mode = yield* resolveDevExecutionMode(
      options,
      target,
      syncConfig,
      initial.botManifestPath,
      renderer,
    );

    const configPath = options.configPath ?? Option.none<string>();

    yield* Effect.scoped(
      Effect.gen(function* () {
        if (Option.isSome(configPath)) {
          yield* watchConfigFile(configPath.value, renderer);
        }

        yield* DevExecutionMode.$match(mode, {
          Hmr: (hmrMode) => executeHmrMode(hmrMode, options, cwd, renderer),
          Watch: (watchMode) => executeWatchMode(watchMode, options, cwd, renderer),
        });
      }),
    );
  });

export const DevRunner = {
  detectTarget: detectDevTarget,
  parseTarget: parseDevTarget,
  resolveSpawnSpec: resolveDevSpawnSpec,
  run: runDev,
} as const;
