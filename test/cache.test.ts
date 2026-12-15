import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { Data, Duration, Effect, Exit, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  Cache,
  CacheCodecError,
  CacheDriver,
  CachePlugin,
  CacheStore,
  CacheStoreError,
  type CacheStoreService,
  type RedisCacheClient,
} from "../src/cache/index";
import { Command, Conducord, InitialResponder, InteractionDispatcher } from "../src/index";
import {
  ApplicationCommandType,
  InteractionType,
  type ApplicationCommandInteraction,
} from "effecord/model/interaction";
import { decodeGatewayEvent } from "effecord/model/gateway";
import { Match } from "effect";

class DomainNotFoundError extends Data.TaggedError("DomainNotFoundError")<{
  readonly id: string;
}> {}

class DomainWriteError extends Data.TaggedError("DomainWriteError")<{
  readonly reason: string;
}> {}

interface FakeRedisRecord {
  readonly value: string;
  readonly expiresAt: Option.Option<number>;
}

const makeFakeRedisClient = (options?: {
  readonly includeMget?: boolean;
  readonly includeIncr?: boolean;
}) => {
  const store = new Map<string, FakeRedisRecord>();
  let nowMs = 0;
  let getCalls = 0;
  let mgetCalls = 0;
  let setCalls = 0;
  let delCalls = 0;
  let incrCalls = 0;
  const setTtls: Array<number | undefined> = [];

  const isExpired = (record: FakeRedisRecord): boolean =>
    Option.isSome(record.expiresAt) && nowMs >= record.expiresAt.value;

  const getValue = (key: string): string | null => {
    const record = store.get(key);

    if (record === undefined) {
      return null;
    }

    if (isExpired(record)) {
      store.delete(key);

      return null;
    }

    return record.value;
  };

  const baseClient: RedisCacheClient = {
    get: async (key) => {
      getCalls += 1;

      return getValue(key);
    },

    set: async (key, value, pxOption, ttlMs) => {
      setCalls += 1;
      setTtls.push(pxOption === "PX" ? ttlMs : undefined);

      const expiresAt =
        pxOption === "PX" && ttlMs !== undefined ? Option.some(nowMs + ttlMs) : Option.none();

      store.set(key, { value, expiresAt });

      return "OK";
    },

    del: async (...keys) => {
      delCalls += 1;

      for (const key of keys) {
        store.delete(key);
      }

      return keys.length;
    },
  };

  const withMget: RedisCacheClient =
    options?.includeMget === false
      ? baseClient
      : {
          ...baseClient,
          mget: async (...keys) => {
            mgetCalls += 1;

            return keys.map((key) => getValue(key));
          },
        };

  const client: RedisCacheClient =
    options?.includeIncr === true
      ? {
          ...withMget,
          incr: async (key) => {
            incrCalls += 1;
            const current = getValue(key);
            const next = (current === null ? 0 : Number.parseInt(current, 10)) + 1;
            store.set(key, { value: String(next), expiresAt: Option.none() });

            return next;
          },
        }
      : withMget;

  return {
    client,
    store,
    advanceTime: (ms: number): void => {
      nowMs += ms;
    },
    counts: () => ({ getCalls, mgetCalls, setCalls, delCalls, incrCalls }),
    setTtls,
  };
};

