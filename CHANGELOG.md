# Changelog

All notable changes to `conducord` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.0] - 2026-12-30

### Added

- **Production Plugin Upgrades (`conducord/cache`, `conducord/rate-limit`, `conducord/analytics`, `conducord/http`, `conducord/client/effect`)**:
  - **`conducord/cache`**: Added singleflight coalescing (`coalesce`), SWR & `revalidate-on-stale` with `serveStaleOnError`, `onDecodeError` policies, `getWithMeta`, `peek`, `refresh`, dynamic per-value `ttl`, tag-epoch read fencing (`fenceWrites`), monotonic version fencing (`compareVersion` / `setIfNewer`), `CacheDriver.withCircuitBreaker` with `CacheCircuitState` ADT (`Closed | Open | HalfOpen`), `Cache.circuitState`, `Cache.isCircuitOpen` (covering `HalfOpen`), `onStateChange` / `onFastFail` hooks, and direct `ioredis` `Promise<unknown>` `eval` + `this`-binding support.
  - **`conducord/rate-limit`**: Added `resolvePolicy` on `RateLimit.guard`, two-phase `refundOn` across `Immediate` and `Defer*` lifecycles, per-bucket `RateLimitConsumeMode` (`"counter" | "refundable"`) on a shared `RateLimitStore`, ergonomic `RateLimit.refund` / `RateLimit.purgePrefix` / `RateLimit.peek` / `RateLimit.reset` helpers, `TYPE`-safe Redis refund/peek Lua scripts, and direct `ioredis` `Promise<unknown>` `eval` support.
  - **`conducord/analytics`**: Added `AnalyticsHmacKeyRing` versioned key rotation, Effect-only `AnalyticsFilter<FilterR>`, and `Analytics.purgeSubject` for DSAR subject erasure.
  - **`conducord/http` & `conducord/client/effect`**: Added `HttpEdge.fromRuntime` (reusing an existing `ManagedRuntime`), segment-boundary `basePath` stripping, and edge/browser-safe `EffectClient` with fiber interruption wired to `AbortSignal`.
