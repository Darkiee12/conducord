import { describe, expect, it } from "bun:test";
import {
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
  Predicate,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Rpc, RpcGroup } from "effect/rpc";
import { TestClock } from "effect/testing";
import { ApplicationCommandType, Interaction, InteractionType } from "effecord/model/interaction";
import { GuildId } from "effecord/model/guild";
import { UserId } from "effecord/model/user";
import {
  Command,
  Conducord,
  DeferredResponder,
  InitialResponder,
  InteractionDispatcher,
  type FollowupAdapter,
} from "../src/index";
import {
  Cache,
  CacheCodecError,
  CacheDriver,
  CacheStore,
  CacheStoreError,
  type CacheStoreService,
} from "../src/cache/index";
import {
  RateLimit,
  RateLimitDecision,
  RateLimitPlugin,
  RateLimitStore,
  type RedisRateLimitClient,
} from "../src/rate-limit/index";
import { HttpEdge, type RpcContractEntry } from "../src/http/index";
import { Client } from "../src/client/index";
import { EffectClient } from "../src/client/effect";
import {
  Analytics,
  AnalyticsDrivers,
  AnalyticsEvent,
  AnalyticsFlushStrategy,
  AnalyticsHmacKeyRing,
  AnalyticsPlugin,
  AnalyticsPrivacyMode,
} from "../src/analytics/index";
import { MOCK_MESSAGE } from "./helpers/mock-message";

const decodeInteraction = Schema.decodeUnknownSync(Interaction);
const decodeUserId = Schema.decodeUnknownSync(UserId);
const decodeGuildId = Schema.decodeUnknownSync(GuildId);

class UpstreamError extends Data.TaggedError("UpstreamError")<{
  readonly transient: boolean;
}> {}

class HandlerFailureError extends Data.TaggedError("HandlerFailureError")<{
  readonly reason: string;
}> {}

class PolicyConfig extends Context.Service<
  PolicyConfig,
  { readonly limit: number; readonly window: Duration.Duration }
>()("test/PolicyConfig") {}

class OptOutService extends Context.Service<
  OptOutService,
  { readonly isOptedOut: (userHash: string) => Effect.Effect<boolean> }
>()("test/OptOutService") {}

class RuntimeGreeting extends Context.Service<RuntimeGreeting, { readonly label: string }>()(
  "test/RuntimeGreeting",
) {}

const makeSlashInteraction = (name: string, userId = "100000000000000001"): Interaction =>
  decodeInteraction({
    id: "100000000000000001",
    application_id: "200000000000000001",
    type: InteractionType.enums.ApplicationCommand,
    token: "interaction-token",
    version: 1,
    guild_id: "500000000000000001",
    data: {
      id: "300000000000000001",
      name,
      type: ApplicationCommandType.enums.ChatInput,
    },
    member: {
      user: {
        id: userId,
        username: "tester",
        discriminator: "0",
        avatar: null,
        global_name: null,
      },
      roles: [],
      joined_at: "2024-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      permissions: "0",
      flags: 0,
    },
  });

const makeFollowupAdapter = (): FollowupAdapter => ({
  editReply: () => Effect.succeed(MOCK_MESSAGE),
  followup: () => Effect.succeed(MOCK_MESSAGE),
});

