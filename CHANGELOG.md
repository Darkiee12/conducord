# Changelog

All notable changes to `conducord` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
  - Discriminated `ButtonProps` (`InteractiveButtonProps | LinkButtonProps | PremiumButtonProps`) backed by `Schema.Literals`, plus `ButtonKind`, `UiEmoji`, `UiNode`, and `ThumbnailAccessory` modeled as `Data.TaggedEnum`.
  - Entity selects: `RoleSelect`, `ChannelSelect` (`channelTypes`), and `MentionableSelect`, plus `defaultValues` and `required` across all four entity selects.
  - Components v2 `<File url="attachment://..." spoiler? />` component.
  - String and custom Snowflake emoji support (`UiEmojiInput`) on `Button` and `StringSelect` options.
  - `<TextDisplay>` text children (`TextDisplayChild`) with strict compile-time rejection of raw text in non-text containers and `INVALID_TEXT_CHILD` runtime validation.
  - `<Message>` root component composing `MessageBitSet` (`ephemeral`, `IsComponentsV2`, custom `flags`), rejecting nested/fragment-wrapped `<Message>` (`INVALID_NESTING`) and v2-incompatible `content`/`embeds` (`V2_INCOMPATIBLE_FIELDS`).
- **`conducord/lint` & `conducord/lint/recommended.json`**:
  - Zero-dependency `oxlint` JS plugin with import-aware JSX resolution (named, aliased, and namespace imports) and 5 rules: `no-invalid-child`, `max-action-row-children` (including modal 1-`TextInput` cap), `max-top-level-rows`, `no-v2-with-content`, and `no-duplicate-static-custom-id`.
- **Effect-Native Plugin System (`Plugin.make`)**:
  - Typed `Plugin.make({ name, routes?, layer?, middleware? })` using Effect's `Layer.scoped` for lifecycle teardown.
  - Overloaded `Conducord.make({ plugins })` with heterogeneous tuple inference, `Layer.provideMerge` dependency wiring, `PluginCollisionError`, and interaction-scoped global middleware (applied outer-to-inner before route-local middleware, skipping `EventRoute`s).
- **CLI & Dev Ergonomics**:
  - `conducord init [dir]` (`--template vps|worker`, `--yes`, `--force`) scaffolding VPS and Cloudflare Worker starters with `AGENTS.md`, `.agents/skills/conducord/SKILL.md`, `.oxlintrc.json`, `.vscode/settings.json`, starter `ping` + `hello` routes, and initial route codegen.
  - `conducord dev` with auto-detection of `wrangler.jsonc`/`wrangler.json`/`wrangler.toml` vs VPS, write-if-changed `RouteCodegen.emit`, and 100ms debounced single-flight `RouteCodegen.watch`.
  - `conducord sync --app <path>` to sync plugin-contributed commands from a `ConducordApp` (or `Effect<ConducordApp>`).
  - Package-level `llms.txt` shipped in npm package `"files"` as the canonical AI reference.
- **Startup Telemetry & Observability Hardening**:
  - `BotRunner.start` emits a structured `Conducord bot started` log annotated with `commands`, `actions`, `events`, and `shards`.
  - `Observability` automatically redacts default sensitive annotation keys (`token`, `authorization`, `cookie`, `secret`, `password`, `interaction_token`, `discord_token`, etc.) merged with custom `redactKeys`.

### Fixed

- `conducord sync` now reads `DISCORD_TOKEN` first and falls back to `DISCORD_BOT_TOKEN` via `Config.orElse`.
- Eliminated recursive array spread allocations in `flattenFragments` and `normalizeChildren`.
- `package.json` `"validate"` script now runs `bun run build` before `check` and `test`.

## [0.1.0] - 2026-12-08

### Added

- Core Effect v4 application model (`Conducord.make`, `Command.make`, `Action.make`, `Page.make`, `Event.make`, `Middleware.make`) with `AppLayer` / `RequestLayer` split and static `AckPolicy` enforcement.
- Dual-target runtimes: `WorkerHandler.make` (HTTP-only edge Workers with `RuntimeBindings.tag`) and `BotRunner.make` (long-running Bun/Node Gateway with scoped `FiberSet` shutdown).
- `c1:` Base62 `CustomId` codec with `SnowflakeBase62` and 100-character overflow protection.
- `conducord/ui` initial TSX runtime and serializer for classic and Components v2 trees plus `<Modal>`.
- `conducord/http` (`HttpEdge`) and zero-dependency `conducord/client` JSON-RPC 2.0 proxy.
- `conducord/observability` (`Observability.layer`, `ConsoleLogger`, `StructuredJsonLogger`, `withCorrelation`, `currentTraceId`).
- `conducord generate` split static manifest codegen and `conducord sync` Discord command sync CLI.
