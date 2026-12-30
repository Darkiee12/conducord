#!/usr/bin/env bun
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Console, Effect, FileSystem, Layer, Option, Path, Sink, Stdio, Terminal } from "effect";
import { Argument, Command, Flag, TerminalCapabilities } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";
import { loadProjectConfig } from "./config.ts";
import { DevRunner } from "./dev.ts";
import { CodegenDriftError, RouteCodegen } from "./generate.ts";
import { ProjectInit } from "./init.ts";
import {
  AnsiStyle,
  CliActor,
  CliEvent,
  CliRenderer,
  actorFlag,
  renderCliEvent,
} from "./output/index.ts";
import { SkillsCli } from "./skills.ts";
import { CommandSyncCli, CommandSyncCliError } from "./sync.ts";

const dirArgument = Argument.String("dir").pipe(
  Argument.withDescription("Target directory for the new Conducord project (default: .)"),
  Argument.withDefault("."),
);

const templateFlag = Flag.String("template").pipe(
  Flag.withDescription("Project template to scaffold (vps or worker)"),
  Flag.optional,
);

const yesFlag = Flag.Boolean("yes").pipe(
  Flag.withDescription("Skip interactive prompts and use defaults"),
  Flag.withDefault(false),
);

const forceFlag = Flag.Boolean("force").pipe(
  Flag.withDescription("Allow scaffolding into a non-empty directory"),
  Flag.withDefault(false),
);

const initCommand = Command.make(
  "init",
  {
    dir: dirArgument,
    template: templateFlag,
    yes: yesFlag,
    force: forceFlag,
  },
  ({ dir, template, yes, force }) =>
    Effect.gen(function* () {
      const renderer = yield* CliRenderer;

      const result = yield* ProjectInit.scaffold({
        dir,
        template,
        yes,
        force,
      });

      yield* renderer.emit(CliEvent.InitCompleted({ result }));
    }),
).pipe(Command.withDescription("Scaffold a new Conducord project (vps or worker)"));

const configFlag = Flag.String("config").pipe(
  Flag.withDescription("Path to conducord.config.ts"),
  Flag.optional,
);

const routesFlag = Flag.String("routes").pipe(
  Flag.withDescription("Path to the routes directory containing bot/ and api/"),
  Flag.optional,
);

const outFlag = Flag.String("out").pipe(
  Flag.withDescription(
    "Directory to emit conducord.bot.gen.ts, conducord.api.gen.ts, and conducord.actions.gen.ts",
  ),
  Flag.optional,
);

const watchFlag = Flag.Boolean("watch").pipe(
  Flag.withDescription("Watch routes directory and regenerate manifests on change"),
  Flag.withDefault(false),
);

const checkFlag = Flag.Boolean("check").pipe(
  Flag.withDescription(
    "Verify generated manifests are up to date without writing files (exits non-zero on drift)",
  ),
  Flag.withDefault(false),
);

const generateCommand = Command.make(
  "generate",
  {
    config: configFlag,
    routes: routesFlag,
    out: outFlag,
    watch: watchFlag,
    check: checkFlag,
  },
  ({ config, routes, out, watch: shouldWatch, check: shouldCheck }) =>
    Effect.gen(function* () {
      const renderer = yield* CliRenderer;

      if (shouldCheck && shouldWatch) {
        return yield* new CodegenDriftError({
          driftedPaths: [],
          reason: "Cannot combine --check with --watch. Choose one mode.",
        });
      }

      const loadedConfig = yield* loadProjectConfig(process.cwd(), config);
      const cfg = Option.getOrUndefined(loadedConfig)?.config;
      const resolvedRoutes = Option.getOrElse(routes, () => cfg?.routes ?? "./src/routes");
      const resolvedOut = Option.getOrElse(out, () => cfg?.out ?? "./src");
      const plugins = cfg?.codegen?.plugins;

      if (shouldCheck) {
        const result = yield* RouteCodegen.check({
          routesDir: resolvedRoutes,
          outDir: resolvedOut,
          plugins: plugins ?? [],
        });

        if (!result.upToDate) {
          return yield* new CodegenDriftError({
            driftedPaths: result.driftedPaths,
            reason: `Generated manifests are out of date (${result.driftedPaths.join(", ")}). Run "conducord generate" to update them.`,
          });
        }

        yield* renderer.emit(CliEvent.GenerateChecked({ result }));

        return;
      }

      const result = yield* RouteCodegen.emit({
        routesDir: resolvedRoutes,
        outDir: resolvedOut,
        plugins: plugins ?? [],
      });

      yield* renderer.emit(CliEvent.GenerateCompleted({ result, regenerated: false }));

      if (shouldWatch) {
        yield* renderer.emit(CliEvent.WatchStarted({ routesDir: resolve(resolvedRoutes) }));

        return yield* Effect.scoped(
          RouteCodegen.watch({
            routesDir: resolvedRoutes,
            outDir: resolvedOut,
            plugins: plugins ?? [],
            onGenerated: (updated) =>
              updated.botChanged || updated.apiChanged || updated.actionsChanged
                ? renderer.emit(CliEvent.GenerateCompleted({ result: updated, regenerated: true }))
                : Effect.void,
            onError: (cause) => renderer.emitError(cause),
          }).pipe(Effect.andThen(Effect.never)),
        );
      }
    }),
).pipe(Command.withDescription("Generate static bot and API route manifests"));

