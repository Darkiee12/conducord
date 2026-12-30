# Conducord Plugins, Observability & Full-Stack Reference

All edge-safe plugins (`cache`, `rate-limit`, `tasks`, `analytics`, `observability`, `http`) work on both Cloudflare Workers and Bun/Node VPS. `conducord/prefix` and `conducord/tasks/bullmq` are Node/Bun Gateway-only.

## `conducord/cache` (Edge-Safe)

```ts
import { Effect, Schema } from "effect";
import { Cache, CacheDriver, CachePlugin } from "conducord/cache";

const cachePlugin = CachePlugin.make({
  driver: CacheDriver.memory(), // or CacheDriver.redis(redisClient, { keyPrefix: "bot:cache" })
});

export const guildConfigCache = Cache.readWrite({
  name: "guild-config",
  version: "1",
  key: (guildId: string) => guildId,
  schema: Schema.Struct({ guildId: Schema.String, prefix: Schema.String }),
  ttl: "5 minutes",
  tags: (guildId) => [`guild:${guildId}`],
  read: (guildId) => Effect.succeed({ guildId, prefix: "!" }),
  mutate: (input: { guildId: string; prefix: string }) => Effect.succeed(input),
  mutationTags: (input) => [`guild:${input.guildId}`],
});

// Inside a handler (requires CacheStore from CachePlugin):
const cfg = yield* guildConfigCache.get(guildId);
const updated = yield* guildConfigCache.mutate({ guildId, prefix: "?" });
yield* guildConfigCache.invalidate(guildId);
yield* Cache.invalidateTag(`guild:${guildId}`);
```
- `Cache.read` / `Cache.readWrite` fail open by default (falling back to `read` on store/decode errors); use `Cache.readStrict` / `Cache.readWriteStrict` (and `onDecodeError: "fail"`) to surface `CacheStoreError` / `CacheCodecError`.
- **Direct `ioredis` + `node-redis` / `Bun.RedisClient` Adapters**: `RedisCacheClient.eval` accepts `Promise<unknown>` (decoded internally via `Schema`) and preserves `this`-binding on optional methods, so `ioredis` instances pass directly to `CacheDriver.redis(redis, { keyPrefix })`. For `node-redis` (`redis` v4/v5) or Bun's built-in `Bun.RedisClient`, wrap with `CacheDriver.fromNodeRedis(client)` or `CacheDriver.fromBunRedis(client)`.
- **Rich Read Primitives & Dynamic TTL**: Every `ReadCache` exposes `get(k)`, `getWithMeta(k)` (`{ value, source: "hit" | "stale-hit" | "miss", stale, fromCache }`), `peek(k)` (read-only, never invokes `read`), `refresh(k)` (bypasses cache read, cancels in-flight write-backs, fetches live, writes through), and `invalidate(k)`. `ttl` accepts either `Duration.Input` or `(value: A) => Duration.Input` for per-value/jittered TTLs.
- **Concurrency Fencing**: Set `fenceWrites: true` for tag-epoch read fencing (captures tag epochs before `read` and silently drops racing stale write-backs via atomic Redis Lua `EVAL`), and/or `compareVersion: (value: A) => number` for atomic `setIfNewer` monotonic version checks.
- **Singleflight, SWR, `onDecodeError` & Circuit Breaker**: `Cache.read` / `Cache.readWrite` support `coalesce: true`, `staleTtl` + `staleStrategy?: "swr" | "revalidate-on-stale"` + `serveStaleOnError?: (e) => boolean`, and `onDecodeError?: "evict-and-reload" | "fail" | ((e: CacheCodecError) => Effect<void>)`. Wrap any driver layer with `CacheDriver.withCircuitBreaker(driverLayer, { failureThreshold, cooldown, halfOpenMaxProbes?, onStateChange?: ({ from, to }) => Effect<void>, onFastFail?: ({ operation, state }) => Effect<void> })`. Inspect breaker health via `Cache.circuitState` (`CacheCircuitState.$match(state, { Closed, Open, HalfOpen })`) and `Cache.isCircuitOpen` (`true` in both `Open` and `HalfOpen`). Full guide: `website/src/content/docs/plugins/cache.mdx`.
- **Multiple `CacheStore` Instances**: Scope distinct `CacheStore` layers (e.g. a circuit-broken `genesis:v1` store and an unbroken `brawl:v1` store) into dedicated Effect services using `Layer.provide(StoreLayer)` + `Effect.provideService(CacheStore, store)` to avoid service tag collisions.