const makeSlashInteraction = (name: string): Effect.Effect<ApplicationCommandInteraction> =>
  decodeGatewayEvent("INTERACTION_CREATE", {
    id: "100000000000000010",
    application_id: "200000000000000020",
    type: InteractionType.enums.ApplicationCommand,
    token: "cache-test-token",
    version: 1,
    data: {
      id: "300000000000000030",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  }).pipe(
    Effect.flatMap((event) =>
      Match.value(event).pipe(
        Match.tag("InteractionCreate", (interactionEvent) =>
          interactionEvent.data.type === InteractionType.enums.ApplicationCommand
            ? Effect.succeed(interactionEvent.data)
            : Effect.die("Expected ApplicationCommand interaction"),
        ),
        Match.orElse(() => Effect.die("Expected InteractionCreate event")),
      ),
    ),
    Effect.orDie,
  );

describe("CacheDriver.memory", () => {
  it("supports get, set, delete, and deterministic TTL expiration via TestClock", async () => {
    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.set("k1", "v1", { ttlMs: Option.some(5_000), tags: [] });
      const hit = yield* store.get("k1");
      expect(hit).toEqual(Option.some("v1"));

      yield* TestClock.adjust(Duration.millis(4_999));
      const stillAlive = yield* store.get("k1");
      expect(stillAlive).toEqual(Option.some("v1"));

      yield* TestClock.adjust(Duration.millis(1));
      const expired = yield* store.get("k1");
      expect(expired).toEqual(Option.none());

      yield* store.set("k2", "v2", { ttlMs: Option.none(), tags: [] });
      yield* store.delete("k2");
      const deleted = yield* store.get("k2");
      expect(deleted).toEqual(Option.none());
    });

    await Effect.runPromise(
      program.pipe(Effect.provide(Layer.merge(TestClock.layer(), CacheDriver.memory()))),
    );
  });

  it("deletes existing entry when set with zero or negative TTL", async () => {
    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.set("k1", "v1", { ttlMs: Option.none(), tags: ["t1"] });
      yield* store.set("k1", "v2", { ttlMs: Option.some(0), tags: ["t1"] });

      const afterZero = yield* store.get("k1");
      expect(afterZero).toEqual(Option.none());
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.memory())));
  });

  it("enforces O(1) LRU maxEntries eviction and handles overwrite at capacity", async () => {
    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.set("a", "1", { ttlMs: Option.none(), tags: ["group"] });
      yield* store.set("b", "2", { ttlMs: Option.none(), tags: ["group"] });

      const readA = yield* store.get("a");
      expect(readA).toEqual(Option.some("1"));

      yield* store.set("a", "1-updated", { ttlMs: Option.none(), tags: ["group"] });
      const readB = yield* store.get("b");
      expect(readB).toEqual(Option.some("2"));

      yield* store.set("c", "3", { ttlMs: Option.none(), tags: [] });
      const evictedA = yield* store.get("a");
      const keptB = yield* store.get("b");
      const keptC = yield* store.get("c");

      expect(evictedA).toEqual(Option.none());
      expect(keptB).toEqual(Option.some("2"));
      expect(keptC).toEqual(Option.some("3"));
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.memory({ maxEntries: 2 }))));
  });

  it("invalidates all entries sharing a tag", async () => {
    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.set("g1:cfg", "a", { ttlMs: Option.none(), tags: ["guild:1", "settings"] });
      yield* store.set("g2:cfg", "b", { ttlMs: Option.none(), tags: ["guild:2", "settings"] });
      yield* store.set("other", "c", { ttlMs: Option.none(), tags: ["other"] });

      yield* store.invalidateTag("settings");

      expect(yield* store.get("g1:cfg")).toEqual(Option.none());
      expect(yield* store.get("g2:cfg")).toEqual(Option.none());
      expect(yield* store.get("other")).toEqual(Option.some("c"));
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.memory())));
  });
});