const entryFlag = Flag.String("entry").pipe(
  Flag.withDescription("Entrypoint file for dev server (default: ./src/index.ts for vps)"),
  Flag.optional,
);

const targetFlag = Flag.String("target").pipe(
  Flag.withDescription("Runtime target (vps or worker); auto-detected if omitted"),
  Flag.optional,
);

const hmrFlag = Flag.Boolean("hmr").pipe(
  Flag.withDescription("Enable Vite module-runner Gateway HMR for VPS dev mode (requires vite)"),
  Flag.withDefault(false),
);

const syncGuildFlag = Flag.String("sync-guild").pipe(
  Flag.withDescription("Sync application commands to a dev guild ID on startup and reload"),
  Flag.optional,
);

const devCommand = Command.make(
  "dev",
  {
    config: configFlag,
    routes: routesFlag,
    out: outFlag,
    entry: entryFlag,
    target: targetFlag,
    hmr: hmrFlag,
    syncGuild: syncGuildFlag,
  },
  ({ config, routes, out, entry, target, hmr, syncGuild }) =>
    Effect.gen(function* () {
      const loadedConfig = yield* loadProjectConfig(process.cwd(), config);
      const cfg = Option.getOrUndefined(loadedConfig)?.config;
      const plugins = cfg?.codegen?.plugins;

      return yield* DevRunner.run({
        routesDir: Option.getOrElse(routes, () => cfg?.routes ?? "./src/routes"),
        outDir: Option.getOrElse(out, () => cfg?.out ?? "./src"),
        entry: Option.orElse(entry, () => Option.fromNullishOr(cfg?.entry)),
        target: Option.orElse(target, () => Option.fromNullishOr(cfg?.target)),
        hmr,
        syncGuild: Option.orElse(syncGuild, () => Option.fromNullishOr(cfg?.syncGuild)),
        plugins: plugins ?? [],
        configPath: Option.map(loadedConfig, (entry) => entry.path),
      });
    }),
).pipe(Command.withDescription("Run debounced route codegen alongside the local dev server"));

const manifestFlag = Flag.String("manifest").pipe(
  Flag.withDescription("Path to the generated conducord.bot.gen.ts manifest"),
  Flag.optional,
);

const appFlag = Flag.String("app").pipe(
  Flag.withDescription(
    "Path to a Conducord app module exporting app or default (ConducordApp or Effect<ConducordApp>)",
  ),
  Flag.optional,
);

const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Preview command sync without calling Discord"),
  Flag.withDefault(false),
);

const globalFlag = Flag.Boolean("global").pipe(
  Flag.withDescription("Sync application commands globally"),
  Flag.withDefault(false),
);

const guildFlag = Flag.String("guild").pipe(
  Flag.withDescription("Sync application commands to a specific guild ID"),
  Flag.optional,
);

const allowEmptyFlag = Flag.Boolean("allow-empty").pipe(
  Flag.withDescription("Allow syncing 0 commands (clears all registered commands)"),
  Flag.withDefault(false),
);

const syncCommand = Command.make(
  "sync",
  {
    config: configFlag,
    manifest: manifestFlag,
    app: appFlag,
    dryRun: dryRunFlag,
    global: globalFlag,
    guild: guildFlag,
    allowEmpty: allowEmptyFlag,
  },
  ({ config, manifest, app, dryRun, global: isGlobal, guild, allowEmpty }) =>
    Effect.gen(function* () {
      const renderer = yield* CliRenderer;
      const loadedConfig = yield* loadProjectConfig(process.cwd(), config);
      const cfg = Option.getOrUndefined(loadedConfig)?.config;

      if (Option.isSome(manifest) && Option.isSome(app)) {
        return yield* new CommandSyncCliError({
          reason: "Cannot specify both --manifest and --app. Choose one source.",
        });
      }

      const defaultManifestPath =
        cfg?.out !== undefined
          ? resolve(cfg.out, "conducord.bot.gen.ts")
          : "./src/conducord.bot.gen.ts";

      const sourceOptions = Option.isSome(app)
        ? { appPath: app }
        : { manifestPath: Option.getOrElse(manifest, () => defaultManifestPath) };

      const resolvedGuildId = Option.orElse(guild, () =>
        isGlobal ? Option.none<string>() : Option.fromNullishOr(cfg?.syncGuild),
      );

      const report = yield* CommandSyncCli.run({
        ...sourceOptions,
        dryRun,
        global: isGlobal,
        guildId: resolvedGuildId,
        allowEmpty,
      });

      yield* renderer.emit(CliEvent.SyncCompleted({ report, context: "cli" }));
    }),
).pipe(Command.withDescription("Sync compiled Discord application commands via Effecord"));

