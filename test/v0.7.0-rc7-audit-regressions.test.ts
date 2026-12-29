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
  Result,
  Schema,
} from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Rpc } from "effect/rpc";
import { ApplicationCommandType, Interaction, InteractionType } from "effecord/model/interaction";
import { UserId } from "effecord/model/user";
import {
  Analytics,
  AnalyticsDriverError,
  AnalyticsDrivers,
  AnalyticsFlushStrategy,
  AnalyticsHmacSecret,
  AnalyticsPlugin,
  AnalyticsPrivacyMode,
} from "../src/analytics/index";
import { hmacSha256Hex, resolveAnalyticsIdentity } from "../src/analytics/service";
import { Cache, CacheDriver, CacheStore } from "../src/cache/index";
import { buildCacheKey, buildCacheKeyPrefix } from "../src/cache/store";
import { EffectClient } from "../src/client/effect";
import { HttpEdge, type RpcContractEntry } from "../src/http/index";
import {
  Command,
  Conducord,
  DeferredResponder,
  InteractionDispatcher,
  type FollowupAdapter,
} from "../src/index";
import { RateLimitPlugin, RateLimitStore } from "../src/rate-limit/index";
import { MOCK_MESSAGE } from "./helpers/mock-message";

class BackendReadError extends Data.TaggedError("BackendReadError")<{
  readonly reason: string;
}> {}

class DeferredHandlerError extends Data.TaggedError("DeferredHandlerError")<{
  readonly reason: string;
}> {}

const TestValueSchema = Schema.Struct({
  value: Schema.Finite,
});

const decodeInteraction = Schema.decodeUnknownSync(Interaction);
const decodeUserId = Schema.decodeSync(UserId);

const RpcRequestBodySchema = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Finite])),
  }),
);

const decodeRpcRequestBody = Schema.decodeUnknownOption(RpcRequestBodySchema);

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