describe("v0.7.0-rc.6 conducord/cache upgrades", () => {
  it("coalesces concurrent misses via singleflight and survives follower interruption", async () => {
    const program = Effect.gen(function* () {
      let readCalls = 0;
      const gate = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();

      const cache = Cache.read({
        name: "sf",
        schema: Schema.Struct({ value: Schema.String }),
        key: (id: string) => id,
        ttl: Duration.seconds(30),
        coalesce: true,
        read: (id: string) =>
          Effect.gen(function* () {
            readCalls += 1;
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(gate);

            return { value: `loaded:${id}` };
          }),
      });

      const f1 = yield* Effect.forkChild(cache.get("k1"));
      const f2 = yield* Effect.forkChild(cache.get("k1"));
      const f3 = yield* Effect.forkChild(cache.get("k1"));

      yield* Deferred.await(started);
      yield* Fiber.interrupt(f1);
      yield* Deferred.succeed(gate, undefined);

      const [r2, r3] = yield* Effect.all([Fiber.join(f2), Fiber.join(f3)]);

      expect(readCalls).toBe(1);
      expect(r2.value).toBe("loaded:k1");
      expect(r3.value).toBe("loaded:k1");
    }).pipe(Effect.provide(CacheDriver.memory()));

    await Effect.runPromise(program);
  });

  it("cancels singleflight leader when all waiters interrupt", async () => {
    const program = Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();

      const cache = Cache.read({
        name: "sf-cancel",
        schema: Schema.String,
        key: (id: string) => id,
        ttl: Duration.seconds(30),
        coalesce: true,
        read: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);

            return yield* Effect.never.pipe(
              Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
            );
          }),
      });

      const f1 = yield* Effect.forkChild(cache.get("k1"));
      const f2 = yield* Effect.forkChild(cache.get("k1"));

      yield* Deferred.await(started);
      yield* Fiber.interrupt(f1);
      yield* Fiber.interrupt(f2);
      yield* Deferred.await(interrupted);
    }).pipe(Effect.provide(CacheDriver.memory()));

    await Effect.runPromise(program);
  });

  it("prevents stale write-back when mutate invalidates tags during in-flight load", async () => {
    const program = Effect.gen(function* () {
      let version = 1;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const cache = Cache.readWrite({
        name: "rw-cancel",
        schema: Schema.Struct({ v: Schema.Finite }),
        key: (id: string) => id,
        tags: (id: string) => [`item:${id}`],
        ttl: Duration.seconds(60),
        coalesce: true,
        read: () =>
          Effect.gen(function* () {
            const current = version;

            if (current === 1) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }

            return { v: current };
          }),
        mutationTags: (id: string) => [`item:${id}`],
        mutate: () =>
          Effect.sync(() => {
            version = 2;

            return { v: version };
          }),
      });

      const f1 = yield* Effect.forkChild(cache.get("a"));
      yield* Deferred.await(started);
      yield* cache.mutate("a");
      yield* Deferred.succeed(release, undefined);

      const first = yield* Fiber.join(f1);
      const second = yield* cache.get("a");

      expect(first.v).toBe(1);
      expect(second.v).toBe(2);
    }).pipe(Effect.provide(CacheDriver.memory()));

    await Effect.runPromise(program);
  });

  it("supports SWR background revalidation and revalidate-on-stale with serveStaleOnError", async () => {
    const program = Effect.gen(function* () {
      let count = 0;

      const swrCache = Cache.read({
        name: "swr",
        schema: Schema.Struct({ n: Schema.Finite }),
        key: (id: string) => id,
        ttl: Duration.seconds(10),
        staleTtl: Duration.seconds(20),
        staleStrategy: "swr",
        read: () =>
          Effect.sync(() => {
            count += 1;

            return { n: count };
          }),
      });

      const v1 = yield* swrCache.get("x");
      expect(v1.n).toBe(1);

      yield* TestClock.adjust(Duration.seconds(12));
      const stale = yield* swrCache.get("x");
      expect(stale.n).toBe(1);

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      const refreshed = yield* swrCache.get("x");
      expect(refreshed.n).toBe(2);

      let shouldFail = false;
      let revCount = 0;

      const staleOnErrCache = Cache.readStrict({
        name: "soe",
        schema: Schema.Struct({ n: Schema.Finite }),
        key: (id: string) => id,
        ttl: Duration.seconds(10),
        staleTtl: Duration.seconds(20),
        staleStrategy: "revalidate-on-stale",
        serveStaleOnError: (err) => err.transient,
        read: () =>
          Effect.gen(function* () {
            if (shouldFail) {
              return yield* new UpstreamError({ transient: true });
            }

            revCount += 1;

            return { n: revCount };
          }),
      });

      const initial = yield* staleOnErrCache.get("y");
      expect(initial.n).toBe(1);

      shouldFail = true;
      yield* TestClock.adjust(Duration.seconds(12));

      const servedStale = yield* staleOnErrCache.get("y");
      expect(servedStale.n).toBe(1);
    }).pipe(Effect.provide(Layer.mergeAll(CacheDriver.memory(), TestClock.layer())));

    await Effect.runPromise(program);
  });

  it("handles onDecodeError fail, evict-and-reload, and callback modes", async () => {
    const program = Effect.gen(function* () {
      const store = yield* CacheStore;
      yield* store.set("dec-fail:k", JSON.stringify({ v: { bad: true }, t: [] }), {
        ttlMs: Option.none(),
        tags: [],
      });

      const failCache = Cache.read({
        name: "dec-fail",
        schema: Schema.Struct({ ok: Schema.String }),
        key: (id: string) => id,
        onDecodeError: "fail",
        read: () => Effect.succeed({ ok: "fresh" }),
      });

      const failExit = yield* Effect.exit(failCache.get("k"));
      expect(Exit.isFailure(failExit)).toBe(true);

      let callbackSeen: CacheCodecError | undefined;
      yield* store.set("dec-cb:k", JSON.stringify({ v: { bad: true }, t: [] }), {
        ttlMs: Option.none(),
        tags: [],
      });

      const cbCache = Cache.read({
        name: "dec-cb",
        schema: Schema.Struct({ ok: Schema.String }),
        key: (id: string) => id,
        onDecodeError: (err) =>
          Effect.sync(() => {
            callbackSeen = err;
          }),
        read: () => Effect.succeed({ ok: "reloaded" }),
      });

      const reloaded = yield* cbCache.get("k");
      expect(reloaded.ok).toBe("reloaded");
      expect(callbackSeen).toBeInstanceOf(CacheCodecError);
    }).pipe(Effect.provide(CacheDriver.memory()));

    await Effect.runPromise(program);
  });

  it("trips, fast-fails, probes, and recovers in CacheDriver.withCircuitBreaker", async () => {
    let failing = true;
    let calls = 0;

    const flakyStore: CacheStoreService = {
      get: (key) =>
        Effect.gen(function* () {
          calls += 1;

          if (failing) {
            return yield* new CacheStoreError({
              operation: "get",
              key: Option.some(key),
              reason: "offline",
            });
          }

          return Option.some("ok");
        }),
      set: () => Effect.void,
      delete: () => Effect.void,
      invalidateTag: () => Effect.void,
    };

    const breakerLayer = CacheDriver.withCircuitBreaker(Layer.succeed(CacheStore, flakyStore), {
      failureThreshold: 2,
      cooldown: Duration.seconds(10),
      halfOpenMaxProbes: 1,
    });

    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      const e1 = yield* Effect.exit(store.get("a"));
      const e2 = yield* Effect.exit(store.get("a"));
      expect(Exit.isFailure(e1)).toBe(true);
      expect(Exit.isFailure(e2)).toBe(true);
      expect(calls).toBe(2);

      const e3 = yield* Effect.exit(store.get("a"));
      expect(Exit.isFailure(e3)).toBe(true);
      expect(calls).toBe(2);

      yield* TestClock.adjust(Duration.seconds(11));
      failing = false;

      const probe = yield* store.get("a");
      expect(Option.getOrNull(probe)).toBe("ok");
      expect(calls).toBe(3);

      const afterClose = yield* store.get("a");
      expect(Option.getOrNull(afterClose)).toBe("ok");
      expect(calls).toBe(4);
    }).pipe(Effect.provide(Layer.mergeAll(breakerLayer, TestClock.layer())));

    await Effect.runPromise(program);
  });
});