## `conducord/rate-limit` (Edge-Safe)

```ts
import {
  RateLimit,
  RateLimitPlugin,
  RateLimitStore,
  extractHttpClientKey,
} from "conducord/rate-limit";

const rateLimitPlugin = RateLimitPlugin.make({
  // Memory store or Redis store (atomic Lua EVAL when client.eval is provided,
  // with safe INCR/PEXPIRE/PTTL fallback otherwise):
  store: RateLimitStore.memory(), // or RateLimitStore.redis(redisClient, { keyPrefix: "bot:rl" })
});

// Per-route Discord middleware (pre-ack, fails with GuardError):
const guard = RateLimit.guard({
  name: "expensive-op",
  scope: "user", // "guild-user" | "user" | "channel" | "channel-user" | "guild" | "global"
  limit: 3,
  window: "30 seconds",
});

// HTTP edge middleware (secure-by-default trustProxy: "none"):
const httpLimit = RateLimit.httpMiddleware({
  limit: 60,
  window: "1 minute",
  trustProxy: "cloudflare", // "none" | "cloudflare" | "x-forwarded-for" | "x-real-ip"
  // trustedProxyHops: 1, // used when trustProxy === "x-forwarded-for"
});
```
- **Fixed-Window Semantics & Redis Client Support**: `RateLimitStore.memory` and `RateLimitStore.redis` use fixed-window counters (`PEXPIRE` on first hit — multi-hit buckets can observe up to 2× burst across window boundaries). `RedisRateLimitClient.eval` and `scan(cursor, "MATCH", match, "COUNT", count)` match `ioredis` directly (decoded internally via `Schema`), and `RateLimitStore.fromNodeRedis(client)` / `RateLimitStore.fromBunRedis(client)` adapt `node-redis` and `Bun.RedisClient` with zero extra dependencies.
- **Per-Bucket `mode: "counter" | "refundable"` on a Shared Store**: One shared `RateLimitStore` serves both fast plain `INCR` counters (`mode: "counter"`, default for `RateLimit.httpMiddleware`, `RateLimit.check`, and non-refund guards) and Cluster-safe single-Hash lease-token buckets (`mode: "refundable"`, automatically requested by `RateLimit.guard({ refundOn })` / `RateLimit.middleware({ refundOn })`, or explicitly via `RateLimit.check(key, { window, limit, mode: "refundable" })`).
- **Ergonomic Namespace Helpers**: `RateLimit.check(key, { window, limit?, keyPrefix?, mode? })`, `RateLimit.peek(key, limit, { mode? })`, `RateLimit.reset(key)`, `RateLimit.refund(key, leaseToken)` (idempotent; fails with `RateLimitStoreError` if unsupported), `RateLimit.purgePrefix(prefix)` (DSAR erasure; fails with `RateLimitStoreError` if unsupported or empty prefix), `RateLimit.headers(result)`, and `extractHttpClientKey(request, { trustProxy?, trustedProxyHops? })` (`"none"` default uses `request.remoteAddress` only).
- **Dynamic `resolvePolicy` & Two-Phase `refundOn`**: `RateLimit.guard` accepts either a static policy or `resolvePolicy: (inv) => Effect<RateLimitDecision, E, R>` (construct via `RateLimitDecision.Bypass()` or `RateLimitDecision.Enforce({ policy })`). Pass `enableRefunds: true` on `RateLimitStore.redis` / `RateLimitStore.memory` and `refundOn: (exit) => boolean` on `RateLimitPlugin.make`, `RateLimit.middleware`, or `RateLimit.guard` to refund leases on matching exits across both `Immediate` and `Defer*` two-phase lifecycles. Full guide: `website/src/content/docs/plugins/rate-limit.mdx`.