describe("v0.7.0-rc.7 audit regressions", () => {
  it("cache: interrupts coalesced reader fiber when last waiter is interrupted", async () => {
    const started = Deferred.makeUnsafe<void>();
    const interrupted = Ref.makeUnsafe(false);

    const cache = Cache.read({
      name: "fiber-leak-test",
      schema: TestValueSchema,
      key: (id: string) => id,
      ttl: Duration.seconds(30),
      coalesce: true,
      read: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);

          return yield* Effect.never.pipe(
            Effect.onInterrupt(() => Ref.set(interrupted, true)),
            Effect.as({ value: 42 }),
          );
        }),
    });

    const program = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(cache.get("k1"));
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      yield* Effect.sleep(Duration.millis(20));

      return yield* Ref.get(interrupted);
    }).pipe(Effect.provide(CacheDriver.memory()));

    const wasInterrupted = await Effect.runPromise(program);
    expect(wasInterrupted).toBe(true);
  });

  it("cache: per-caller serveStaleOnError isolation during coalesced read", async () => {
    const gate = Deferred.makeUnsafe<void>();
    const readCount = Ref.makeUnsafe(0);
    let failNow = false;

    const started = Deferred.makeUnsafe<void>();

    const cache = Cache.read({
      name: "swr-isolation",
      schema: TestValueSchema,
      key: (id: string) => id,
      ttl: Duration.millis(15),
      staleTtl: Duration.seconds(10),
      staleStrategy: "revalidate-on-stale",
      serveStaleOnError: () => true,
      coalesce: true,
      read: () =>
        Effect.gen(function* () {
          if (!failNow) {
            return { value: 1 };
          }

          yield* Ref.update(readCount, (n) => n + 1);
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(gate);

          return yield* new BackendReadError({ reason: "upstream-down" });
        }),
    });

    const program = Effect.gen(function* () {
      const store = yield* CacheStore;
      const seeded = yield* cache.get("item");
      expect(seeded).toEqual({ value: 1 });
      failNow = true;
      yield* Effect.sleep(Duration.millis(30));

      const staleCaller = yield* Effect.forkChild(cache.get("item"));
      yield* Deferred.await(started);

      yield* store.delete("swr-isolation:item");
      const strictCaller = yield* Effect.forkChild(cache.get("item"));

      yield* Effect.sleep(Duration.millis(15));
      yield* Deferred.succeed(gate, undefined);

      const staleExit = yield* Fiber.await(staleCaller);
      const strictExit = yield* Fiber.await(strictCaller);
      const reads = yield* Ref.get(readCount);

      return { staleExit, strictExit, reads };
    }).pipe(Effect.provide(CacheDriver.memory()));

    const { staleExit, strictExit, reads } = await Effect.runPromise(program);
    expect(reads).toBe(1);
    expect(Exit.isSuccess(staleExit)).toBe(true);

    if (Exit.isSuccess(staleExit)) {
      expect(staleExit.value).toEqual({ value: 1 });
    }

    expect(Exit.isFailure(strictExit)).toBe(true);
  });

  it("cache: onDecodeError defect does not crash read", async () => {
    const cache = Cache.read({
      name: "decode-defect",
      schema: TestValueSchema,
      key: (id: string) => id,
      ttl: Duration.seconds(30),
      onDecodeError: () => {
        throw new Error("callback-boom");
      },
      read: () => Effect.succeed({ value: 99 }),
    });

    const program = Effect.gen(function* () {
      const rawStore = yield* CacheStore;
      yield* rawStore.set("decode-defect:bad", JSON.stringify({ value: "not-a-number" }), {
        ttlMs: Option.some(60_000),
        tags: [],
      });

      return yield* cache.get("bad");
    }).pipe(Effect.provide(CacheDriver.memory()));

    const result = await Effect.runPromise(program);
    expect(result).toEqual({ value: 99 });
  });

  it("cache: versioned cache invalidateAll clears versioned keys consistently", async () => {
    let calls = 0;

    const cache = Cache.read({
      name: "users",
      version: "v2",
      schema: TestValueSchema,
      key: (id: string) => id,
      ttl: Duration.seconds(30),
      read: () =>
        Effect.sync(() => {
          calls += 1;

          return { value: calls };
        }),
    });

    const program = Effect.gen(function* () {
      const first = yield* cache.get("alice");
      const cached = yield* cache.get("alice");
      const key = buildCacheKey("users", "alice", Option.some("v2"));
      const prefix = buildCacheKeyPrefix("users", Option.some("v2"));
      expect(key.startsWith(prefix)).toBe(true);
      yield* cache.invalidate("alice");
      const reloaded = yield* cache.get("alice");

      return { first, cached, reloaded };
    }).pipe(Effect.provide(CacheDriver.memory()));

    const { first, cached, reloaded } = await Effect.runPromise(program);
    expect(first.value).toBe(1);
    expect(cached.value).toBe(1);
    expect(reloaded.value).toBe(2);
  });

  it("cache circuit-breaker: only CacheStoreError trips breaker", async () => {
    const calls = Ref.makeUnsafe(0);

    const program = Effect.gen(function* () {
      const base = yield* CacheStore;

      const failingCustom = Layer.succeed(CacheStore, {
        ...base,
        get: () =>
          Ref.updateAndGet(calls, (n) => n + 1).pipe(
            Effect.flatMap(() => Effect.die(new Error("non-store-defect"))),
          ),
      });

      const cbCtx = yield* Layer.build(
        CacheDriver.withCircuitBreaker(failingCustom, {
          failureThreshold: 1,
          cooldown: Duration.seconds(60),
        }),
      );

      const cbStore = Context.get(cbCtx, CacheStore);

      const first = yield* Effect.exit(cbStore.get("k1"));
      const second = yield* Effect.exit(cbStore.get("k2"));
      const totalCalls = yield* Ref.get(calls);

      return { first, second, totalCalls };
    }).pipe(Effect.scoped, Effect.provide(CacheDriver.memory()));

    const { first, second, totalCalls } = await Effect.runPromise(program);
    expect(Exit.isFailure(first)).toBe(true);
    expect(Exit.isFailure(second)).toBe(true);
    expect(totalCalls).toBe(2);
  });

  it("rate-limit memory store: purgePrefix rejects empty prefix", async () => {
    const program = Effect.gen(function* () {
      const store = yield* RateLimitStore;
      const purge = Option.getOrThrow(Option.fromUndefinedOr(store.purgePrefix));

      return yield* Effect.result(purge(""));
    }).pipe(Effect.provide(RateLimitStore.memory()));

    const res = await Effect.runPromise(program);
    expect(Result.isFailure(res)).toBe(true);

    if (Result.isFailure(res)) {
      expect(res.failure._tag).toBe("RateLimitStoreError");
    }
  });

  it("rate-limit middleware: refunds pre-ack lease when deferred Phase-2 handler fails", async () => {
    const failCounter = Ref.makeUnsafe(0);

    const defCmd = Command.slash({
      name: "refund-def",
      description: "Deferred refund regression",
      ackPolicy: "Defer",
      handler: () =>
        Effect.gen(function* () {
          const n = yield* Ref.updateAndGet(failCounter, (x) => x + 1);

          if (n === 1) {
            return yield* new DeferredHandlerError({ reason: "boom-phase2" });
          }

          const responder = yield* DeferredResponder;
          yield* responder.editReply("ok-after-refund");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [defCmd],
        plugins: [
          RateLimitPlugin.make({
            defaultPolicy: { scope: "user", limit: 1, window: Duration.seconds(60) },
            refundOn: Exit.isFailure,
          }),
        ],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, {
      followupAdapter: () => makeFollowupAdapter(),
      onError: () => Effect.succeed("error"),
      ingressInterceptors: [],
    });

    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const program = Effect.gen(function* () {
      const first = yield* dispatch(makeSlashInteraction("refund-def"));

      if (Option.isSome(first.followup)) {
        yield* first.followup.value;
      }

      const second = yield* dispatch(makeSlashInteraction("refund-def"));

      if (Option.isSome(second.followup)) {
        yield* second.followup.value;
      }

      return {
        firstType: first.body.type,
        secondType: second.body.type,
        calls: yield* Ref.get(failCounter),
      };
    }).pipe(Effect.provide(app.appLayer));

    const result = await Effect.runPromise(program);
    expect(result.firstType).toBe(5);
    expect(result.secondType).toBe(5);
    expect(result.calls).toBe(2);
  });

  it("analytics: wiped Redacted HMAC secret degrades gracefully to Option.none", async () => {
    const wiped = Redacted.make("super-secret-value");
    Redacted.wipeUnsafe(wiped);

    const hash = await Effect.runPromise(hmacSha256Hex(wiped, "user-123"));
    expect(Option.isNone(hash)).toBe(true);
  });

  it("analytics: AnalyticsHmacSecret override omits stale keyVersion and missing keyRing version omits keyVersion", async () => {
    const userId = decodeUserId("123456789012345678");

    const modeWithVersion = AnalyticsPrivacyMode.Hashed({
      hmacSecret: Redacted.make("base-secret"),
      keyVersion: "v1",
      includeDistinctId: true,
      includeGuildId: false,
    });

    const overridden = await Effect.runPromise(
      resolveAnalyticsIdentity(modeWithVersion, Option.some(userId), Option.none()).pipe(
        Effect.provideService(AnalyticsHmacSecret, Redacted.make("override-secret")),
      ),
    );

    expect(overridden._tag).toBe("Hashed");

    if (Predicate.isTagged(overridden, "Hashed")) {
      expect(Option.isSome(overridden.distinctHash)).toBe(true);
      expect(overridden.keyVersion === undefined || Option.isNone(overridden.keyVersion)).toBe(
        true,
      );
    }

    const modeMissingRing = AnalyticsPrivacyMode.Hashed({
      hmacSecret: Redacted.make("base-secret"),
      keyRing: {
        activeVersion: "v-missing",
        keys: { v1: Redacted.make("key-v1") },
      },
      includeDistinctId: true,
      includeGuildId: false,
    });

    const missing = await Effect.runPromise(
      resolveAnalyticsIdentity(modeMissingRing, Option.some(userId), Option.none()),
    );

    expect(missing._tag).toBe("Hashed");

    if (Predicate.isTagged(missing, "Hashed")) {
      expect(Option.isNone(missing.distinctHash)).toBe(true);
      expect(missing.keyVersion === undefined || Option.isNone(missing.keyVersion)).toBe(true);
    }
  });

  it("analytics: purgeSubject hashes raw userId across rotated keys and does not leak raw PII", async () => {
    const purgedIds: Array<string> = [];
    const keyV1 = Redacted.make("secret-v1");
    const keyV2 = Redacted.make("secret-v2");

    const analyticsPlugin = AnalyticsPlugin.make({
      driver: AnalyticsDrivers.callback({
        name: "capture",
        onFlush: () => Effect.void,
        onPurgeSubject: (id) =>
          Effect.sync(() => {
            purgedIds.push(id);
          }),
      }),
      flush: AnalyticsFlushStrategy.PerRequest({}),
      privacy: AnalyticsPrivacyMode.Hashed({
        hmacSecret: keyV1,
        keyRing: {
          activeVersion: "v2",
          keys: { v1: keyV1, v2: keyV2 },
        },
        includeDistinctId: true,
        includeGuildId: false,
      }),
    });

    const program = Effect.gen(function* () {
      const expectedV1 = yield* hmacSha256Hex(keyV1, "raw-user-42");
      const expectedV2 = yield* hmacSha256Hex(keyV2, "raw-user-42");
      yield* Analytics.purgeSubject("raw-user-42");

      const preHashed = Option.getOrThrow(expectedV2);
      yield* Analytics.purgeSubject(preHashed);

      return { expectedV1, expectedV2, preHashed };
    }).pipe(Effect.provide(analyticsPlugin.layer));

    const { expectedV1, expectedV2, preHashed } = await Effect.runPromise(program);
    expect(purgedIds).not.toContain("raw-user-42");
    expect(purgedIds).toContain(Option.getOrThrow(expectedV1));
    expect(purgedIds).toContain(Option.getOrThrow(expectedV2));
    expect(purgedIds.filter((x) => x === preHashed).length).toBe(2);
  });

  it("analytics fanOut: purgeSubject aggregates child driver failures into AnalyticsDriverError", async () => {
    const failingDriver = AnalyticsDrivers.callback({
      name: "broken-driver",
      onFlush: () => Effect.void,
      onPurgeSubject: () =>
        Effect.fail(
          new AnalyticsDriverError({
            driver: "broken-driver",
            operation: "purgeSubject",
            reason: "rate limited Bearer secret_tok_123",
            statusCode: Option.some(429),
            retryable: true,
          }),
        ),
    });

    const mem = AnalyticsDrivers.memory();

    const fanOutLayer = AnalyticsDrivers.fanOut({
      name: "dual",
      drivers: [mem.layer, failingDriver],
    });

    const err = await Effect.runPromise(
      Effect.gen(function* () {
        const reported: Array<AnalyticsDriverError> = [];

        const plugin = AnalyticsPlugin.make({
          driver: fanOutLayer,
          flush: AnalyticsFlushStrategy.PerRequest({}),
          privacy: AnalyticsPrivacyMode.Identified({
            includeDistinctId: true,
            includeGuildId: false,
          }),
          onDriverError: (e) =>
            Effect.sync(() => {
              reported.push(e);
            }),
        });

        yield* Analytics.purgeSubject("user-99").pipe(Effect.provide(plugin.layer));

        return reported;
      }),
    );

    expect(err.length).toBe(1);
    expect(err[0]?.operation).toBe("purgeSubject");
    expect(err[0]?.retryable).toBe(true);
    expect(err[0]?.reason).toContain("Bearer [REDACTED]");
    expect(err[0]?.reason).not.toContain("secret_tok_123");
  });

  it("http edge: mismatched basePath returns 404 and fromRuntime handles dispose cleanly", async () => {
    const rawRoute = HttpRouter.route(
      "GET",
      "/ping",
      Effect.succeed(HttpServerResponse.text("pong")),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        rawRoutes: [rawRoute],
        appLayer: Layer.empty,
      }),
    );

    const runtime = ManagedRuntime.make(Layer.empty);

    const edge = HttpEdge.fromRuntime(app, runtime, {
      basePath: "/api/v1/",
      disableLogger: true,
    });

    const okRes = await edge.fetch(new Request("https://example.test/api/v1/ping"));
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("pong");

    const missRes = await edge.fetch(new Request("https://example.test/other/ping"));
    expect(missRes.status).toBe(404);

    await edge.dispose();
    const afterDispose = await edge.fetch(new Request("https://example.test/api/v1/ping"));
    expect(afterDispose.status).toBe(200);
    await edge.dispose();
    await runtime.dispose();
  });

  it("client/effect: nested namespace proxy honors dynamic options and wraps fetch rejection", async () => {
    const PingRpc = Rpc.make("admin.users.ping", {
      payload: Schema.Struct({ id: Schema.String }),
      success: Schema.Struct({ ok: Schema.Boolean }),
    });

    type NestedContract = {
      readonly admin: {
        readonly users: {
          readonly ping: RpcContractEntry<typeof PingRpc>;
        };
      };
    };

    const seenHeaders: Array<string | null> = [];

    const okClient = EffectClient.make<NestedContract>({
      url: "https://rpc.example.test/rpc",
      fetch: async (_input, init) => {
        const headers = new Headers(init?.headers);
        seenHeaders.push(headers.get("x-trace"));
        const rawBody = Predicate.isString(init?.body) ? init.body : "{}";
        const parsed = decodeRpcRequestBody(rawBody);
        const rpcId = Option.isSome(parsed) ? (parsed.value.id ?? 1) : 1;

        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpcId,
            result: { ok: true },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      },
    });

    const scopedUsers = EffectClient.withOptions(okClient.admin.users, {
      headers: { "x-trace": "nested-123" },
    });

    const okResult = await Effect.runPromise(scopedUsers.ping({ id: "u1" }));
    expect(okResult).toEqual({ ok: true });
    expect(seenHeaders).toEqual(["nested-123"]);

    const failingClient = EffectClient.make<NestedContract>({
      url: "https://rpc.example.test/rpc",
      fetch: async () => {
        throw new Error("network-offline");
      },
    });

    const failExit = await Effect.runPromise(
      Effect.result(failingClient.admin.users.ping({ id: "u2" })),
    );

    expect(Result.isFailure(failExit)).toBe(true);

    if (Result.isFailure(failExit)) {
      expect(failExit.failure.kind).toBe("RpcTransportError");

      if (failExit.failure.kind === "RpcTransportError") {
        expect(failExit.failure.status).toBe(0);
      }
    }
  });
});
