import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { Data, Duration, Effect, Option, Predicate, Schema } from "effect";
import {
  Cache,
  CacheDriver,
  type BunRedisCacheLike,
  type NodeRedisCacheLike,
} from "../src/cache/index";
import { RouteCodegen } from "../src/cli/generate";
import {
  RateLimitResult,
  RateLimitStore,
  purgeRateLimitPrefix,
  type BunRedisRateLimitLike,
  type NodeRedisRateLimitLike,
} from "../src/rate-limit/index";

class ProcessError extends Data.TaggedError("ProcessError")<{
  readonly reason: string;
}> {}

const OxlintDiagnosticSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  severity: Schema.String,
});

const OxlintJsonOutputSchema = Schema.Struct({
  diagnostics: Schema.Array(OxlintDiagnosticSchema),
});

interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const runProcess = (
  bin: string,
  args: ReadonlyArray<string>,
  cwd: string,
): Promise<ProcessResult> =>
  new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(bin, [...args], {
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
        exitCode: code ?? 1,
        stdout: stdoutChunks.join("").trim(),
        stderr: stderrChunks.join("").trim(),
      });
    });
  });

const OXLINT_BIN = resolve(process.cwd(), "node_modules/.bin/oxlint");
const PLUGIN_DIST_PATH = resolve(process.cwd(), "dist/lint/index.js");
const RECOMMENDED_DIST_PATH = resolve(process.cwd(), "dist/lint/recommended.json");
const CLI_BIN_PATH = resolve(process.cwd(), "src/cli/bin.ts");

const lintTsFixture = (source: string, filename = "fixture.ts") =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "conducord-bot-lint-"))),
      (dir) =>
        Effect.gen(function* () {
          const configPath = join(dir, "oxlint.json");
          const fixturePath = join(dir, filename);

          yield* Effect.promise(() =>
            writeFile(
              configPath,
              JSON.stringify({
                jsPlugins: [PLUGIN_DIST_PATH],
                extends: [RECOMMENDED_DIST_PATH],
              }),
              "utf8",
            ),
          );

          yield* Effect.promise(() => writeFile(fixturePath, source, "utf8"));

          const raw = yield* Effect.tryPromise({
            try: () =>
              runProcess(
                OXLINT_BIN,
                ["-c", configPath, "--format", "json", fixturePath],
                process.cwd(),
              ),
            catch: (err) => new ProcessError({ reason: String(err) }),
          });

          const parsed = yield* Schema.decodeEffect(Schema.fromJsonString(OxlintJsonOutputSchema))(
            raw.stdout,
          );

          return {
            exitCode: raw.exitCode,
            diagnostics: parsed.diagnostics,
            stderr: raw.stderr,
          };
        }),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