const skillsDirArgument = Argument.String("dir").pipe(
  Argument.withDescription("Project directory to sync Conducord skills into (default: .)"),
  Argument.withDefault("."),
);

const skillsOutFlag = Flag.String("out").pipe(
  Flag.withDescription("Relative target directory for synced skills"),
  Flag.withDefault(".agents/skills/conducord"),
);

const skillsSyncCommand = Command.make(
  "sync",
  {
    dir: skillsDirArgument,
    out: skillsOutFlag,
  },
  ({ dir, out }) =>
    Effect.gen(function* () {
      const renderer = yield* CliRenderer;

      const result = yield* SkillsCli.sync({
        dir,
        out,
      });

      yield* renderer.emit(CliEvent.SkillsSynced({ result }));
    }),
).pipe(
  Command.withDescription("Copy version-matched Conducord Agent Skills offline into a project"),
);

const skillsCommand = Command.make("skills").pipe(
  Command.withDescription("Manage local Conducord Agent Skills"),
  Command.withSubcommands([skillsSyncCommand]),
);

export const conducordCli = Command.make("conducord").pipe(
  Command.withDescription("Conducord framework CLI"),
  Command.withSharedFlags({ actor: actorFlag }),
  Command.withSubcommands([initCommand, generateCommand, syncCommand, devCommand, skillsCommand]),
  Command.provide(({ actor }) => CliRenderer.layer(actor)),
);

const stdioLayer = Stdio.layerTest({
  args: Effect.sync(() => process.argv.slice(2)),
  stdinIsTerminal: Effect.sync(() => process.stdin.isTTY === true),
  stdoutIsTerminal: Effect.sync(() => process.stdout.isTTY === true),
  stderrIsTerminal: Effect.sync(() => process.stderr.isTTY === true),
  stdout: () =>
    Sink.forEach((chunk) =>
      Effect.sync(() => {
        process.stdout.write(chunk);
      }),
    ),
  stderr: () =>
    Sink.forEach((chunk) =>
      Effect.sync(() => {
        process.stderr.write(chunk);
      }),
    ),
});

const cliEnvironmentLayer = Layer.mergeAll(
  FileSystem.layerNoop({}),
  Path.layer,
  stdioLayer,
  TerminalCapabilities.layer.pipe(Layer.provide(stdioLayer)),
  Layer.succeed(
    Terminal.Terminal,
    Terminal.make({
      columns: Effect.sync(() => (process.stdout.columns > 0 ? process.stdout.columns : 80)),
      rows: Effect.sync(() => (process.stdout.rows > 0 ? process.stdout.rows : 24)),
      size: Effect.die("Terminal resize stream is not supported"),
      readInput: Effect.die("Interactive terminal input is not supported"),
      readLine: Effect.die("Interactive terminal input is not supported"),
      display: (text) =>
        Effect.sync(() => {
          process.stdout.write(text);
        }),
    }),
  ),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("Child process spawning is not supported")),
  ),
);

export const runConducordCli = (args: ReadonlyArray<string>) =>
  Command.runWith(conducordCli, { version: "0.7.0", renderErrors: false })(args).pipe(
    Effect.provide(cliEnvironmentLayer),
  );

const isMainModule = (): boolean => {
  const entry = process.argv[1];

  return entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url;
};

if (isMainModule()) {
  const cliArgs = process.argv.slice(2);
  const errorActor = CliActor.resolveFallbackFromArgv(cliArgs);
  const errorStyle = AnsiStyle.resolve(errorActor);

  void Effect.runPromise(
    runConducordCli(cliArgs).pipe(
      Effect.catchCause((cause) =>
        Console.error(renderCliEvent(CliEvent.CliFailed({ cause }), errorActor, errorStyle)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              process.exitCode = 1;
            }),
          ),
        ),
      ),
    ),
  );
}
