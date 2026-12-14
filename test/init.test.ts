import { spawn } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Option } from "effect";
import { runConducordCli } from "../src/cli/bin";
import { InitCliError, type InitTemplate, ProjectInit } from "../src/cli/init";

interface CommandRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const withTempDir = <A, E>(fn: (dir: string) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(() => mkdtemp(join(process.cwd(), ".tmp-init-"))),
      fn,
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

const fileExists = (filePath: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    access(filePath).then(
      () => true,
      () => false,
    ),
  );

const runProcess = (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
): Promise<CommandRunResult> =>
  new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, [...args], {
      cwd,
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

const linkScaffoldNodeModules = (scaffoldDir: string): Effect.Effect<void> =>
  Effect.promise(async () => {
    const repoRoot = process.cwd();
    const repoNodeModules = join(repoRoot, "node_modules");
    const targetNodeModules = join(scaffoldDir, "node_modules");

    await mkdir(targetNodeModules, { recursive: true });

    const entries = await readdir(repoNodeModules);

    await Promise.all([
      ...entries
        .filter((entry) => entry !== "conducord")
        .map((entry) => symlink(join(repoNodeModules, entry), join(targetNodeModules, entry))),
      symlink(repoRoot, join(targetNodeModules, "conducord")),
    ]);
  });

const verifyScaffoldCompilesAndLints = (
  template: InitTemplate,
): Promise<{ readonly tsc: CommandRunResult; readonly oxlint: CommandRunResult }> =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const projectDir = join(dir, `starter-${template}`);

      yield* ProjectInit.scaffold({
        dir: projectDir,
        template: Option.some(template),
        yes: true,
        force: false,
      });

      yield* linkScaffoldNodeModules(projectDir);

      const tscBin = resolve(projectDir, "node_modules/.bin/tsc");
      const oxlintBin = resolve(projectDir, "node_modules/.bin/oxlint");

      const tsc = yield* Effect.promise(() => runProcess(tscBin, ["--noEmit"], projectDir));

      const oxlint = yield* Effect.promise(() =>
        runProcess(oxlintBin, ["-c", ".oxlintrc.json", "src"], projectDir),
      );

      return { tsc, oxlint };
    }),
  );