## `conducord/tasks` (Edge-Safe) & `conducord/tasks/bullmq` (Node/Bun)

```ts
import { Effect, Schema } from "effect";
import { MemoryTaskDriver, Task, TaskSchedule, TaskScheduler, TasksPlugin } from "conducord/tasks";

export const reminderTask = Task.make({
  name: "send-reminder",
  schema: Schema.Struct({ channelId: Schema.String, text: Schema.String }),
  execute: ({ data }) => Effect.logInfo(`Reminder for ${data.channelId}: ${data.text}`),
});

const tasksPlugin = TasksPlugin.make({
  driver: MemoryTaskDriver.layer(),
  tasks: [reminderTask],
});
// On VPS Gateway when tasks need DiscordRest after Ready: use TasksPlugin.gateway({ driver, tasks })
// On Cloudflare Workers Cron: configure autoStart: false and invoke triggerCron in scheduled()

// Inside a handler (requires TaskScheduler from TasksPlugin):
const scheduler = yield* TaskScheduler;
yield* scheduler.scheduleOnce(
  reminderTask,
  { runAt: new Date(Date.now() + 60_000) },
  { channelId: "123", text: "Standup!" },
);
yield* scheduler.scheduleDelay(
  reminderTask,
  { delay: "5 minutes", jobKey: "standup-123" },
  { channelId: "123", text: "Standup!" },
);
```
- Static cron tasks use `Task.make({ name, schedule: TaskSchedule.Cron({ expression, timezone?, immediate? }), execute })` (there is no `Task.cron` helper). Custom `TaskDriver` implementations receive `TaskDriverStartOptions.concurrency` as `Option.Option<number>`.

### Producer / Worker Split (`Task.spec`, `Task.handler`, `TasksPlugin.producer`, `TaskProducer`)
- Define pure edge-safe task contracts with `Task.spec({ name, schema?, retry?, ... })` and attach worker-only execution via `Task.handler(spec, { execute, prepare? })`.
- Mount `TasksPlugin.producer({ specs: [spec], driver })` in Worker/API processes to provide `TaskProducer` (`scheduleOnce`, `scheduleDelay`, `cancel`, `cancelByKey`, `list`) without calling `driver.start()` or leaking worker-only `R` requirements. `TasksPlugin.make` provides both `TaskScheduler` and `TaskProducer`. Full guide & code snippet: `website/src/content/docs/plugins/tasks.mdx`.

## `conducord/prefix` (Gateway / VPS Only)

Key signatures (watch positional `PrefixOption` args, named `args` record, and `PrefixErrorContext`):

```tsx
import { Effect, Option } from "effect";
import {
  PrefixCommand,
  PrefixGuards,
  PrefixOption,
  PrefixPlugin,
  PrefixResponder,
} from "conducord/prefix";
import { Message } from "conducord/ui";

export const announceCommand = PrefixCommand.make({
  name: "announce",
  aliases: ["say"],
  description: "Broadcast a message",
  args: [
    PrefixOption.boolean("loud", { required: false }),
    PrefixOption.rest("body"),
  ] as const,
  middleware: [PrefixGuards.guildOnly()],
  handler: ({ args: { loud, body } }) =>
    Effect.gen(function* () {
      const responder = yield* PrefixResponder;
      const isLoud = Option.getOrElse(loud, () => false);
      yield* responder.replyUi(<Message content={isLoud ? body.toUpperCase() : body} />);
    }),
});

export const prefixPlugin = PrefixPlugin.make({
  commands: [announceCommand],
  allowMention: true,
  resolvePrefix: (guildId) =>
    Option.isSome(guildId) ? Effect.succeed(["!", "?"]) : Effect.succeed(Option.some("!")),
  onMentionOnly: ({ responder }) => responder.reply("Use `/help` or mention me with a command."),
  onError: (error, context) => {
    const name = Option.match(context.invocation, {
      onNone: () => "unknown",
      onSome: (inv) => inv.commandName,
    });
    return Effect.logWarning(`Prefix command ${name} failed: ${String(error)}`);
  },
});
```
- `PrefixOption`: `string`, `integer`, `number`, `boolean`, `user`, `channel`, `role`, `rest` — all take `(name: string, config?: { required?: boolean; description?: string })`. `rest` must be last.
- `args` in `handler` is a **named record** (`{ loud: Option<boolean>, body: string }`), not a tuple.
- `PrefixGuards`: `guildOnly(msg?)`, `dmOnly(msg?)`, `ownersOnly(idsOrEffect, msg?)`, `deny(...)`.

