import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect, Exit, Option } from "effect";
import { runConducordCli } from "../src/cli/bin";
import {
  detectActorFromArgv,
  formatCliError,
  formatGenerateOutput,
  formatInitOutput,
  formatSkillsSyncOutput,
  formatSyncOutput,
  resolveCliActor,
  supportsAnsi,
} from "../src/cli/output";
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

describe("CLI --actor output modes & skills sync", () => {
  it("resolves --actor with flag precedence over CONDUCORD_ACTOR and defaults to human", async () => {
    expect(await Effect.runPromise(resolveCliActor(Option.none(), undefined))).toBe("human");
    expect(await Effect.runPromise(resolveCliActor(Option.none(), "ai"))).toBe("ai");
    expect(await Effect.runPromise(resolveCliActor(Option.some("human"), "ai"))).toBe("human");
    expect(await Effect.runPromise(resolveCliActor(Option.some("AI"), undefined))).toBe("ai");

    const bad = await Effect.runPromiseExit(resolveCliActor(Option.some("robot"), undefined));
    expect(Exit.isFailure(bad)).toBe(true);

    expect(detectActorFromArgv(["init", "--actor", "ai"], undefined)).toBe("ai");
    expect(detectActorFromArgv(["generate", "--actor=ai"], undefined)).toBe("ai");
    expect(detectActorFromArgv(["generate"], "ai")).toBe("ai");
    expect(detectActorFromArgv(["generate"], undefined)).toBe("human");

    expect(supportsAnsi("human", true, false)).toBe(true);
    expect(supportsAnsi("human", false, false)).toBe(false);
    expect(supportsAnsi("human", true, true)).toBe(false);
    expect(supportsAnsi("ai", true, false)).toBe(false);
  });

  it("formats compact single-line ANSI-free output for ai and colorful ANSI output for human", () => {
    const initResult = {
      targetDir: "/tmp/my-bot",
      projectName: "my-bot",
      template: "worker" as const,
      filesWritten: ["package.json", "src/worker.ts"],
      botManifestPath: "/tmp/my-bot/src/conducord.bot.gen.ts",
      apiManifestPath: "/tmp/my-bot/src/conducord.api.gen.ts",
      actionsManifestPath: "/tmp/my-bot/src/conducord.actions.gen.ts",
    };

    const aiInit = formatInitOutput(initResult, "ai", true);
    expect(aiInit).toBe("ok init template=worker name=my-bot dir=/tmp/my-bot files=2");
    expect(aiInit.includes("\n")).toBe(false);
    expect(aiInit.includes("\u001b")).toBe(false);

    const humanInit = formatInitOutput(initResult, "human", true);
    expect(humanInit.includes("\u001b[")).toBe(true);
    expect(humanInit.includes("Initialized Conducord")).toBe(true);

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

    const aiGen = formatGenerateOutput(genResult, "ai", true);
    expect(aiGen).toBe("ok generate bot=1 api=0 routes=bot/commands/ping");
    expect(aiGen.includes("\n")).toBe(false);

    const humanGen = formatGenerateOutput(genResult, "human", true);
    expect(humanGen.includes("Conducord Routes")).toBe(true);
    expect(humanGen.includes("\u001b[")).toBe(true);

    const syncReport = {
      commandCount: 2,
      updated: true,
      dryRun: false,
      scope: "guild",
      summary: "+ ping\n~ greet",
    };

    const aiSync = formatSyncOutput(syncReport, "ai", true);
    expect(aiSync).toBe("ok sync scope=guild count=2 updated=true dryRun=false + ping ~ greet");
    expect(aiSync.includes("\n")).toBe(false);

    const skillsSyncResult = {
      sourceDir: "/pkg/.agents/skills/conducord",
      targetDir: "/tmp/my-bot/.agents/skills/conducord",
      filesWritten: ["SKILL.md", "references/ui-and-modals.md"],
    };

    const aiSkills = formatSkillsSyncOutput(skillsSyncResult, "ai", true);
    expect(aiSkills).toBe(
      "ok skills-sync dir=/tmp/my-bot/.agents/skills/conducord files=SKILL.md,references/ui-and-modals.md",
    );

    const aiErr = formatCliError(Cause.fail(new Error("boom\nsecond line")), "ai", true);
    expect(aiErr.startsWith("err ")).toBe(true);
    expect(aiErr.includes("\n")).toBe(false);
    expect(aiErr.includes("\u001b")).toBe(false);
  });

  it("syncs bundled Conducord skills offline via conducord skills sync --actor ai", async () => {
    const dir = await makeTempDir();

    await Effect.runPromise(runConducordCli(["skills", "sync", dir, "--actor", "ai"]));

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

  it("runs init and generate with --actor ai through runConducordCli", async () => {
    const dir = await makeTempDir();
    const projectDir = join(dir, "ai-bot");

    await Effect.runPromise(
      runConducordCli(["init", projectDir, "--template", "worker", "--yes", "--actor", "ai"]),
    );

    await Effect.runPromise(
      runConducordCli([
        "generate",
        "--routes",
        join(projectDir, "src/routes"),
        "--out",
        join(projectDir, "src"),
        "--actor",
        "ai",
      ]),
    );

    const botGen = await readFile(join(projectDir, "src/conducord.bot.gen.ts"), "utf8");
    expect(botGen).toContain("botRoutes");
  });
});
