import { describe, expect, it } from "bun:test";
import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { Cache, CacheDriver, type RedisCacheClient } from "../src/cache/index.ts";
import {
  RateLimit,
  RateLimitResult,
  RateLimitStore,
  type RateLimitStoreService,
  type RedisRateLimitClient,
} from "../src/rate-limit/index.ts";

type AssertAcceptsUnknown<T> = unknown extends T ? true : false;

type CacheEvalAcceptsIoredis = AssertAcceptsUnknown<
  Awaited<ReturnType<NonNullable<RedisCacheClient["eval"]>>>
>;

type RateLimitEvalAcceptsIoredis = AssertAcceptsUnknown<
  Awaited<ReturnType<NonNullable<RedisRateLimitClient["eval"]>>>
>;

const VersionEnvelopeSchema = Schema.fromJsonString(
  Schema.Struct({ ver: Schema.optionalKey(Schema.Finite) }),
);

const decodeVersionEnvelope = Schema.decodeOption(VersionEnvelopeSchema);

class IoredisLikeCacheClient {
  private readonly entries = new Map<string, string>();
  public evalCount = 0;

  async get(key: string): Promise<string | null> {
    return this.entries.get(key) ?? null;
  }

  async set(key: string, value: string, _pxOption?: "PX", _ttlMs?: number): Promise<"OK"> {
    this.entries.set(key, value);

    return "OK";
  }

  async del(...keys: ReadonlyArray<string>): Promise<number> {
    let removed = 0;

    for (const key of keys) {
      if (this.entries.delete(key)) {
        removed += 1;
      }
    }

    return removed;
  }

  async mget(...keys: ReadonlyArray<string>): Promise<Array<string | null>> {
    return keys.map((key) => this.entries.get(key) ?? null);
  }

  async incr(key: string): Promise<number> {
    const next = Number(this.entries.get(key) ?? "0") + 1;
    this.entries.set(key, String(next));

    return next;
  }

  async eval(
    script: string,
    numKeys: number,
    ...args: ReadonlyArray<string | number>
  ): Promise<number> {
    this.evalCount += 1;
    const entryKey = String(args[0]);
    const tagKeys = args.slice(1, numKeys).map(String);
    const encoded = String(args[numKeys]);

    if (script.includes("cjson.decode")) {
      const incomingVersion = Number(args[numKeys + 2]);
      const expectedEpochs = args.slice(numKeys + 3).map(String);

      for (let i = 0; i < tagKeys.length; i += 1) {
        const tagKey = tagKeys[i];

        if (tagKey !== undefined && (this.entries.get(tagKey) ?? "0") !== expectedEpochs[i]) {
          return 0;
        }
      }

      const existing = this.entries.get(entryKey);

      if (existing !== undefined) {
        const parsed = decodeVersionEnvelope(existing);

        if (
          Option.isSome(parsed) &&
          parsed.value.ver !== undefined &&
          incomingVersion <= parsed.value.ver
        ) {
          return 0;
        }
      }

      this.entries.set(entryKey, encoded);

      return 1;
    }

    const expectedEpochs = args.slice(numKeys + 2).map(String);

    for (let i = 0; i < tagKeys.length; i += 1) {
      const tagKey = tagKeys[i];

      if (tagKey !== undefined && (this.entries.get(tagKey) ?? "0") !== expectedEpochs[i]) {
        return 0;
      }
    }

    this.entries.set(entryKey, encoded);

    return 1;
  }
}

class IoredisLikeRateLimitClient {
  private readonly strings = new Map<string, { value: string; expiresAt: number }>();
  private readonly hashes = new Map<string, { fields: Map<string, string>; expiresAt: number }>();
  public readonly evalLog: Array<"counter" | "hash-consume" | "hash-refund" | "hash-peek"> = [];
  public nowMs = 10_000;

  async incr(key: string): Promise<number> {
    const existing = this.strings.get(key);

    const next =
      existing !== undefined && existing.expiresAt > this.nowMs ? Number(existing.value) + 1 : 1;

    this.strings.set(key, {
      value: String(next),
      expiresAt:
        existing !== undefined && existing.expiresAt > this.nowMs ? existing.expiresAt : -1,
    });

    return next;
  }

