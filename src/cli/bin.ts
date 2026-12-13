#!/usr/bin/env bun
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Console, Effect, FileSystem, Layer, Option, Path, Sink, Stdio, Terminal } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";
import { DevRunner } from "./dev.ts";
import { RouteCodegen } from "./generate.ts";
import { runInit } from "./init.ts";
import {
  detectActorFromArgv,
  formatCliError,
  formatGenerateOutput,
  formatSyncOutput,
  resolveCliActor,
} from "./output.ts";
import { runSkillsSync } from "./skills.ts";
import { CommandSyncCli, CommandSyncCliError } from "./sync.ts";

const actorFlag = Flag.String("actor").pipe(
  Flag.withDescription(
    "Output mode: human (colorful, default) or ai (compact single-line, zero ANSI)",
  ),
  Flag.optional,
);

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
    actor: actorFlag,
  },
  ({ dir, template, yes, force, actor: rawActor }) =>
    Effect.gen(function* () {
      const actor = yield* resolveCliActor(rawActor);

      yield* runInit({
        dir,
        template,
        yes,
        force,
        actor,
      });
    }),
).pipe(Command.withDescription("Scaffold a new Conducord project (vps or worker)"));

const routesFlag = Flag.String("routes").pipe(
  Flag.withDescription("Path to the routes directory containing bot/ and api/"),
  Flag.withDefault("./src/routes"),
);

const outFlag = Flag.String("out").pipe(
  Flag.withDescription("Directory to emit conducord.bot.gen.ts and conducord.api.gen.ts"),
  Flag.withDefault("./src"),
);

const watchFlag = Flag.Boolean("watch").pipe(
  Flag.withDescription("Watch routes directory and regenerate manifests on change"),
  Flag.withDefault(false),
);

const generateCommand = Command.make(
  "generate",
  {
    routes: routesFlag,
    out: outFlag,
    watch: watchFlag,
    actor: actorFlag,
  },
  ({ routes, out, watch: shouldWatch, actor: rawActor }) =>
    Effect.gen(function* () {
      const actor = yield* resolveCliActor(rawActor);

      const result = yield* RouteCodegen.emit({
        routesDir: routes,
        outDir: out,
      });

      yield* Console.log(formatGenerateOutput(result, actor));

      if (shouldWatch) {
        if (actor === "ai") {
          yield* Console.log(`watching routes=${resolve(routes)}`);
        } else {
          yield* Console.log(`Watching ${resolve(routes)} for route changes...`);
        }

        return yield* Effect.scoped(
          RouteCodegen.watch({
            routesDir: routes,
            outDir: out,
            onGenerated: (updated) =>
              updated.botChanged || updated.apiChanged
                ? Console.log(formatGenerateOutput(updated, actor))
                : Effect.void,
            onError: (cause) => Console.error(formatCliError(cause, actor)),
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
    routes: routesFlag,
    out: outFlag,
    entry: entryFlag,
    target: targetFlag,
    hmr: hmrFlag,
    syncGuild: syncGuildFlag,
    actor: actorFlag,
  },
  ({ routes, out, entry, target, hmr, syncGuild, actor: rawActor }) =>
    Effect.gen(function* () {
      yield* resolveCliActor(rawActor);

      return yield* DevRunner.run({
        routesDir: routes,
        outDir: out,
        entry,
        target,
        hmr,
        syncGuild,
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
    manifest: manifestFlag,
    app: appFlag,
    dryRun: dryRunFlag,
    global: globalFlag,
    guild: guildFlag,
    allowEmpty: allowEmptyFlag,
    actor: actorFlag,
  },
  ({ manifest, app, dryRun, global: isGlobal, guild, allowEmpty, actor: rawActor }) =>
    Effect.gen(function* () {
      const actor = yield* resolveCliActor(rawActor);

      if (Option.isSome(manifest) && Option.isSome(app)) {
        return yield* new CommandSyncCliError({
          reason: "Cannot specify both --manifest and --app. Choose one source.",
        });
      }

      const sourceOptions = Option.isSome(app)
        ? { appPath: app }
        : { manifestPath: Option.getOrElse(manifest, () => "./src/conducord.bot.gen.ts") };

      const report = yield* CommandSyncCli.run({
        ...sourceOptions,
        dryRun,
        global: isGlobal,
        guildId: guild,
        allowEmpty,
      });

      yield* Console.log(formatSyncOutput(report, actor));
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
    actor: actorFlag,
  },
  ({ dir, out, actor: rawActor }) =>
    Effect.gen(function* () {
      const actor = yield* resolveCliActor(rawActor);

      yield* runSkillsSync({
        dir,
        out,
        actor,
      });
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
  Command.withSubcommands([initCommand, generateCommand, syncCommand, devCommand, skillsCommand]),
);

const cliEnvironmentLayer = Layer.mergeAll(
  FileSystem.layerNoop({}),
  Path.layer,
  Stdio.layerTest({
    args: Effect.sync(() => process.argv.slice(2)),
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
  }),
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
  Command.runWith(conducordCli, { version: "0.4.2" })(args).pipe(
    Effect.provide(cliEnvironmentLayer),
  );

const isMainModule = (): boolean => {
  const entry = process.argv[1];

  return entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url;
};

if (isMainModule()) {
  const cliArgs = process.argv.slice(2);
  const errorActor = detectActorFromArgv(cliArgs);

  void Effect.runPromise(
    runConducordCli(cliArgs).pipe(
      Effect.catchCause((cause) =>
        Console.error(formatCliError(cause, errorActor)).pipe(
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
