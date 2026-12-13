import { Duration, Effect, HashMap, ManagedRuntime, Option, Schema } from "effect";
import { Interaction } from "effecord/model/interaction";
import { RoleId } from "effecord/model/role";
import { Invocation } from "../../src/index.ts";
import {
  RateLimitKey,
  RateLimitPolicyEvaluator,
  RateLimitStore,
  type RateLimitPolicy,
} from "../../src/rate-limit/index.ts";
import { bench, benchAsync, defineSuite } from "../harness.ts";

const decodeRoleId = Schema.decodeUnknownSync(RoleId);
const decodeInteraction = Schema.decodeUnknownSync(Interaction);

const roleIds = Array.from({ length: 20 }, (_, i) =>
  decodeRoleId(String(700000000000000000n + BigInt(i))),
);

const makePolicy = (overrideCount: number): RateLimitPolicy => ({
  scope: "user",
  limit: 5,
  window: Duration.seconds(10),
  overrides: roleIds.slice(0, overrideCount).map((roleId) => ({
    _tag: "Role" as const,
    roleId,
    limit: 20,
    window: Duration.seconds(5),
  })),
});

const policy0 = makePolicy(0);
const policy20 = makePolicy(20);

const sampleInteraction = decodeInteraction({
  id: "200000000000000001",
  application_id: "300000000000000001",
  type: 2,
  token: "bench-token",
  version: 1,
  guild_id: "600000000000000001",
  channel_id: "400000000000000001",
  member: {
    user: {
      id: "100000000000000001",
      username: "tester",
      discriminator: "0",
      avatar: null,
      global_name: null,
    },
    roles: ["700000000000000019", "900000000000000001", "900000000000000002"],
    joined_at: "2025-01-01T00:00:00.000Z",
    deaf: false,
    mute: false,
    flags: 0,
    permissions: "0",
  },
  data: {
    id: "500000000000000001",
    name: "ban",
    type: 1,
  },
});

const sampleInvocation = Invocation.SlashInvocation({
  interaction: sampleInteraction as Extract<typeof sampleInteraction, { readonly type: 2 }>,
  routeKey: "slash:mod:ban",
  commandName: "ban",
  subcommandGroup: Option.none(),
  subcommand: Option.none(),
  options: HashMap.empty(),
  context: Option.none(),
  authorizingIntegrationOwners: Option.none(),
  locale: Option.none(),
  guildLocale: Option.none(),
});

interface RateLimitBenchCtx {
  readonly hotRuntime: ManagedRuntime.ManagedRuntime<RateLimitStore, never>;
  readonly evictRuntime: ManagedRuntime.ManagedRuntime<RateLimitStore, never>;
  counter: number;
}

export const rateLimitSuite = defineSuite<RateLimitBenchCtx>({
  name: "rate-limit",
  setup: async () => {
    const hotRuntime = ManagedRuntime.make(RateLimitStore.memory({ maxCapacity: 10_000 }));
    const evictRuntime = ManagedRuntime.make(RateLimitStore.memory({ maxCapacity: 1_000 }));

    await evictRuntime.runPromise(
      Effect.gen(function* () {
        const store = yield* RateLimitStore;
        for (let i = 0; i < 1_000; i++) {
          yield* store.consume(`seed:${String(i)}`, 5, 60_000);
        }
      }),
    );

    return {
      hotRuntime,
      evictRuntime,
      counter: 0,
    };
  },
  teardown: async (ctx) => {
    await ctx.hotRuntime.dispose();
    await ctx.evictRuntime.dispose();
  },
  cases: [
    benchAsync("RateLimitStore.memory consume (hot key allowed)", (ctx) =>
      ctx.hotRuntime.runPromise(
        Effect.flatMap(RateLimitStore, (store) => store.consume("user:hot", 1_000_000, 60_000)),
      ),
    ),
    benchAsync("RateLimitStore.memory consume (hot key denied)", (ctx) =>
      ctx.hotRuntime.runPromise(
        Effect.flatMap(RateLimitStore, (store) => store.consume("user:denied", 1, 60_000)),
      ),
    ),
    benchAsync("RateLimitStore.memory consume (eviction at cap=1000)", (ctx) => {
      ctx.counter++;
      const key = `burst:${String(ctx.counter)}`;
      return ctx.evictRuntime.runPromise(
        Effect.flatMap(RateLimitStore, (store) => store.consume(key, 5, 60_000)),
      );
    }),
    bench("RateLimitPolicyEvaluator.resolveBudget (0 overrides)", () =>
      RateLimitPolicyEvaluator.resolveBudget(policy0, sampleInvocation)),
    bench("RateLimitPolicyEvaluator.resolveBudget (20 overrides)", () =>
      RateLimitPolicyEvaluator.resolveBudget(policy20, sampleInvocation)),
    bench("RateLimitKey.resolve (guild-user scope)", () =>
      RateLimitKey.resolve(sampleInvocation, { scope: "guild-user" })),
  ],
});