describe("conducord init", () => {
  it("scaffolds a vps project with manifests and VPS-specific AGENTS.md", async () => {
    await withTempDir((dir) =>
      Effect.gen(function* () {
        const projectDir = join(dir, "my-vps-bot");

        const result = yield* ProjectInit.scaffold({
          dir: projectDir,
          template: Option.some("vps"),
          yes: true,
          force: false,
        });

        expect(result.template).toBe("vps");
        expect(result.projectName).toBe("my-vps-bot");
        expect(result.actionsManifestPath).toBe(
          resolve(projectDir, "src/conducord.actions.gen.ts"),
        );

        const expectedFiles = [
          "package.json",
          "tsconfig.json",
          ".oxlintrc.json",
          ".vscode/settings.json",
          ".gitignore",
          ".env.example",
          "AGENTS.md",
          ".agents/skills/conducord/SKILL.md",
          "src/index.ts",
          "src/routes/bot/commands/ping.tsx",
          "src/routes/bot/actions/hello.tsx",
          "src/conducord.bot.gen.ts",
          "src/conducord.api.gen.ts",
          "src/conducord.actions.gen.ts",
        ];

        for (const relPath of expectedFiles) {
          expect(yield* fileExists(join(projectDir, relPath))).toBe(true);
        }

        const agentsMd = yield* Effect.promise(() =>
          readFile(join(projectDir, "AGENTS.md"), "utf8"),
        );

        expect(agentsMd).toContain("BotRunner");
        expect(agentsMd).not.toContain("RuntimeBindings");
        expect(agentsMd).toContain("node_modules/conducord/llms.txt");
        expect(agentsMd).toContain("ActionLinks");
        expect(agentsMd).toContain("conducord.actions.gen.ts");
        expect(agentsMd).toContain("replyUi");
        expect(agentsMd).toContain("updateUi");

        const packageJson = yield* Effect.promise(() =>
          readFile(join(projectDir, "package.json"), "utf8"),
        );

        expect(packageJson).toContain('"conducord": "^0.5.0-rc.1"');

        const botManifest = yield* Effect.promise(() =>
          readFile(join(projectDir, "src/conducord.bot.gen.ts"), "utf8"),
        );

        expect(botManifest).toContain("./routes/bot/actions/hello");
        expect(botManifest).toContain("./routes/bot/commands/ping");

        const actionsManifest = yield* Effect.promise(() =>
          readFile(join(projectDir, "src/conducord.actions.gen.ts"), "utf8"),
        );

        expect(actionsManifest).toContain("export const ActionLinks: ActionLinks = {");
        expect(actionsManifest).toContain("hello:");
      }),
    );
  });

  it("scaffolds a worker project with wrangler.jsonc, manifests, and Worker-specific AGENTS.md", async () => {
    await withTempDir((dir) =>
      Effect.gen(function* () {
        const projectDir = join(dir, "my-worker-bot");

        const result = yield* ProjectInit.scaffold({
          dir: projectDir,
          template: Option.some("worker"),
          yes: true,
          force: false,
        });

        expect(result.template).toBe("worker");
        expect(result.projectName).toBe("my-worker-bot");
        expect(result.actionsManifestPath).toBe(
          resolve(projectDir, "src/conducord.actions.gen.ts"),
        );

        const expectedFiles = [
          "package.json",
          "tsconfig.json",
          "wrangler.jsonc",
          ".oxlintrc.json",
          ".vscode/settings.json",
          ".gitignore",
          ".env.example",
          "AGENTS.md",
          ".agents/skills/conducord/SKILL.md",
          "src/worker.ts",
          "src/routes/bot/commands/ping.tsx",
          "src/routes/bot/actions/hello.tsx",
          "src/conducord.bot.gen.ts",
          "src/conducord.api.gen.ts",
          "src/conducord.actions.gen.ts",
        ];

        for (const relPath of expectedFiles) {
          expect(yield* fileExists(join(projectDir, relPath))).toBe(true);
        }

        const agentsMd = yield* Effect.promise(() =>
          readFile(join(projectDir, "AGENTS.md"), "utf8"),
        );

        expect(agentsMd).toContain("RuntimeBindings");
        expect(agentsMd).not.toContain("BotRunner");
        expect(agentsMd).toContain("node_modules/conducord/llms.txt");
        expect(agentsMd).toContain("ActionLinks");
        expect(agentsMd).toContain("conducord.actions.gen.ts");
        expect(agentsMd).toContain("replyUi");
        expect(agentsMd).toContain("updateUi");
      }),
    );
  });

  it("blocks scaffolding into a non-empty directory unless --force is passed", async () => {
    await withTempDir((dir) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => writeFile(join(dir, "existing.txt"), "keep", "utf8"));

        const blocked = yield* Effect.exit(
          ProjectInit.scaffold({
            dir,
            template: Option.some("vps"),
            yes: true,
            force: false,
          }),
        );

        expect(Exit.isFailure(blocked)).toBe(true);

        if (Exit.isFailure(blocked)) {
          const failure = Cause.findErrorOption(blocked.cause);

          expect(Option.isSome(failure) && failure.value instanceof InitCliError).toBe(true);
        }

        const forced = yield* ProjectInit.scaffold({
          dir,
          template: Option.some("vps"),
          yes: true,
          force: true,
        });

        expect(forced.template).toBe("vps");
        expect(yield* fileExists(join(dir, "src/index.ts"))).toBe(true);
      }),
    );
  });

  it("rejects invalid template names", async () => {
    const exit = await Effect.runPromiseExit(ProjectInit.parseTemplate("lambda"));

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("runs conducord init via CLI arguments", async () => {
    await withTempDir((dir) =>
      Effect.gen(function* () {
        const projectDir = join(dir, "cli-bot");

        yield* runConducordCli(["init", projectDir, "--template", "worker", "--yes"]);

        expect(yield* fileExists(join(projectDir, "src/worker.ts"))).toBe(true);
        expect(yield* fileExists(join(projectDir, "src/conducord.bot.gen.ts"))).toBe(true);
        expect(yield* fileExists(join(projectDir, "src/conducord.actions.gen.ts"))).toBe(true);
      }),
    );
  });

  it("compiles with tsc --noEmit and passes oxlint for scaffolded vps project", async () => {
    const { tsc, oxlint } = await verifyScaffoldCompilesAndLints("vps");

    expect(tsc.stderr).toBe("");
    expect(tsc.stdout).toBe("");
    expect(tsc.exitCode).toBe(0);
    expect(oxlint.exitCode).toBe(0);
  });

  it("compiles with tsc --noEmit and passes oxlint for scaffolded worker project", async () => {
    const { tsc, oxlint } = await verifyScaffoldCompilesAndLints("worker");

    expect(tsc.stderr).toBe("");
    expect(tsc.stdout).toBe("");
    expect(tsc.exitCode).toBe(0);
    expect(oxlint.exitCode).toBe(0);
  });
});
