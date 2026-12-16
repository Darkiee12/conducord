import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { Effect, Option } from "effect";
import { RouteCodegen } from "../src/cli/generate";
import { CommandSyncCli } from "../src/cli/sync";

const withTempProject = <A, E>(fn: (rootDir: string) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(() => mkdtemp(join(process.cwd(), ".tmp-codegen-"))),
      fn,
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

const runOxfmtCheck = (
  files: ReadonlyArray<string>,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> =>
  new Promise((resolvePromise, rejectPromise) => {
    const oxfmtBin = resolve(process.cwd(), "node_modules/.bin/oxfmt");

    const child = spawn(oxfmtBin, ["--check", ...files], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Array<string> = [];
    const stderrChunks: Array<string> = [];

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk: string) => {
      stderrChunks.push(chunk);
    });

    child.on("error", rejectPromise);

    child.on("close", (code) => {
      resolvePromise({
        exitCode: Option.getOrElse(Option.fromNullOr(code), () => 1),
        stdout: stdoutChunks.join(""),
        stderr: stderrChunks.join(""),
      });
    });
  });

describe("RouteCodegen & CommandSync", () => {
  it("emits split bot and api manifests with camelCase RpcContract", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const routesDir = join(rootDir, "src", "routes");
        const outDir = join(rootDir, "src");

        yield* Effect.promise(async () => {
          await mkdir(join(routesDir, "bot", "commands"), { recursive: true });
          await mkdir(join(routesDir, "bot", "actions"), { recursive: true });
          await mkdir(join(routesDir, "api", "guilds", "welcome-message"), { recursive: true });

          await writeFile(join(routesDir, "bot", "commands", "ping.ts"), "export default {};\n");
          await writeFile(
            join(routesDir, "bot", "commands", "_helper.ts"),
            "export const x = 1;\n",
          );
          await writeFile(
            join(routesDir, "bot", "commands", "ping.test.ts"),
            "export const t = 1;\n",
          );
          await writeFile(join(routesDir, "bot", "actions", "confirm.tsx"), "export default {};\n");
          await writeFile(
            join(routesDir, "api", "guilds", "welcome-message", "update-config.ts"),
            "export default {};\n",
          );
          await writeFile(join(routesDir, "api", "health-check.ts"), "export default {};\n");
        });

        const result = yield* RouteCodegen.emit({ routesDir, outDir });

        expect(result.botRoutes.map((route) => route.normalizedPath)).toEqual([
          "actions/confirm",
          "commands/ping",
        ]);

        expect(result.apiRoutes.map((route) => route.normalizedPath)).toEqual([
          "guilds/welcome-message/update-config",
          "health-check",
        ]);

        const botDisk = yield* Effect.promise(() => readFile(result.botManifestPath, "utf8"));
        const apiDisk = yield* Effect.promise(() => readFile(result.apiManifestPath, "utf8"));

        expect(botDisk).toContain('import botRoute0 from "./routes/bot/actions/confirm";');
        expect(botDisk).toContain('import * as botRoute1 from "./routes/bot/commands/ping";');
        expect(botDisk).toContain("export const botRoutes = [");

        expect(apiDisk).toContain('import type { RpcContractEntry } from "conducord/http";');
        expect(apiDisk).toContain("readonly guilds: {");
        expect(apiDisk).toContain("readonly welcomeMessage: {");
        expect(apiDisk).toContain("readonly updateConfig: RpcContractEntry<typeof apiRoute0>;");
        expect(apiDisk).toContain("readonly healthCheck: RpcContractEntry<typeof apiRoute1>;");
      }),
    );
  });

  it("emits oxfmt-clean bot, api, and actions manifests across empty, single-line, and wrapped cases", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const emptyOutDir = join(rootDir, "empty-case", "src");
        const emptyRoutesDir = join(emptyOutDir, "routes");

        yield* Effect.promise(async () => {
          await mkdir(join(emptyRoutesDir, "bot"), { recursive: true });
          await mkdir(join(emptyRoutesDir, "api"), { recursive: true });
        });

        const emptyResult = yield* RouteCodegen.emit({
          routesDir: emptyRoutesDir,
          outDir: emptyOutDir,
        });

        expect(emptyResult.botManifestContent).toContain("export const botRoutes = [] as const;");
        expect(emptyResult.apiManifestContent).toContain("export const apiRoutes = [] as const;");
        expect(emptyResult.actionsManifestContent).toContain(
          "export const ActionLinks = {} as const;",
        );

        const richOutDir = join(rootDir, "rich-case", "src");
        const richRoutesDir = join(richOutDir, "routes");

        yield* Effect.promise(async () => {
          await mkdir(join(richRoutesDir, "bot", "commands", "admin", "moderation-tools"), {
            recursive: true,
          });
          await mkdir(join(richRoutesDir, "bot", "commands", "util"), { recursive: true });
          await mkdir(
            join(
              richRoutesDir,
              "bot",
              "actions",
              "deeply-nested",
              "interactive-workflow",
              "confirmation-dialog",
            ),
            { recursive: true },
          );
          await mkdir(join(richRoutesDir, "api"), { recursive: true });

          await writeFile(
            join(richRoutesDir, "bot", "commands", "ping.ts"),
            "export default {};\n",
          );
          await writeFile(
            join(richRoutesDir, "bot", "commands", "util", "info.ts"),
            "export default {};\n",
          );
          await writeFile(
            join(
              richRoutesDir,
              "bot",
              "commands",
              "admin",
              "moderation-tools",
              "archive-everything-immediately.ts",
            ),
            "export default {};\n",
          );
          await writeFile(
            join(
              richRoutesDir,
              "bot",
              "commands",
              "admin",
              "moderation-tools",
              "audit-permissions-configuration.ts",
            ),
            "export default {};\n",
          );
          await writeFile(
            join(richRoutesDir, "bot", "actions", "confirm.tsx"),
            "export default {};\n",
          );
          await writeFile(
            join(
              richRoutesDir,
              "bot",
              "actions",
              "deeply-nested",
              "interactive-workflow",
              "confirmation-dialog",
              "accept-extremely-long-action-payload.tsx",
            ),
            "export default {};\n",
          );
          await writeFile(join(richRoutesDir, "api", "health.ts"), "export default {};\n");
          await writeFile(join(richRoutesDir, "api", "status.ts"), "export default {};\n");
        });

        const richResult = yield* RouteCodegen.emit({
          routesDir: richRoutesDir,
          outDir: richOutDir,
        });

        expect(richResult.apiManifestContent).toContain(
          "export const apiRoutes = [apiRoute0, apiRoute1] as const;",
        );

        const check = yield* Effect.promise(() =>
          runOxfmtCheck([
            emptyResult.botManifestPath,
            emptyResult.apiManifestPath,
            emptyResult.actionsManifestPath,
            richResult.botManifestPath,
            richResult.apiManifestPath,
            richResult.actionsManifestPath,
          ]),
        );

        expect(check.stderr).toBe("");
        expect(check.exitCode).toBe(0);
      }),
    );
  });

  it("fails with RouteCollisionError when two API routes map to the same camelCase method", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const routesDir = join(rootDir, "src", "routes");
        const outDir = join(rootDir, "src");

        yield* Effect.promise(async () => {
          await mkdir(join(routesDir, "api"), { recursive: true });
          await writeFile(join(routesDir, "api", "get-user.ts"), "export default {};\n");
          await writeFile(join(routesDir, "api", "getUser.ts"), "export default {};\n");
        });

        const exit = yield* Effect.exit(RouteCodegen.generate({ routesDir, outDir }));

        expect(exit._tag).toBe("Failure");
      }),
    );
  });

  it("fails with RouteCollisionError when an API leaf route shadows a nested API namespace", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const routesDir = join(rootDir, "src", "routes");
        const outDir = join(rootDir, "src");

        yield* Effect.promise(async () => {
          await mkdir(join(routesDir, "api", "users"), { recursive: true });
          await writeFile(join(routesDir, "api", "users.ts"), "export default {};\n");
          await writeFile(join(routesDir, "api", "users", "get.ts"), "export default {};\n");
        });

        const exit = yield* Effect.exit(RouteCodegen.generate({ routesDir, outDir }));

        expect(exit._tag).toBe("Failure");
      }),
    );
  });

  it("runs CommandSync --dry-run on a real bot manifest and guards empty syncs", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const manifestPath = join(rootDir, "conducord.bot.gen.ts");
        const emptyManifestPath = join(rootDir, "empty.bot.gen.ts");
        const conducordEntry = join(process.cwd(), "src", "index.ts");

        yield* Effect.promise(async () => {
          await writeFile(
            manifestPath,
            `import { Effect } from "effect";
import { Command, InitialResponder } from ${JSON.stringify(conducordEntry)};

const ping = Command.slash({
  name: "ping",
  description: "Replies with pong",
  handler: () =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply({ content: "pong" });
    }),
});

export const botRoutes = [ping] as const;
`,
          );

          await writeFile(emptyManifestPath, "export const botRoutes = [] as const;\n");
        });

        const report = yield* CommandSyncCli.run({
          manifestPath,
          dryRun: true,
          global: true,
          guildId: Option.none(),
          allowEmpty: false,
        });

        expect(report.commandCount).toBe(1);
        expect(report.updated).toBe(false);
        expect(report.dryRun).toBe(true);
        expect(report.scope).toBe("global");
        expect(report.summary).toContain("+ ping");

        const emptyExit = yield* Effect.exit(
          CommandSyncCli.run({
            manifestPath: emptyManifestPath,
            dryRun: true,
            global: true,
            guildId: Option.none(),
            allowEmpty: false,
          }),
        );

        expect(emptyExit._tag).toBe("Failure");

        const allowedEmpty = yield* CommandSyncCli.run({
          manifestPath: emptyManifestPath,
          dryRun: true,
          global: true,
          guildId: Option.none(),
          allowEmpty: true,
        });

        expect(allowedEmpty.commandCount).toBe(0);
        expect(allowedEmpty.summary).toBe("0 commands (empty)");
      }),
    );
  });

  it("formats CommandSyncDiff cleanly", () => {
    const formatted = CommandSyncCli.formatDiff({
      unchanged: [],
      toCreate: [{ name: "ping", description: "Ping", type: 1 }],
      toUpdate: [],
      toDelete: [],
      hasChanges: true,
    });

    expect(formatted).toContain("+ ping");
    expect(formatted).toContain("Summary: +1 ~0 -0 (0 unchanged)");

    const noChanges = CommandSyncCli.formatDiff({
      unchanged: [],
      toCreate: [],
      toUpdate: [],
      toDelete: [],
      hasChanges: false,
    });

    expect(noChanges).toBe("No changes (0 unchanged)");
  });
});
