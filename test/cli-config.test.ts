import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "bun:test";
import { Effect, Exit, Option } from "effect";
import { defineConfig, loadProjectConfig } from "../src/cli/config.ts";
import { RouteCodegen } from "../src/cli/generate.ts";
import { ProjectInit } from "../src/cli/init.ts";
import { commandTreeCodegen } from "../src/command-tree/index.ts";

const writeFiles = async (root: string, files: Record<string, string>): Promise<void> => {
  await Promise.all(
    Object.entries(files).map(async ([rel, content]) => {
      const full = join(root, rel);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }),
  );
};

describe("conducord.config.ts, init scaffolding, and CLI codegen", () => {
  it("auto-discovers conducord.config.ts, supports explicit --config, and returns None when absent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conducord-cfg-"));

    try {
      const missing = await Effect.runPromise(loadProjectConfig(dir));
      expect(Option.isNone(missing)).toBe(true);

      await writeFiles(dir, {
        "conducord.config.ts": [
          "export default {",
          '  routes: "./custom/routes",',
          '  out: "./custom/out",',
          '  entry: "./custom/index.ts",',
          '  target: "worker",',
          '  syncGuild: "123456789012345678",',
          "  codegen: { plugins: [] },",
          "};",
          "",
        ].join("\n"),
        "alt.config.mjs": [
          "export default {",
          '  routes: "./alt/routes",',
          '  out: "./alt/out",',
          "};",
          "",
        ].join("\n"),
      });

      const autoLoaded = await Effect.runPromise(
        loadProjectConfig(dir, Option.none(), { cacheBust: true }),
      );

      expect(Option.isSome(autoLoaded)).toBe(true);

      if (Option.isSome(autoLoaded)) {
        expect(autoLoaded.value.path).toBe(join(dir, "conducord.config.ts"));
        expect(autoLoaded.value.config.routes).toBe("./custom/routes");
        expect(autoLoaded.value.config.out).toBe("./custom/out");
        expect(autoLoaded.value.config.entry).toBe("./custom/index.ts");
        expect(autoLoaded.value.config.target).toBe("worker");
        expect(autoLoaded.value.config.syncGuild).toBe("123456789012345678");
      }

      const explicitLoaded = await Effect.runPromise(
        loadProjectConfig(dir, Option.some("alt.config.mjs"), { cacheBust: true }),
      );

      expect(Option.isSome(explicitLoaded)).toBe(true);

      if (Option.isSome(explicitLoaded)) {
        expect(explicitLoaded.value.path).toBe(join(dir, "alt.config.mjs"));
        expect(explicitLoaded.value.config.routes).toBe("./alt/routes");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails with ConfigLoadError on missing explicit path, invalid default export, invalid target, or malformed plugin", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conducord-cfg-err-"));

    try {
      const missingExit = await Effect.runPromiseExit(
        loadProjectConfig(dir, Option.some("does-not-exist.ts")),
      );

      expect(Exit.isFailure(missingExit)).toBe(true);

      if (Exit.isFailure(missingExit)) {
        expect(String(missingExit.cause)).toMatch(/ConfigLoadError/);
      }

      await writeFiles(dir, {
        "bad-default.mjs": "export default 42;\n",
        "bad-target.mjs": 'export default { target: "edge" };\n',
        "bad-plugin.mjs": 'export default { codegen: { plugins: [{ name: "broken" }] } };\n',
      });

      const exits = await Promise.all(
        ["bad-default.mjs", "bad-target.mjs", "bad-plugin.mjs"].map((file) =>
          Effect.runPromiseExit(loadProjectConfig(dir, Option.some(file), { cacheBust: true })),
        ),
      );

      for (const exit of exits) {
        expect(Exit.isFailure(exit)).toBe(true);

        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toMatch(/ConfigLoadError/);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("defineConfig preserves config shape and commandTreeCodegen plugin", () => {
    const cfg = defineConfig({
      routes: "./src/routes",
      out: "./src",
      codegen: {
        plugins: [commandTreeCodegen()],
      },
    });

    expect(cfg.routes).toBe("./src/routes");
    expect(cfg.codegen?.plugins?.length).toBe(1);
    expect(cfg.codegen?.plugins?.[0]?.name).toBe("conducord/command-tree");
  });

  it("scaffolds conducord.config.ts with commandTreeCodegen in conducord init", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conducord-init-cfg-"));

    try {
      const target = join(dir, "my-bot");

      const result = await Effect.runPromise(
        ProjectInit.scaffold({
          dir: target,
          template: Option.some("vps"),
          yes: true,
          force: false,
        }),
      );

      expect(result.filesWritten).toContain("conducord.config.ts");
      const configContent = await readFile(join(target, "conducord.config.ts"), "utf8");
      expect(configContent).toContain('import { defineConfig } from "conducord/config";');
      expect(configContent).toContain(
        'import { commandTreeCodegen } from "conducord/command-tree";',
      );
      expect(configContent).toContain("plugins: [commandTreeCodegen()]");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("tracks actionsChanged accurately when only an action file changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conducord-actions-changed-"));

    try {
      await writeFiles(dir, {
        "src/routes/bot/actions/btn.ts": 'export default { id: "btn" };\n',
      });

      const first = await Effect.runPromise(
        RouteCodegen.emit({
          routesDir: join(dir, "src/routes"),
          outDir: join(dir, "src"),
        }),
      );

      expect(first.actionsChanged).toBe(true);

      const second = await Effect.runPromise(
        RouteCodegen.emit({
          routesDir: join(dir, "src/routes"),
          outDir: join(dir, "src"),
        }),
      );

      expect(second.actionsChanged).toBe(false);
      expect(second.botChanged).toBe(false);
      expect(second.apiChanged).toBe(false);

      await writeFiles(dir, {
        "src/routes/bot/actions/btn2.ts": 'export default { id: "btn2" };\n',
      });

      const third = await Effect.runPromise(
        RouteCodegen.emit({
          routesDir: join(dir, "src/routes"),
          outDir: join(dir, "src"),
        }),
      );

      expect(third.actionsChanged).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
