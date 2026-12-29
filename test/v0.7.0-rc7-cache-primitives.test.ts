import { describe, expect, it } from "bun:test";
import {
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import {
  Cache,
  CacheCircuitState,
  CacheDriver,
  CacheStore,
  CacheStoreError,
  type CacheCircuitBreakerFastFailEvent,
  type CacheCircuitBreakerStateChangeEvent,
  type RedisCacheClient,
} from "../src/cache/index";

class FetchFailedError extends Data.TaggedError("FetchFailedError")<{
  readonly reason: string;
}> {}

const PlayerSchema = Schema.Struct({
  name: Schema.String,
  trophies: Schema.Finite,
});

const VerdictSchema = Schema.Struct({
  status: Schema.Literals(["approved", "suspended"]),
});

const PolicySchema = Schema.Struct({
  v: Schema.Finite,
  allow: Schema.Boolean,
});

const JsonObjectSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeJsonObject = Schema.decodeUnknownOption(JsonObjectSchema);

const makeFakeRedisWithEval = () => {
  const data = new Map<string, string>();

  const client: RedisCacheClient = {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => {
      data.set(key, value);

      return "OK";
    },
    del: async (...keys) => {
      let deleted = 0;

      for (const k of keys) {
        if (data.delete(k)) {
          deleted += 1;
        }
      }

      return deleted;
    },
    mget: async (...keys) => keys.map((k) => data.get(k) ?? null),
    incr: async (key) => {
      const next = Number(data.get(key) ?? "0") + 1;
      data.set(key, String(next));

      return next;
    },
    eval: async (script, numKeys, ...args) => {
      const keys = args.slice(0, numKeys).map(String);
      const argv = args.slice(numKeys).map(String);
      const entryKey = keys[0];

      if (entryKey === undefined) {
        return 0;
      }

      const isSetIfNewer = script.includes("decoded.ver");
      const epochOffset = isSetIfNewer ? 3 : 2;

      for (let i = 1; i < keys.length; i += 1) {
        const tagKey = keys[i];

        if (tagKey === undefined) {
          continue;
        }

        const cur = data.get(tagKey) ?? "0";
        const expected = argv[epochOffset + (i - 1)];

        if (cur !== expected) {
          return 0;
        }
      }

      if (isSetIfNewer) {
        const incomingVer = Number(argv[2]);
        const existingRaw = data.get(entryKey);

        if (existingRaw !== undefined) {
          const existingObj = decodeJsonObject(existingRaw);

          if (Option.isSome(existingObj) && Predicate.isNumber(existingObj.value["ver"])) {
            if (incomingVer <= existingObj.value["ver"]) {
              return 0;
            }
          }
        }
      }

      const encoded = argv[0];

      if (encoded !== undefined) {
        data.set(entryKey, encoded);
      }

      return 1;
    },
  };

  return { client, data };
};

describe("v0.7.0-rc.7 neutral cache primitives (Tier 1 + Tier 2)", () => {
  it("getWithMeta reports miss, hit, SWR stale-hit, and serveStaleOnError stale-hit", async () => {
    let version = 0;
    let shouldFail = false;

    const swrCache = Cache.read({
      name: "player-swr",
      schema: PlayerSchema,
      key: (tag: string) => tag,
      ttl: Duration.millis(100),
      staleTtl: Duration.seconds(10),
      staleStrategy: "swr",
      read: () =>
        Effect.sync(() => {
          version += 1;

          return { name: "Shelly", trophies: version * 100 };
        }),
    });

    const fallbackCache = Cache.read({
      name: "player-fallback",
      schema: PlayerSchema,
      key: (tag: string) => tag,
      ttl: Duration.millis(100),
      staleTtl: Duration.seconds(10),
      staleStrategy: "revalidate-on-stale",
      serveStaleOnError: () => true,
      read: () =>
        Effect.gen(function* () {
          if (shouldFail) {
            return yield* new FetchFailedError({ reason: "api-503" });
          }

          return { name: "Colt", trophies: 500 };
        }),
    });

    const program = Effect.gen(function* () {
      const m1 = yield* swrCache.getWithMeta("p1");
      expect(m1).toEqual({
        value: { name: "Shelly", trophies: 100 },
        source: "miss",
        stale: false,
        fromCache: false,
      });

      const m2 = yield* swrCache.getWithMeta("p1");
      expect(m2).toEqual({
        value: { name: "Shelly", trophies: 100 },
        source: "hit",
        stale: false,
        fromCache: true,
      });

      yield* TestClock.adjust(Duration.millis(150));

      const m3 = yield* swrCache.getWithMeta("p1");
      expect(m3.source).toBe("stale-hit");
      expect(m3.stale).toBe(true);
      expect(m3.fromCache).toBe(true);
      expect(m3.value.trophies).toBe(100);

      const f1 = yield* fallbackCache.getWithMeta("p2");
      expect(f1.source).toBe("miss");
      expect(f1.stale).toBe(false);

      shouldFail = true;
      yield* TestClock.adjust(Duration.millis(150));

      const f2 = yield* fallbackCache.getWithMeta("p2");
      expect(f2).toEqual({
        value: { name: "Colt", trophies: 500 },
        source: "stale-hit",
        stale: true,
        fromCache: true,
      });
    }).pipe(Effect.provide(Layer.merge(CacheDriver.memory(), TestClock.layer())));

    await Effect.runPromise(program);
  });

  it("refresh bypasses cache read, forces live fetch, and writes through", async () => {
    let fetchCount = 0;

    const cache = Cache.read({
      name: "brawl-refresh",
      schema: PlayerSchema,
      key: (tag: string) => tag,
      ttl: Duration.minutes(5),
      read: () =>
        Effect.sync(() => {
          fetchCount += 1;

          return { name: "Spike", trophies: fetchCount * 1000 };
        }),
    });

    const program = Effect.gen(function* () {
      const initial = yield* cache.get("tag1");
      expect(initial.trophies).toBe(1000);

      const cached = yield* cache.get("tag1");
      expect(cached.trophies).toBe(1000);
      expect(fetchCount).toBe(1);

      const bypassed = yield* cache.refresh("tag1");
      expect(bypassed.trophies).toBe(2000);
      expect(fetchCount).toBe(2);

      const afterRefresh = yield* cache.get("tag1");
      expect(afterRefresh.trophies).toBe(2000);
      expect(fetchCount).toBe(2);
    }).pipe(Effect.provide(CacheDriver.memory()));

    await Effect.runPromise(program);
  });

  it("peek reads cached values without triggering loader on miss", async () => {
    let loads = 0;

    const cache = Cache.read({
      name: "policy-peek",
      schema: PolicySchema,
      key: (id: string) => id,
      ttl: Duration.seconds(60),
      staleTtl: Duration.seconds(30),
      read: () =>
        Effect.sync(() => {
          loads += 1;

          return { v: 1, allow: true };
        }),
    });

    const program = Effect.gen(function* () {
      const empty = yield* cache.peek("guild-1");
      expect(Option.isNone(empty)).toBe(true);
      expect(loads).toBe(0);

      yield* cache.get("guild-1");
      expect(loads).toBe(1);

      const hit = yield* cache.peek("guild-1");
      expect(Option.isSome(hit)).toBe(true);
      expect(Option.getOrThrow(hit)).toEqual({ v: 1, allow: true });
      expect(loads).toBe(1);
    }).pipe(Effect.provide(CacheDriver.memory()));

    await Effect.runPromise(program);
  });

  it("supports dynamic per-value TTL function with TestClock", async () => {
    let reads = 0;

    const cache = Cache.read({
      name: "guild-flags",
      schema: VerdictSchema,
      key: (id: string) => id,
      ttl: (verdict) =>
        verdict.status === "suspended" ? Duration.seconds(5) : Duration.seconds(60),
      read: (id: string) =>
        Effect.sync(() => {
          reads += 1;

          return { status: id === "bad" ? ("suspended" as const) : ("approved" as const) };
        }),
    });

    const program = Effect.gen(function* () {
      yield* cache.get("bad");
      yield* cache.get("good");
      expect(reads).toBe(2);

      yield* TestClock.adjust(Duration.seconds(10));

      const goodStillCached = yield* cache.peek("good");
      const badExpired = yield* cache.peek("bad");

      expect(Option.isSome(goodStillCached)).toBe(true);
      expect(Option.isNone(badExpired)).toBe(true);
    }).pipe(Effect.provide(Layer.merge(CacheDriver.memory(), TestClock.layer())));

    await Effect.runPromise(program);
  });

  it("fenceWrites drops stale concurrent write-back across Memory and Redis when tag invalidated mid-flight", async () => {
    const runScenario = (layer: Layer.Layer<CacheStore>) =>
      Effect.gen(function* () {
        const started = Deferred.makeUnsafe<void>();
        const release = Deferred.makeUnsafe<void>();
        let dbVersion = 1;

        const cache = Cache.read({
          name: "genesis-flags",
          schema: VerdictSchema,
          key: (guildId: string) => guildId,
          tags: (guildId: string) => [`guild:${guildId}`],
          ttl: Duration.minutes(5),
          fenceWrites: true,
          read: () =>
            Effect.gen(function* () {
              const snapshot = dbVersion;

              if (snapshot === 1) {
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(release);

                return { status: "approved" as const };
              }

              return { status: "suspended" as const };
            }),
        });

        const racingFiber = yield* Effect.forkChild(cache.get("g1"));
        yield* Deferred.await(started);

        dbVersion = 2;
        yield* Cache.invalidateTag("guild:g1");

        yield* Deferred.succeed(release, undefined);

        const racingResult = yield* Fiber.join(racingFiber);
        expect(racingResult.status).toBe("approved");

        const peekAfterRace = yield* cache.peek("g1");
        expect(Option.isNone(peekAfterRace)).toBe(true);

        const freshAfterRace = yield* cache.get("g1");
        expect(freshAfterRace.status).toBe("suspended");
      }).pipe(Effect.provide(layer));

    await Effect.runPromise(runScenario(CacheDriver.memory()));

    const fakeRedis = makeFakeRedisWithEval();
    await Effect.runPromise(runScenario(CacheDriver.redis(fakeRedis.client)));
  });

  it("compareVersion prevents older version from overwriting newer entry in Memory and Redis", async () => {
    const runScenario = (layer: Layer.Layer<CacheStore>) =>
      Effect.gen(function* () {
        const store = yield* CacheStore;
        const slowStarted = Deferred.makeUnsafe<void>();
        const slowRelease = Deferred.makeUnsafe<void>();
        let nextPolicyVersion = 4;

        const cache = Cache.read({
          name: "policy-store",
          schema: PolicySchema,
          key: (id: string) => id,
          ttl: Duration.minutes(5),
          compareVersion: (policy) => policy.v,
          read: () =>
            Effect.gen(function* () {
              const v = nextPolicyVersion;

              if (v === 4) {
                yield* Deferred.succeed(slowStarted, undefined);
                yield* Deferred.await(slowRelease);

                return { v: 4, allow: true };
              }

              return { v, allow: false };
            }),
        });

        const slowFiber = yield* Effect.forkChild(cache.get("org-1"));
        yield* Deferred.await(slowStarted);

        nextPolicyVersion = 5;
        const newer = yield* cache.refresh("org-1");
        expect(newer).toEqual({ v: 5, allow: false });

        yield* Deferred.succeed(slowRelease, undefined);
        yield* Fiber.join(slowFiber);

        const storedAfterRace = yield* cache.peek("org-1");
        expect(Option.getOrThrow(storedAfterRace)).toEqual({ v: 5, allow: false });

        nextPolicyVersion = 6;
        yield* cache.refresh("org-1");

        const storedAfterBump = yield* cache.peek("org-1");
        expect(Option.getOrThrow(storedAfterBump)).toEqual({ v: 6, allow: false });

        expect(store.setIfNewer).toBeDefined();
      }).pipe(Effect.provide(layer));

    await Effect.runPromise(runScenario(CacheDriver.memory()));

    const fakeRedis = makeFakeRedisWithEval();
    await Effect.runPromise(runScenario(CacheDriver.redis(fakeRedis.client)));

    const noEvalClient: RedisCacheClient = {
      get: async () => null,
      set: async () => "OK",
      del: async () => 0,
    };

    const strictCache = Cache.readStrict({
      name: "strict-policy",
      schema: PolicySchema,
      key: (id: string) => id,
      ttl: Duration.minutes(5),
      compareVersion: (p) => p.v,
      read: () => Effect.succeed({ v: 1, allow: true }),
    });

    const exit = await Effect.runPromiseExit(
      strictCache.get("org-2").pipe(Effect.provide(CacheDriver.redis(noEvalClient))),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("circuit breaker exposes Cache.circuitState ADT, Cache.isCircuitOpen (covering half-open), onStateChange, and onFastFail hooks", async () => {
    const transitions: Array<CacheCircuitBreakerStateChangeEvent> = [];
    const fastFails: Array<CacheCircuitBreakerFastFailEvent> = [];
    const shouldFail = Ref.makeUnsafe(true);
    const probeStarted = Deferred.makeUnsafe<void>();
    const releaseProbe = Deferred.makeUnsafe<void>();
    const holdProbe = Ref.makeUnsafe(false);

    const flakyLayer = Layer.succeed(CacheStore, {
      get: (key) =>
        Effect.gen(function* () {
          const fail = yield* Ref.get(shouldFail);

          if (fail) {
            return yield* new CacheStoreError({
              operation: "get",
              key: Option.some(key),
              reason: "redis-down",
            });
          }

          const shouldHold = yield* Ref.get(holdProbe);

          if (shouldHold) {
            yield* Deferred.succeed(probeStarted, undefined);
            yield* Deferred.await(releaseProbe);
          }

          return Option.none<string>();
        }),
      set: () => Effect.void,
      delete: () => Effect.void,
      invalidateTag: () => Effect.void,
    });

    const cbLayer = CacheDriver.withCircuitBreaker(flakyLayer, {
      failureThreshold: 1,
      cooldown: Duration.seconds(10),
      onStateChange: (ev) =>
        Effect.sync(() => {
          transitions.push(ev);
        }),
      onFastFail: (ev) =>
        Effect.sync(() => {
          fastFails.push(ev);
        }),
    });

    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      expect(yield* Cache.circuitState).toEqual(CacheCircuitState.Closed());
      expect(yield* Cache.isCircuitOpen).toBe(false);

      yield* Effect.exit(store.get("k1"));
      expect(yield* Cache.circuitState).toEqual(CacheCircuitState.Open({ retryAfterMs: 10_000 }));
      expect(yield* Cache.isCircuitOpen).toBe(true);

      yield* Effect.exit(store.get("k2"));
      expect(fastFails.length).toBe(1);
      expect(fastFails[0]?.state).toEqual(CacheCircuitState.Open({ retryAfterMs: 10_000 }));

      yield* Ref.set(shouldFail, false);
      yield* Ref.set(holdProbe, true);
      yield* TestClock.adjust(Duration.seconds(11));

      expect(yield* Cache.circuitState).toEqual(CacheCircuitState.HalfOpen({ inFlightProbes: 0 }));
      expect(yield* Cache.isCircuitOpen).toBe(true);

      const probeFiber = yield* Effect.forkChild(store.get("k3"));
      yield* Deferred.await(probeStarted);

      expect(yield* Cache.circuitState).toEqual(CacheCircuitState.HalfOpen({ inFlightProbes: 1 }));
      expect(yield* Cache.isCircuitOpen).toBe(true);

      yield* Effect.exit(store.get("k4"));
      expect(fastFails.length).toBe(2);
      expect(fastFails[1]?.state).toEqual(CacheCircuitState.HalfOpen({ inFlightProbes: 1 }));

      yield* Deferred.succeed(releaseProbe, undefined);
      yield* Fiber.await(probeFiber);

      expect(yield* Cache.circuitState).toEqual(CacheCircuitState.Closed());
      expect(yield* Cache.isCircuitOpen).toBe(false);
    }).pipe(Effect.provide(Layer.merge(cbLayer, TestClock.layer())));

    await Effect.runPromise(program);

    const plainState = await Effect.runPromise(
      Cache.circuitState.pipe(Effect.provide(CacheDriver.memory())),
    );

    expect(plainState).toEqual(CacheCircuitState.Closed());

    expect(transitions).toEqual([
      {
        from: CacheCircuitState.Closed(),
        to: CacheCircuitState.Open({ retryAfterMs: 10_000 }),
      },
      {
        from: CacheCircuitState.Open({ retryAfterMs: 0 }),
        to: CacheCircuitState.HalfOpen({ inFlightProbes: 1 }),
      },
      {
        from: CacheCircuitState.HalfOpen({ inFlightProbes: 1 }),
        to: CacheCircuitState.Closed(),
      },
    ]);
  });
});