describe("CacheDriver.redis", () => {
  it("uses O(1) tag-generation epochs, MGET, and zero tag reads for untagged entries", async () => {
    const fake = makeFakeRedisClient({ includeMget: true });

    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.set("untagged", "hello", { ttlMs: Option.some(30_000), tags: [] });
      const beforeUntaggedGet = fake.counts();

      expect(yield* store.get("untagged")).toEqual(Option.some("hello"));
      const afterUntaggedGet = fake.counts();

      expect(afterUntaggedGet.getCalls - beforeUntaggedGet.getCalls).toBe(1);
      expect(afterUntaggedGet.mgetCalls - beforeUntaggedGet.mgetCalls).toBe(0);

      yield* store.set("long", "L", { ttlMs: Option.some(3_600_000), tags: ["settings"] });
      yield* store.set("short", "S", { ttlMs: Option.some(30_000), tags: ["settings"] });

      expect(yield* store.get("long")).toEqual(Option.some("L"));
      expect(yield* store.get("short")).toEqual(Option.some("S"));

      fake.advanceTime(35_000);
      expect(yield* store.get("short")).toEqual(Option.none());
      expect(yield* store.get("long")).toEqual(Option.some("L"));

      yield* store.invalidateTag("settings");
      expect(yield* store.get("long")).toEqual(Option.none());
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.redis(fake.client))));
    expect(fake.setTtls.includes(30_000)).toBe(true);
    expect(fake.setTtls.includes(3_600_000)).toBe(true);
  });

  it("falls back to GET when mget is omitted and recovers from corrupt envelopes", async () => {
    const fake = makeFakeRedisClient({ includeMget: false });

    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.set("cfg", "v1", { ttlMs: Option.none(), tags: ["guild:1"] });
      expect(yield* store.get("cfg")).toEqual(Option.some("v1"));

      yield* store.invalidateTag("guild:1");
      expect(yield* store.get("cfg")).toEqual(Option.none());

      fake.store.set("conducord:cache:entry:corrupt", {
        value: "not-valid-json{",
        expiresAt: Option.none(),
      });

      expect(yield* store.get("corrupt")).toEqual(Option.none());
      expect(fake.store.has("conducord:cache:entry:corrupt")).toBe(false);
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.redis(fake.client))));
  });

  it("maps rejected Redis client calls to CacheStoreError with exact operation and key", async () => {
    const failingClient: RedisCacheClient = {
      get: async () => {
        throw new Error("ECONNREFUSED");
      },
      set: async () => {
        throw new Error("READONLY");
      },
      del: async () => {
        throw new Error("DEL_FAILED");
      },
    };

    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      const getExit = yield* Effect.exit(store.get("player:1"));
      expect(Exit.isFailure(getExit)).toBe(true);

      const err = yield* store.get("player:1").pipe(Effect.flip);
      expect(err).toBeInstanceOf(CacheStoreError);
      expect(err.operation).toBe("get");
      expect(err.key).toEqual(Option.some("player:1"));
      expect(err.reason).toBe("ECONNREFUSED");

      const invErr = yield* store.invalidateTag("settings").pipe(Effect.flip);
      expect(invErr.operation).toBe("invalidateTag");
      expect(invErr.key).toEqual(Option.some("settings"));
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.redis(failingClient))));
  });

  it("uses atomic client.incr for tag-epoch invalidation when available", async () => {
    const fake = makeFakeRedisClient({ includeMget: true, includeIncr: true });

    const program = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.set("guild:1", "v1", { ttlMs: Option.none(), tags: ["settings"] });
      expect(yield* store.get("guild:1")).toEqual(Option.some("v1"));

      yield* store.invalidateTag("settings");
      expect(fake.counts().incrCalls).toBe(1);
      expect(fake.store.get("conducord:cache:tag:settings")?.value).toBe("1");
      expect(yield* store.get("guild:1")).toEqual(Option.none());

      yield* store.set("guild:1", "v2", { ttlMs: Option.none(), tags: ["settings"] });
      expect(yield* store.get("guild:1")).toEqual(Option.some("v2"));

      yield* store.invalidateTag("settings");
      expect(fake.counts().incrCalls).toBe(2);
      expect(fake.store.get("conducord:cache:tag:settings")?.value).toBe("2");
      expect(yield* store.get("guild:1")).toEqual(Option.none());
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.redis(fake.client))));
  });

  it("falls back to distinct UUID tag epochs when client.incr is omitted", async () => {
    const fake = makeFakeRedisClient({ includeMget: true, includeIncr: false });

    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const firstEpoch = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* CacheStore;

        yield* store.set("guild:1", "v1", { ttlMs: Option.none(), tags: ["settings"] });
        yield* store.invalidateTag("settings");
        expect(yield* store.get("guild:1")).toEqual(Option.none());

        return fake.store.get("conducord:cache:tag:settings")?.value ?? "";
      }).pipe(Effect.provide(CacheDriver.redis(fake.client))),
    );

    const secondEpoch = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* CacheStore;

        yield* store.set("guild:1", "v2", { ttlMs: Option.none(), tags: ["settings"] });
        yield* store.invalidateTag("settings");
        expect(yield* store.get("guild:1")).toEqual(Option.none());

        return fake.store.get("conducord:cache:tag:settings")?.value ?? "";
      }).pipe(Effect.provide(CacheDriver.redis(fake.client))),
    );

    expect(fake.counts().incrCalls).toBe(0);
    expect(uuidPattern.test(firstEpoch)).toBe(true);
    expect(uuidPattern.test(secondEpoch)).toBe(true);
    expect(secondEpoch).not.toBe(firstEpoch);
  });
});

