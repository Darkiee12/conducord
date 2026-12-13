import {
  Duration,
  Effect,
  Layer,
  Logger,
  ManagedRuntime,
  Option,
  References,
  Schema,
} from "effect";
import { Cache, CacheDriver, CacheStore, type CacheStoreService } from "../../src/cache/index.ts";
import { benchAsync, defineSuite } from "../harness.ts";

const GuildConfigSchema = Schema.Struct({
  guildId: Schema.String,
  prefix: Schema.String,
  modLogChannelId: Schema.OptionFromNullOr(Schema.String),
  welcomeEnabled: Schema.Boolean,
  roles: Schema.Array(Schema.String),
});

type GuildConfig = Schema.Schema.Type<typeof GuildConfigSchema>;

const sampleConfig = (id: string): GuildConfig => ({
  guildId: id,
  prefix: "!",
  modLogChannelId: Option.some("987654321098765432"),
  welcomeEnabled: true,
  roles: ["111111111111111111", "222222222222222222", "333333333333333333"],
});

const guildConfigCache = Cache.read({
  name: "guild-config",
  version: "v1",
  key: (guildId: string) => guildId,
  schema: GuildConfigSchema,
  ttl: Duration.minutes(5),
  tags: (guildId: string) => [`guild:${guildId}`],
  read: (guildId: string) => Effect.succeed(sampleConfig(guildId)),
});

interface CacheBenchCtx {
  readonly warmRuntime: ManagedRuntime.ManagedRuntime<CacheStore, never>;
  readonly capRuntime: ManagedRuntime.ManagedRuntime<CacheStore, never>;
  readonly tagStore: CacheStoreService;
  readonly warmStore: CacheStoreService;
  readonly capStore: CacheStoreService;
  counter: number;
}

const silentLogLayer = Layer.merge(
  Logger.layer([]),
  Layer.succeed(References.MinimumLogLevel, "None"),
);

export const cacheSuite = defineSuite<CacheBenchCtx>({
  name: "cache",
  setup: async () => {
    const warmStore = Effect.runSync(
      Effect.provide(
        Effect.map(CacheStore, (store) => store),
        CacheDriver.memory({ maxEntries: 20_000 }),
      ),
    );
    const capStore = Effect.runSync(
      Effect.provide(
        Effect.map(CacheStore, (store) => store),
        CacheDriver.memory({ maxEntries: 1_000 }),
      ),
    );
    const tagStore = Effect.runSync(
      Effect.provide(
        Effect.map(CacheStore, (store) => store),
        CacheDriver.memory({ maxEntries: 10_000 }),
      ),
    );

    const warmRuntime = ManagedRuntime.make(
      Layer.merge(CacheDriver.memory({ maxEntries: 20_000 }), silentLogLayer),
    );
    const capRuntime = ManagedRuntime.make(
      Layer.merge(CacheDriver.memory({ maxEntries: 1_000 }), silentLogLayer),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        for (let i = 0; i < 10_000; i++) {
          yield* warmStore.set(`k:${String(i)}`, `value-${String(i)}`, {
            ttlMs: Option.some(60_000),
            tags: [],
          });
        }
        for (let i = 0; i < 1_000; i++) {
          yield* capStore.set(`cap:${String(i)}`, `v-${String(i)}`, {
            ttlMs: Option.some(60_000),
            tags: [`bucket:${String(i % 10)}`],
          });
        }
      }),
    );

    await warmRuntime.runPromise(guildConfigCache.get("100000000000000001"));

    return {
      warmRuntime,
      capRuntime,
      tagStore,
      warmStore,
      capStore,
      counter: 0,
    };
  },
  teardown: async (ctx) => {
    await ctx.warmRuntime.dispose();
    await ctx.capRuntime.dispose();
  },
  cases: [
    benchAsync("MemoryCacheStore.get (hit, 10k entries)", (ctx) =>
      Effect.runPromise(ctx.warmStore.get("k:5000")),
    ),
    benchAsync("MemoryCacheStore.set (eviction at maxEntries=1000)", (ctx) => {
      ctx.counter++;
      const idx = ctx.counter;
      return Effect.runPromise(
        ctx.capStore.set(`evict:${String(idx)}`, "payload", {
          ttlMs: Option.some(60_000),
          tags: [`bucket:${String(idx % 10)}`],
        }),
      );
    }),
    benchAsync("MemoryCacheStore.invalidateTag (100 tagged keys)", async (ctx) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          for (let i = 0; i < 100; i++) {
            yield* ctx.tagStore.set(`t100:${String(i)}`, "v", {
              ttlMs: Option.none(),
              tags: ["batch-100"],
            });
          }
          yield* ctx.tagStore.invalidateTag("batch-100");
        }),
      );
    }),
    benchAsync("Cache.read.get (Schema JSON hit)", (ctx) =>
      ctx.warmRuntime.runPromise(guildConfigCache.get("100000000000000001")),
    ),
    benchAsync("Cache.read.get (Schema JSON miss + set)", (ctx) => {
      ctx.counter++;
      return ctx.capRuntime.runPromise(guildConfigCache.get(`miss-${String(ctx.counter)}`));
    }),
  ],
});
