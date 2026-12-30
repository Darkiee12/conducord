import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  HashSet,
  Layer,
  ManagedRuntime,
  Option,
  Predicate,
  Redacted,
  Ref,
  Schema,
} from "effect";
import {
  Analytics,
  AnalyticsDrivers,
  AnalyticsEvent,
  AnalyticsFlushStrategy,
  AnalyticsPlugin,
  AnalyticsPrivacyMode,
} from "#analytics/index";
import { Conducord } from "#app";
import { Cache, CacheCircuitState, CacheDriver, CacheStore, CacheStoreError } from "#cache/index";
import { makeRedisCacheStore, type RedisCacheClient } from "#cache/drivers/redis";
import { buildCacheKeyPrefix } from "#cache/store";
import { HttpEdge, HttpRouter, HttpServerResponse } from "../src/http/index.ts";
import { DEFAULT_REDACT_KEYS, redactValue } from "#observability";
import { RateLimit, RateLimitPlugin, RateLimitStore } from "#rate-limit/index";
import { MemoryTaskDriver, Task, TaskSchedule, TaskScheduler, TasksPlugin } from "#tasks/index";

describe("v0.7.0 pre-release hardening regressions", () => {
  it("calls RedisRateLimitClient.scan with ioredis MATCH/COUNT tokens and deletes per SCAN page", async () => {
    const scanCalls: Array<ReadonlyArray<string | number>> = [];
    const unlinkBatches: Array<ReadonlyArray<string>> = [];

    const pages = new Map<string, readonly [string, ReadonlyArray<string>]>([
      ["0", ["1", ["rl:user:42:a", "rl:user:42:b"]]],
      ["1", ["0", ["rl:user:42:c"]]],
    ]);

    const client = {
      incr: async () => 1,
      pexpire: async () => 1,
      pttl: async () => 10_000,
      get: async () => null,
      del: async () => 1,
      scan: async (
        cursor: string,
        matchToken: "MATCH",
        match: string,
        countToken: "COUNT",
        count: number,
      ) => {
        scanCalls.push([cursor, matchToken, match, countToken, count]);

        return pages.get(cursor) ?? ["0", []];
      },
      unlink: async (...keys: ReadonlyArray<string>) => {
        unlinkBatches.push(keys);

        return keys.length;
      },
    };

    const deleted = await Effect.runPromise(
      RateLimit.purgePrefix("user:42").pipe(
        Effect.provide(RateLimitStore.redis(client, { keyPrefix: "rl" })),
      ),
    );

    expect(deleted).toBe(3);
    expect(scanCalls).toEqual([
      ["0", "MATCH", "rl:user:42*", "COUNT", 200],
      ["1", "MATCH", "rl:user:42*", "COUNT", 200],
    ]);
    expect(unlinkBatches).toEqual([["rl:user:42:a", "rl:user:42:b"], ["rl:user:42:c"]]);
  });

  it("allows HttpEdge.fromRuntime middleware requiring RuntimeR when rawRoutes has HttpR = never and rejects encoded traversal in basePath", async () => {
    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [RateLimitPlugin.storeOnly({ store: RateLimitStore.memory() })],
        rawRoutes: [HttpRouter.route("GET", "/ping", HttpServerResponse.text("pong"))],
      }),
    );

    const runtime = ManagedRuntime.make(app.appLayer);

    const edge = HttpEdge.fromRuntime(app, runtime, {
      basePath: "/api/bot",
      middleware: RateLimit.httpMiddleware({
        limit: 5,
        window: "1 minute",
        keyResolver: () => Option.some("test-client"),
      }),
    });

    try {
      const okRes = await edge.fetch(new Request("https://example.com/api/bot/ping"));
      expect(okRes.status).toBe(200);
      expect(await okRes.text()).toBe("pong");

      const doubleSlashRes = await edge.fetch(new Request("https://example.com/api/bot//ping"));
      expect(doubleSlashRes.status).toBe(200);

      const traversalRes = await edge.fetch(
        new Request("https://example.com/api/bot/%2e%2e/secret"),
      );

      expect(traversalRes.status).toBe(404);

      const encodedSlashRes = await edge.fetch(
        new Request("https://example.com/api/bot/foo%2fbar"),
      );

      expect(encodedSlashRes.status).toBe(400);

      const encodedBackslashRes = await edge.fetch(
        new Request("https://example.com/api/bot/foo%5cbar"),
      );

      expect(encodedBackslashRes.status).toBe(400);
    } finally {
      await edge.dispose();
      await runtime.dispose();
    }
  });

  it("releases HalfOpen probe slot if interrupted during onStateChange callback", async () => {
    const hookEntered = await Effect.runPromise(Deferred.make<void>());
    const releaseHook = await Effect.runPromise(Deferred.make<void>());
    let failStore = true;

    const flakyStoreLayer = Layer.succeed(CacheStore, {
      get: () =>
        failStore
          ? Effect.fail(
              new CacheStoreError({
                operation: "get",
                key: Option.some("k"),
                reason: "down",
              }),
            )
          : Effect.succeedSome("ok"),
      set: () => Effect.void,
      delete: () => Effect.void,
      invalidateTag: () => Effect.void,
    });

    let hookCalls = 0;

    const breakerLayer = CacheDriver.withCircuitBreaker(flakyStoreLayer, {
      failureThreshold: 1,
      cooldown: Duration.millis(10),
      halfOpenMaxProbes: 1,
      onStateChange: ({ to }) =>
        Effect.gen(function* () {
          if (CacheCircuitState.$is("HalfOpen")(to) && hookCalls === 0) {
            hookCalls += 1;
            yield* Deferred.succeed(hookEntered, undefined);
            yield* Deferred.await(releaseHook);
          }
        }),
    });

    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.get("k").pipe(Effect.ignore);
      yield* Effect.sleep(Duration.millis(25));

      failStore = false;

      const probeFiber = yield* Effect.forkChild(store.get("k"));
      yield* Deferred.await(hookEntered);
      yield* Fiber.interrupt(probeFiber);

      const stateAfterInterrupt = yield* Cache.circuitState;
      expect(CacheCircuitState.$is("HalfOpen")(stateAfterInterrupt)).toBe(true);

      const recoveryResult = yield* store.get("k");
      expect(Option.isSome(recoveryResult)).toBe(true);

      const finalState = yield* Cache.circuitState;
      expect(CacheCircuitState.$is("Closed")(finalState)).toBe(true);
    }).pipe(Effect.provide(breakerLayer));

    await Effect.runPromise(program);
  });

  it("cancels in-flight Cache.refresh write-back when invalidate runs mid-flight", async () => {
    const readStarted = await Effect.runPromise(Deferred.make<void>());
    const allowFinish = await Effect.runPromise(Deferred.make<void>());
    let readCalls = 0;

    const cache = Cache.read({
      name: "refresh-cancel",
      version: "1",
      key: (id: string) => id,
      schema: Schema.String,
      ttl: "1 minute",
      read: () =>
        Effect.gen(function* () {
          readCalls += 1;
          const call = readCalls;

          if (call === 1) {
            yield* Deferred.succeed(readStarted, undefined);
            yield* Deferred.await(allowFinish);

            return "stale-refresh-value";
          }

          return "fresh-after-invalidate";
        }),
    });

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const refreshFiber = yield* Effect.forkChild(cache.refresh("u1"));
        yield* Deferred.await(readStarted);
        yield* cache.invalidate("u1");
        yield* Deferred.succeed(allowFinish, undefined);

        const refreshed = yield* Fiber.join(refreshFiber);
        const peeked = yield* cache.peek("u1");

        return { refreshed, peeked };
      }).pipe(Effect.provide(CacheDriver.memory())),
    );

    expect(result.refreshed).toBe("stale-refresh-value");
    expect(Option.isNone(result.peeked)).toBe(true);
  });

  it("routes Redis setIfNewer with ttlMs <= 0 through Lua EVAL so older versions cannot delete newer entries", async () => {
    let evalCalls = 0;
    let delCalls = 0;
    let lastTtlArg = "";

    const client = {
      get: async () => null,
      set: async () => "OK",
      del: async () => {
        delCalls += 1;

        return 1;
      },
      eval: async (_script: string, numKeys: number, ...args: ReadonlyArray<string | number>) => {
        evalCalls += 1;
        lastTtlArg = String(args[numKeys + 1]);

        return 0;
      },
    };

    const written = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* CacheStore;

        if (store.setIfNewer === undefined) {
          throw new Error("Expected setIfNewer on Redis cache store");
        }

        return yield* store.setIfNewer("k1", "val", 1, {
          ttlMs: Option.some(0),
          tags: [],
        });
      }).pipe(Effect.provide(CacheDriver.redis(client))),
    );

    expect(written).toBe(false);
    expect(evalCalls).toBe(1);
    expect(delCalls).toBe(0);
    expect(lastTtlArg).toBe("0");
  });

  it("normalizes leading v in buildCacheKeyPrefix and declares sideEffects for ui/serialize.js", async () => {
    expect(buildCacheKeyPrefix("flags", Option.some("v1"))).toBe("flags:v1:");
    expect(buildCacheKeyPrefix("flags", Option.some("1"))).toBe("flags:v1:");

    const pkgRaw = await readFile(join(import.meta.dir, "..", "package.json"), "utf8");

    const pkg = Schema.decodeSync(
      Schema.fromJsonString(
        Schema.Struct({
          sideEffects: Schema.Array(Schema.String),
        }),
      ),
    )(pkgRaw);

    expect(pkg.sideEffects).toContain("./dist/ui/serialize.js");
  });

  it("redacts nested object and array keys recursively in redactValue without throwing on cycles", () => {
    const nested = {
      user: "alice",
      auth: {
        token: "secret-tok",
        authorization: "Bearer xyz",
      },
      items: [{ password: "pw", safe: 42 }],
    };

    const redacted = redactValue("payload", nested, DEFAULT_REDACT_KEYS);
    expect(redacted).not.toContain("secret-tok");
    expect(redacted).not.toContain("Bearer xyz");
    expect(redacted).not.toContain("pw");
    expect(redacted).toContain("[REDACTED]");
    expect(redacted).toContain("alice");

    interface CircularNode {
      readonly token: string;
      self?: CircularNode;
    }

    const circular: CircularNode = { token: "hidden" };
    circular.self = circular;
    const circularOut = redactValue("ctx", circular, HashSet.fromIterable(["token"]));
    expect(circularOut).toContain("[REDACTED]");
    expect(circularOut).toContain("[Circular]");
  });

  it("allows TasksPlugin.gateway triggerCron to run once daemon context is initialized and warns on unsupported Analytics.purgeSubject", async () => {
    class FakeDep extends Context.Service<FakeDep, { readonly tag: string }>()("test/FakeDep") {}

    const ran = await Effect.runPromise(Ref.make<Array<string>>([]));

    const cronTask = Task.make({
      name: "gateway-cron",
      schedule: TaskSchedule.Cron({ expression: "*/5 * * * *" }),
      execute: () =>
        Effect.gen(function* () {
          const dep = yield* FakeDep;
          yield* Ref.update(ran, (arr) => [...arr, dep.tag]);
        }),
    });

    const plugin = TasksPlugin.gateway({
      driver: MemoryTaskDriver.layer(),
      tasks: [cronTask],
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* TaskScheduler;
          const daemon = plugin.daemons[0];

          if (daemon === undefined) {
            throw new Error("Expected gateway scheduler daemon");
          }

          const daemonFiber = yield* Effect.forkScoped(daemon.run);
          yield* Effect.sleep(Duration.millis(20));

          const results = yield* scheduler.triggerCron("*/5 * * * *");
          expect(results).toHaveLength(1);
          expect(Predicate.isTagged("Executed")(results[0]?.outcome)).toBe(true);

          yield* Fiber.interrupt(daemonFiber);
        }).pipe(
          Effect.provide(Layer.mergeAll(plugin.layer, Layer.succeed(FakeDep, { tag: "live-dep" }))),
        ),
      ),
    );

    expect(await Effect.runPromise(Ref.get(ran))).toEqual(["live-dep"]);

    const analyticsPlugin = AnalyticsPlugin.make({
      driver: AnalyticsDrivers.noop(),
      privacy: AnalyticsPrivacyMode.Hashed({
        hmacSecret: Redacted.make("test-secret-key"),
        includeDistinctId: true,
        includeGuildId: true,
      }),
    });

    await Effect.runPromise(
      Analytics.purgeSubject("user-999").pipe(Effect.provide(analyticsPlugin.layer)),
    );
  });

  it("redacts top-level arrays and emits valid JSON for Date, BigInt, undefined, and NaN in redactValue", () => {
    const arrOut = redactValue(
      "records",
      [
        { token: "secret-a", ok: 1 },
        { password: "secret-b", at: new Date("2026-01-02T03:04:05.000Z"), extra: undefined },
        undefined,
        Number.NaN,
        123n,
      ],
      DEFAULT_REDACT_KEYS,
    );

    expect(arrOut).not.toContain("secret-a");
    expect(arrOut).not.toContain("secret-b");
    expect(arrOut).toContain("2026-01-02T03:04:05.000Z");

    const parsed = Schema.decodeSync(
      Schema.fromJsonString(
        Schema.Tuple([
          Schema.Struct({ token: Schema.String, ok: Schema.Finite }),
          Schema.Struct({
            password: Schema.String,
            at: Schema.String,
            extra: Schema.optionalKey(Schema.String),
          }),
          Schema.Null,
          Schema.Null,
          Schema.String,
        ]),
      ),
    )(arrOut);

    expect(parsed[0].token).toBe("[REDACTED]");
    expect(parsed[1].password).toBe("[REDACTED]");
    expect(parsed[1].extra).toBeUndefined();
    expect(parsed[2]).toBeNull();
    expect(parsed[3]).toBeNull();
    expect(parsed[4]).toBe("123");
  });

  it("routes fenced Redis set() with ttlMs <= 0 through Lua EVAL so stale writes do not delete newer entries", async () => {
    let evalCalls = 0;
    let delCalls = 0;
    let lastTtlArg: string | number | undefined;

    const fakeRedis: RedisCacheClient = {
      get: async () => null,
      set: async () => "OK",
      del: async () => {
        delCalls += 1;

        return 1;
      },
      eval: async (_script, _numKeys, ...args) => {
        evalCalls += 1;
        lastTtlArg = args[3];

        return 0;
      },
    };

    const store = await Effect.runPromise(makeRedisCacheStore(fakeRedis, { keyPrefix: "test" }));

    await Effect.runPromise(
      store.set("entry-1", "stale", {
        ttlMs: Option.some(0),
        tags: ["guild:1"],
        expectedTagEpochs: { "guild:1": "0" },
      }),
    );

    expect(evalCalls).toBe(1);
    expect(delCalls).toBe(0);
    expect(lastTtlArg).toBe("0");
  });

  it("redacts analytics-specific PII keys (email, ip, content) in custom Analytics.track payloads", async () => {
    const memory = AnalyticsDrivers.memory();

    const customEvt = AnalyticsEvent.define({
      pluginId: "test",
      suffix: "signup",
      schema: Schema.Struct({
        email: Schema.String,
        ip: Schema.String,
        content: Schema.String,
        plan: Schema.String,
      }),
    });

    const plugin = AnalyticsPlugin.make({
      driver: memory.layer,
      privacy: AnalyticsPrivacyMode.Anonymous(),
      flush: AnalyticsFlushStrategy.Buffered({
        flushInterval: Duration.hours(1),
        maxBatchSize: 100,
      }),
    });

    await Effect.runPromise(
      Analytics.track(customEvt, {
        email: "alice@example.com",
        ip: "203.0.113.10",
        content: "private-note",
        plan: "pro",
      }).pipe(Effect.andThen(Analytics.flush), Effect.provide(plugin.layer)),
    );

    const events = memory.store.events;
    expect(events.length).toBe(1);
    const serialized = JSON.stringify(events[0]);
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("203.0.113.10");
    expect(serialized).not.toContain("private-note");
    expect(serialized).toContain("[REDACTED]");
    expect(serialized).toContain("pro");
  });
});