describe("Cache.read and Cache.readWrite", () => {
  it("caches successful reads, supports void input, and never caches typed errors", async () => {
    let calls = 0;

    const catalogCache = Cache.read({
      name: "catalog",
      key: () => "all",
      schema: Schema.Array(Schema.String),
      ttl: "1 hour",
      read: () =>
        Effect.sync(() => {
          calls += 1;

          return ["shelly", "colt"];
        }),
    });

    let failNext = true;

    const playerCache = Cache.read({
      name: "player",
      key: (tag: string) => tag,
      schema: Schema.Struct({ tag: Schema.String, trophies: Schema.Finite }),
      ttl: "30 seconds",
      read: (tag: string) =>
        failNext
          ? Effect.fail(new DomainNotFoundError({ id: tag }))
          : Effect.succeed({ tag, trophies: 50_000 }),
    });

    const program = Effect.gen(function* () {
      expect(yield* catalogCache.get()).toEqual(["shelly", "colt"]);
      expect(yield* catalogCache.get()).toEqual(["shelly", "colt"]);
      expect(calls).toBe(1);

      const firstError = yield* playerCache.get("#ABC").pipe(Effect.flip);
      expect(firstError).toBeInstanceOf(DomainNotFoundError);

      failNext = false;
      const recovered = yield* playerCache.get("#ABC");
      expect(recovered).toEqual({ tag: "#ABC", trophies: 50_000 });
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.memory())));
  });

  it("rehydrates Option and DateFromString identically across Memory and Redis", async () => {
    const ProfileSchema = Schema.Struct({
      id: Schema.String,
      nickname: Schema.OptionFromNullOr(Schema.String),
      updatedAt: Schema.DateFromString,
    });

    const sampleDate = new Date("2026-12-09T12:00:00.000Z");

    const makeProfileCache = () => {
      let reads = 0;

      const cache = Cache.read({
        name: "profile",
        key: (id: string) => id,
        schema: ProfileSchema,
        ttl: "5 minutes",
        read: (id: string) =>
          Effect.sync(() => {
            reads += 1;

            return {
              id,
              nickname: Option.some("Darkiee"),
              updatedAt: sampleDate,
            };
          }),
      });

      return { cache, getReads: () => reads };
    };

    const runWithDriver = async (driver: Layer.Layer<CacheStore>) => {
      const { cache, getReads } = makeProfileCache();

      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const first = yield* cache.get("u1");
          const second = yield* cache.get("u1");

          return { first, second };
        }).pipe(Effect.provide(driver)),
      );

      expect(getReads()).toBe(1);
      expect(Option.isOption(result.second.nickname)).toBe(true);
      expect(result.second.nickname).toEqual(Option.some("Darkiee"));
      expect(result.second.updatedAt).toBeInstanceOf(Date);
      expect(result.second.updatedAt.toISOString()).toBe(sampleDate.toISOString());
    };

    await runWithDriver(CacheDriver.memory());
    await runWithDriver(CacheDriver.redis(makeFakeRedisClient().client));
  });

  it("prevents delimiter key collisions and isolates schema versions", async () => {
    const cacheA = Cache.read({
      name: "guild",
      key: (id: string) => id,
      schema: Schema.String,
      read: () => Effect.succeed("from-A"),
    });

    const cacheB = Cache.read({
      name: "guild:config",
      key: (id: string) => id,
      schema: Schema.String,
      read: () => Effect.succeed("from-B"),
    });

    const cacheV1 = Cache.read({
      name: "settings",
      version: "1",
      key: (id: string) => id,
      schema: Schema.String,
      read: () => Effect.succeed("v1-value"),
    });

    const cacheV2 = Cache.read({
      name: "settings",
      version: "2",
      key: (id: string) => id,
      schema: Schema.String,
      read: () => Effect.succeed("v2-value"),
    });

    const program = Effect.gen(function* () {
      expect(yield* cacheA.get("config:1")).toBe("from-A");
      expect(yield* cacheB.get("1")).toBe("from-B");
      expect(yield* cacheV1.get("g1")).toBe("v1-value");
      expect(yield* cacheV2.get("g1")).toBe("v2-value");
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.memory())));
  });

  it("handles decode failures and backend errors according to failOpen mode", async () => {
    const ConfigSchema = Schema.Struct({ prefix: Schema.String });

    const failOpenCache = Cache.read({
      name: "cfg",
      key: (id: string) => id,
      schema: ConfigSchema,
      read: () => Effect.succeed({ prefix: "!" }),
    });

    const strictCache = Cache.readStrict({
      name: "cfg",
      key: (id: string) => id,
      schema: ConfigSchema,
      read: () => Effect.succeed({ prefix: "!" }),
    });

    const decodeProgram = Effect.gen(function* () {
      const store = yield* CacheStore;

      yield* store.set("cfg:g1", JSON.stringify({ prefix: 12345 }), {
        ttlMs: Option.none(),
        tags: [],
      });

      const strictErr = yield* strictCache.get("g1").pipe(Effect.flip);
      expect(strictErr).toBeInstanceOf(CacheCodecError);

      const recovered = yield* failOpenCache.get("g1");
      expect(recovered).toEqual({ prefix: "!" });
    });

    await Effect.runPromise(decodeProgram.pipe(Effect.provide(CacheDriver.memory())));

    const brokenStore: CacheStoreService = {
      get: (key) =>
        Effect.fail(
          new CacheStoreError({ operation: "get", key: Option.some(key), reason: "DOWN" }),
        ),
      set: (key) =>
        Effect.fail(
          new CacheStoreError({ operation: "set", key: Option.some(key), reason: "DOWN" }),
        ),
      delete: (key) =>
        Effect.fail(
          new CacheStoreError({ operation: "delete", key: Option.some(key), reason: "DOWN" }),
        ),
      invalidateTag: (tag) =>
        Effect.fail(
          new CacheStoreError({
            operation: "invalidateTag",
            key: Option.some(tag),
            reason: "DOWN",
          }),
        ),
    };

    const brokenLayer = Layer.succeed(CacheStore, brokenStore);

    const failOpenResult = await Effect.runPromise(
      Effect.gen(function* () {
        const val = yield* failOpenCache.get("g1");
        yield* failOpenCache.invalidate("g1");

        return val;
      }).pipe(Effect.provide(brokenLayer)),
    );

    expect(failOpenResult).toEqual({ prefix: "!" });

    const strictStoreErr = await Effect.runPromise(
      strictCache.get("g1").pipe(Effect.flip, Effect.provide(brokenLayer)),
    );

    expect(strictStoreErr).toBeInstanceOf(CacheStoreError);

    const strictInvalidateErr = await Effect.runPromise(
      strictCache.invalidate("g1").pipe(Effect.flip, Effect.provide(brokenLayer)),
    );

    expect(strictInvalidateErr).toBeInstanceOf(CacheStoreError);
  });

  it("invalidates tags on successful mutate, skips on failed mutate, and supports single-key invalidate", async () => {
    const db = new Map<string, string>([
      ["g1", "!"],
      ["g2", "?"],
    ]);

    let dbReads = 0;

    const configCache = Cache.readWrite({
      name: "server-config",
      key: (guildId: string) => guildId,
      schema: Schema.Struct({ guildId: Schema.String, prefix: Schema.String }),
      ttl: "1 hour",
      tags: (guildId: string) => [`guild:${guildId}:config`, "settings"],
      mutationTags: (input: { readonly guildId: string; readonly prefix: string }) => [
        `guild:${input.guildId}:config`,
      ],
      read: (guildId: string) =>
        Effect.sync(() => {
          dbReads += 1;

          return { guildId, prefix: db.get(guildId) ?? "!" };
        }),
      mutate: (input: { readonly guildId: string; readonly prefix: string }) => {
        if (input.prefix.length === 0) {
          return Effect.fail(new DomainWriteError({ reason: "Empty prefix" }));
        }

        db.set(input.guildId, input.prefix);

        return Effect.succeed({ guildId: input.guildId, prefix: input.prefix });
      },
    });

    const program = Effect.gen(function* () {
      expect(yield* configCache.get("g1")).toEqual({ guildId: "g1", prefix: "!" });
      expect(yield* configCache.get("g2")).toEqual({ guildId: "g2", prefix: "?" });
      expect(dbReads).toBe(2);

      const failedMutation = yield* configCache
        .mutate({ guildId: "g1", prefix: "" })
        .pipe(Effect.flip);

      expect(failedMutation).toBeInstanceOf(DomainWriteError);
      expect(yield* configCache.get("g1")).toEqual({ guildId: "g1", prefix: "!" });
      expect(dbReads).toBe(2);

      const updated = yield* configCache.mutate({ guildId: "g1", prefix: "$" });
      expect(updated).toEqual({ guildId: "g1", prefix: "$" });

      expect(yield* configCache.get("g1")).toEqual({ guildId: "g1", prefix: "$" });
      expect(dbReads).toBe(3);

      expect(yield* configCache.get("g2")).toEqual({ guildId: "g2", prefix: "?" });
      expect(dbReads).toBe(3);

      yield* configCache.invalidate("g2");
      expect(yield* configCache.get("g2")).toEqual({ guildId: "g2", prefix: "?" });
      expect(dbReads).toBe(4);

      yield* Cache.invalidateTags(["settings"]);
      expect(yield* configCache.get("g1")).toEqual({ guildId: "g1", prefix: "$" });
      expect(yield* configCache.get("g2")).toEqual({ guildId: "g2", prefix: "?" });
      expect(dbReads).toBe(6);
    });

    await Effect.runPromise(program.pipe(Effect.provide(CacheDriver.memory())));
  });

  it("continues invalidating remaining tags under failOpen when one tag fails", async () => {
    const invalidated: Array<string> = [];

    const partialFailingStore: CacheStoreService = {
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      delete: () => Effect.void,
      invalidateTag: (tag) => {
        if (tag === "bad-tag") {
          return Effect.fail(
            new CacheStoreError({
              operation: "invalidateTag",
              key: Option.some(tag),
              reason: "TAG_ERR",
            }),
          );
        }

        invalidated.push(tag);

        return Effect.void;
      },
    };

    const rw = Cache.readWrite({
      name: "partial",
      key: () => "k",
      schema: Schema.String,
      read: () => Effect.succeed("v"),
      mutate: () => Effect.succeed("v2"),
      mutationTags: () => ["bad-tag", "good-tag-1", "good-tag-2"],
    });

    const result = await Effect.runPromise(
      rw.mutate().pipe(Effect.provideService(CacheStore, partialFailingStore)),
    );

    expect(result).toBe("v2");
    expect(invalidated).toEqual(["good-tag-1", "good-tag-2"]);
  });
});