## `conducord/observability`

```ts
import { Effect, Option } from "effect";
import { Observability, currentTraceId, withCorrelation } from "conducord/observability";

const obsLayer = Observability.layer({
  mode: "prod", // "dev" (pretty console) | "prod" (structured JSON)
  service: "my-bot",
  minLevel: "Info",
});

const tracedEffect = Effect.gen(function* () {
  const traceId = yield* currentTraceId; // Option.Option<string>
  yield* Effect.logInfo(`trace=${Option.getOrElse(traceId, () => "none")}`);
}).pipe(withCorrelation({ feature: "raid" }));
```
- Also exports the decoupled telemetry port (`TelemetrySink`, `TelemetryEvent` [`InteractionCompleted`, `CacheOperation`, `RateLimitChecked`, `TaskExecuted`, `Custom`], `TelemetryRunHandle`, `CurrentTelemetryRun`, `Observability.emitTelemetry`) plus `DEFAULT_REDACT_KEYS` and recursive `redactValue(key: string, value: A, redactedKeys: HashSet.HashSet<string>): string` for custom redaction. Full guide: `website/src/content/docs/operations/observability.mdx`.

## Custom Plugins, `conducord/http` & `conducord/client`

- `Plugin.make({ name, routes?, layer?, middleware?, rpcGroup?, rawRoutes?, daemons?, ingressInterceptors? })`:
  - Use `Layer.scoped` + `Effect.acquireRelease` for resource cleanup.
  - `daemons`: `ReadonlyArray<{ name, startAfter: "boot" | "ready", run }>` forked by `BotRunner` (`"ready"` waits on `ReadinessGate.await`) on the app's shared `Layer.MemoMap` and `Scope`.
  - `Conducord.make({ plugins })` composes plugin layers sequentially left-to-right via `Layer.provideMerge` so later plugins can depend on services from `appLayer` or earlier plugins.
- `Conducord.make` also accepts top-level `daemons` (merged with plugin daemons — no wrapper plugin needed for app-level background loops), `rpcGroup`, `rpcGroups`, `rawRoutes` (`HttpRouter.route("GET", "/path", HttpServerResponse.text(...))` from `conducord/http`), `ingressInterceptors`, and `onError` (auto-routes ephemeral initial reply vs `editReply` and accepts `<Message>...</Message>` or `Ui.make(<Message>...</Message>)` directly without `.pipe(Effect.orDie)`).
- **Layer ordering**: `appLayer` must have `R = never` and runs *before* `DiscordRest` and `plugins`. If a service depends on `DiscordRest` or a plugin service (e.g. `CacheStore`), wrap it in a `Plugin.make({ name, layer })` placed in `plugins` (after any plugin it depends on).
- `HttpEdge.fromApp(builtApp, { publicKey, interactionsPath?, rpcPath?, middleware?, requestLayer?, requestContext?, memoMap? })` (from `conducord/http`) mounts Discord interactions (`/interactions`), app/plugin RPC groups (`/api/rpc`), and `rawRoutes` on one shared `Layer.MemoMap`. `middleware` takes a **single** `HttpEdgeAppMiddleware` function (not an array).
- `HttpEdge.httpFromApp(builtApp, { rpcPath?, basePath?, middleware?, memoMap? })` serves app/plugin RPC groups and `rawRoutes` standalone without Discord interaction verification (stripping `basePath` on segment boundaries).
- `HttpEdge.fromRuntime(builtApp, runtime, { rpcPath?, basePath?, middleware?, routerConfig? })` mounts app/plugin RPC groups and `rawRoutes` onto an existing `ManagedRuntime` without rebuilding `appLayer` or disposing `runtime` on `dispose()`. Full HTTP/RPC/EffectClient guide: `website/src/content/docs/getting-started/runtimes.mdx`.
- `conducord/client/effect` (edge/browser-safe, zero `node:*` and zero `effecord`): `EffectClient.make<RpcContract>(options)`, `EffectClient.fromRequest`, `EffectClient.fromClient`, and `EffectClient.withOptions` return `Effect.Effect<Success, RpcClientFailure<Error>>` with automatic Fiber interruption -> `AbortSignal` cancellation.
- `conducord/client` (zero Effect runtime):
  - `Client.make<RpcContract>({ url, fetch?, headers?, getTraceparent?, credentials?, timeoutMs? })` — pass the generated `RpcContract` from `conducord.api.gen.ts`, or map a manual `RpcGroup` via `{ [R in RpcGroup.Rpcs<typeof MyGroup> as R["_tag"]]: RpcContractEntry<R> }` (`RpcContractEntry` from `conducord/http`).
  - `Client.fromRequest<RpcContract>(request, options)` forwards `cookie`, `authorization`, and `traceparent` headers for SSR.
  - `Client.withOptions(client, { signal?, timeoutMs?, headers? })` derives a scoped proxy; individual RPC calls with payloads also accept `ClientCallOptions` (`{ signal?, timeoutMs?, headers? }`).