  async pexpire(key: string, milliseconds: number): Promise<number> {
    const existing = this.strings.get(key);

    if (existing !== undefined) {
      existing.expiresAt = this.nowMs + milliseconds;

      return 1;
    }

    return 0;
  }

  async pttl(key: string): Promise<number> {
    const existing = this.strings.get(key);

    if (existing === undefined) {
      return -2;
    }

    if (existing.expiresAt < 0) {
      return -1;
    }

    return Math.max(1, existing.expiresAt - this.nowMs);
  }

  async get(key: string): Promise<string | null> {
    const existing = this.strings.get(key);

    if (existing === undefined || (existing.expiresAt >= 0 && existing.expiresAt <= this.nowMs)) {
      return null;
    }

    return existing.value;
  }

  async del(key: string): Promise<number> {
    const removedString = this.strings.delete(key) ? 1 : 0;
    const removedHash = this.hashes.delete(key) ? 1 : 0;

    return removedString + removedHash;
  }

  async scan(
    _cursor: string,
    _matchToken: "MATCH",
    match: string,
    _countToken: "COUNT",
    _count: number,
  ): Promise<readonly [string, ReadonlyArray<string>]> {
    const prefix = match.endsWith("*") ? match.slice(0, -1) : match;
    const matched = new Set<string>();

    for (const key of this.strings.keys()) {
      if (key.startsWith(prefix)) {
        matched.add(key);
      }
    }

    for (const key of this.hashes.keys()) {
      if (key.startsWith(prefix)) {
        matched.add(key);
      }
    }

    return ["0", Array.from(matched)];
  }

  async eval(
    script: string,
    _numKeys: number,
    ...args: ReadonlyArray<string>
  ): Promise<number | ReadonlyArray<number>> {
    const key = String(args[0]);

    if (script.includes("HDEL")) {
      this.evalLog.push("hash-refund");

      if (this.strings.has(key) || !this.hashes.has(key)) {
        return 0;
      }

      const entry = this.hashes.get(key);
      const tokenField = `t:${String(args[1])}`;

      if (entry === undefined || !entry.fields.has(tokenField)) {
        return 0;
      }

      entry.fields.delete(tokenField);
      const current = Number(entry.fields.get("c") ?? "0");
      entry.fields.set("c", String(Math.max(0, current - 1)));

      return 1;
    }

    if (script.includes("local raw = nil")) {
      this.evalLog.push("hash-peek");
      const hashEntry = this.hashes.get(key);

      if (hashEntry !== undefined && hashEntry.expiresAt > this.nowMs) {
        return [Number(hashEntry.fields.get("c") ?? "0"), hashEntry.expiresAt - this.nowMs];
      }

      const strEntry = this.strings.get(key);

      if (strEntry !== undefined && strEntry.expiresAt > this.nowMs) {
        return [Number(strEntry.value), strEntry.expiresAt - this.nowMs];
      }

      return [0, -2];
    }

    if (script.includes("HINCRBY")) {
      this.evalLog.push("hash-consume");
      const windowMs = Number(args[1]);
      const limit = Number(args[2]);
      const tokenField = `t:${String(args[3])}`;
      let entry = this.hashes.get(key);

      if (entry === undefined || entry.expiresAt <= this.nowMs) {
        entry = { fields: new Map(), expiresAt: this.nowMs + windowMs };
        this.hashes.set(key, entry);
      }

      const current = Number(entry.fields.get("c") ?? "0");
      const ttl = Math.max(1, entry.expiresAt - this.nowMs);

      if (current >= limit) {
        return [0, current, ttl];
      }

      const next = current + 1;
      entry.fields.set("c", String(next));
      entry.fields.set(tokenField, "1");

      return [1, next, ttl];
    }

    this.evalLog.push("counter");
    const windowMs = Number(args[1]);
    let entry = this.strings.get(key);

    if (entry === undefined || entry.expiresAt <= this.nowMs) {
      entry = { value: "1", expiresAt: this.nowMs + windowMs };
      this.strings.set(key, entry);

      return [1, windowMs];
    }

    const next = Number(entry.value) + 1;
    entry.value = String(next);

    return [next, Math.max(1, entry.expiresAt - this.nowMs)];
  }
}