- **Treegen Plugins & `conducord/config`**:
  - Added `conducord/config` subpath (`defineConfig`, `defineCodegenPlugin`, `isCodegenPlugin`, `loadProjectConfig`, `ConfigLoadError`) with `CodegenPluginTypeId` Symbol branding for `conducord.config.{ts,mts,mjs,js}` (`routes`, `out`, `entry`, `target`, `syncGuild`, `codegen.plugins`) and `--config` CLI support.
  - Added `CodegenPlugin` host hooks (`claimDirectory`, `emitBotContributions`) in `conducord generate` / `conducord dev`, enforcing depth-2/3 claims, 1:1 claim-to-contribution bijection, collision-free import merging, and atomic temp-file manifest writes.
  - Added `commandTreeCodegen()` in `conducord/command-tree` along with `CommandTree.defineBranch` / `CommandTree.defineSubBranch` for file-based `_branch.ts` hierarchies and automatic manifest wiring, plus cascading multi-level menu navigation (`MenuNav` wire packing within Discord's 100-byte `custom_id` limit).
- **Deep Command Trees (`conducord/command-tree`)**:
  - Added edge-safe `conducord/command-tree` subpath (`CommandTree.root`, `CommandTree.group`, `CommandTree.branch`, `CommandTree.leaf`, `CommandTreePlugin.make`) for arbitrarily structured command hierarchies beyond Discord's 3-level subcommand cap.
  - Precompiled static 1–5 param modal `UiNode` trees, 6+ param wizard page slices/labels, cascading menu `SelectOption` nodes/placeholders, `fastPath` autocomplete choices, and inline positional/autocomplete tables once at branch init (`compileCommandTreeBranch`).
  - Added 2-argument `(name, config)` `TreeParam.*` (`string`, `integer`, `number`, `boolean`, `user`, `role`, `channel`, `mentionable`, `choices`, `multiChoice`, `color`, `attachment`) and `TreeShared.*` builders with compile-time excess-property checks, `VisibilityGuard` filtering, and `TreeParamError` (`UnknownAction`, `MissingRequired`, `InvalidValue`, `OutOfRange`, `InvalidLength`, `InvalidChoice`, `DraftExpired`) with customizable `onParamError`.
  - Added `"positional"`, `"autocomplete"`, and `"modal"` branch modes: stateless 1–5 parameter Modal V2 forms, 6+ parameter multi-modal wizards backed by `CommandTreeDraftStore` / `CommandTreeDraftStoreFromCacheLayer`, `fastPath`, `renderMenu`, and `invokerOnly` protection.
- **Producer-Only Task Specs (`conducord/tasks`)**:
  - Added `Task.spec` (shared name + `Schema` payload contract constraining decoded payloads to `{} | null`), `Task.handler` (worker implementation bound to a spec), `TaskProducer` (`scheduleOnce`, `scheduleDelay`, `scheduleCron`, `cancel`, `cancelByKey`, `syncStaticTasks`, `list`), and `TasksPlugin.producer` so edge Workers can schedule background jobs without importing worker handlers or `BullMQ`.
  - `TasksPlugin.make` now provides both `TaskScheduler` and `TaskProducer`.
- **Route Metadata, Scoped `onError`, and `runtimeLayer` (`conducord`)**:
  - Added typed `RouteMeta` (`RouteMeta.key`, `RouteMeta.entry`), `routeMeta` on `Command.*` / `CommandGroup.*` / `SubcommandGroup.*` with shallow outer-to-inner merge, and `Invocation.meta` / `Invocation.metaOrElse` accessors for declarative middleware policies.
  - Added per-group and per-leaf `onError` handlers with `ctx.fallback()` fallthrough (`leaf -> SubcommandGroup -> CommandGroup -> app -> built-in default`).
  - Added `runtimeLayer` on `Conducord.make` for Gateway/daemon-only services (provided in `BotRunner.make` on the shared `memoMap` and ignored by `HttpEdge`, `WorkerHandler`, and `CommandSync`).
- **Zero-Gateway Command & Action Test Harness (`conducord/testing`)**:
  - Added `TestCommand.execute`, `TestCommand.autocomplete`, and `TestAction.execute` (including modal field simulation) returning typed `TestHarnessResult` with zero Gateway or `node:*` imports.
- **Schema-Decoded Modal Fields (`conducord`)**:
  - Added `ModalField.text({ schema, required? })` for validating and decoding modal submissions directly with Effect v4 `Schema` (failing with `ModalFieldDecodeError`, with typed `ModalFieldDecodeError.is` predicate).

### Changed

- **Effecord `^0.4.2` Upgrade**:
  - Upgraded `effecord` dependency and CLI scaffold templates to `^0.4.2`.
- **Documentation, `llms.txt` & Agent Skill Sync**:
  - Added `website/src/content/docs/core/command-tree.mdx`, updated Starlight guides (`tasks`, `commands`, `middleware`, `events`, `runtimes`, `actions`, `testing`, `responders`), `llms.txt`, `README.md`, and `.agents/skills/conducord/*`, verified by zero-context blind doc audits.

### Fixed

- Hardened treegen & cascading menu reliability: scoped `__menu__` drafts by hashed `baseActionPath`, atomic `claimWizardDraft` with best-effort cleanup on 1–5 param modal submit when `useDraftStore: true`, `DraftExpired` precedence over `InvalidValue`, deferred `selectAction` `DraftExpired` responses, single-segment `MenuNav` role+nodeIdx packing, deterministic code-unit sorting in menu/import codegen, skipping empty nested `_branch.ts` imports, `ssr.external: true` and closed-guard cleanup in Vite HMR, and `watcher.on("error")` reporting for `conducord.config.ts`.
- Hardened `conducord/command-tree` wizard security and correctness: server-side required-parameter validation on `Submit`, draft `ownerId`/`leafPath`/`wizardId`/`status` enforcement on modal submit and button handlers, `Semaphore`-serialized `claim` and warning logs on `CommandTreeDraftStoreFromCacheLayer`, `Schema.BigIntFromString` JSON wire codec for `bigint` IDs, strict non-negative integer parsing on select values, `0..0xffffff` inline `color` range validation, and trimming before non-empty string checks.
- Preserved cooperative fiber interruption in `Task` `executeRaw` (`Cause.hasInterruptsOnly`), added `RuntimeOut` generic parameter to `CommandSync.syncGlobal`/`syncGuild`, switched `Guards.any` to `GuardError.is`, and validated `PermissionFlagSchema` in `conducord/testing` against `effecord` `PermissionFlag` keys.

## [0.6.0] - 2026-12-22

### Added

- **Discord Components v2 New Components (`conducord/ui`, `conducord/bot`, `conducord/lint`, `conducord/testing`)**:
  - Added JSX components, typed nodes, serialization (`src/ui/serialize-v2.ts`), and Oxlint structural/bounds/text-limit rules for `Collapsible`, `CollapsibleItem`, `OverflowMenu`, `OverflowMenuGroup`, `MenuActionItem`, `Thumbnail.size`, and `ColorPicker`.
  - Added `Action.menuItem` routing with branded `MenuItemCustomId`, `Action.link`, component type `26` dispatch, and `ModalField.colorPicker` extraction.

- **Discord Embedded Activities Subpath (`conducord/activity`)**:
  - Added a pure Effect v4-native Discord Embedded App (Activity) `postMessage` IPC client with full **1-to-1 protocol, command (35/35), and event (13/13) parity** against `@discord/embedded-app-sdk` — zero `zod`, zero `effecord` runtime imports, zero `node:*` imports, and SSR-safe by construction.
  - Added `Activity.run` and `Activity.layer` (auto-awaiting `READY` by default) over `ActivityTransport.live` (scoped `message` listener lifecycle, mobile `"null"` origin and `sdk_version >= 250` handshake parity, cross-origin-safe popout window resolution via `Option.liftThrowable`, `TestClock`-compatible timeouts, automatic nonce cleanup on interruption) alongside DOM-free `ActivityTransport.memory` and `ActivityTransport.test` test harnesses.
  - Added all 35 typed tree-shakeable RPC commands using `Schema.encodeKeys` (`Activity.authorize` with grouped `pkce`, `Activity.setActivity(payload, pid?)` + `Activity.clearActivity(pid?)`, branded Discord entity IDs, `Activity.setOrientationLockState` with `"unlocked" | "portrait" | "landscape"` + automatic `INVALID_PAYLOAD` `4000` compat retry, `getChannel` with optional `voice_states`), all 12 ref-counted `Effect.Stream` event subscriptions (`ActivitySpeakingTarget` `Channel`/`Lobby`/`All` ADT, plus `Activity.ready` and `Activity.subscribe`), `ActivityPermission` (49-entry bitfield map), `hasActivityPermission`, O(1) `Map`-backed extensible enum ADTs (`Unknown({ code })` / `Unknown({ raw })`, zero `-1` sentinels), and `Data.TaggedError` failures (`ActivityNotEmbeddedError`, `ActivityTimeoutError`, `ActivityRpcError`, `ActivityCloseError`, `ActivityDecodeError`).
  - Added pure `ActivityProxy.url` and `ActivityProxy.rewriteUrl` (strict host anchoring, dot escaping, `{subdomain}`/`{port}` params) plus opt-in `Effect.Scope`-managed `ActivityProxy.patchUrlMappings` (patching `fetch`, `WebSocket`, `XMLHttpRequest.prototype.open` preserving 2-arg async semantics, and optional DOM `[src]` with `<script>` element recreation, double-patch guard, SSR no-op, and full descriptor restoration on scope close).
  - Added Starlight documentation (`website/src/content/docs/activities/overview.mdx`), `llms.txt`, `README.md`, and Conducord Agent Skill updates.

### Changed

- **Effecord `^0.4.0` Upgrade**:
  - Upgraded `effecord` dependency and CLI scaffold templates from `^0.3.0` to `^0.4.0`, powering Discord Components v2 new component serialization and modal `ColorPicker` extraction.

## [0.5.3] - 2026-12-18

### Changed

- **Effecord `^0.3.0` Upgrade**:
  - Upgraded `effecord` dependency and CLI scaffold templates from `^0.2.2` / `^0.2.0` to `^0.3.0`, bringing branded Snowflake helpers (`GuildId.from`, `RoleId.fromOption`, `fromResult`, `fromUnsafe`, `is`), `DiscordJsonErrorCode` & `DiscordApiError` static predicates, `paginateCurrentUserGuilds`, and strict Snowflake string decoding (`/^[1-9]\d*$/`).
  - Updated Agent Skills (`.agents/skills/conducord/`) and Starlight docs to reference `effecord@^0.3.0`, `GuildId.from`/`RoleId.from`, and `DiscordApiError` predicates.

## [0.5.2] - 2026-12-18

### Added

- **Const-Narrowed Static `choices` on `CommandOption`**:
  - `CommandOption.string`, `CommandOption.integer`, and `CommandOption.number` now infer exact literal union types from non-empty `choices` tuples (e.g. `"abuse" | "tos_violation"` instead of `string`), preserving `Option.Option<LiteralUnion>` for optional options and falling back cleanly to `string` / `number` when `choices` is omitted or empty (`[]`).
- **Top-Level `daemons` on `Conducord.make`**:
  - Added `daemons?: ReadonlyArray<PluginDaemon<DaemonE, DaemonR>>` directly on `Conducord.make` so applications can register `"boot"` and `"ready"` background fibers sharing `runner.memoMap` and `Scope` without wrapping them in a dummy `Plugin.make`.

### Changed

- **Fast-Fail `Guards.requireRoles` Short-Circuit**:
  - `Guards.requireRoles` now checks `Invocation.memberRoles(invocation).length === 0` before evaluating an Effect-backed `roles` provider, avoiding unnecessary Redis/DB lookups for DMs and role-less guild members.

### Fixed

- **`PluginDefinition` Variance Compatibility (`tsc 5.x` & `tsgo`)**:
  - Split contravariant `in Provides` out of `PluginSpec` into `PluginDefinition<out Name, out Spec, in Provides>` so `Spec` is strictly covariant (`out`) and `AnyPlugin` (`PluginDefinition<string, AnyPluginSpec, never>`) accepts empty, daemon-only, and service-providing `Plugin.make(...)` definitions cleanly under TypeScript 5.x as well as `tsgo`.

## [0.5.1] - 2026-12-17

### Added

- **Zero-Effecord `Invocation` Accessors (`conducord`)**:
  - Added typed helper accessors on the `Invocation` namespace (`Invocation.guildId`, `Invocation.channelId`, `Invocation.user`, `Invocation.userId`, `Invocation.member`, `Invocation.memberRoles`, `Invocation.memberPermissions`, `Invocation.hasRole`, `Invocation.hasPermission`) so route handlers and middleware read interaction metadata without importing `effecord` helpers directly.
- **Composable Guild & Role Guards (`conducord`)**:
  - Added `GuardMiddleware` type alias alongside `Guards.requireGuild(guildId, message?)`, `Guards.requireRoles(roles, options?)` (`mode: "any" | "all"`, failing closed on empty role lists), and `Guards.any(guards, message?)` for pre-ack execute guard composition.
- **Effect v4 Testing Subpath (`conducord/testing`)**:
  - Added edge-safe, Gateway-free `conducord/testing` subpath with namespace-first builders and runners: `TestFixtures` (`decodeBase`, `makeUser`, `makeMember`, `buildInteraction`, `buildContextMenuInteraction`), `TestInvocation` (`slash`, `button`, `select`, `modal`, `userMenu`, `messageMenu`), `ContextMenuTarget` (`Data.TaggedEnum` ADT for User/Message context menus), and `TestMiddleware` (`run`, `runWith` supporting single `AnyMiddleware` and left-to-right `MiddlewareStack`).
  - Uses Effect v4 `Schema.Struct` composition, `Option.Option` optional fields (`Schema.OptionFromOptional` / `Schema.OptionFromOptionalNullOr`), and `HashMap` / `ReadonlyMap` / `Record.ReadonlyRecord` map inputs.
- **JSX Formatting Lint Rule (`conducord/lint`)**:
  - Added `conducord/prefer-jsx-format` (12th rule in `recommendedRules` / `recommended.json`), warning on raw Discord mentions, timestamps, fenced code blocks, and template-literal backticks inside `<TextDisplay>`, `<EmbedDescription>`, `<Message content={...} />`, and nested `<Format>` / fragments / conditional & logical expressions.

### Fixed

- **`HttpEdge` Middleware Context Inference (`conducord/http`)**:
  - Applied `NoInfer<HR>` on `HttpEdgeAppMiddleware` so `HttpEdge.httpFromApp` rejects middleware requiring services absent from `appLayer`, while allowing `CloudflareEnv | CloudflareExecutionContext` on `HttpEdge.fromApp`.
- **Agent Skills, Docs & `llms.txt` Accuracy**:
  - Synced `.agents/skills/conducord/SKILL.md`, `llms.txt`, `README.md`, and Starlight docs (`testing`, `middleware`, `responders`, `linting`, `installation`, `ai-agents`, `index`) to reflect `v0.5.1` APIs (`conducord/testing`, `Task.make` `schema`/`execute`, `TaskScheduler.scheduleOnce`/`scheduleDelay`, `AnalyticsDrivers.memory()`, `Invocation.*`, and all 12 lint rules).

## [0.5.0] - 2026-12-16

### Breaking Changes

- **Role-Segmented `Command` Constructors (Removed `Command.make`)**:
  - Removed `Command.make` in favor of four single-role constructors:
    - `Command.slash(config)` — top-level slash command (`scope: "top-level"`), accepting optional `name`, `description`, `options`, `autocomplete`, `ackPolicy`, `middleware`, `handler`, and top-level metadata (`defaultMemberPermissions`, `nsfw`, `contexts`, localizations, and discriminated `RegistrationConfig`).
    - `Command.subcommand(config)` — nested slash subcommand leaf (`scope: "leaf"`), accepting only `name?`, `description`, `options`, `autocomplete`, `ackPolicy`, `middleware`, `handler`, and localizations. Top-level metadata fields (`registration`, `integrationTypes`, `contexts`, `defaultMemberPermissions`, `nsfw`) are rejected directly in the authoring file.
    - `Command.userMenu(config)` — top-level Discord User Context Menu (`name` required, 1–32 chars; no `description`, `options`, or `autocomplete`; `handler` receives `{ invocation: UserMenuInvocationValue }`).
    - `Command.messageMenu(config)` — top-level Discord Message Context Menu (`name` required, 1–32 chars; no `description`, `options`, or `autocomplete`; `handler` receives `{ invocation: MessageMenuInvocationValue }`).
  - Restricted `Command.bindName(route, name)` to accept only `UnboundCommandRouteDefinition` (passing an already-named command or context menu is now a compile-time error instead of a silent no-op).
- **Unified `CommandGroup.make` & `SubcommandGroup.make` (Removed `fromMeta`)**:
  - Removed `CommandGroup.fromMeta` and `SubcommandGroup.fromMeta`. Both `CommandGroup.make` and `SubcommandGroup.make` now accept either inline options (`{ name, description, middleware?, subcommands, ... }`) or a `_group.ts` metadata descriptor (`{ name, meta, subcommands }`).
- **Read-Only Group Child Descriptors (Removed `ResolvedSubcommandLeaf.leaf`)**:
  - Replaced executable child route arrays on `CommandGroupRouteDefinition.children` and `SubcommandGroupDefinition.subcommands` with read-only `CommandGroupChildDescriptor` (`SubcommandLeafDescriptor | SubcommandGroupDescriptor`) objects without `.execute()`.
  - Removed `ResolvedSubcommandLeaf.leaf` so `ResolvedSubcommandLeaf.execute` is the sole execution entry point (preventing callers from bypassing group middleware).
- **Followup & Deferred Responder Signatures**:
  - `DeferredResponder.deleteReply` is a lazy `Effect` property (`yield* deferred.deleteReply`) rather than a zero-arg function.
  - `DeferredResponder.editReply`, `DeferredResponder.editReplyUi`, `FollowupResponder.followup`, `FollowupResponder.followupUi`, `FollowupResponder.editFollowup`, and `FollowupResponder.editFollowupUi` now return `Message` (matching `effecord/interactions`).
- **Typed `TaskDriverStartOptions.concurrency`**:
  - `TaskDriverStartOptions.concurrency` now uses `Option.Option<number>` instead of raw `undefined` domain semantics.

### Added

- **Left-to-Right Ordered `MiddlewareStack`**:
  - Added pipeable, FIFO-ordered `MiddlewareStack` combinators on `Middleware`: `Middleware.empty`, `Middleware.from(mw)`, `Middleware.andThen(mw)`, and `Middleware.concat(otherStack)`.
  - Earlier middleware's provided services satisfy later middleware's requirements at compile time while respecting `phase` (`"pre-ack"` | `"post-ack"`) and `scope` (`"all"` | `"execute"`) boundaries.
  - Accepted everywhere `MiddlewareInput` is accepted (`Command.*`, `CommandGroup.*`, `SubcommandGroup.*`, `Action.*`, `Plugin.make`, `Conducord.make`, and `RouteRegistry.make`). Plain middleware tuples remain supported for simple non-dependent chains.
- **Co-Located Context Menus & Filesystem-Driven Codegen**:
  - Added `Command.collectRouteModule(mod, slug)` and `Command.collectContextMenus(mod)`.
  - Updated `conducord generate` (`src/cli/generate.ts`) to emit namespace imports (`import * as botRoute0 from "..."`) for command files so any route file under `src/routes/bot/commands/` can co-locate `export const userMenu = Command.userMenu(...)` and/or `export const messageMenu = Command.messageMenu(...)` alongside its `export default` slash command or subcommand—lifting context menus to top-level `botRoutes` automatically with zero parser dependencies and full Cloudflare Workers bundle isolation.
- **Zero-Generic Discriminated `RegistrationConfig` Union**:
  - Shared across `Command.slash`, `Command.userMenu`, `Command.messageMenu`, `CommandGroup.make`, and `CommandGroup.meta`: `registration: "guild"` accepts `"guild"` / `GuildInstall` and rejects `"user"` / `UserInstall` at compile time without extra generic parameters.
- **Analytics Plugin (`conducord/analytics`)**:
  - Added `TelemetrySink` port, `TelemetryEvent` (`Data.TaggedEnum` with `InteractionCompleted`, `CacheOperation`, `RateLimitChecked`, `TaskExecuted`, and `Custom`), `CurrentTelemetryRun`, and exported redaction helpers in `conducord/observability`.
  - Instrumented sibling plugins (`conducord/cache` -> `CacheOperation`, `conducord/rate-limit` Discord & HTTP middlewares -> `RateLimitChecked`, and `conducord/tasks` -> `TaskExecuted`) via `Observability.emitTelemetry` with zero dependency on `conducord/analytics`.
  - Instrumented `InteractionDispatcher` (`src/bot/lifecycle.ts`) and `WorkerHandler.scheduled` (`src/app.ts`) for complete Phase 1 / Phase 2 / autocomplete / ingress-denial telemetry with monotonic `Clock.currentTimeNanos` timing.
  - Added `conducord/analytics` with `AnalyticsPlugin.make`, `Analytics.currentRun`, `Analytics.withNoAnalytics`, `AnalyticsEvent.define`/`decodeOption`, `AnalyticsPrivacyMode` (`Anonymous`, Web Crypto HMAC-SHA256 `Hashed`, `Identified`), `AnalyticsFlushStrategy` (`Auto`, `PerRequest`, `Buffered`), and built-in drivers (`noop`, `console`, `memory`, `callback`, `fanOut`).
- **Lifecycle & Ingress**:
  - Added `ReadinessGate` service (`await` / `complete`, `ReadinessGate.live`, `ReadyInfo`, `ReadyGatewayEvent`) completed on the first Gateway `"Ready"` event.
  - Added `daemons` support on `Plugin.make` (`PluginDaemon`) with `PluginDaemonStartPhase` (`"boot"` | `"ready"`), plus graceful in-flight interaction followup draining on shutdown (`BotRunnerOptions.shutdownDrainTimeout`).
  - Added `IngressInterceptor` (`onInteraction` / `onGatewayEvent`), `IngressDecision` (`Allow` / `Deny`, plus `allow`, `deny`, `denyEphemeral`, `denyRaw`), and `IngressDenyResponse` (`Default` / `Ephemeral` / `Raw`) across `Conducord.make`, `Plugin.make`, `InteractionDispatcher.make`, and `BotRunner.make`.
- **HTTP & SSR Decoupling**:
  - Added top-level `rpcGroup`, `rpcGroups`, and `rawRoutes` options on `Conducord.make` with eager collision checks against plugin and interaction routes.
  - Added global `middleware`, `requestLayer`, and `requestContext` support on `HttpEdge.fromApp`, plus `HttpEdge.httpFromApp` for serving app RPC and raw HTTP routes standalone without Discord interaction verification.
  - Added `BotRunnerOptions.eventsOnly`, `interactionConcurrency`, `eventConcurrency`, and `memoMap` for decoupled Gateway topologies and bounded concurrency.
  - Upgraded the lean zero-dependency JSON-RPC 2.0 `conducord/client` with `Client.fromRequest` (SSR forwarding of `cookie`, `authorization`, and `traceparent`), `Client.withOptions`, `ClientCallOptions` (`signal`, `timeoutMs`, `headers`), and `ClientOptions.credentials` / `timeoutMs`.
- **Full Followup Responders**:
  - Added `DeferredResponder.deleteReply`, `DeferredResponder.getOriginal`, `FollowupResponder.getFollowup`, `FollowupResponder.editFollowup`, `FollowupResponder.editFollowupUi`, and `FollowupResponder.deleteFollowup`.
- **Distributed & HTTP Rate Limiting (`conducord/rate-limit`)**:
  - Added `RateLimitStore.redis` (`RedisRateLimitClient`) with atomic Lua `EVAL` support when `eval` is provided and safe `INCR` / `PEXPIRE` / `PTTL` fallback otherwise.
  - Added `RateLimit.check`, `RateLimit.headers`, `RateLimit.httpMiddleware`, `extractHttpClientKey`, and secure-by-default `HttpProxyTrust` (`"none"` | `"cloudflare"` | `"x-forwarded-for"` | `"x-real-ip"`) with `trustedProxyHops` (`HttpClientKeyOptions` / `HttpRateLimitMiddlewareOptions`).

### Changed

- **Sequential Plugin Layer Composition**: `Conducord.make({ plugins })` now composes plugin layers left-to-right via `Layer.provideMerge` with compile-time `ValidatePluginLayerOrder` checking so later plugins can depend on services provided by `appLayer` or earlier plugins.
- **Package Dependency Hygiene**: Moved `effect-oxlint` from runtime `dependencies` to `devDependencies` and optional `peerDependencies` (`peerDependenciesMeta.effect-oxlint.optional: true`), and updated `effecord` dependency to `^0.2.2`.

### Fixed

- **Gateway `"Ready"` Subscription in `BotRunner.requiredGatewayEvents`**: `BotRunner.requiredGatewayEvents` now always includes `"Ready"` so `ReadinessGate` and `startAfter: "ready"` plugin daemons never deadlock under Effecord's `eventTypes` filter.
- **Redis Cache Tag-Epoch Atomicity (`conducord/cache`)**: Updated `CacheDriver.redis` to use atomic `INCR` tag-epoch invalidation when `RedisCacheClient.incr` is provided and standardized Effect v4 `Option` boundaries.
- **RC Security & Runtime Hardening**: Hardened `conducord/analytics` (PII/credential scrubbing, `WeakMap` HMAC `CryptoKey` caching, `Semaphore`-serialized batch flushing, bounded `step` drain), `Client.fromRequest` (origin/proxy validation and `void` call signature), `BotRunner` (`ReadinessGate` & `followupSemaphore` safety), `extractPathname` authority boundary, and `InteractionDispatcher` autocomplete defect fallback.

### Migration Guide (v0.4.2 -> v0.5.0)

1. **Top-level slash commands** (`src/routes/bot/commands/<name>.ts`): replace `Command.make({ ... })` with `Command.slash({ ... })`.
2. **Nested subcommands** (`src/routes/bot/commands/<group>/<sub>.ts` or `<group>/<subgroup>/<sub>.ts`): replace `Command.make({ ... })` with `Command.subcommand({ ... })` and remove any top-level-only fields (`registration`, `integrationTypes`, `contexts`, `defaultMemberPermissions`, `nsfw`).
3. **Context menus**: replace `Command.make({ name, description, triggers: ["user-menu"], ... })` with `Command.userMenu({ name, ... })` (and `"message-menu"` with `Command.messageMenu({ name, ... })`), removing the unused `description` and `triggers` fields.
4. **Programmatic groups**: replace `CommandGroup.fromMeta({ name, meta, subcommands })` with `CommandGroup.make({ name, meta, subcommands })`, and `SubcommandGroup.fromMeta(...)` with `SubcommandGroup.make(...)`.
5. **Dependent middleware chains**: compose ordered middleware with `Middleware.empty.pipe(Middleware.andThen(mwA), Middleware.andThen(mwB))` or `Middleware.from(mwA).pipe(Middleware.andThen(mwB))`.
6. **Followup & deferred responders**: yield `deferred.deleteReply` directly as an `Effect` (do not invoke it as a function) and update any custom `FollowupAdapter` mocks to return `Message` from `editReply`, `followup`, and `editFollowup`.
7. **Custom task drivers**: pass `Option.some(n)` or `Option.none()` for `TaskDriverStartOptions.concurrency`.
8. **Regenerate manifests**: run `conducord generate` to update `src/conducord.bot.gen.ts` to the new namespace-import format.

## [0.4.2] - 2026-12-10

### Added

- **First-Party `conducord/cache` Plugin**: Effect v4-native typed caching (`Cache.read`, `Cache.readWrite`, tag-based invalidation, `CacheDriver.memory` LRU with `TestClock`, `CacheDriver.redis` tag-generation epochs, and `CachePlugin.make`), 100% edge-safe for Cloudflare Workers.
- **First-Party `conducord/rate-limit` Plugin**: Effect v4-native command and component rate limiting (`RateLimitPlugin.make`, `RateLimit.guard`, `RateLimitStore.memory`, user/role/dynamic policy overrides, permission/role/user/effectful bypasses, DM fallbacks, and fail-open/fail-closed error policies).
- **First-Party `conducord/tasks` Plugin & Durable `conducord/tasks/bullmq` Driver**:
  - Declarative `Task.make`, `TaskSchedule` (`Once` / `Cron`), `TaskScheduler`, `MemoryTaskDriver`, `TasksPlugin.make`, `TasksPlugin.gateway`, and Cloudflare Workers `triggerCron`.
  - Added subpath export `conducord/tasks/bullmq` (`BullMQTaskDriver.layer`, optional `bullmq` peer dependency) using BullMQ v6 `upsertJobScheduler` / `removeJobScheduler` / `getJobSchedulers`, colon-free `jobId` validation, non-active duplicate replacement, active-job cancel guards, `UnrecoverableError` for non-retryable failures, and LIFO `Scope`-managed `Worker` -> `Queue` shutdown.
- **Gateway Prefix Commands Plugin (`conducord/prefix`)**:
  - Added `PrefixPlugin.make`, `PrefixCommand.make`, `PrefixOption` (`string`, `integer`, `number`, `boolean`, `user`, `channel`, `role`, `rest`), `PrefixMiddleware.make`, `PrefixGuards` (`guildOnly`, `dmOnly`, `ownersOnly`, `deny`), `PrefixResponder` (`reply`, `replyUi`, `send`, `react`), and `PrefixInvocation`.
  - Ships `@bot` mention (`<@botId>` / `<@!botId>`) as the zero-config default prefix, optional per-server `resolvePrefix(guildId)`, optional `onMentionOnly`, and zero static `#ui/*` imports.
- **Readable Type Diagnostics & Single-Signature Builders**:
  - Added branded `ConducordTypeError<Message>` replacing `never` across command descriptions, slash/context-menu names, option names (`ValidOptionsMap`), autocomplete/choices conflicts, guild registration + user install conflicts, and middleware responder restrictions.
  - Collapsed `Command.make`, `Command.bindName`, `Conducord.make`, and `WorkerHandler.make` into single generic signatures to eliminate misleading overload-fallthrough diagnostics.
- **Observability Enhancements (`conducord/observability`)**:
  - Added optional `environment`, `version` (emitted as `service_version` in JSON logs), and `minLevel` (including `"Trace"`, wired via `References.MinimumLogLevel`) to `Observability.layer`.
- **Astro Starlight MDX Documentation Site (`website/`)**:
  - Added a full 21-page MDX docs site deployed via GitHub Pages (`.github/workflows/docs.yml`) at `https://darkiee12.github.io/conducord` with `starlight-llms-txt` generating `/llms.txt` and `/llms-full.txt`.

### Changed

- **CLI Codegen & `conducord init` Polish**:
  - Aligned `RouteCodegen` (`conducord.bot.gen.ts`, `conducord.api.gen.ts`, `conducord.actions.gen.ts`) with `oxfmt` rules (`[] as const;`, single-line arrays `<= 100` chars, line wrapping `> 100` chars).
  - Updated `conducord init` templates (`ping.tsx`, `hello.tsx`, `AGENTS.md`) to use `ActionLinks`, `replyUi`/`updateUi`, `CONDUCORD_VERSION: "^0.4.2"`, and return `actionsManifestPath` in `ProjectInitResult`.

## [0.4.1] - 2026-12-10

### Added

- **UI Kit Compiler & Discord Markdown (`conducord/ui`)**:
  - Added `Ui.make`, `Ui.makeModal`, `Ui.makeComponent`, `Ui.makeEmbed`, `Ui.makePoll`, `Ui.toEditMessageBody`, and `Ui.toEditWebhookMessageBody` (retaining `Ui.serialize` and `Ui.serializeModal` as strictly additive aliases).
  - Added `<Format>`, `<CodeBlock>` (with triple-backtick escaping), `<Mention>` (typed `MentionTarget`), and `<Timestamp>` JSX components for Discord Markdown, `<Embed>` + `<EmbedTitle>` (inline-only rich formatting) + sub-components, `<Poll>` + sub-components, JSX child options (`<SelectOption>`, `<MediaGalleryItem>`, `<DefaultValue>`), `<File file={upload} />` upload collection/dedup, and boolean-ignoring JSX children.
- **Modal V2 Controls & `ModalField.*` Round-Trip**:
  - Added `<Label>` and 11 typed modal controls (`<ShortInput>`, `<ParagraphInput>`, `<ModalStringSelect>`, `<ModalUserSelect>`, `<ModalRoleSelect>`, `<ModalChannelSelect>`, `<ModalMentionableSelect>`, `<FileUpload>`, `<Checkbox>`, `<CheckboxGroup>`, `<RadioGroup>`) paired with `ModalField.*` descriptors in `Action.modal` while keeping v0.4.0 string-array `fields` unchanged.
- **Direct JSX Responder Helpers (`*Responder.*Ui`)**:
  - Added symbol-decoupled `InitialResponder.replyUi`, `InitialResponder.modalUi`, `DeferredResponder.editReplyUi`, `UpdateResponder.updateUi`, and `FollowupResponder.followupUi` without breaking v0.4.0 responder interfaces or mocks.
- **Dual-Format Command Metadata**:
  - Accepted string literals (`"guild" | "user"` and `"guild" | "bot-dm" | "private-channel"`) alongside numeric Discord enums for `integrationTypes` and `contexts` in `Command.make`, `CommandDefaults`, and `CommandGroup`.
- **Auto-Hashed Action Routes & Zero-Cycle `ActionLinks` Codegen**:
  - Added `Action.bindPath` (emitted in `conducord.bot.gen.ts`) so `Action.*` routes derive deterministic 6-char base62 route keys from their file paths when `id` is omitted, while preserving explicit `id` overrides for persistent public cards.
  - Added `Action.link` (`ActionLinkFn<T>`) and `src/conducord.actions.gen.ts` (`ActionLinks`) emitted via `import type` only, providing synchronous, zero-cycle, branded `ButtonCustomId` / `ModalCustomId` / `SelectCustomId<Kind>` builders without circular runtime imports.
  - Switched `hashRoutePath` to pure-JS synchronous SHA-256 (byte-for-byte identical digests) so `Effect.runSync(Conducord.make(...))` works synchronously in Cloudflare Workers with auto-hashed actions.
- **Effect-Native `conducord/lint` via `effect-oxlint`**:
  - Rewrote `conducord/lint` in Effect using `effect-oxlint` (`Rule.define`, `Plugin.define`, `RuleContext`, `Diagnostic`, `Visitor`, `Ref`) backed by a shared `src/ui/grammar.ts` manifest, keeping all 5 v0.4.0 rule IDs and adding `valid-text-slot`, `valid-modal-label`, `valid-responder-root`, `component-bounds` (error for statically proven Discord underflow/overflow, duplicate option `value`s across `StringSelect`/`ModalStringSelect`/`CheckboxGroup`/`RadioGroup`, and multiple `RadioGroup` defaults), and `dynamic-component-bounds` (warn for unprovable dynamic/conditional bounds) plus `conducordLintPlugin.configs.recommended`.
  - Added matching runtime validation (`DUPLICATE_OPTION_VALUE` and `RadioGroup` multiple-default checks) in `conducord/ui`.
- **CLI Route Tree Visibility**:
  - Added empty-project route directory hints to `formatRouteTree` and printed the updated route tree on watch reloads in `conducord dev` and `conducord generate --watch`.
- **Invocation Locales & Effectful `onError` (#5)**: Exposed `locale` and `guildLocale` on interaction invocations and allowed `onError` handlers to return `Effect`s with service dependencies.
- **Worker `scheduled` Hook (#5)**: Added Cloudflare Workers `scheduled` handler support on `WorkerHandler.make`.
- **GitHub Release Tarball (`.tgz`) Distribution (#9)**: Updated `.github/workflows/release.yml` to run `bun pm pack` and attach `conducord-<version>.tgz` (with prebuilt `dist/*.js`, `dist/*.d.ts`, and `dist/lint/recommended.json`) directly to GitHub Releases so consumers can install without npm or local build steps.
- **Repository Agent Guide (#5)**: Added `AGENTS.md` for contributor and coding-agent workflows.

## [0.4.0] - 2026-12-09

### Breaking Changes

- **Typed `Action` Split & Branded `CustomId`**:
  - Removed `Action.make` in favor of `Action.button`, `Action.select` (`kind: "string" | "user" | "role" | "channel" | "mentionable"`), and `Action.modal` (`fields: [...] as const`).
  - Renamed `action.link(...)` to `action.customId(...)`, returning branded `ButtonCustomId`, `SelectCustomId<Kind>`, or `ModalCustomId` values enforced by `<Button>`, `<*Select>`, and `<Modal>`. Use `CustomId.unsafeButton` / `CustomId.unsafeSelect` / `CustomId.unsafeModal` for manual custom IDs.
- **Guards & Error Rename**:
  - Replaced `PreconditionError` with `GuardError` (`code`, `message`, `retryAfterMs: Option<number>`).
- **Safe Mentions Default (`AllowedMentionsPolicy`)**:
  - `Conducord.make` now defaults `defaultAllowedMentions` to `AllowedMentionsPolicy.None()` (`{ parse: [] }`). Pass `AllowedMentionsPolicy.Unrestricted()` to opt out globally, `AllowedMentionsPolicy.Custom({ allowedMentions })` for a custom app default, or set `allowedMentions` on individual replies.

### Added

- **Stateless `Guards` Middleware**:
  - Added `Guards.guildOnly`, `Guards.dmOnly`, `Guards.requirePermissions` (backed by `effecord/util` `hasEffectivePermissions`), `Guards.ownersOnly` (static array or `Effect`), and `Guards.deny`.
  - `GuardError` logs at `Debug` with structured `rate_limited` / `guard_denied` outcome annotations and routes through `onError` (defaulting to an ephemeral reply).
- **Context-Menu Targets & Trigger Narrowing**:
  - `UserMenuInvocation` exposes resolved `targetUser` and `targetMember`; `MessageMenuInvocation` exposes resolved `targetMessage`.
  - `Command.make` narrows `invocation` automatically based on `triggers` (`"slash" | "user-menu" | "message-menu"`).
  - `StaleInteractionError` (component/modal kind mismatch) and `MissingCommandTargetError` now route through `onError`.
- **Programmatic `CommandSync` & `registration: "guild"`**:
  - Added `workerd`-safe `CommandSync.syncGlobal` and `CommandSync.syncGuild` (`includeGlobal`, `filter`, `allowEmpty`, `withLocalizations`) with `CommandSyncEmptyError` empty-wipe protection.
  - Added `registration?: "global" | "guild"` on `Command.make` and `CommandGroup.make` (rejecting `registration: "guild"` combined with `UserInstall`).
- **Full-Stack `Plugin.make` & `HttpEdge.fromApp`**:
  - Extended `Plugin.make` with `rpcGroup` (`PluginRpcGroup`) and `rawRoutes` (`HttpRouter.Route`) using a phantom-spec architecture, with eager RPC-tag and normalized raw-route collision checks in `Conducord.make`.
  - Added `HttpEdge.fromApp` combining Discord interactions, plugin RPC groups, and raw HTTP routes on a single shared `Layer.MemoMap`, plus `CloudflareEnv` and `CloudflareExecutionContext` services and `ready()` / `dispose()` lifecycle hooks.
- **Vite Gateway HMR & `dev --sync-guild`**:
  - Added `conducord dev --hmr` (using optional peer dependency `vite` `^7 || ^8`) to hot-reload bot route modules while keeping the Discord Gateway shard alive, draining in-flight interaction/event fibers with a timeout warning and checking for missing Gateway intents on reload.
  - Added `conducord dev --sync-guild <id>` for automatic diff-gated guild command syncing on startup and reload.
- **Linting**:
  - Updated `no-duplicate-static-custom-id` to unwrap `CustomId.unsafeButton` / `unsafeSelect` / `unsafeModal` calls.

## [0.3.0] - 2026-12-09

### Added

- **Subcommand Trees & File-Based Tree-Walking Codegen**:
  - `CommandGroup.make` / `CommandGroup.fromMeta` / `CommandGroup.meta` and `SubcommandGroup.make` / `SubcommandGroup.fromMeta` / `SubcommandGroup.meta` for depth-2 (`/mod wordcount`) and depth-3 (`/mod role add`) slash command hierarchies.
  - `Command.bindName` for binding filename-derived slash command names while preserving context-menu names.
  - Tree-walking `RouteCodegen` across `src/routes/bot/commands/` (up to 3 levels via `_group.ts` / `_group.tsx`), plus `CommandHierarchyError` validation and `CommandSync` support for `CommandGroupRoute` manifests.
- **Typed Autocomplete Interactions**:
  - `autocomplete: true` option descriptors (mutually exclusive with `choices`) with compile-time required `autocomplete` handler maps, raw partial numeric focused values, best-effort `Option` sibling values, automatic choice sanitization (<=25 choices, <=100 chars, finite numbers), and fail-soft timeout/error fallback to `[]`.
- **Phased & Scoped Middleware + Dynamic `ackPolicy`**:
  - `Middleware.make` supports `phase: "pre-ack" | "post-ack"` and `scope: "all" | "execute"` (enforcing `scope: "execute"` whenever a responder is required and forbidding responders in `pre-ack` middleware).
  - Dynamic `ackPolicy` closures `(invocation) => Effect.Effect<AckPolicy, E, AckR>` on `Command.make` and `Action.make`, resolved after `pre-ack` middleware with services propagated into Phase 2.
  - App-level global `middleware` and `commandDefaults` (`contexts`, `integrationTypes`, `defaultMemberPermissions` with explicit `null` public override, `nsfw`) on `Conducord.make`, plus enriched `Invocation` metadata (`context`, `authorizingIntegrationOwners`, `routeKey`) and `ErrorFormatterContext`.
- **Native Multipart Responders & Modal Updates**:
  - Adopted `effecord` `InteractionResponseInput` with native `files` and `MessageBuilder` support on `InitialResponder.reply` and `UpdateResponder.update`.
  - Enabled `UpdateResponder` on component-triggered `ModalSubmit` interactions and `FollowupResponder` during `"Immediate"` handling, plus `FollowupEditOptions` / `FollowupSendOptions` forwarding.

### Fixed

- Preserved Phase 2 `"conducord.handler"` -> `"conducord.interaction"` span parentage by omitting Phase 1's ended `Tracer.ParentSpan` from `capturedContext` and providing `phase2ContextLayer` outside Phase 2's spans.
- Aligned `Middleware.make` overload 4 with runtime scope defaults by rejecting omitted `scope` when `R` requires a `ResponderService`.

## [0.2.0] - 2026-12-08

### Added

- **`conducord/ui` v0.2 & Effect v4 ADTs**:
  - Migrated `conducord/ui` JSX AST, `Ui.serialize`, and `Ui.serializeModal` to Effect v4 `Data.TaggedEnum` nodes and `Schema` validation.
  - Added Components v2 (`Container`, `Section`, `TextDisplay`, `Separator`, `MediaGallery`, `File`, `Thumbnail`) with automatic `IsComponentsV2` flag injection.
  - Added discriminated `<Button>` union (interactive, link, premium) and entity selects (`UserSelect`, `RoleSelect`, `ChannelSelect`, `MentionableSelect`).
- **Static Oxlint Plugin (`conducord/lint`)**:
  - Shipped initial 5 Discord JSX lint rules (`no-invalid-child`, `max-action-row-children`, `max-top-level-rows`, `no-v2-with-content`, `no-duplicate-static-custom-id`) plus `conducord/lint/recommended.json`.
- **CLI Scaffolding (`conducord init`, `conducord dev`, `conducord generate`, `conducord sync`)**:
  - Added interactive and non-interactive (`--template vps|worker --yes`) project scaffolding and split static route manifests (`conducord.bot.gen.ts`, `conducord.api.gen.ts`).
- **Zero-Dep Browser Client (`conducord/client`) & `conducord/observability`**:
  - Added `Client.make<RpcContract>` zero-dependency JSON-RPC 2.0 proxy and `Observability.layer` (`dev` console + `prod` structured JSON logging).

## [0.1.0] - 2026-12-07

### Added

- Initial release of `conducord` on Effect v4 and Effecord.
- Core `Conducord.make`, `Command.make`, `Action.make`, `Event.make`, `Middleware.make`, `Plugin.make`, `BotRunner`, and `WorkerHandler`.
- Branded base62 `CustomId` codec with `SnowflakeBase62` compression.