## `conducord/analytics` (Edge-Safe)

```ts
import { Effect, Option, Redacted, Schema } from "effect";
import {
  Analytics,
  AnalyticsDrivers,
  AnalyticsEvent,
  AnalyticsFlushStrategy,
  AnalyticsPlugin,
  AnalyticsPrivacyMode,
} from "conducord/analytics";

export const lfgPosted = AnalyticsEvent.define({
  pluginId: "app",
  suffix: "lfg.posted",
  schema: Schema.Struct({ roomId: Schema.String, slots: Schema.Finite }),
});

const analyticsPlugin = AnalyticsPlugin.make({
  driver: AnalyticsDrivers.console({ pretty: true }), // noop | console | callback | fanOut (memory() returns { layer, store } — pass driver: mem.layer)
  privacy: AnalyticsPrivacyMode.Anonymous(), // Anonymous (default) | Hashed({ hmacSecret: Redacted.make(...) }) | Identified
  flush: AnalyticsFlushStrategy.Auto(), // Auto | Buffered({ maxBatchSize?, flushInterval?, maxQueueSize?, dropStrategy? }) | PerRequest({ timeoutMs? })
  // capture: ["slash", "user-menu", "message-menu", "component", "modal"], // add "autocomplete" to opt in
});

// Inside a handler (requires Analytics from AnalyticsPlugin):
const run = yield* Analytics.currentRun;
if (Option.isSome(run)) {
  yield* run.value.setMetadata("room_size", 4);
}
yield* Analytics.track(lfgPosted, { roomId: "r-1", slots: 4 });
yield* Analytics.withNoAnalytics(Analytics.track(lfgPosted, { roomId: "r-2", slots: 1 }));
```
- Place `AnalyticsPlugin.make(...)` first in `Conducord.make({ plugins })` so later plugins see `TelemetrySink`.
- `AnalyticsFlushStrategy.Auto()` activates `Buffered` mode via a `BotRunner` boot daemon (draining queued events on shutdown) and stays in `PerRequest` mode on `WorkerHandler` (flushing via `result.followup` / `waitUntil` and `scheduled()`).
- For `Hashed` privacy on Cloudflare Workers, override the HMAC secret per request via `AnalyticsHmacSecret`, or rotate versioned keys via `keyRing: { activeVersion, keys: Record<string, Redacted.Redacted<string>> }` (alongside `hmacSecret`) on `AnalyticsPrivacyMode.Hashed` and the `AnalyticsHmacKeyRing` service (emitting `keyVersion` on `AnalyticsIdentity.Hashed`).
- `AnalyticsPlugin.make({ filter })` takes an Effect-only `AnalyticsFilter<FilterR>` (`(envelope: AnalyticsEnvelope) => Effect.Effect<Option.Option<AnalyticsEnvelope>, never, FilterR>`, capturing `FilterR` in `layerR`; return `Effect.succeedSome(envelope)` or `Effect.succeedNone`).
- **Subject Erasure (DSAR)**: Call `Analytics.purgeSubject(distinctId)` to purge matching envelopes across drivers implementing `purgeSubject` (`AnalyticsDrivers.memory()`, `AnalyticsDrivers.callback({ onPurgeSubject })`, and `AnalyticsDrivers.fanOut`).
- In custom `AnalyticsDrivers.callback` handlers, decode custom events safely with `AnalyticsEvent.decodeOption(lfgPosted, envelope)`.

