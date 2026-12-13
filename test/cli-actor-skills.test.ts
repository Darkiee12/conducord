import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect, Exit, Option } from "effect";
import { runConducordCli } from "../src/cli/bin";
import { InitCliError } from "../src/cli/init";
import {
  AnsiStyle,
  CliActor,
  CliEvent,
  CliRenderer,
  CliWriterConfig,
  renderCliEvent,
} from "../src/cli/output/index";
import { SkillsCli } from "../src/cli/skills";

const createdDirs: Array<string> = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "conducord-cli-actor-"));
  createdDirs.push(dir);

  return dir;
};

afterEach(async () => {
  const dirs = createdDirs.splice(0, createdDirs.length);
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("CLI --actor 3-layer output architecture & skills sync", () => {
  it("resolves --actor with flag precedence over CONDUCORD_ACTOR and defaults to human", async () => {
    expect(await Effect.runPromise(CliActor.resolve(Option.none(), undefined))).toBe("human");
    expect(await Effect.runPromise(CliActor.resolve(Option.none(), "ai"))).toBe("ai");
    expect(await Effect.runPromise(CliActor.resolve(Option.some("human"), "ai"))).toBe("human");
    expect(await Effect.runPromise(CliActor.resolve(Option.some("AI"), undefined))).toBe("ai");

    const bad = await Effect.runPromiseExit(CliActor.resolve(Option.some("robot"), undefined));
    expect(Exit.isFailure(bad)).toBe(true);

    expect(CliActor.resolveFallbackFromArgv(["init", "--actor", "ai"], undefined)).toBe("ai");
    expect(CliActor.resolveFallbackFromArgv(["generate", "--actor=ai"], undefined)).toBe("ai");
    expect(CliActor.resolveFallbackFromArgv(["generate"], "ai")).toBe("ai");
    expect(CliActor.resolveFallbackFromArgv(["generate"], undefined)).toBe("human");

    expect(AnsiStyle.supportsColor("human", { isTty: true, noColor: false })).toBe(true);
    expect(AnsiStyle.supportsColor("human", { isTty: false, noColor: false })).toBe(false);
    expect(AnsiStyle.supportsColor("human", { isTty: true, noColor: true })).toBe(false);
    expect(AnsiStyle.supportsColor("ai", { isTty: true, noColor: false })).toBe(false);
  });

  it("renders compact single-line ANSI-free output for ai and styled output for human across all events", () => {
    const initResult = {
      targetDir: "/tmp/my-bot",
      projectName: "my-bot",
      template: "worker" as const,
      filesWritten: ["package.json", "src/worker.ts"],
      botManifestPath: "/tmp/my-bot/src/conducord.bot.gen.ts",
      apiManifestPath: "/tmp/my-bot/src/conducord.api.gen.ts",
      actionsManifestPath: "/tmp/my-bot/src/conducord.actions.gen.ts",
    };

    const initEvent = CliEvent.InitCompleted({ result: initResult });
    const aiInit = renderCliEvent(initEvent, "ai", AnsiStyle.color);
    expect(aiInit).toBe("ok init template=worker name=my-bot dir=/tmp/my-bot files=2");
    expect(aiInit.includes("\n")).toBe(false);
    expect(aiInit.includes("\u001b")).toBe(false);

    const humanInit = renderCliEvent(initEvent, "human", AnsiStyle.color);
    expect(humanInit.includes("\u001b[")).toBe(true);
    expect(humanInit.includes("Initialized Conducord")).toBe(true);

    const plainHumanInit = renderCliEvent(initEvent, "human", AnsiStyle.plain);
    expect(plainHumanInit.includes("\u001b[")).toBe(false);
    expect(plainHumanInit.includes("Initialized Conducord")).toBe(true);

    const genResult = {
      botRoutes: [
        {
          absolutePath: "/tmp/my-bot/src/routes/bot/commands/ping.tsx",
          normalizedPath: "commands/ping",
          importSpecifier: "./routes/bot/commands/ping",
          identifier: "botRoute0",
        },
      ],
      apiRoutes: [],
      botManifestPath: "/tmp/my-bot/src/conducord.bot.gen.ts",
      apiManifestPath: "/tmp/my-bot/src/conducord.api.gen.ts",
      actionsManifestPath: "/tmp/my-bot/src/conducord.actions.gen.ts",
      botManifestContent: "",
      apiManifestContent: "",
      actionsManifestContent: "",
      botChanged: true,
      apiChanged: false,
      actionsChanged: true,
    };

    const genEvent = CliEvent.GenerateCompleted({ result: genResult, regenerated: false });
    const aiGen = renderCliEvent(genEvent, "ai", AnsiStyle.color);
    expect(aiGen).toBe("ok generate bot=1 api=0 routes=bot/commands/ping");
    expect(aiGen.includes("\n")).toBe(false);

    const humanGen = renderCliEvent(genEvent, "human", AnsiStyle.color);
    expect(humanGen.includes("Conducord Routes")).toBe(true);
    expect(humanGen.includes("\u001b[")).toBe(true);

    const watchEvent = CliEvent.WatchStarted({ routesDir: "/tmp/my-bot/src/routes" });
    expect(renderCliEvent(watchEvent, "ai")).toBe("watching routes=/tmp/my-bot/src/routes");
    expect(renderCliEvent(watchEvent, "human", AnsiStyle.plain)).toBe(
      "Watching /tmp/my-bot/src/routes for route changes...",
    );

    const devEvent = CliEvent.DevStarted({
      target: "vps",
      mode: "hmr",
      detail: "./src/index.ts",
    });

    expect(renderCliEvent(devEvent, "ai")).toBe("ok dev target=vps mode=hmr detail=./src/index.ts");

    const syncReport = {
      commandCount: 2,
      updated: true,
      dryRun: false,
      scope: "guild",
      summary: "+ ping\n~ greet",
    };

    const syncEvent = CliEvent.SyncCompleted({ report: syncReport, context: "cli" });
    const aiSync = renderCliEvent(syncEvent, "ai", AnsiStyle.color);
    expect(aiSync).toBe("ok sync scope=guild count=2 updated=true dryRun=false + ping ~ greet");
    expect(aiSync.includes("\n")).toBe(false);

    const skillsSyncResult = {
      sourceDir: "/pkg/.agents/skills/conducord",
      targetDir: "/tmp/my-bot/.agents/skills/conducord",
      filesWritten: ["SKILL.md", "references/ui-and-modals.md"],
    };

    const skillsEvent = CliEvent.SkillsSynced({ result: skillsSyncResult });
    const aiSkills = renderCliEvent(skillsEvent, "ai", AnsiStyle.color);
    expect(aiSkills).toBe(
      "ok skills-sync dir=/tmp/my-bot/.agents/skills/conducord files=SKILL.md,references/ui-and-modals.md",
    );

    const warnEvent = CliEvent.CliWarning({
      code: "hmr-vite-missing",
      message: "Vite missing\nfalling back",
    });

    expect(renderCliEvent(warnEvent, "ai")).toBe("warn hmr-vite-missing Vite missing falling back");

    const errEvent = CliEvent.CliFailed({ cause: Cause.fail(new Error("boom\nsecond line")) });
    const aiErr = renderCliEvent(errEvent, "ai", AnsiStyle.color);
    expect(aiErr.startsWith("err ")).toBe(true);
    expect(aiErr.includes("\n")).toBe(false);
    expect(aiErr.includes("\u001b")).toBe(false);

    const taggedErrEvent = CliEvent.CliFailed({
      cause: Cause.fail(new InitCliError({ reason: 'Invalid --template "bad".' })),
    });

    expect(renderCliEvent(taggedErrEvent, "ai")).toBe(
      'err InitCliError: Invalid --template "bad".',
    );
    expect(renderCliEvent(taggedErrEvent, "human", AnsiStyle.plain)).toBe(
      '✗ InitCliError: Invalid --template "bad".',
    );
  });

  it("captures structured events via CliRenderer.recording()", async () => {
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const recorder = yield* CliRenderer.recording();

        yield* CliRenderer.emit(CliEvent.WatchStarted({ routesDir: "/tmp/routes" })).pipe(
          Effect.provide(recorder.layer),
        );

        return yield* recorder.events;
      }),
    );

    expect(events).toEqual([CliEvent.WatchStarted({ routesDir: "/tmp/routes" })]);
  });

  it("syncs bundled Conducord skills offline via conducord skills sync --actor ai", async () => {
    const dir = await makeTempDir();

    const output = await Effect.runPromise(
      Effect.gen(function* () {
        const buffer = yield* CliRenderer.bufferWriter();

        yield* runConducordCli(["skills", "sync", dir, "--actor", "ai"]).pipe(
          Effect.provideService(CliWriterConfig, buffer.writer),
        );

        return {
          stdout: yield* buffer.stdout,
          stderr: yield* buffer.stderr,
        };
      }),
    );

    expect(output.stderr).toEqual([]);
    expect(output.stdout).toHaveLength(1);
    expect(output.stdout[0]).toContain("ok skills-sync dir=");
    expect(output.stdout[0]?.includes("\u001b")).toBe(false);

    const [skillMd, uiRef, pluginsRef] = await Promise.all([
      readFile(join(dir, ".agents/skills/conducord/SKILL.md"), "utf8"),
      readFile(join(dir, ".agents/skills/conducord/references/ui-and-modals.md"), "utf8"),
      readFile(
        join(dir, ".agents/skills/conducord/references/plugins-and-observability.md"),
        "utf8",
      ),
    ]);

    expect(skillMd).toContain("name: conducord");
    expect(uiRef).toContain("Modal V2");
    expect(pluginsRef).toContain("PrefixOption");

    const customResult = await Effect.runPromise(
      SkillsCli.sync({
        dir,
        out: ".claude/skills/conducord",
      }),
    );

    expect(customResult.filesWritten).toEqual([
      "references/plugins-and-observability.md",
      "references/ui-and-modals.md",
      "SKILL.md",
    ]);
  });

  it("supports shared --actor flag before or after subcommands and formats invalid actor parse errors", async () => {
    const dir = await makeTempDir();
    const projectDir = join(dir, "ai-bot");

    const lines = await Effect.runPromise(
      Effect.gen(function* () {
        const buffer = yield* CliRenderer.bufferWriter();

        yield* runConducordCli([
          "--actor",
          "ai",
          "init",
          projectDir,
          "--template",
          "worker",
          "--yes",
        ]).pipe(Effect.provideService(CliWriterConfig, buffer.writer));

        yield* runConducordCli([
          "generate",
          "--routes",
          join(projectDir, "src/routes"),
          "--out",
          join(projectDir, "src"),
          "--actor",
          "ai",
        ]).pipe(Effect.provideService(CliWriterConfig, buffer.writer));

        return yield* buffer.stdout;
      }),
    );

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("ok init template=worker name=ai-bot");
    expect(lines[1]).toContain("ok generate bot=");

    const invalidExit = await Effect.runPromiseExit(
      runConducordCli(["generate", "--actor", "robot"]),
    );

    expect(Exit.isFailure(invalidExit)).toBe(true);

    if (Exit.isFailure(invalidExit)) {
      const rendered = renderCliEvent(
        CliEvent.CliFailed({ cause: invalidExit.cause }),
        "human",
        AnsiStyle.plain,
      );

      expect(rendered).toContain("actor");
      expect(rendered).toContain("robot");
      expect(rendered).not.toContain("Help requested");
    }

    const botGen = await readFile(join(projectDir, "src/conducord.bot.gen.ts"), "utf8");
    expect(botGen).toContain("botRoutes");
  });
});