describe("CachePlugin.make & edge bundle isolation", () => {
  it("composes into Conducord.make and provides CacheStore to command handlers", async () => {
    let sourceReads = 0;

    const guildConfigCache = Cache.read({
      name: "guild-config",
      key: (id: string) => id,
      schema: Schema.Struct({ prefix: Schema.String }),
      ttl: "1 hour",
      read: () =>
        Effect.sync(() => {
          sourceReads += 1;

          return { prefix: "!" };
        }),
    });

    const configCommand = Command.slash({
      name: "config",
      description: "Read cached guild config",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          const config = yield* guildConfigCache.get("guild-1");
          yield* responder.reply(config.prefix);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [configCommand],
        plugins: [CachePlugin.make()],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);
    const interaction = await Effect.runPromise(makeSlashInteraction("config"));

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* dispatcher.dispatch(interaction);
        yield* dispatcher.dispatch(interaction);
      }).pipe(Effect.provide(app.appLayer)),
    );

    expect(sourceReads).toBe(1);
  });

  it("keeps dist/cache/index.js free of node:* builtins for Cloudflare Workers", async () => {
    const tempDir = await mkdtemp(join(process.cwd(), ".tmp-cache-bundle-"));

    try {
      const entryPath = join(tempDir, "cache-edge-entry.ts");
      const cacheDistPath = join(process.cwd(), "dist", "cache", "index.js");

      await writeFile(
        entryPath,
        `import { Cache, CacheDriver, CachePlugin } from ${JSON.stringify(cacheDistPath)};
export { Cache, CacheDriver, CachePlugin };
`,
      );

      const buildResult = await Bun.build({
        entrypoints: [entryPath],
        target: "browser",
        format: "esm",
        external: ["effect", "effecord"],
      });

      expect(buildResult.success).toBe(true);
      const output = Option.fromUndefinedOr(buildResult.outputs[0]);
      expect(Option.isSome(output)).toBe(true);

      const text = Option.isSome(output) ? await output.value.text() : "";
      expect(text).not.toContain("node:");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
