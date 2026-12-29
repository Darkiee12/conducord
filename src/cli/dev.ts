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
import { HmrCliError, HmrRunner } from "./hmr.ts";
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

    const validatedSyncConfig = yield* Option.match(syncGuildOption, {
      onNone: () => Effect.succeed(Option.none<ValidatedGuildSyncConfig>()),
      onSome: (rawGuildId) => validateGuildSyncConfig(rawGuildId).pipe(Effect.asSome),
    });

    if (Option.isSome(validatedSyncConfig)) {
      yield* renderer.emit(
        CliEvent.CliWarning({
          code: "sync-guild-duplicates",
          message: `Warning: --sync-guild registers all commands (including global commands) to guild ${String(validatedSyncConfig.value.guildId)}. Avoid running this against a production application that already has global commands registered, or Discord will show duplicate commands.`,
        }),
      );
    }

    const initial = yield* RouteCodegen.emit({
      routesDir: options.routesDir,
      outDir: options.outDir,
      plugins: options.plugins ?? [],
    });

    yield* renderer.emit(CliEvent.GenerateCompleted({ result: initial, regenerated: false }));

    const hmrRequested = options.hmr === true && target === "vps";
    const viteAvailable = hmrRequested ? yield* HmrRunner.isViteAvailable : false;

    if (hmrRequested && !viteAvailable) {
      yield* renderer.emit(
        CliEvent.CliWarning({
          code: "hmr-vite-missing",
          message:
            "Vite is not installed; falling back to `bun --watch`. Install `vite` to enable Gateway HMR.",
        }),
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

      yield* renderer.emit(CliEvent.SyncCompleted({ report, context: "startup" }));
    }

    const spec = resolveDevSpawnSpec({ target, entry: options.entry });

    yield* Effect.scoped(
      Effect.gen(function* () {
        const reloadQueue = useHmr ? yield* Queue.dropping<void>(1) : undefined;

        const configPath = options.configPath ?? Option.none<string>();

        if (Option.isSome(configPath)) {
          const watchedConfigPath = configPath.value;
          const devServices = yield* Effect.context<CliRenderer>();
          const runForkWithServices = Effect.runForkWith(devServices);
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              let timer: ReturnType<typeof setTimeout> | undefined = undefined;
              let watcher: FSWatcher | undefined = undefined;

              try {
                watcher = watch(watchedConfigPath, () => {
                  if (timer !== undefined) {
                    clearTimeout(timer);
                  }

                  timer = setTimeout(() => {
                    timer = undefined;
                    runForkWithServices(
                      renderer.emit(
                        CliEvent.CliWarning({
                          code: "config-changed",
                          message:
                            "conducord.config.ts changed — restart `conducord dev` to apply config/plugin changes.",
                        }),
                      ),
                    );
                  }, 150);
                });

                watcher.on("error", (err) => {
                  runForkWithServices(
                    renderer.emit(
                      CliEvent.CliWarning({
                        code: "config-watch-error",
                        message: `Failed watching conducord.config.ts: ${err instanceof Error ? err.message : String(err)}`,
                      }),
                    ),
                  );
                });
              } catch {
                watcher = undefined;
              }

              return {
                watcher,
                clearTimer: () => {
                  if (timer !== undefined) clearTimeout(timer);
                },
              };
            }),
            ({ watcher, clearTimer }) =>
              Effect.sync(() => {
                clearTimer();
                watcher?.close();
              }),
          );
        }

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

            return reloadQueue !== undefined
              ? emitEffect.pipe(Effect.andThen(Queue.offer(reloadQueue, undefined)), Effect.asVoid)
              : emitEffect;
          },
          onError: (cause) => renderer.emitError(cause, "Route regeneration failed"),
        };

        const watchOptions: RouteCodegenWatchOptions =
          options.debounceMs !== undefined
            ? { ...baseWatchOptions, debounceMs: options.debounceMs }
            : baseWatchOptions;

        yield* RouteCodegen.watch(watchOptions);

        if (useHmr) {
          const entryPath = Option.getOrElse(options.entry, () => DEFAULT_VPS_ENTRY);
          const lastSyncedRef = yield* Ref.make(Option.none<SyncedCommands>());

          const onAppLoaded = Option.match(validatedSyncConfig, {
            onNone: () => undefined,
            onSome:
              (syncCfg) =>
              (app: ConducordApp<never, never, never, Error, unknown, unknown, never, unknown>) =>
                syncGuildWithSnapshot(app, syncCfg, lastSyncedRef, renderer),
          });

          yield* renderer.emit(
            CliEvent.DevStarted({
              target: "vps",
              mode: "hmr",
              detail: entryPath,
            }),
          );

          const baseHmrOptions =
            reloadQueue !== undefined
              ? { entryPath, cwd, reloadTrigger: reloadQueue }
              : { entryPath, cwd };

          const withTimeout =
            options.hmrDrainTimeoutMs !== undefined
              ? { ...baseHmrOptions, hmrDrainTimeoutMs: options.hmrDrainTimeoutMs }
              : baseHmrOptions;

          const hmrOptions =
            onAppLoaded !== undefined ? { ...withTimeout, onAppLoaded } : withTimeout;

          yield* HmrRunner.run(hmrOptions);

          return;
        }

        yield* renderer.emit(
          CliEvent.DevStarted({
            target,
            mode: "watch",
            detail: `${spec.command} ${spec.args.join(" ")}`,
          }),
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