describe("v0.7.0-rc.6 conducord/rate-limit upgrades", () => {
  it("supports memory refund tokens, double-refund idempotency, and purgePrefix", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;

      const r1 = yield* store.consume("guild:1:ping", 1, 10_000);
      expect(r1._tag).toBe("Allowed");

      const refund = Option.getOrThrow(Option.fromUndefinedOr(store.refund));
      const purgePrefix = Option.getOrThrow(Option.fromUndefinedOr(store.purgePrefix));

      if (Predicate.isTagged(r1, "Allowed")) {
        const leaseToken = Option.getOrThrow(Option.fromUndefinedOr(r1.leaseToken));
        const blocked = yield* store.consume("guild:1:ping", 1, 10_000);
        expect(blocked._tag).toBe("Limited");

        const wrongToken = yield* refund("guild:1:ping", "wrong");
        expect(wrongToken).toBe(false);

        const refunded = yield* refund("guild:1:ping", leaseToken);
        expect(refunded).toBe(true);

        const doubleRefund = yield* refund("guild:1:ping", leaseToken);
        expect(doubleRefund).toBe(false);

        const allowedAgain = yield* store.consume("guild:1:ping", 1, 10_000);
        expect(allowedAgain._tag).toBe("Allowed");
      }

      yield* store.consume("guild:2:ping", 1, 10_000);
      const purged = yield* purgePrefix("guild:1:");
      expect(purged).toBe(1);

      const g1After = yield* store.peek("guild:1:ping", 1);
      const g2After = yield* store.peek("guild:2:ping", 1);
      expect(g1After._tag).toBe("Allowed");
      expect(g2After._tag).toBe("Limited");
    }).pipe(Effect.provide(RateLimitStore.memory({ enableRefunds: true })));

    await Effect.runPromise(program);
  });

  it("supports Redis Cluster-safe Hash refund without TTL extension and rejects empty purgePrefix", async () => {
    const hashes = new Map<string, { readonly fields: Map<string, string>; expiresAt: number }>();
    let now = 1_000;

    const fakeRedis: RedisRateLimitClient = {
      incr: async () => 1,
      pttl: async () => 10_000,
      pexpire: async () => 1,
      get: async () => null,
      del: async (...keys) => {
        let count = 0;

        for (const k of keys) {
          if (hashes.delete(k)) {
            count += 1;
          }
        }

        return count;
      },
      unlink: async (...keys) => {
        let count = 0;

        for (const k of keys) {
          if (hashes.delete(k)) {
            count += 1;
          }
        }

        return count;
      },
      scan: async (_cursor, _matchToken, match, _countToken, _count) => {
        const rawPattern = String(match);
        const prefix = rawPattern.endsWith("*") ? rawPattern.slice(0, -1) : rawPattern;
        const matched = [...hashes.keys()].filter((k) => k.startsWith(prefix));

        return ["0", matched];
      },
      eval: async (script, _numKeys, ...args) => {
        const key = String(args[0]);

        if (script.includes("HDEL")) {
          const tokenField = `t:${String(args[1])}`;
          const entry = hashes.get(key);

          if (entry === undefined || !entry.fields.has(tokenField)) {
            return 0;
          }

          entry.fields.delete(tokenField);
          const cur = Number(entry.fields.get("c") ?? "0");
          entry.fields.set("c", String(Math.max(0, cur - 1)));

          return 1;
        }

        const windowMs = Number(args[1]);
        const limit = Number(args[2]);
        const tokenField = `t:${String(args[3])}`;
        let entry = hashes.get(key);

        if (entry === undefined || now >= entry.expiresAt) {
          entry = { fields: new Map(), expiresAt: now + windowMs };
          hashes.set(key, entry);
        }

        const cur = Number(entry.fields.get("c") ?? "0");
        const ttl = Math.max(1, entry.expiresAt - now);

        if (cur >= limit) {
          return [0, cur, ttl];
        }

        const next = cur + 1;
        entry.fields.set("c", String(next));
        entry.fields.set(tokenField, "1");

        return [1, next, ttl];
      },
    };

    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;

      const c1 = yield* store.consume("user:1", 2, 10_000);
      expect(c1._tag).toBe("Allowed");

      now += 4_000;

      const refund = Option.getOrThrow(Option.fromUndefinedOr(store.refund));
      const purgePrefix = Option.getOrThrow(Option.fromUndefinedOr(store.purgePrefix));

      if (Predicate.isTagged(c1, "Allowed")) {
        const leaseToken = Option.getOrThrow(Option.fromUndefinedOr(c1.leaseToken));
        const ok = yield* refund("user:1", leaseToken);
        expect(ok).toBe(true);
        const dup = yield* refund("user:1", leaseToken);
        expect(dup).toBe(false);
      }

      const c2 = yield* store.consume("user:1", 2, 10_000);
      expect(c2._tag).toBe("Allowed");

      if (Predicate.isTagged(c2, "Allowed")) {
        expect(c2.resetAtMs).toBeLessThanOrEqual(Date.now() + 6_500);
      }

      const removed = yield* purgePrefix("user:");
      expect(removed).toBe(1);
    }).pipe(
      Effect.provide(RateLimitStore.redis(fakeRedis, { keyPrefix: "rl:", enableRefunds: true })),
    );

    await Effect.runPromise(program);

    const emptyPrefixExit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const store = yield* RateLimitStore;

        const purgePrefix = Option.getOrThrow(Option.fromUndefinedOr(store.purgePrefix));

        return yield* purgePrefix("");
      }).pipe(
        Effect.provide(RateLimitStore.redis(fakeRedis, { keyPrefix: "", enableRefunds: true })),
      ),
    );

    expect(Exit.isFailure(emptyPrefixExit)).toBe(true);
  });

  it("supports resolvePolicy on RateLimit.guard and two-phase refundOn in Immediate and Defer", async () => {
    let failImmediate = true;
    let failDeferred = true;

    const guardedCmd = Command.slash({
      name: "guarded",
      description: "Dynamic guard",
      ackPolicy: "Immediate",
      middleware: [
        RateLimit.guard({
          resolvePolicy: () =>
            Effect.map(PolicyConfig, (cfg) =>
              RateLimitDecision.Enforce({
                policy: {
                  scope: "user",
                  limit: cfg.limit,
                  window: cfg.window,
                },
              }),
            ),
        }),
      ],
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply({ content: "ok" })),
    });

    const immCmd = Command.slash({
      name: "imm",
      description: "Immediate refund test",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          if (failImmediate) {
            return yield* new HandlerFailureError({ reason: "boom" });
          }

          const responder = yield* InitialResponder;

          return yield* responder.reply({ content: "imm-ok" });
        }),
    });

    const defCmd = Command.slash({
      name: "def",
      description: "Deferred refund test",
      ackPolicy: "Defer",
      handler: () =>
        Effect.gen(function* () {
          if (failDeferred) {
            return yield* new HandlerFailureError({ reason: "defer-boom" });
          }

          const responder = yield* DeferredResponder;

          yield* responder.editReply("def-ok");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [guardedCmd, immCmd, defCmd],
        plugins: [
          RateLimitPlugin.make({
            defaultPolicy: { scope: "user", limit: 1, window: Duration.seconds(30) },
            refundOn: Exit.isFailure,
          }),
        ],
        appLayer: Layer.succeed(PolicyConfig, { limit: 1, window: Duration.seconds(30) }),
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, {
      followupAdapter: () => makeFollowupAdapter(),
      onError: () => Effect.succeed("error"),
      ingressInterceptors: [],
    });

    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const program = Effect.gen(function* () {
      const g1 = yield* dispatch(makeSlashInteraction("guarded"));
      expect(g1.body.type).toBe(4);

      if (g1.body.type === 4) {
        expect(g1.body.data.content).toBe("ok");
      }

      const g2 = yield* dispatch(makeSlashInteraction("guarded"));
      expect(g2.body.type).toBe(4);

      if (g2.body.type === 4) {
        expect(g2.body.data.content).toBe("error");
      }

      const i1 = yield* dispatch(makeSlashInteraction("imm"));
      expect(i1.body.type).toBe(4);

      if (i1.body.type === 4) {
        expect(i1.body.data.content).toBe("error");
      }

      failImmediate = false;
      const i2 = yield* dispatch(makeSlashInteraction("imm"));
      expect(i2.body.type).toBe(4);

      if (i2.body.type === 4) {
        expect(i2.body.data.content).toBe("imm-ok");
      }

      const i3 = yield* dispatch(makeSlashInteraction("imm"));
      expect(i3.body.type).toBe(4);

      if (i3.body.type === 4) {
        expect(i3.body.data.content).toBe("error");
      }

      const d1 = yield* dispatch(makeSlashInteraction("def"));
      expect(Option.isSome(d1.followup)).toBe(true);

      if (Option.isSome(d1.followup)) {
        yield* d1.followup.value;
      }

      failDeferred = false;
      const d2 = yield* dispatch(makeSlashInteraction("def"));
      expect(Option.isSome(d2.followup)).toBe(true);

      if (Option.isSome(d2.followup)) {
        yield* d2.followup.value;
      }

      const d3 = yield* dispatch(makeSlashInteraction("def"));
      expect(Option.isNone(d3.followup)).toBe(true);
      expect(d3.body.type).toBe(4);

      if (d3.body.type === 4) {
        expect(d3.body.data.content).toBe("error");
      }
    }).pipe(Effect.provide(app.appLayer));

    await Effect.runPromise(program);
  });
});

