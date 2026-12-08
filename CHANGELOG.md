# Changelog

All notable changes to `conducord` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-08

### Added
- Core Effect v4 application model (`Conducord.make`, `Command.make`, `Action.make`, `Page.make`, `Event.make`, `Middleware.make`) with `AppLayer` / `RequestLayer` split and static `AckPolicy` enforcement.
- Dual-target runtimes: `WorkerHandler.make` (HTTP-only edge Workers with `RuntimeBindings.tag`) and `BotRunner.make` (long-running Bun/Node Gateway with scoped `FiberSet` shutdown).
- `c1:` Base62 `CustomId` codec with `SnowflakeBase62` and 100-character overflow protection.
- `conducord/ui` initial TSX runtime and serializer for classic and Components v2 trees plus `<Modal>`.
- `conducord/http` (`HttpEdge`) and zero-dependency `conducord/client` JSON-RPC 2.0 proxy.
- `conducord/observability` (`Observability.layer`, `ConsoleLogger`, `StructuredJsonLogger`, `withCorrelation`, `currentTraceId`).
- `conducord generate` split static manifest codegen and `conducord sync` Discord command sync CLI.
