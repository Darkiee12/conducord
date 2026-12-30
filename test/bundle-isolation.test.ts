import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";

const DIST_DIR = resolve(process.cwd(), "dist");

describe("bundle isolation guardrails", () => {
  it("keeps conducord/client under 12 KB with zero effect or effecord imports", async () => {
    const clientPath = join(DIST_DIR, "client", "index.js");
    const [info, source] = await Promise.all([stat(clientPath), readFile(clientPath, "utf8")]);

    expect(info.size).toBeLessThan(12 * 1024);
    expect(source).not.toMatch(/from\s+["']effect/);
    expect(source).not.toMatch(/from\s+["']effecord/);
  });

  it("keeps conducord/client/effect free of node:* and effecord imports", async () => {
    const effectClientPath = join(DIST_DIR, "client", "effect.js");
    const source = await readFile(effectClientPath, "utf8");

    expect(source).not.toMatch(/from\s+["']node:/);
    expect(source).not.toMatch(/from\s+["']effecord/);
  });

  it("keeps conducord/lint free of effecord imports", async () => {
    const lintDir = join(DIST_DIR, "lint");
    const files = (await readdir(lintDir)).filter((name) => name.endsWith(".js"));

    expect(files.length).toBeGreaterThan(0);

    const sources = await Promise.all(files.map((file) => readFile(join(lintDir, file), "utf8")));

    for (const source of sources) {
      expect(source).not.toMatch(/from\s+["']effecord/);
    }
  });

  it("keeps dist/bot decoupled from #ui/* and ../ui/*", async () => {
    const botDir = join(DIST_DIR, "bot");
    const files = (await readdir(botDir)).filter((name) => name.endsWith(".js"));

    expect(files.length).toBeGreaterThan(0);

    const sources = await Promise.all(files.map((file) => readFile(join(botDir, file), "utf8")));

    for (const source of sources) {
      expect(source).not.toMatch(/from\s+["']#ui\//);
      expect(source).not.toMatch(/from\s+["']\.\.\/ui\//);
    }
  });

  it("keeps dist/index.js and dist/tasks/index.js free of bullmq, ioredis, and prefix imports", async () => {
    const [coreSource, tasksSource] = await Promise.all([
      readFile(join(DIST_DIR, "index.js"), "utf8"),
      readFile(join(DIST_DIR, "tasks", "index.js"), "utf8"),
    ]);

    for (const source of [coreSource, tasksSource]) {
      expect(source).not.toMatch(/from\s+["']bullmq/);
      expect(source).not.toMatch(/from\s+["']ioredis/);
      expect(source).not.toMatch(/from\s+["']\.\/prefix/);
      expect(source).not.toMatch(/from\s+["']\.\.\/prefix/);
    }
  });

  it("keeps dist/tasks/*.js (excluding drivers/bullmq.js) free of effecord/gateway and node:* imports", async () => {
    const tasksDir = join(DIST_DIR, "tasks");
    const files = (await readdir(tasksDir)).filter((name) => name.endsWith(".js"));

    expect(files.length).toBeGreaterThan(0);

    const sources = await Promise.all(files.map((file) => readFile(join(tasksDir, file), "utf8")));

    for (const source of sources) {
      expect(source).not.toMatch(/from\s+["']effecord\/gateway/);
      expect(source).not.toMatch(/from\s+["']node:/);
    }
  });

  it("keeps dist/prefix decoupled from #ui/* and ../ui/*", async () => {
    const prefixDir = join(DIST_DIR, "prefix");
    const files = (await readdir(prefixDir)).filter((name) => name.endsWith(".js"));

    expect(files.length).toBeGreaterThan(0);

    const sources = await Promise.all(files.map((file) => readFile(join(prefixDir, file), "utf8")));

    for (const source of sources) {
      expect(source).not.toMatch(/from\s+["']#ui\//);
      expect(source).not.toMatch(/from\s+["']\.\.\/ui\//);
    }
  });
  it("keeps dist/analytics free of effecord/gateway and node:* imports", async () => {
    const analyticsDir = join(DIST_DIR, "analytics");
    const files = (await readdir(analyticsDir)).filter((name) => name.endsWith(".js"));

    expect(files.length).toBeGreaterThan(0);

    const sources = await Promise.all(
      files.map((file) => readFile(join(analyticsDir, file), "utf8")),
    );

    for (const source of sources) {
      expect(source).not.toMatch(/from\s+["']effecord\/gateway/);
      expect(source).not.toMatch(/from\s+["']node:/);
    }
  });

  it("keeps dist/testing free of effecord/gateway and node:* imports and decoupled from dist/index.js", async () => {
    const testingDir = join(DIST_DIR, "testing");
    const files = (await readdir(testingDir)).filter((name) => name.endsWith(".js"));

    expect(files.length).toBeGreaterThan(0);

    const [coreSource, ...sources] = await Promise.all([
      readFile(join(DIST_DIR, "index.js"), "utf8"),
      ...files.map((file) => readFile(join(testingDir, file), "utf8")),
    ]);

    expect(coreSource).not.toMatch(/from\s+["']\.\/testing/);
    expect(coreSource).not.toMatch(/from\s+["']#testing\//);

    for (const source of sources) {
      expect(source).not.toMatch(/from\s+["']effecord\/gateway/);
      expect(source).not.toMatch(/from\s+["']node:/);
    }
  });

  it("keeps dist/activity free of effecord, zod, and node:* imports and decoupled from dist/index.js", async () => {
    const activityDir = join(DIST_DIR, "activity");
    const files = (await readdir(activityDir)).filter((name) => name.endsWith(".js"));

    expect(files.length).toBeGreaterThan(0);

    const [coreSource, ...sources] = await Promise.all([
      readFile(join(DIST_DIR, "index.js"), "utf8"),
      ...files.map((file) => readFile(join(activityDir, file), "utf8")),
    ]);

    expect(coreSource).not.toMatch(/from\s+["']\.\/activity/);
    expect(coreSource).not.toMatch(/from\s+["']#activity\//);

    for (const source of sources) {
      expect(source).not.toMatch(/from\s+["']effecord/);
      expect(source).not.toMatch(/from\s+["']zod/);
      expect(source).not.toMatch(/from\s+["']node:/);
    }
  });

  it("keeps dist/command-tree and dist/internal recursively free of effecord/gateway and node:* imports", async () => {
    const collectJsFiles = async (dir: string): Promise<Array<string>> => {
      const entries = await readdir(dir, { withFileTypes: true });

      const nested = await Promise.all(
        entries.map(async (entry) => {
          const full = join(dir, entry.name);

          if (entry.isDirectory()) {
            return collectJsFiles(full);
          }

          return entry.isFile() && entry.name.endsWith(".js") ? [full] : [];
        }),
      );

      return nested.flat();
    };

    await Promise.all(
      ["command-tree", "internal"].map(async (sub) => {
        const dir = join(DIST_DIR, sub);
        const files = await collectJsFiles(dir);

        expect(files.length).toBeGreaterThan(0);

        if (sub === "command-tree") {
          expect(files.some((file) => file.endsWith("codegen/index.js"))).toBe(true);
        }

        const sources = await Promise.all(files.map((file) => readFile(file, "utf8")));

        for (const source of sources) {
          expect(source).not.toMatch(/from\s+["']effecord\/gateway/);
          expect(source).not.toMatch(/from\s+["']node:/);
        }
      }),
    );
  });
});