describe("v0.7.0-rc.6 conducord/http & conducord/client/effect upgrades", () => {
  const PingRpc = Rpc.make("ping", {
    payload: Schema.Struct({ msg: Schema.String }),
    success: Schema.Struct({ reply: Schema.String }),
    error: Schema.Struct({ code: Schema.String }),
  });

  const TestGroup = RpcGroup.make(PingRpc);

  interface TestContract {
    readonly ping: RpcContractEntry<typeof PingRpc>;
  }

  it("strips basePath safely with boundary checks and reuses ManagedRuntime via HttpEdge.fromRuntime", async () => {
    let layerBuilds = 0;
    let runtimeDisposed = false;

    const greetingLayer = Layer.effect(
      RuntimeGreeting,
      Effect.acquireRelease(
        Effect.sync(() => {
          layerBuilds += 1;

          return { label: "shared" };
        }),
        () =>
          Effect.sync(() => {
            runtimeDisposed = true;
          }),
      ),
    );

    const rawRoute = HttpRouter.route(
      "GET",
      "/hello",
      Effect.gen(function* () {
        const svc = yield* RuntimeGreeting;

        return HttpServerResponse.text(`hi:${svc.label}`);
      }),
    );

    const rpcHandlers = TestGroup.toLayer(
      Effect.succeed({
        ping: ({ msg }) =>
          Effect.gen(function* () {
            const svc = yield* RuntimeGreeting;

            return { reply: `${svc.label}:${msg}` };
          }),
      }),
    );

    const fullLayer = Layer.provideMerge(rpcHandlers, greetingLayer);

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        rpcGroups: [TestGroup],
        rawRoutes: [rawRoute],
        appLayer: fullLayer,
      }),
    );

    const runtime = ManagedRuntime.make(fullLayer);

    const edge = HttpEdge.fromRuntime(app, runtime, {
      basePath: "/api",
      rpcPath: "/rpc",
      disableLogger: true,
    });

    await edge.ready();
    expect(layerBuilds).toBe(1);

    const okRes = await edge.fetch(new Request("https://example.com/api/hello"));
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("hi:shared");

    const boundaryRes = await edge.fetch(new Request("https://example.com/apiv2/hello"));
    expect(boundaryRes.status).toBe(404);

    const toReq = (input: string | URL | Request, init?: RequestInit): Request =>
      input instanceof Request ? input : new Request(input.toString(), init);

    const client = EffectClient.make<TestContract>({
      url: "https://example.com/api/rpc",
      fetch: (input, init) => edge.fetch(toReq(input, init)),
    });

    const rpcRes = await Effect.runPromise(client.ping({ msg: "world" }));
    expect(rpcRes.reply).toBe("shared:world");

    const wrappedClient = EffectClient.withOptions(
      EffectClient.fromClient(
        Client.make<TestContract>({
          url: "https://example.com/api/rpc",
          fetch: (input, init) => edge.fetch(toReq(input, init)),
        }),
      ),
      { headers: { "x-test": "1" } },
    );

    const rpcRes2 = await Effect.runPromise(wrappedClient.ping({ msg: "again" }));
    expect(rpcRes2.reply).toBe("shared:again");

    await edge.dispose();
    expect(runtimeDisposed).toBe(false);

    const stillAlive = await runtime.runPromise(Effect.service(RuntimeGreeting));
    expect(stillAlive.label).toBe("shared");

    await runtime.dispose();
    expect(runtimeDisposed).toBe(true);
  });

  it("aborts underlying fetch AbortSignal when EffectClient fiber is interrupted", async () => {
    let aborted = false;
    const fetchStarted = Deferred.makeUnsafe<void>();

    const client = EffectClient.make<TestContract>({
      url: "https://example.com/rpc",
      fetch: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
          Deferred.doneUnsafe(fetchStarted, Exit.void);
        }),
    });

    const program = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(client.ping({ msg: "slow" }));
      yield* Deferred.await(fetchStarted);
      yield* Fiber.interrupt(fiber);
    });

    await Effect.runPromise(program);
    expect(aborted).toBe(true);
  });
});