## `conducord/activity` (Browser / SSR-Safe, Zero Zod)

Effect v4-native Discord Embedded App (Activity) `postMessage` IPC client — zero `zod`, zero `effecord`, zero `node:*`:

```ts
import { Effect } from "effect";
import { Activity, ActivityProxy } from "conducord/activity";

const authorizeFlow = Activity.run(
  { clientId: "YOUR_APP_ID" },
  Effect.gen(function* () {
    const { code } = yield* Activity.authorize({ scope: ["identify", "guilds"], prompt: "none" });
    const url = ActivityProxy.url("/api/auth/activity/token");
    return { code, url };
  }),
);
```

- **Commands (35/35 parity)**: `authorize` (grouped `pkce`), `authenticate`, `requestProxyTicketRefresh`, `openExternalLink`, `openInviteDialog`, `shareLink`, `inviteUserEmbedded`, `openShareMomentDialog`, `openUserProfile`, `initiateImageUpload`, `getContext`, `getChannel` (including optional `voice_states`), `getChannels`, `getChannelPermissions`, `getInstanceConnectedParticipants` (`getActivityInstanceConnectedParticipants`), `getGuild`, `getGuildMember`, `getCurrentUser`, `getCurrentUserGuildMember`, `getRoles`, `getUser`, `getRelationships`, `setActivity(payload, pid?)` + `clearActivity(pid?)`, `setConfig`, `setOrientationLockState` (`"unlocked" | "portrait" | "landscape"`, auto-retries without `grid_lock_state` on `INVALID_PAYLOAD` `4000`), `encourageHardwareAcceleration`, `getPlatformBehaviors`, `userSettingsGetLocale`, `captureLog`, `getEntitlements`, `getSkus`, `startPurchase`, `getQuest`, `getQuestEnrollmentStatus`, `questStartTimer`, plus `Activity.layer`/`Activity.run`, `ready`, `context`, `close`, `sendRaw`, `ActivityPermission` (49-entry bitfield map), `hasActivityPermission`, and O(1) extensible enum ADTs (`Unknown({ code })` / `Unknown({ raw })`).
- **Event Streams (13/13 parity, ref-counted `SUBSCRIBE`/`UNSUBSCRIBE`)**: `Activity.ready` (`READY`) plus `participantsUpdate`, `currentUserUpdate`, `layoutModeUpdate`, `voiceStateUpdate`, `speakingStart`/`speakingStop` (`ActivitySpeakingTarget.Channel` / `Lobby` / `All`), `currentGuildMemberUpdate`, `entitlementCreate`, `thermalStateUpdate`, `relationshipUpdate`, `activityJoin`, `questEnrollmentStatusUpdate`, and generic `Activity.subscribe(event, schema, args?)`.
- **Proxy Helpers**: Pure `ActivityProxy.url(path, opts?)`, pure `ActivityProxy.rewriteUrl(url, mappings, opts?)` (anchored host matching + `{port}` support), and opt-in `Effect.Scope`-managed `ActivityProxy.patchUrlMappings(mappings, config?)` (patches `fetch`, `WebSocket`, `XHR` preserving 2-arg async, and optional `[src]` with `<script>` recreation; SSR no-op; restores descriptors on scope close).
- **Errors** (`Data.TaggedError`): `ActivityNotEmbeddedError`, `ActivityTimeoutError`, `ActivityRpcError`, `ActivityCloseError`, `ActivityDecodeError`.
- **Testing**: `ActivityTransport.memory({ handlers, context })` (`layer`, `emit`, `sentCommands`, `activeSubscriptions`) and `ActivityTransport.test(...)`.

