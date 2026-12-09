import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { Effect, Option } from "effect";

const withTempDir = <A, E>(fn: (dir: string) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(() => mkdtemp(join(process.cwd(), ".tmp-bundle-"))),
      fn,
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

describe("Bundle isolation", () => {
  it("keeps browser conducord/client bundle free of effect and effecord runtime code", async () => {
    await withTempDir((dir) =>
      Effect.gen(function* () {
        const entryPath = join(dir, "client-entry.ts");
        const clientDistPath = join(process.cwd(), "dist", "client", "index.js");

        yield* Effect.promise(() =>
          writeFile(
            entryPath,
            `import { Client } from ${JSON.stringify(clientDistPath)};

export const api = Client.make({ url: "https://example.com/api/rpc" });
`,
          ),
        );

        const buildResult = yield* Effect.promise(() =>
          Bun.build({
            entrypoints: [entryPath],
            target: "browser",
            format: "esm",
            minify: false,
          }),
        );

        expect(buildResult.success).toBe(true);
        const outputOption = Option.fromUndefinedOr(buildResult.outputs[0]);
        expect(Option.isSome(outputOption)).toBe(true);

        const bundledText = yield* Option.match(outputOption, {
          onNone: () => Effect.succeed(""),
          onSome: (artifact) => Effect.promise(() => artifact.text()),
        });

        expect(bundledText).not.toContain("effecord");
        expect(bundledText).not.toContain("effect/");
        expect(bundledText).not.toContain("node:");
        expect(bundledText.length).toBeLessThan(12_000);
      }),
    );
  });

  it("keeps edge Worker bundle free of node:* builtins, effecord/gateway, effect/http, effect/rpc, and vite", async () => {
    await withTempDir((dir) =>
      Effect.gen(function* () {
        const entryPath = join(dir, "worker-entry.ts");
        const coreDistPath = join(process.cwd(), "dist", "index.js");
        const uiDistPath = join(process.cwd(), "dist", "ui", "index.js");
        const obsDistPath = join(process.cwd(), "dist", "observability", "index.js");

        yield* Effect.promise(() =>
          writeFile(
            entryPath,
            `import { Effect, Layer } from "effect";
import { Command, Conducord, CustomId, InitialResponder, WorkerHandler } from ${JSON.stringify(coreDistPath)};
import { Button, ActionRow, Ui } from ${JSON.stringify(uiDistPath)};
import { Observability } from ${JSON.stringify(obsDistPath)};

const ping = Command.make({
  name: "ping",
  description: "Edge ping command",
  handler: () =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      const payload = yield* Ui.serialize(
        ActionRow({ children: Button({ label: "Ping", customId: CustomId.unsafeButton("c1:test") }) }),
      );
      yield* responder.reply(payload);
    }),
});

export const createEdgeApp = () =>
  Conducord.make({
    routes: [ping],
    appLayer: Layer.mergeAll(Observability.layer({ mode: "prod" })),
  }).pipe(
    Effect.map((app) =>
      WorkerHandler.make(app, {
        publicKey: "00".repeat(32),
      }),
    ),
  );
`,
          ),
        );

        const buildResult = yield* Effect.promise(() =>
          Bun.build({
            entrypoints: [entryPath],
            target: "browser",
            format: "esm",
            minify: false,
          }),
        );

        expect(buildResult.success).toBe(true);
        const outputOption = Option.fromUndefinedOr(buildResult.outputs[0]);
        expect(Option.isSome(outputOption)).toBe(true);

        const bundledText = yield* Option.match(outputOption, {
          onNone: () => Effect.succeed(""),
          onSome: (artifact) => Effect.promise(() => artifact.text()),
        });

        expect(bundledText).not.toContain("node:zlib");
        expect(bundledText).not.toContain("node:fs");
        expect(bundledText).not.toContain("node:path");
        expect(bundledText).not.toContain("DiscordGateway");
        expect(bundledText).not.toContain("effecord/gateway");
        expect(bundledText).not.toContain("HttpRouter");
        expect(bundledText).not.toContain("HttpServer");
        expect(bundledText).not.toContain("effect/rpc");
        expect(bundledText).not.toContain("createServerModuleRunner");
      }),
    );
  });
});
