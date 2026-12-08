# Changelog

All notable changes to `conducord` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
