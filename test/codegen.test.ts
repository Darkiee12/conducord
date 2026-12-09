import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
        expect(botDisk).toContain('import botRoute1 from "./routes/bot/commands/ping";');
        expect(botDisk).toContain("export const botRoutes = [");

        expect(apiDisk).toContain('import type { RpcContractEntry } from "conducord/http";');
        expect(apiDisk).toContain("readonly guilds: {");
        expect(apiDisk).toContain("readonly welcomeMessage: {");
        expect(apiDisk).toContain("readonly updateConfig: RpcContractEntry<typeof apiRoute0>;");
        expect(apiDisk).toContain("readonly healthCheck: RpcContractEntry<typeof apiRoute1>;");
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

const ping = Command.make({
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