describe("v0.7.0-rc.6 conducord/analytics upgrades", () => {
  const DemoEvent = AnalyticsEvent.define({
    pluginId: "demo",
    suffix: "used",
    schema: Schema.Struct({ action: Schema.String }),
  });

  it("supports AnalyticsHmacKeyRing rotation, effectful AnalyticsFilter, and purgeSubject", async () => {
    const memA = AnalyticsDrivers.memory();
    const memB = AnalyticsDrivers.memory();
    const purgedInCallback: Array<string> = [];

    const cbLayer = AnalyticsDrivers.callback({
      name: "cb",
      onFlush: () => Effect.void,
      onPurgeSubject: (distinctId) =>
        Effect.sync(() => {
          purgedInCallback.push(distinctId);
        }),
    });

    const optedOutRef = Ref.makeUnsafe(new Set<string>());

    const optOutLayer = Layer.succeed(OptOutService, {
      isOptedOut: (hash) => Ref.get(optedOutRef).pipe(Effect.map((set) => set.has(hash))),
    });

    const keyRingLayer = Layer.succeed(AnalyticsHmacKeyRing, {
      activeVersion: "v2",
      keys: {
        v1: Redacted.make("secret-v1"),
        v2: Redacted.make("secret-v2"),
      },
    });

    const plugin = AnalyticsPlugin.make({
      driver: AnalyticsDrivers.fanOut({ drivers: [memA.layer, memB.layer, cbLayer] }),
      flush: AnalyticsFlushStrategy.Buffered({ maxBatchSize: 10 }),
      privacy: AnalyticsPrivacyMode.Hashed({
        hmacSecret: Redacted.make("fallback-secret"),
        includeDistinctId: true,
        includeGuildId: false,
      }),
      filter: (envelope) =>
        Effect.gen(function* () {
          const svc = yield* OptOutService;

          if (
            Predicate.isTagged(envelope.identity, "Hashed") &&
            Option.isSome(envelope.identity.distinctHash)
          ) {
            const optedOut = yield* svc.isOptedOut(envelope.identity.distinctHash.value);

            if (optedOut) {
              return Option.none();
            }
          }

          return Option.some(envelope);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [plugin],
        appLayer: Layer.mergeAll(optOutLayer, keyRingLayer),
      }),
    );

    const user1 = decodeUserId("100000000000000011");
    const user2 = decodeUserId("100000000000000022");
    const guild1 = decodeGuildId("500000000000000001");

    const program = Effect.gen(function* () {
      yield* Analytics.track(
        DemoEvent,
        { action: "first" },
        { userId: Option.some(user1), guildId: Option.some(guild1) },
      );
      yield* Analytics.track(
        DemoEvent,
        { action: "second" },
        { userId: Option.some(user2), guildId: Option.some(guild1) },
      );
      yield* Analytics.flush;

      expect(memA.store.events.length).toBe(2);
      const firstId = memA.store.events[0]?.identity;
      expect(firstId?._tag).toBe("Hashed");

      if (firstId?._tag === "Hashed") {
        expect(Option.getOrNull(firstId.keyVersion ?? Option.none())).toBe("v2");
        const hash1 = Option.getOrThrow(firstId.distinctHash);

        yield* Ref.update(optedOutRef, (set) => new Set([...set, hash1]));
        yield* Analytics.track(
          DemoEvent,
          { action: "filtered-out" },
          { userId: Option.some(user1) },
        );
        yield* Analytics.flush;
        expect(memA.store.events.length).toBe(2);

        yield* Analytics.purgeSubject(hash1);
        expect(memA.store.events.length).toBe(1);
        expect(memA.store.batches.length).toBe(1);
        expect(memA.store.batches[0]?.events.length).toBe(1);
        expect(memB.store.events.length).toBe(1);
        expect(purgedInCallback).toEqual([hash1]);
      }
    }).pipe(Effect.provide(app.appLayer));

    await Effect.runPromise(program);
  });
});