describe("v0.7.0-rc.9 DX improvements", () => {
  it("accepts ioredis-shaped eval returning Promise<unknown> and preserves client this-binding", async () => {
    const cacheEvalOk: CacheEvalAcceptsIoredis = true;
    const rateLimitEvalOk: RateLimitEvalAcceptsIoredis = true;
    expect(cacheEvalOk).toBe(true);
    expect(rateLimitEvalOk).toBe(true);

    const client = new IoredisLikeCacheClient();
    let version = 2;

    const profileCache = Cache.read({
      name: "ioredis-profile",
      schema: Schema.Struct({ id: Schema.String, version: Schema.Finite }),
      key: (id: string) => id,
      tags: (id: string) => [`profile:${id}`],
      ttl: "1 minute",
      fenceWrites: true,
      compareVersion: (value) => value.version,
      read: (id: string) => Effect.succeed({ id, version }),
    });

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* profileCache.get("u1");
        yield* Cache.invalidateTag("profile:u1");
        version = 3;
        const second = yield* profileCache.get("u1");

        return { first, second };
      }).pipe(Effect.provide(CacheDriver.redis(client))),
    );

    expect(result.first.version).toBe(2);
    expect(result.second.version).toBe(3);
    expect(client.evalCount).toBe(2);
  });

  it("supports per-bucket counter vs refundable mode on one shared Redis RateLimitStore", async () => {
    const client = new IoredisLikeRateLimitClient();

    const program = Effect.gen(function* () {
      const authRes = yield* RateLimit.check("auth:login:1.2.3.4", {
        window: "1 minute",
        limit: 5,
      });

      const cmdRes = yield* RateLimit.check("cmd:heavy:u1", {
        window: "30 seconds",
        limit: 1,
        mode: "refundable",
      });

      const cmdBlocked = yield* RateLimit.check("cmd:heavy:u1", {
        window: "30 seconds",
        limit: 1,
        mode: "refundable",
      });

      const authPeek = yield* RateLimit.peek("auth:login:1.2.3.4", 5, { mode: "counter" });
      const cmdPeek = yield* RateLimit.peek("cmd:heavy:u1", 1, { mode: "refundable" });

      const wrongKeyRefund = yield* RateLimit.refund("auth:login:1.2.3.4", "bogus-token");

      const refunded =
        RateLimitResult.$is("Allowed")(cmdRes) && cmdRes.leaseToken !== undefined
          ? yield* RateLimit.refund("cmd:heavy:u1", cmdRes.leaseToken)
          : false;

      const cmdAfterRefund = yield* RateLimit.check("cmd:heavy:u1", {
        window: "30 seconds",
        limit: 1,
        mode: "refundable",
      });

      const purged = yield* RateLimit.purgePrefix("cmd:heavy:");

      return {
        authRes,
        cmdRes,
        cmdBlocked,
        authPeek,
        cmdPeek,
        wrongKeyRefund,
        refunded,
        cmdAfterRefund,
        purged,
      };
    }).pipe(Effect.provide(RateLimitStore.redis(client)));

    const out = await Effect.runPromise(program);

    expect(RateLimitResult.$is("Allowed")(out.authRes)).toBe(true);

    if (RateLimitResult.$is("Allowed")(out.authRes)) {
      expect(out.authRes.leaseToken).toBeUndefined();
    }

    expect(RateLimitResult.$is("Allowed")(out.cmdRes)).toBe(true);

    if (RateLimitResult.$is("Allowed")(out.cmdRes)) {
      expect(out.cmdRes.leaseToken).toBeDefined();
    }

    expect(RateLimitResult.$is("Limited")(out.cmdBlocked)).toBe(true);
    expect(RateLimitResult.$is("Allowed")(out.authPeek)).toBe(true);
    expect(RateLimitResult.$is("Limited")(out.cmdPeek)).toBe(true);
    expect(out.wrongKeyRefund).toBe(false);
    expect(out.refunded).toBe(true);
    expect(RateLimitResult.$is("Allowed")(out.cmdAfterRefund)).toBe(true);
    expect(out.purged).toBe(1);
    expect(client.evalLog).toEqual([
      "counter",
      "hash-consume",
      "hash-consume",
      "hash-peek",
      "hash-refund",
      "hash-refund",
      "hash-consume",
    ]);
  });

  it("keeps RateLimit.httpMiddleware on counter mode even when store has enableRefunds: true", async () => {
    const client = new IoredisLikeRateLimitClient();

    const handler = Effect.succeed(HttpServerResponse.text("ok")).pipe(
      RateLimit.httpMiddleware({
        window: "1 minute",
        limit: 5,
        keyResolver: () => Option.some("client-1"),
      }),
    );

    const request = HttpServerRequest.fromWeb(new Request("https://example.com/api/health"));

    const response = await Effect.runPromise(
      handler.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        Effect.provide(RateLimitStore.redis(client, { enableRefunds: true })),
      ),
    );

    expect(response.status).toBe(200);
    expect(client.evalLog).toEqual(["counter"]);
  });

  it("supports per-bucket refundable mode on default MemoryRateLimitStore and RateLimit.reset", async () => {
    const out = await Effect.runPromise(
      Effect.gen(function* () {
        const plain = yield* RateLimit.check("plain:k", { window: "1 minute", limit: 2 });

        const refundable = yield* RateLimit.check("refund:k", {
          window: "1 minute",
          limit: 1,
          mode: "refundable",
        });

        const refunded =
          RateLimitResult.$is("Allowed")(refundable) && refundable.leaseToken !== undefined
            ? yield* RateLimit.refund("refund:k", refundable.leaseToken)
            : false;

        yield* RateLimit.reset("plain:k");
        const plainAfterReset = yield* RateLimit.peek("plain:k", 2);

        return { plain, refundable, refunded, plainAfterReset };
      }).pipe(Effect.provide(RateLimitStore.memory())),
    );

    expect(RateLimitResult.$is("Allowed")(out.plain)).toBe(true);

    if (RateLimitResult.$is("Allowed")(out.plain)) {
      expect(out.plain.leaseToken).toBeUndefined();
    }

    expect(out.refunded).toBe(true);

    if (RateLimitResult.$is("Allowed")(out.plainAfterReset)) {
      expect(out.plainAfterReset.remaining).toBe(2);
    }
  });

  it("fails with RateLimitStoreError when calling RateLimit.refund or purgePrefix on a minimal store", async () => {
    const minimalStore: RateLimitStoreService = {
      consume: (_key, limit) =>
        Effect.succeed(
          RateLimitResult.Allowed({
            limit,
            remaining: Math.max(0, limit - 1),
            resetAtMs: Date.now() + 1_000,
          }),
        ),
      peek: (_key, limit) =>
        Effect.succeed(
          RateLimitResult.Allowed({
            limit,
            remaining: limit,
            resetAtMs: Date.now() + 1_000,
          }),
        ),
      reset: () => Effect.void,
    };

    const minimalLayer = Layer.succeed(RateLimitStore, minimalStore);

    const refundError = await Effect.runPromise(
      RateLimit.refund("k", "tok").pipe(Effect.flip, Effect.provide(minimalLayer)),
    );

    const purgeError = await Effect.runPromise(
      RateLimit.purgePrefix("u:").pipe(Effect.flip, Effect.provide(minimalLayer)),
    );

    expect(Predicate.isTagged(refundError, "RateLimitStoreError")).toBe(true);
    expect(refundError.operation).toBe("refund");
    expect(Predicate.isTagged(purgeError, "RateLimitStoreError")).toBe(true);
    expect(purgeError.operation).toBe("purgePrefix");
  });
});