describe("v0.7.1 conducord generate --check", () => {
  it("reports drift without writing files, passes when up to date, and rejects --check --watch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conducord-gen-check-"));

    try {
      const routesDir = join(dir, "src/routes");
      const outDir = join(dir, "src");

      await mkdir(join(routesDir, "bot/commands"), { recursive: true });
      await writeFile(join(routesDir, "bot/commands/ping.ts"), "export default {};\n", "utf8");

      const initialCheck = await Effect.runPromise(RouteCodegen.check({ routesDir, outDir }));

      expect(initialCheck.upToDate).toBe(false);
      expect(initialCheck.driftedPaths.length).toBe(3);

      const existsAfterCheck = await readFile(join(outDir, "conducord.bot.gen.ts"), "utf8").then(
        () => true,
        () => false,
      );

      expect(existsAfterCheck).toBe(false);

      const cliDrift = await runProcess(
        process.execPath,
        [
          CLI_BIN_PATH,
          "generate",
          "--routes",
          routesDir,
          "--out",
          outDir,
          "--check",
          "--actor",
          "ai",
        ],
        dir,
      );

      expect(cliDrift.exitCode).not.toBe(0);
      expect(cliDrift.stderr).toContain("out of date");

      await Effect.runPromise(RouteCodegen.emit({ routesDir, outDir }));

      const cleanCheck = await Effect.runPromise(RouteCodegen.check({ routesDir, outDir }));

      expect(cleanCheck.upToDate).toBe(true);
      expect(cleanCheck.driftedPaths).toEqual([]);

      const cliClean = await runProcess(
        process.execPath,
        [
          CLI_BIN_PATH,
          "generate",
          "--routes",
          routesDir,
          "--out",
          outDir,
          "--check",
          "--actor",
          "ai",
        ],
        dir,
      );

      expect(cliClean.exitCode).toBe(0);
      expect(cliClean.stdout).toContain("ok generate-check status=up-to-date");

      const cliConflict = await runProcess(
        process.execPath,
        [
          CLI_BIN_PATH,
          "generate",
          "--routes",
          routesDir,
          "--out",
          outDir,
          "--check",
          "--watch",
          "--actor",
          "ai",
        ],
        dir,
      );

      expect(cliConflict.exitCode).not.toBe(0);
      expect(cliConflict.stderr).toContain("Cannot combine --check with --watch");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("v0.7.1 Redis client adapters (fromNodeRedis & fromBunRedis)", () => {
  it("adapts node-redis for CacheDriver.redis and RateLimitStore.redis including eval, scan, and unlink", async () => {
    const kv = new Map<string, string>();
    const calls: Array<string> = [];

    const nodeCacheMock: NodeRedisCacheLike = {
      get: async (key) => kv.get(key) ?? null,
      set: async (key, value, options) => {
        calls.push(options?.PX !== undefined ? `set:px:${String(options.PX)}` : "set");
        kv.set(key, value);

        return "OK";
      },
      del: async (keys) => {
        const list = Array.isArray(keys) ? keys : [keys];
        let count = 0;

        for (const k of list) {
          if (kv.delete(k)) {
            count += 1;
          }
        }

        return count;
      },
      mGet: async (keys) => keys.map((k) => kv.get(k) ?? null),
      incr: async (key) => {
        const next = Number(kv.get(key) ?? "0") + 1;
        kv.set(key, String(next));

        return next;
      },
      eval: async (_script, options) => {
        calls.push(`eval:${String(options.keys.length)}:${String(options.arguments.length)}`);
        const entryKey = options.keys[0];
        const value = options.arguments[0];

        if (entryKey !== undefined && value !== undefined) {
          kv.set(entryKey, value);
        }

        return 1;
      },
    };

    const cacheClient = CacheDriver.fromNodeRedis(nodeCacheMock);
    const cacheLayer = CacheDriver.redis(cacheClient, { keyPrefix: "nr" });

    const profileCache = Cache.read({
      name: "profile",
      key: (id: string) => id,
      schema: Schema.Struct({ name: Schema.String }),
      ttl: Duration.seconds(30),
      read: (id) => Effect.succeed({ name: `user-${id}` }),
    });

    const first = await Effect.runPromise(profileCache.get("42").pipe(Effect.provide(cacheLayer)));
    const second = await Effect.runPromise(profileCache.get("42").pipe(Effect.provide(cacheLayer)));

    expect(first).toEqual({ name: "user-42" });
    expect(second).toEqual({ name: "user-42" });
    expect(calls).toContain("set:px:30000");

    const rlKv = new Map<string, number>();
    const rlCalls: Array<string> = [];

    const nodeRlMock: NodeRedisRateLimitLike = {
      incr: async (key) => {
        const next = (rlKv.get(key) ?? 0) + 1;
        rlKv.set(key, next);

        return next;
      },
      pExpire: async (_key, ms) => {
        rlCalls.push(`pExpire:${String(ms)}`);

        return 1;
      },
      pTTL: async () => 5000,
      get: async (key) => {
        const val = rlKv.get(key);

        return val !== undefined ? String(val) : null;
      },
      del: async (keys) => {
        const list = Array.isArray(keys) ? keys : [keys];
        let count = 0;

        for (const k of list) {
          if (rlKv.delete(k)) {
            count += 1;
          }
        }

        return count;
      },
      scan: async (_cursor, options) => {
        rlCalls.push(`scan:${options?.MATCH ?? ""}:${String(options?.COUNT ?? 0)}`);

        return { cursor: "0", keys: Array.from(rlKv.keys()) };
      },
      unlink: async (keys) => {
        const list = Array.isArray(keys) ? keys : [keys];
        let count = 0;

        for (const k of list) {
          if (rlKv.delete(k)) {
            count += 1;
          }
        }

        return count;
      },
    };

    const rlLayer = RateLimitStore.redis(RateLimitStore.fromNodeRedis(nodeRlMock), {
      keyPrefix: "nrrl",
    });

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* RateLimitStore;
        const firstHit = yield* store.consume("guild:1", 2, 5000);
        const purged = yield* purgeRateLimitPrefix("guild:");

        return { firstHit, purged };
      }).pipe(Effect.provide(rlLayer)),
    );

    expect(RateLimitResult.$is("Allowed")(outcome.firstHit)).toBe(true);
    expect(outcome.purged).toBe(1);
    expect(rlCalls).toContain("pExpire:5000");
    expect(rlCalls.some((c) => c.startsWith("scan:nrrl:guild:*:"))).toBe(true);
  });

  it("adapts Bun.RedisClient (including send EVAL fallback) and verifies static Bun.RedisClient assignability", async () => {
    const verifyBunCacheType = (client: Bun.RedisClient): BunRedisCacheLike => client;
    const verifyBunRlType = (client: Bun.RedisClient): BunRedisRateLimitLike => client;

    expect(Predicate.isFunction(verifyBunCacheType)).toBe(true);
    expect(Predicate.isFunction(verifyBunRlType)).toBe(true);

    const kv = new Map<string, string>();
    const sentCommands: Array<string> = [];

    const bunCacheMock: BunRedisCacheLike = {
      get: async (key) => kv.get(key) ?? null,
      set: async (key: string, value: string, px?: "PX", ms?: number) => {
        sentCommands.push(px === "PX" && ms !== undefined ? `set:PX:${String(ms)}` : "set");
        kv.set(key, value);

        return "OK";
      },
      del: async (...keys) => {
        let count = 0;

        for (const k of keys) {
          if (kv.delete(k)) {
            count += 1;
          }
        }

        return count;
      },
      mget: async (...keys) => keys.map((k) => kv.get(k) ?? null),
      incr: async (key) => {
        const next = Number(kv.get(key) ?? "0") + 1;
        kv.set(key, String(next));

        return next;
      },
      send: async (command, args) => {
        sentCommands.push(`${command}:${args[1] ?? ""}`);

        return 1;
      },
    };

    const adaptedCache = CacheDriver.fromBunRedis(bunCacheMock);

    await adaptedCache.set("k1", "v1", "PX", 1234);
    expect(await adaptedCache.get("k1")).toBe("v1");
    expect(sentCommands).toContain("set:PX:1234");

    const evalFn = Option.fromUndefinedOr(adaptedCache.eval);

    expect(Option.isSome(evalFn)).toBe(true);

    if (Option.isSome(evalFn)) {
      expect(await evalFn.value("return 1", 1, "k1", "arg1")).toBe(1);
    }

    expect(sentCommands).toContain("EVAL:1");

    const rlSent: Array<string> = [];

    const bunRlMock: BunRedisRateLimitLike = {
      incr: async () => 1,
      pexpire: async () => 1,
      pttl: async () => 1000,
      get: async () => "1",
      del: async () => 1,
      send: async (command, args) => {
        rlSent.push(`${command}:${args[1] ?? ""}`);

        return [1, 1000];
      },
      scan: async (cursor, _m, _pat, _c, _cnt) => [String(cursor) === "0" ? "0" : "0", []],
      unlink: async (...keys) => keys.length,
    };

    const adaptedRl = RateLimitStore.fromBunRedis(bunRlMock);
    const rlEval = Option.fromUndefinedOr(adaptedRl.eval);

    expect(Option.isSome(rlEval)).toBe(true);

    if (Option.isSome(rlEval)) {
      expect(await rlEval.value("return {1, 1000}", 1, "rl:k", "1000")).toEqual([1, 1000]);
    }

    expect(rlSent).toContain("EVAL:1");
  });
});

