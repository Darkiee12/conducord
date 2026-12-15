# Conducord Analytics Plugin (`conducord/analytics`)

- **Author:** Darkie
- **Status:** Approved (Post-Review)
- **Date:** 2026-12-15
- **Target Branch:** `plugins/analytics` (PR targeting `feat/v0.5.0-rc`)

---

## Overview

`conducord/analytics` is a first-party subpath plugin for Conducord v0.5.0 that captures structured, privacy-safe interaction lifecycle events and custom namespaced application events (`pluginId:suffix`). It runs across both stateful Gateway bots (`BotRunner`, such as SCUtilities) and stateless HTTP/Cloudflare Workers bots (`WorkerHandler`, such as `yaub`), with zero Node-only runtime dependencies.

## The Problem

Discord bot applications built on Conducord need reliable command and feature usage telemetry—such as per-guild command counts, latency, guard rejections, and tagged domain error rates—without writing ad-hoc lifecycle plumbing or leaking user PII.

Attempting to build this purely as userland middleware in Conducord v0.5.0 hits three structural obstacles:

1. **Two-phase middleware blind spot**: In `src/bot/lifecycle.ts`, `pre-ack` middleware finishes before Phase 2 (`resolved.execute`) on deferred interactions (recording 0ms false-successes), while `post-ack` middleware never runs when `IngressInterceptor`, `pre-ack` guards (`GuardError`), route/customId decoding, or `AckPolicyViolationError` short-circuit the interaction.
2. **Stateful vs. stateless runtime mismatch**: CommandKit's `@commandkit/analytics` relies on `AsyncLocalStorage`, a single mutable provider slot, and Node-only SDKs (`posthog-node`, `@umami/node`). On Cloudflare Workers (`workerd`), cross-request in-memory queues fail or drop events on isolate eviction because `runtime.dispose()` is never called and background daemons do not run.
3. **Plugin isolation and type safety**: Hardcoding analytics event constants in core creates circular dependencies and hurts tree-shaking, while untyped `Record<string, unknown>` payloads force `as` casts at driver call sites (violating Conducord's strict Effect v4 linting rules).

## Goals

- **Complete lifecycle coverage without circular coupling**: Introduce a small `TelemetrySink` port in `conducord/observability` (read via `Effect.serviceOption`, adding zero `R` requirements to core). `InteractionDispatcher` emits terminal interaction telemetry at true completion (Phase 1 for immediate/early-error/autocomplete, Phase 2 for deferred).
- **Cast-free, Effect v4.2-idiomatic API**: Model core telemetry envelopes as a closed `Data.TaggedEnum` matched exhaustively with top-level `Match` from `"effect"`, custom events via `AnalyticsEvent.define` (`pluginId:suffix`) with `Schema.JsonObject` payloads and `AnalyticsEvent.decodeOption`, timestamps via Effect's `DateTime.Utc`, identity via `Data.TaggedEnum` (`Anonymous | Hashed | Raw`) preserving Effecord's branded `GuildId` and `UserId`, and invocation filtering via `ReadonlyArray<AnalyticsInvocationKind>` (no optional-boolean tristates).
- **Dual-runtime execution**: In `Auto` mode, attach an `AnalyticsFlusher` `PluginDaemon` (`startAfter: "boot"`) that switches the sink into `Buffered` mode (`Queue.dropping` / `Queue.sliding` + periodic flusher + `Effect.addFinalizer` drain) when booted by `BotRunner`, while remaining in `PerRequest` mode (per-invocation `Ref` + `result.followup` running in `executionCtx.waitUntil`) on `WorkerHandler`.
- **Privacy and cardinality safety by default**: Default to `AnalyticsPrivacyMode.Anonymous()`, require a `Redacted.Redacted<string>` HMAC-SHA256 secret for `Hashed` mode (preventing rainbow-table reversal of 64-bit Discord snowflakes), exclude autocomplete by default, and never emit `customId`, `rawParams`, slash option values, `interaction_id`, or `error.message` / stack traces.
- **Non-blocking, failure-isolated delivery**: Driver flushes run asynchronously off the Discord reply path (`mwE: never`), routing driver failures to `onDriverError` or warning logs so analytics outages never fail a user interaction.
- **Built-in drivers & per-invocation context**: Ship built-in drivers (`noop`, `console`, `memory`, `callback`, `fanOut`) and per-invocation `Analytics.currentRun` (`CurrentTelemetryRun` `Context.Reference`) so handlers can record soft-handled domain failures (`run.fail(tag)`, `run.reject(reason)`) or opt out (`Analytics.withNoAnalytics`).

## Non-Goals

- **Operational metrics and distributed tracing**: No Prometheus `/metrics` scrape server or OpenTelemetry OTLP exporter (Conducord already emits `Effect.Metric` and `Effect.withSpan`; those belong in `conducord/observability`).
- **Application storage schemas or dashboards**: No SQL rollup tables, Drizzle migrations, Redis Lua bucket scripts, or built-in dashboard UI / RPC routes (applications like SCUtilities own their storage via `AnalyticsDrivers.callback`).
- **In-memory multi-step collector state machines**: No `CommandRun.wait()` or `setTimeout` lifetime tracking across separate button/modal interactions (incompatible with stateless `CustomId` routing and Workers).
- **Third-party HTTP drivers & sibling-plugin hooks (deferred to follow-up PR)**: `conducord/analytics/posthog`, `conducord/analytics/umami`, `conducord/analytics/clickhouse`, and optional `cache` / `rate-limit` / `tasks` telemetry emissions are deferred to a follow-up PR so the initial PR ships core lifecycle + `conducord/analytics` + built-in drivers only.
- **Unfiltered Gateway firehose capture**: No automatic tracking of high-volume Gateway events (`MessageCreate`, `PresenceUpdate`, `TypingStart`).

## Open Questions

None. Resolved during drafting and review:

- Initial `plugins/analytics` PR ships core lifecycle integration + `conducord/analytics` + built-in drivers (`noop`, `console`, `memory`, `callback`, `fanOut`); third-party `fetch` drivers (`posthog`, `umami`, `clickhouse`) and sibling-plugin hooks (`cache`, `rate-limit`, `tasks`) are deferred to a follow-up PR.
- Event and batch timestamps use Effect's `DateTime.Utc` (converting to epoch ms via `DateTime.toEpochMillis` or ISO-8601 via `DateTime.formatIso` at driver boundaries).

## Critical User Journeys (CUJs)

### CUJ 1: Stateful Gateway Bot Recording Zero-PII Guild Rollups (SCUtilities)

- **Given**: A Gateway bot running `BotRunner.make` with `AnalyticsPlugin.make`, configured with `AnalyticsDrivers.callback` writing to Postgres + Redis, `AnalyticsPrivacyMode.Identified({ includeDistinctId: false, includeGuildId: true })`, and `capture: ["slash", "user-menu", "message-menu"]`.
- **When**: A user invokes `/lfg room post`, which either succeeds, is denied by a `pre-ack` guard (`GuardError`), fails with a typed Effect error, or replies with a soft error embed calling `run.fail(err._tag)`.
- **Then**: `InteractionDispatcher` emits one `InteractionCompleted` telemetry event at true completion with unprefixed `commandLabel` (`"lfg room post"`), branded `GuildId`, `DateTime.Utc` timestamp, monotonic `durationMs`, and privacy-safe `errorTag`/`guardCode`. The callback driver matches the event via `Match` with zero `as` casts and flushes batches on the background daemon interval and on graceful shutdown, without blocking or failing the Discord reply.

### CUJ 2: Stateless Cloudflare Workers Bot Flushing via `waitUntil` (`yaub`)

- **Given**: A Cloudflare Workers bot using `WorkerHandler.make` with `AnalyticsPlugin.make({ driver })` and `AnalyticsFlushStrategy.Auto()` (plus optional `requestLayer` overrides for `EnvBindings`-backed drivers or HMAC secrets).
- **When**: Discord sends an HTTP interaction (`Immediate` or `Defer`) to the Worker's `fetch` handler.
- **Then**: Because `WorkerHandler` does not boot `PluginDaemon`s, `AnalyticsPlugin` stays in `PerRequest` mode (no cross-request queue, no background daemon), buffers any events emitted during that invocation in a per-request `Ref`, returns the Discord HTTP response within the 3-second ACK window, and flushes the batch asynchronously via `result.followup` (`executionCtx.waitUntil(...)`).

### CUJ 3: Scoped Opt-Out, Custom Domain Events, and Deterministic Testing

- **Given**: A unit test suite running `bun test` with `AnalyticsDrivers.memory()` and a custom event defined via `AnalyticsEvent.define({ pluginId: "scu", suffix: "lfg.posted", schema })`.
- **When**: A handler emits the custom event in one branch and wraps a sensitive sub-effect in `Analytics.withNoAnalytics(...)` in another.
- **Then**: The suppressed sub-effect emits zero events, and the test inspects `store.events` and decodes the custom payload via `AnalyticsEvent.decodeOption` with full type inference and zero casts.

---

## Technical Plan (Architecture)

### 1. Component Architecture & Data Flow

The design separates three layers—**Core Emission Port** (`#observability` + `InteractionDispatcher`), **Analytics Bus & Policy Layer** (`conducord/analytics`), and **Built-In Drivers** (`noop`, `console`, `memory`, `callback`, `fanOut`):

```text
  Discord Interaction (Gateway / Workers)
                 │
                 ▼
  ┌───────────────────────────────────────────────────────────┐
  │ InteractionDispatcher (src/bot/lifecycle.ts)              │
  │  • Allocates per-invocation CurrentTelemetryRun (Ref)     │
  │  • Runs Ingress -> Pre-ACK -> ACK -> Post-ACK -> Handler  │
  │  • On true completion (Phase 1, Autocomplete, or Phase 2):│
  │      Observability.emitTelemetry(TelemetryEvent)          │
  │  • Binds invocation buffer Ref onto result.followup       │
  │    (runs in executionCtx.waitUntil on Workers)            │
  └───────────────────────────┬───────────────────────────────┘
                              │ Effect.serviceOption(TelemetrySink)
                              │ (zero R leakage; no-op if absent)
                              ▼
  ┌───────────────────────────────────────────────────────────┐
  │ AnalyticsPlugin (src/analytics/)                          │
  │  Provides: Analytics | TelemetrySink                      │
  │  1. Respects AnalyticsDisabled (Context.Reference)        │
  │  2. Applies capture filter (HashSet<InvocationKind>)      │
  │  3. Applies AnalyticsPrivacyMode (Anonymous|Hashed|Raw)   │
  │  4. Applies user AnalyticsFilter (Envelope -> Option)     │
  │  5. Routes to Flush Strategy:                             │
  │     • Auto + Daemon booted -> Buffered (Queue+Daemon)     │
  │     • Auto (no Daemon)     -> PerRequest (Ref+followup)   │
  └───────────────────────────┬───────────────────────────────┘
                              │ AnalyticsBatch (non-fatal; errors -> onDriverError)
                              ▼
  ┌───────────────────────────────────────────────────────────┐
  │ AnalyticsDriver (stateless flush(batch) + shutdown?)      │
  │  • Built-in: noop | console | memory | callback | fanOut  │
  └───────────────────────────────────────────────────────────┘
```

### 2. Core Port in `src/observability/index.ts`

To avoid circular imports between core (`#bot/lifecycle`) and `#analytics`, `#observability` defines a minimal `TelemetrySink` port and closed `Data.TaggedEnum` for built-in core telemetry events, and exports `DEFAULT_REDACT_KEYS` and `redactValue` for reuse in `#analytics`.

- **Event name type**: ``export type TelemetryEventName<PluginId extends string = string, Suffix extends string = string> = `${PluginId}:${Suffix}`;``
- **Core enums & telemetry union (`TelemetryEvent`)**:
  - `TelemetryInvocationKind = Schema.Literals(["slash", "autocomplete", "user-menu", "message-menu", "component", "modal"])`
  - `TelemetryOutcome = Schema.Literals(["succeeded", "rejected", "failed", "interrupted"])`
  - `TelemetryEvent` (`Data.TaggedEnum`) with branded Effecord IDs (`Option.Option<GuildId>`, `Option.Option<UserId>`) and `timestamp: DateTime.Utc` (captured via `DateTime.now`):
    - `InteractionCompleted`: `{ kind, routeKey, commandLabel, outcome, durationMs, errorTag, guardCode, locale, guildId, userId, timestamp }`
    - `Custom`: `{ event: TelemetryEventName, pluginId, suffix, payload: Schema.JsonObject, guildId, userId, timestamp }`
- **Port service (`TelemetrySink`)**:
  - `emit(event: TelemetryEvent): Effect.Effect<void>`
  - `withInvocationBuffer<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<{ result: A; flush: Effect.Effect<void> }, E, R>` — in `Buffered` mode returns `{ result, flush: Effect.void }`; in `PerRequest` mode allocates a per-invocation `Ref<Array<AnalyticsEnvelope>>`, binds it via `Context.Reference` for `effect`, and returns a `flush` effect closed over that exact `Ref` (plus `Effect.ensuring(flush)` on direct failure exits).
- **Helper**: `Observability.emitTelemetry(event)` calls `Effect.serviceOption(TelemetrySink)` and short-circuits when `Option.isNone`. Core incurs zero `R` requirement changes.

### 3. `InteractionDispatcher` Lifecycle Integration (`src/bot/lifecycle.ts`)

1. **Per-invocation run handle (`CurrentTelemetryRun` / `Analytics.currentRun`)**: Stored in `Context.Reference<Option.Option<TelemetryRunHandle>>` (`workerd`-safe, no `AsyncLocalStorage`). Handlers can call `run.setMetadata(k, v)`, `run.reject(reason)`, or `run.fail(errorTag)` to classify soft-handled domain errors without failing the Effect.
2. **True completion emission & monotonic timing**:
   - Capture `startedAtNanos` via `Clock.currentTimeNanos` at Phase 1 entry and compute `durationMs` at emission time.
   - **Early exits** (`IngressDecision.Deny`, `RouteNotFoundError`, `CustomIdDecodeError`, `StaleInteractionError`, `MissingCommandTargetError`, `pre-ack` `GuardError`, `AckPolicyViolationError`): emit `InteractionCompleted` at the end of Phase 1 with `outcome: "rejected"` (for `GuardError` or `IngressDecision.Deny` with `guardCode: Option.some(decision.reason)`) or `"failed"` (for decode/system errors), recording `guardCode` or `errorTag` (`_tag` only—never `error.message`).
   - **Immediate routes & `dispatchAutocomplete`**: emit `InteractionCompleted` at the end of Phase 1 (or autocomplete completion/timeout when `"autocomplete"` is in `capture`) using `Effect.exit`.
   - **Deferred routes (`Defer`, `DeferEphemeral`, `DeferUpdate`)**: emit `InteractionCompleted` at the end of Phase 2 (`annotatedPhase2`), classifying `Exit` (`Succeeded` → `"succeeded"`, `GuardError` → `"rejected"`, typed `Fail(e)` → `"failed"` with `e._tag`, `Die` → `"failed"` with `"Defect"`, `Interrupt` → `"interrupted"`), with any explicit `CurrentTelemetryRun` failure/rejection taking precedence over `Exit.Success`.
3. **Workers `waitUntil` & non-interaction fallback plumbing**:
   - `InteractionDispatcher` composes the closed-over `flush` effect from `withInvocationBuffer` onto `result.followup` (appending via `Effect.ensuring` on deferred routes, or returning `followup: Option.some(flush)` on immediate routes) so `WebFetchHandler` (`executionCtx.waitUntil`) and `BotRunner` (`FiberSet`) flush off the ACK path even after `Context.Reference` scopes unwind.
   - For Phase 1 error exits that fail out of `dispatchWithFollowup` directly without returning `InteractionDispatchResult` (`RouteNotFoundError`, `CustomIdDecodeError`, `AckPolicyViolationError`), `withInvocationBuffer` flushes inline via `Effect.ensuring` before re-failing.
   - Outside `InteractionDispatcher` (e.g., `WorkerHandler.scheduled`, `HttpEdge` routes, or unbuffered fibers), `PerRequest` mode flushes directly via a non-blocking `Effect.forkDaemon` fallback (and `WorkerHandler` wraps `scheduled`/`HttpEdge` entrypoints when `TelemetrySink` is present).

### 4. `conducord/analytics` Module Breakdown (`src/analytics/`)

- **`src/analytics/events.ts`**:
  - Re-export `TelemetryEventName`, `TelemetryInvocationKind` (`AnalyticsInvocationKind`), `TelemetryOutcome` (`AnalyticsOutcome`), and `TelemetryEvent`.
  - `AnalyticsIdentity` (`Data.TaggedEnum`): `Anonymous` | `Hashed({ distinctHash: Option<string>, guildHash: Option<string> })` | `Raw({ userId: Option<UserId>, guildId: Option<GuildId> })`.
  - `AnalyticsEnvelope`: wraps `{ id: string, timestamp: DateTime.Utc, identity: AnalyticsIdentity, traceId: Option<string>, metadata: AnalyticsMetadata, event: TelemetryEvent }` (no duplicated event variant definitions).
  - `AnalyticsEvent.define({ pluginId, suffix, schema })` and `AnalyticsEvent.decodeOption(def, envelope)` — enables cast-free `Match` on `envelope.event` and schema-validated decoding on custom user events.
- **`src/analytics/driver.ts`**:
  - `AnalyticsDriverOperation = Schema.Literals(["flush", "shutdown"])`.
  - `AnalyticsDriverError` (`Data.TaggedError`) with `driver`, `operation`, `reason` (scrubbed of credentials/tokens), `statusCode: Option<number>`, `retryable: boolean`.
  - `AnalyticsBatch`: `{ events: ReadonlyArray<AnalyticsEnvelope>, flushedAt: DateTime.Utc, attempt: number }`.
  - `AnalyticsDriver` (`Context.Service`): `{ name, flush(batch), shutdown? }`.
  - `AnalyticsDrivers`: `noop()`, `console(options?)`, `memory()` (returning `{ layer, store }`), `callback({ name?, onFlush, onShutdown? })`, and `fanOut({ drivers })` (always `"best-effort"` failure-isolated).
- **`src/analytics/service.ts`**:
  - `AnalyticsDisabled = Context.Reference<boolean>` and `Analytics.withNoAnalytics(effect)`.
  - `AnalyticsHmacSecret = Context.Service<Redacted.Redacted<string>>` (optional per-request override via `WorkerHandler` `requestLayer`).
  - `AnalyticsPrivacyMode` (`Data.TaggedEnum`): `Anonymous` (default) | `Hashed({ hmacSecret: Redacted.Redacted<string>, includeDistinctId: boolean, includeGuildId: boolean })` (Web Crypto `crypto.subtle` HMAC-SHA256 outputting lowercase `hex`, `workerd`-safe) | `Identified({ includeDistinctId: boolean, includeGuildId: boolean })` (produces `AnalyticsIdentity.Raw`).
  - `AnalyticsFilter = (envelope: AnalyticsEnvelope) => Option.Option<AnalyticsEnvelope>`.
  - `Analytics` (`Context.Service`): `track(def, payload, options?)` and `flush`, plus static `Analytics.currentRun`, `Analytics.withNoAnalytics`, `Analytics.track`, and `Analytics.flush`.
  - Reuses `DEFAULT_REDACT_KEYS` and `redactValue` from `#observability`, adding analytics-specific keys (`content`, `message`, `email`, `ip`, `custom_id`, `raw_params`) and capping metadata (`maxKeys: 32`, `maxValueLength: 512`).
- **`src/analytics/plugin.ts`**:
  - `AnalyticsDropStrategy = Schema.Literals(["drop-newest", "drop-oldest"])`.
  - `AnalyticsFlushStrategy` (`Data.TaggedEnum`): `Auto` (default) | `PerRequest({ timeoutMs })` | `Buffered({ maxBatchSize, flushInterval, maxQueueSize, dropStrategy })`.
  - Defaults: `maxBatchSize: 100`, `flushInterval: Duration.seconds(5)`, `maxQueueSize: 1_000`, `dropStrategy: "drop-newest"`, `timeoutMs: 5_000`, `shutdownTimeoutMs: 5_000`, `maxRetries: 2`, `retryBaseDelayMs: 200`.
  - `AnalyticsPlugin.make(options)` provides `Analytics | TelemetrySink` via `Layer.effectContext` (with `Effect.addFinalizer` for bounded shutdown drain), attaches the `AnalyticsFlusher` `PluginDaemon` (`startAfter: "boot"`) for `Auto` and `Buffered`, maps `"drop-newest"` → `Queue.dropping` and `"drop-oldest"` → `Queue.sliding`, retries `retryable` driver errors with exponential backoff (`maxRetries: 2`, `200ms` base), checks `Effect.serviceOption(AnalyticsDriver)` / `Effect.serviceOption(AnalyticsHmacSecret)` for Workers `requestLayer` overrides, and guarantees `mwE: never`.

### 5. SCUtilities Integration Contract (Cast-Free `Match`)

```ts
AnalyticsDrivers.callback({
  name: "scutilities-pg-redis",
  onFlush: (batch) =>
    Effect.forEach(batch.events, (envelope) =>
      Match.value(envelope.event).pipe(
        Match.tag("InteractionCompleted", (ev) => {
          const guildId = Match.value(envelope.identity).pipe(
            Match.tag("Raw", (id) => id.guildId),
            Match.orElse(() => Option.none()),
          );
          if (Option.isNone(guildId) || Option.isNone(ev.commandLabel)) return Effect.void;
          return recordGuildCommand({
            guildId: guildId.value,
            dayEpochMs: DateTime.toEpochMillis(envelope.timestamp),
            command: ev.commandLabel.value,
            outcome: ev.outcome,
            reason: Option.orElse(ev.guardCode, () => ev.errorTag),
            durationMs: ev.durationMs,
          });
        }),
        Match.orElse(() => Effect.void),
      ),
    ),
});
```

---

## Alternatives Considered

### Alternative A: Pure Middleware-Only Tracking (`Plugin.middleware` Without a Core `TelemetrySink` Port)

- **Pros**: Requires zero edits to `src/bot/lifecycle.ts` or `src/observability/index.ts`; keeps `conducord/analytics` completely external to core.
- **Cons**: Hits an unfixable Phase 1 / Phase 2 blind spot in `InteractionDispatcher`. A `pre-ack` middleware exits before Phase 2 (`resolved.execute`) on deferred routes and records 0ms false-successes; a `post-ack` middleware never runs when `IngressInterceptor`, `pre-ack` guards (`GuardError`), route/customId decoding, or `AckPolicyViolationError` short-circuit the interaction.
- **Reason for Rejection**: Rejected because incomplete coverage of deferred executions and early guard/ingress rejections makes command analytics inaccurate in production.

### Alternative B: Separate Git Repository per Official Plugin (`conducord-analytics`, `conducord-cache`, etc.)

- **Pros**: Independent semver, isolated git history, and separate npm release cadence per plugin.
- **Cons**: While Conducord is pre-1.0 (`v0.5.x`) and `effect` v4 / `effecord` are evolving quickly, any change to `Plugin.make`, `MiddlewareDefinition`, `Invocation`, or `Observability` forces coordinated multi-repo PRs, peer-range bumps, and staggered releases. It also duplicates the multi-runtime CI matrix (`Node 22/24/26`, `Bun`, `Deno`, `workerd`), linter configs, and documentation sync.
- **Reason for Rejection**: Rejected because lightweight, dependency-minimal official plugins remain subpath exports in `conducord`, reserving separate repos for standalone libraries (such as `effecord`) or community plugins.

### Alternative C: In-Memory `AnalyticsRun.wait()` Timer State Machine for Multi-Step Forms

- **Pros**: Mirrors SCUtilities' existing CommandKit `CommandRun.wait()` + `setTimeout(MAX_COMMAND_LIFETIME_MS)` + `AsyncLocalStorage` pattern for multi-step modal/button forms.
- **Cons**: Incompatible with Conducord's stateless `CustomId` routing and Cloudflare Workers, where follow-up button/modal interactions can execute on a different isolate or after a process restart. Holding open timers per command leaks memory under burst traffic and emits false `"expired"` outcomes whenever a user dismisses a Discord modal without submitting.
- **Reason for Rejection**: Rejected due to stateless runtime incompatibility. Single-interaction `Defer*` replies are already measured across Phase 1 → Phase 2 by `InteractionDispatcher`, and multi-step user funnels are modeled as stateless correlated events or application-level operation analytics.

### Alternative D: Wrapping Node-Only Vendor SDKs (`posthog-node`, `@umami/node`) with a Single Provider Slot

- **Pros**: Less HTTP batching code to write for PostHog/Umami and direct parity with `@commandkit/analytics`.
- **Cons**: Breaks the `workerd` export condition, introduces fast-churning third-party dependencies into the core package, and restricts applications to one provider instead of fanning out to both a local database/Redis sink and an external service.
- **Reason for Rejection**: Rejected to maintain multi-runtime compatibility (`workerd`, `Node`, `Bun`, `Deno`) and zero required external vendor SDKs.

### Alternative E: Untyped `Record<string, unknown>` Payloads, Raw `string` IDs, and Optional Boolean Capture Flags

- **Pros**: Smaller initial type surface without a closed `Data.TaggedEnum` envelope, `AnalyticsIdentity` union, or `ReadonlyArray<AnalyticsInvocationKind>` filter.
- **Cons**: Forces `as` type assertions and manual `._tag ===` checks in user callback drivers (violating Conducord's `no-type-assertion` and `Match` standards); allows swapping `GuildId`/`UserId` or misbranding an HMAC-SHA256 digest as a Snowflake; and turns capture options into optional boolean tristates.
- **Reason for Rejection**: Rejected because it violates Conducord's zero-cast Effect v4.2 type soundness and linting rules.

---

## Non-Functional Requirements

- **Security & Privacy**:
  - Default `AnalyticsPrivacyMode.Anonymous()` omits all Discord IDs (`userId`, `guildId`, `channelId`).
  - `AnalyticsPrivacyMode.Hashed` requires `hmacSecret: Redacted.Redacted<string>` and computes lowercase `hex` HMAC-SHA256 via Web Crypto (`crypto.subtle`) so 64-bit Discord snowflakes cannot be reversed via rainbow tables.
  - Core emission never includes `customId`, `rawParams`, slash option values, `focusedOptionValue`, `targetMessage`, `interaction_id`, or `error.message` / stack traces—only bounded `routeKey`, `commandLabel`, `guardCode`, and `errorTag` (`_tag` / `"Defect"` / `"UnknownError"`).
  - Custom event properties enforce `Schema.JsonObject`, reuse `DEFAULT_REDACT_KEYS` / `redactValue` from `#observability` (extended with `content`, `message`, `email`, `ip`, `custom_id`, `raw_params`), and cap metadata at `maxKeys: 32` and `maxValueLength: 512`.
- **Performance & Latency**:
  - Negligible overhead when `AnalyticsPlugin` is not installed (`Effect.serviceOption(TelemetrySink)` short-circuits immediately).
  - Non-blocking on Discord's 3-second ACK budget: `Buffered` mode enqueues into a bounded `Queue.dropping` / `Queue.sliding` in O(1) and flushes on a background `PluginDaemon`; `PerRequest` mode flushes asynchronously inside `result.followup` (`executionCtx.waitUntil` on Workers).
  - `autocomplete` is excluded from the default `capture` array to avoid high-frequency event inflation from autocomplete keystrokes.
- **Rollout & Compatibility**:
  - Strictly additive on `feat/v0.5.0-rc`: existing bots that do not install `AnalyticsPlugin` see zero breaking API changes and zero added `R` requirements.
  - Subpath export isolation verified by `test/bundle-isolation.test.ts` (no `effecord/gateway` or Node-only imports in `conducord/analytics`).

## Risks & Mitigations

- **Queue saturation under burst traffic**: Bounded `maxQueueSize` (`1_000`) drops events rather than growing memory unboundedly. Mitigated by logging a warning via `Effect.logWarning` on drop events and tracking dropped count.
- **Slow driver on graceful shutdown**: A hanging `driver.flush` or `driver.shutdown` could stall bot exit. Mitigated by wrapping shutdown drain in `Effect.timeoutOption(shutdownTimeoutMs)` (`5_000` ms default).
- **Credential leakage in `AnalyticsDriverError`**: Driver errors or HTTP URLs could contain tokens if logged verbatim. Mitigated by scrubbing secrets/query credentials in `AnalyticsDriverError.reason` and routing errors to `onDriverError` / warning logs.
- **Cloudflare Workers `EnvBindings` access**: `Conducord.make` requires `appLayer` `RIn = never`. Mitigated by supporting per-request `AnalyticsDriver` / `AnalyticsHmacSecret` lookup via `Effect.serviceOption` injected through `WorkerHandler`'s `requestLayer`.

## Future Improvements

- **Thin `fetch`-based subpath drivers**: `conducord/analytics/posthog`, `conducord/analytics/umami`, and `conducord/analytics/clickhouse` (with table/identifier regex validation `^[A-Za-z_][A-Za-z0-9_]*$`) on top of `AnalyticsDriver`.
- **Optional sibling-plugin telemetry**: Emit `TelemetryEvent` variants from `src/cache/cache.ts` (`"hit" | "miss"`), `src/rate-limit/middleware.ts` + `src/rate-limit/http.ts` (`RateLimitDenied`), and `src/tasks/plugin.ts` (`TaskCompleted`, fixing lazy `TelemetrySink` resolution) in a follow-up PR.
- **Error-tracking / tracing adapters**: Sentry and OTLP exporters belong in `conducord/observability`.

---

## Detailed Implementation Plan

### Phase 1: Core Port & Interaction Lifecycle

1. **`package.json` & `tsconfig.json` (Modify)**:
   - Add `"#analytics/*"` to `package.json` `"imports"` and `"./analytics"` (`types`, `workerd`, `node`, `default`) to `"exports"`.
   - Add `"#analytics/*": ["./src/analytics/*.ts"]` to `tsconfig.json` `compilerOptions.paths`.
2. **`src/observability/index.ts` (Modify)**:
   - Export `DEFAULT_REDACT_KEYS` and `redactValue`.
   - Add `TelemetryEventName`, `TelemetryInvocationKind`, `TelemetryOutcome`, `TelemetryEvent` (`Data.TaggedEnum`), `TelemetryRunHandle`, `CurrentTelemetryRun`, `TelemetrySink`, and `Observability.emitTelemetry`.
3. **`src/bot/lifecycle.ts` (Modify)**:
   - Measure monotonic duration from Phase 1 entry via `Clock.currentTimeNanos`.
   - Wrap `dispatchWithFollowup` and `dispatchAutocomplete` with `TelemetrySink.withInvocationBuffer` and bind `CurrentTelemetryRun` `Ref`.
   - Emit `TelemetryEvent.InteractionCompleted` on all terminal paths (`IngressDecision.Deny`, Phase 1 decode/guard/ack errors, `Immediate` routes, `dispatchAutocomplete`, and Phase 2 `Defer*` routes).
   - Compose the closed-over `flush` onto `result.followup` (and run inline `Effect.ensuring(flush)` on direct Phase 1 failure exits).
   - Add `PerRequest` fallback when `WorkerHandler.scheduled` / `HttpEdge` or unbuffered fibers emit outside `InteractionDispatcher`.

### Phase 2: `conducord/analytics` Core Modules & Built-In Drivers

4. **`src/analytics/events.ts` (Create)**: `AnalyticsIdentity`, `AnalyticsEnvelope` (wrapping `TelemetryEvent`), `AnalyticsEvent.define`, and `AnalyticsEvent.decodeOption`.
5. **`src/analytics/driver.ts` (Create)**: `AnalyticsDriverOperation`, `AnalyticsDriverError`, `AnalyticsBatch`, `AnalyticsDriver`, and `AnalyticsDrivers` (`noop`, `console`, `memory`, `callback`, `fanOut`).
6. **`src/analytics/service.ts` (Create)**: `AnalyticsDisabled`, `AnalyticsHmacSecret`, `AnalyticsPrivacyMode`, `AnalyticsFilter`, `Analytics` service/statics, and `#observability`-backed metadata redaction/caps.
7. **`src/analytics/plugin.ts` (Create)**: `AnalyticsDropStrategy`, `AnalyticsFlushStrategy`, and `AnalyticsPlugin.make` using `Layer.effectContext` + `Effect.addFinalizer`, daemon-activated `Buffered` vs `PerRequest` routing, `Queue.dropping`/`Queue.sliding`, bounded retries, and `mwE: never`.
8. **`src/analytics/index.ts` (Create)**: Public barrel exporting all `conducord/analytics` symbols.

### Phase 3: Tests, Smoke Checks & Documentation

9. **`test/analytics.test.ts` (Create) & `test/bundle-isolation.test.ts` (Modify)**:
   - Test immediate, deferred, and autocomplete interaction capture + monotonic `durationMs`.
   - Test `IngressDecision.Deny`, `RouteNotFoundError`, `CustomIdDecodeError`, `AckPolicyViolationError`, and `pre-ack` `GuardError` capture.
   - Test `Analytics.currentRun` (`fail`, `reject`, `setMetadata`) and `Analytics.withNoAnalytics`.
   - Test `AnalyticsPrivacyMode` (`Anonymous`, Web Crypto HMAC-SHA256 `Hashed`, `Identified`) and per-request `requestLayer` secret/driver override.
   - Test `AnalyticsEvent.define` + `decodeOption`, metadata key/length caps, and redaction.
   - Test `Buffered` (`drop-newest` vs `drop-oldest`, daemon flush, bounded shutdown drain), `PerRequest` (`result.followup` flush after `Context.Reference` unwind), retryable error backoff, and `fanOut` error isolation.
   - Test `Match` exhaustiveness on `envelope.event` and `test/bundle-isolation.test.ts` for `conducord/analytics`.
10. **Docs, TypeDoc & Smoke Scripts**:
    - `website/src/content/docs/plugins/analytics.mdx` (Create) & `website/astro.config.mjs` (Modify: add sidebar item + `starlightTypeDoc.entryPoints` for `./analytics`).
    - `scripts/runtime-smoke.mjs` & `scripts/workerd-smoke.mjs` (Modify: import/smoke `conducord/analytics`).
    - `README.md`, `llms.txt`, `CHANGELOG.md`, and `.agents/skills/conducord/references/plugins-and-observability.md` (Modify).

---

### Verification Plan

- **Full Validation**: `bun run validate` (runs build, typecheck `tsc --noEmit` & `tsc -p tsconfig.build.json --noEmit`, `effect-tsgo oxlint`, `oxfmt --check`, and `bun test --timeout 15000`).
- **Multi-Runtime CI**: Verify GitHub Actions matrix (`Bun`, `Node 22/24/26`, `Deno 2`, `Cloudflare Workers (workerd)`, `CI Gate`) passes on the `plugins/analytics` PR targeting `feat/v0.5.0-rc`.

---

_Drafted and resolved with EGM_