## `conducord/command-tree` (Edge-Safe)
- Full guide & examples: `website/src/content/docs/core/command-tree.mdx`.
- **2-argument programmatic constructors**: `CommandTree.root(name, { description, children, middleware? })`, `CommandTree.group(name, { description, children, middleware? })`, `CommandTree.branch(name, { description, paramMode, sharedOptions?, fastPath?, renderMenu?, invokerOnly?, onParamError?, onError?, children, middleware? })`, `CommandTree.leaf(name, { description, params?, middleware?, handler: ({ invocation, parent, params }) => ... })`. Register with `CommandTreePlugin.make({ trees: [...] })`.
- **`TreeParam` & `TreeShared` (2-arg `(name, config)`)**: `TreeParam.{string,integer,number,boolean,user,role,channel,mentionable,choices,multiChoice,color,attachment}(name, { description, required?, defaultValue?, ... })` (`multiChoice`, `color`, and `attachment` are modal-only; excess config keys fail at compile time) and `sharedOptions: [TreeShared.user(name, { description, required?, defaultValue? }), ...]`.
- **Errors**: `onParamError: (err: TreeParamError) => Effect<TreeErrorResponse, E, R>` (where `TreeErrorResponse` is `{ content: string; ephemeral: true }` or a `UiSerializable` payload) handles all 7 `TreeParamError` tags (`UnknownAction`, `MissingRequired`, `InvalidValue`, `OutOfRange`, `InvalidLength`, `InvalidChoice`, `DraftExpired`); reuse `formatTreeParamErrorMessage(err)` from `"conducord/command-tree"` to avoid duplicating `$match` arms. For domain errors thrown by leaves, pass `onError` directly on `CommandTree.branch` / `CommandTree.defineBranch` (or on an enclosing `_group.ts` — walked inner-to-outer `branch -> _group.ts -> app -> default`).
- **File-based branches (`conducord/config` + `commandTreeCodegen` from `"conducord/command-tree"`)**: Register `codegen: { plugins: [commandTreeCodegen()] }` in `conducord.config.ts` via `defineConfig` from `"conducord/config"` (custom plugins must use `defineCodegenPlugin` from `"conducord/config"` to attach the `CodegenPluginTypeId` brand). In file-based mode, `CommandTree.defineBranch(config)`, `CommandTree.defineSubBranch({ description, middleware? })`, and `branch.leaf(config)` are all **1-argument** (codegen binds names from file/folder names), and leaves always call `branch.leaf(...)` on the `defineBranch` handle (not `defineSubBranch`).
- **Choosing `paramMode`**: Discord forbids opening a modal in response to a modal submit. Use `"autocomplete"` or `"positional"` whenever an `Immediate` leaf opens a custom Discord modal; use `"modal"` for 1–5 param forms, 6+ param wizards, or modal-only params (`multiChoice`, `color`, `attachment`).
- **Boot-time precompilation**: `compileCommandTreeBranch` precompiles static 1–5 param modal `UiNode` trees, 6+ param wizard page slices/labels, cascading menu `SelectOption` nodes/placeholders, `fastPath` autocomplete choices, and inline positional/autocomplete tables once at startup; only `custom_id` encoding, visibility filtering, wizard draft prefill overlay, and input decoding run per interaction.
- **Resolving entity IDs (`UserId` → `User`)**: `TreeShared.user` / `TreeParam.user` decode to branded `UserId` (`bigint`). Fetch the full `User` via `DiscordCache.readThrough.getUser(id)` (`effecord/cache`) or `DiscordRest.users.get({ userId: id })` (`effecord/rest`). Only same-interaction submits populate `ctx.invocation.interaction.data.resolved?.users?.[String(id)]`.
- **6+ param modal wizards & `useDraftStore`**: Wire `appLayer: CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(cacheLayer)) (reuse the same `cacheLayer` variable if also passing it to `CachePlugin.make({ driver: cacheLayer })`)` (where `cacheLayer = CacheDriver.memory()` or `CacheDriver.redis(...)`). When `useDraftStore: true`, `__menu__` drafts are scoped per branch path and claimed atomically on modal submit (including 1–5 param forms).