describe("v0.7.1 conducord/lint bot/handler lifecycle rules", () => {
  it("flags string-literal AckPolicy/responder mismatches, silent Immediate handlers, and passes valid static/dynamic policies", async () => {
    const invalid = await lintTsFixture(`
import { Effect } from "effect";
import {
  Action,
  Command,
  DeferredResponder,
  InitialResponder,
  UpdateResponder,
} from "conducord";

export const badCmdDeferUpdate = Command.slash({
  name: "bad",
  description: "bad",
  ackPolicy: "DeferUpdate",
  handler: () => Effect.void,
});

export const badImmediateDeferred = Command.slash({
  name: "imm",
  description: "imm",
  handler: () =>
    Effect.gen(function* () {
      const r = yield* DeferredResponder;
      return r;
    }),
});

export const badCmdUpdate = Command.slash({
  name: "upd",
  description: "upd",
  ackPolicy: "Immediate",
  handler: () =>
    Effect.gen(function* () {
      const r = yield* UpdateResponder;
      return r;
    }),
});

export const badDeferInitial = Action.button({
  id: "btn",
  ackPolicy: "Defer",
  handler: () =>
    Effect.gen(function* () {
      const r = yield* InitialResponder;
      return r;
    }),
});

export const badBtnDefaultUpdate = Action.button({
  id: "btn-def",
  handler: () =>
    Effect.gen(function* () {
      const r = yield* UpdateResponder;
      return r;
    }),
});

export const badModalDefaultInitial = Action.modal({
  id: "mod",
  fields: [],
  handler: () =>
    Effect.gen(function* () {
      const r = yield* InitialResponder;
      return r;
    }),
});

export const badSilentVoid = Command.slash({
  name: "silent-void",
  description: "silent",
  ackPolicy: "Immediate",
  handler: () => Effect.void,
});

export const badSilentGen = Command.slash({
  name: "silent-gen",
  description: "silent",
  handler: () =>
    Effect.gen(function* () {
      return undefined;
    }),
});
`);

    const badCodes = invalid.diagnostics.map((d) => d.code);

    expect(invalid.exitCode).toBe(1);
    expect(badCodes.filter((c) => c === "conducord(valid-ack-policy-responder)").length).toBe(8);

    const valid = await lintTsFixture(`
import { Effect } from "effect";
import * as C from "conducord";

declare const replyHelper: () => Effect.Effect<void>;

export const goodImm = C.Command.slash({
  name: "ok",
  description: "ok",
  handler: () =>
    Effect.gen(function* () {
      const r = yield* C.InitialResponder;
      return r;
    }),
});

export const goodDelegatingImm = C.Command.slash({
  name: "delegate",
  description: "delegate",
  ackPolicy: "Immediate",
  handler: () =>
    Effect.gen(function* () {
      yield* replyHelper();
    }),
});

export const goodDefer = C.Command.slash({
  name: "def",
  description: "def",
  ackPolicy: "DeferEphemeral",
  handler: () =>
    Effect.gen(function* () {
      const r = yield* C.DeferredResponder;
      return r;
    }),
});

export const goodBtnDefaultDeferred = C.Action.button({
  id: "ok-btn-def",
  handler: () =>
    Effect.gen(function* () {
      const r = yield* C.DeferredResponder;
      return r;
    }),
});

export const goodBtnImmediateUpdate = C.Action.button({
  id: "ok-btn-imm",
  ackPolicy: "Immediate",
  handler: () =>
    Effect.gen(function* () {
      const r = yield* C.UpdateResponder;
      return r;
    }),
});

export const goodDynamic = C.Command.slash({
  name: "dyn",
  description: "dyn",
  ackPolicy: () => Effect.succeed("Defer" as const),
  handler: () =>
    Effect.gen(function* () {
      const r = yield* C.InitialResponder;
      return r;
    }),
});
`);

    expect(valid.exitCode).toBe(0);
    expect(valid.diagnostics).toEqual([]);
  });

  it("flags invalid or manual Action.link calls and pre-ack/autocomplete middleware responder access", async () => {
    const invalid = await lintTsFixture(`
import { Effect } from "effect";
import { Action, DeferredResponder, InitialResponder, Middleware } from "conducord";

export const badArity = Action.link("actions/confirm");
export const badEmptyPath = Action.link("", "abc123");
export const badColonKey = Action.link("actions/confirm", "bad:key");
export const badLongKey = Action.link("actions/confirm", "${"a".repeat(101)}");
export const badManualCall = Action.link("actions/confirm", "abc123");

export const badPreAckMw = Middleware.make({
  name: "pre",
  phase: "pre-ack",
  run: (next) =>
    Effect.gen(function* () {
      yield* InitialResponder;
      return yield* next;
    }),
});

export const badAllScopeMw = Middleware.make({
  name: "all",
  scope: "all",
  run: (next) =>
    Effect.gen(function* () {
      yield* DeferredResponder;
      return yield* next;
    }),
});
`);

    const codes = invalid.diagnostics.map((d) => d.code);

    expect(invalid.exitCode).toBe(1);
    expect(codes.filter((c) => c === "conducord(valid-action-link)").length).toBe(5);
    expect(codes.filter((c) => c === "conducord(valid-middleware-responder)").length).toBe(2);

    const validGen = await lintTsFixture(
      `
import { Action } from "conducord";

export const goodLink = Action.link("actions/confirm", "abc123");
`,
      "conducord.actions.gen.ts",
    );

    expect(validGen.exitCode).toBe(0);
    expect(validGen.diagnostics).toEqual([]);

    const validMw = await lintTsFixture(`
import { Effect } from "effect";
import { InitialResponder, Middleware } from "conducord";

export const goodPostAckMw = Middleware.make({
  name: "post",
  phase: "post-ack",
  scope: "execute",
  run: (next) =>
    Effect.gen(function* () {
      yield* InitialResponder;
      return yield* next;
    }),
});
`);

    expect(validMw.exitCode).toBe(0);
    expect(validMw.diagnostics).toEqual([]);
  });
});
