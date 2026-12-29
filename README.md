# conducord

Effect v4-native, full-stack Discord framework built on [`effecord`](https://github.com/Darkiee12/effecord) and `effect` (`^4.2.0`).

- **Documentation**: [darkiee12.github.io/conducord](https://darkiee12.github.io/conducord)
- **LLM Reference**: [`llms.txt`](./llms.txt) / [`llms-full.txt`](https://darkiee12.github.io/conducord/llms-full.txt)

`conducord` provides one typed application model for both serverless HTTP-only edge runtimes (Cloudflare Workers, Vercel, Supabase Edge) and long-running Bun/Node VPS deployments (Gateway + HTTP/RPC dashboard edge).

## Package Subpaths

`conducord` ships as a single package (`"sideEffects": false`) with tree-shakeable subpath exports:

| Subpath                           | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Runtime Notes                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `conducord`                       | `Conducord` (`appLayer`, `runtimeLayer`), `Plugin`, `WorkerHandler`, `BotRunner`, `ReadinessGate`, `IngressDecision`, `IngressDenyResponse`, `IngressInterceptor`, `Command` (`slash`/`subcommand`/`userMenu`/`messageMenu`), `CommandGroup`, `SubcommandGroup`, `RouteMeta` (`key`/`entry`), scoped `onError` (`ctx.fallback()`), `CommandSync`, `Action` (`button`/`select`/`modal`/`menuItem`/`link`), `ModalField` (`text({ schema, required? })`), `Guards`, `Page`, `Event`, `Middleware` (`make`/`empty`/`from`/`andThen`/`concat`), `CommandOption`, `Invocation`, `CustomId`, `SnowflakeBase62`, `RuntimeBindings`, `GatewayCapability`, responders, typed errors | Edge Workers, Bun, Node (`BotRunner` tree-shakes out of Worker bundles) |
| `conducord/ui`                    | `jsxImportSource` TSX runtime, `<Message>` root, `<Format>`, `<CodeBlock>`, `<Mention>`, `<Timestamp>` Discord Markdown, `<Embed>` & `<Poll>` trees, discriminated `<Button>`, entity selects & JSX child options (`<SelectOption>`, `<MediaGalleryItem>`, `<DefaultValue>`), Components v2 (`Container`, `Section`, `TextDisplay`, `Separator`, `MediaGallery`, `File` uploads), Modal V2 (`<Modal>`, `<Label>`, 11 typed modal controls), `Ui.make` / `Ui.makeModal` / `Ui.makeComponent` / `Ui.makeEmbed` / `Ui.makePoll` (`Ui.serialize` aliases), `UiValidationError`                                                                                             | Edge Workers, Bun, Node                                                 |
| `conducord/lint`                  | Effect-native `oxlint` JS plugin via `effect-oxlint` (`conducordLintPlugin`, `conducordLintPlugin.configs.recommended`, `recommendedRules`) with 12 import-aware Discord UI rules (10 error rules incl. `component-bounds` & `text-limits` across JSX and `effecord/builders` + `dynamic-component-bounds` & `prefer-jsx-format` warn)                                                                                                                                                                                                                                                                                                                                 | Dev / CI (`oxlint`)                                                     |
| `conducord/lint/recommended.json` | Static `oxlint` preset for `.oxlintrc.json` `"extends"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Dev / CI (`oxlint`)                                                     |
| `conducord/http`                  | `HttpEdge.fromApp` (with global `middleware`, `requestLayer`, `requestContext`), `HttpEdge.httpFromApp`, `HttpEdge.layer`, `HttpEdge.toWebHandler`, `CloudflareEnv`, `CloudflareExecutionContext`, `RpcContractEntry`, re-exports of `effect/http` & `effect/rpc`                                                                                                                                                                                                                                                                                                                                                                                                      | Edge Workers, Bun, Node                                                 |
| `conducord/client`                | `Client.make<RpcContract>`, `Client.fromRequest` (SSR header forwarding), `Client.withOptions`, `ClientCallOptions` (`signal`/`timeoutMs`/`headers`), `credentials` typed JSON-RPC 2.0 `fetch` proxy                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | **Zero runtime dependencies** (browser, SSR, Bun, Node)                 |
| `conducord/cache`                 | `Cache.read`, `Cache.readWrite`, `CacheDriver.memory`, `CacheDriver.redis`, `CachePlugin`, `CacheStore`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Edge Workers, Bun, Node                                                 |
| `conducord/rate-limit`            | `RateLimitPlugin`, `RateLimit.guard`, `RateLimit.check`, `RateLimit.headers`, `RateLimit.httpMiddleware`, `extractHttpClientKey`, `HttpProxyTrust`, `RateLimitStore.memory`, `RateLimitStore.redis` (atomic Lua `EVAL` + `INCR`/`PEXPIRE`/`PTTL` fallback), dynamic/user/role policies & bypasses                                                                                                                                                                                                                                                                                                                                                                      | Edge Workers, Bun, Node                                                 |
| `conducord/tasks`                 | `Task.make`, `Task.spec`, `Task.handler`, `TaskSchedule` (`Once` / `Cron`), `TaskScheduler`, `TaskProducer`, `MemoryTaskDriver`, `TasksPlugin.make`, `TasksPlugin.producer`, `TasksPlugin.gateway`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Edge Workers (`TasksPlugin.producer`, `triggerCron`), Bun, Node         |
| `conducord/tasks/bullmq`          | `BullMQTaskDriver.layer` (BullMQ v6 `upsertJobScheduler`, optional `bullmq` peer dep)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Bun, Node (Gateway/VPS)                                                 |
| `conducord/prefix`                | `PrefixPlugin.make`, `PrefixCommand.make`, `PrefixOption`, `PrefixMiddleware`, `PrefixGuards`, `PrefixResponder`, `PrefixInvocation` (`@bot` default + per-server `resolvePrefix`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Bun, Node (Gateway/VPS)                                                 |
| `conducord/analytics`             | `AnalyticsPlugin.make`, `Analytics` (`track`, `flush`, `currentRun`, `withNoAnalytics`), `AnalyticsEvent` (`define`, `decodeOption`), `AnalyticsDrivers` (`noop`, `console`, `memory`, `callback`, `fanOut`), `AnalyticsPrivacyMode` (`Anonymous`, `Hashed` via Web Crypto HMAC-SHA256, `Identified`), `AnalyticsFlushStrategy` (`Auto`, `PerRequest`, `Buffered`), `AnalyticsHmacSecret`                                                                                                                                                                                                                                                                              | Edge Workers, Bun, Node                                                 |
| `conducord/observability`         | `Observability.layer` (`environment`, `version`, `minLevel` incl. `"Trace"`), `Observability.emitTelemetry`, `TelemetrySink`, `TelemetryEvent`, `CurrentTelemetryRun`, `ConsoleLogger`, `StructuredJsonLogger`, `currentTraceId`, `withCorrelation`, `DEFAULT_REDACT_KEYS`, `redactValue`                                                                                                                                                                                                                                                                                                                                                                              | Edge Workers, Bun, Node                                                 |
| `conducord/testing`               | `TestCommand` (`execute`/`autocomplete`), `TestAction` (`execute` with modal fields), `TestInvocation`, `TestFixtures`, `ContextMenuTarget` (`Data.TaggedEnum`), and `TestMiddleware` (`run`/`runWith`) for zero-Gateway, zero-cast unit testing                                                                                                                                                                                                                                                                                                                                                                                                                       | Dev / Test (zero `node:*` / Gateway imports)                            |
| `conducord/activity`              | Pure Effect v4 Discord Embedded App (Activity) `postMessage` IPC client with full 1-to-1 parity (35/35 commands, 13/13 events), `Activity.run` / `Activity.layer` (auto-awaiting `READY`), `ActivityTransport` (`live`/`test`/`memory`), `ActivitySpeakingTarget` ADT, branded Discord entity IDs (`ActivityGuildId`, `ActivityChannelId`, `ActivityUserId`, `ActivityClientId`, etc.), O(1) extensible enums (`Unknown({ code })`), `ActivityPermission` (49-flag bitfield map) + `hasActivityPermission`, `ActivityProxy` (`url`, `rewriteUrl`, opt-in `Effect.Scope`-managed `patchUrlMappings`), and `Data.TaggedError` failures                                   | **Zero `zod` / `effecord` / `node:*`** (browser, SSR, tests)            |
| `conducord/command-tree`          | Deep command hierarchies beyond Discord's 3-level limit: `CommandTree` (`root`/`group`/`branch`/`leaf`/`defineBranch`/`defineSubBranch`), `CommandTreePlugin.make`, `commandTreeCodegen()`, `TreeParam`, `TreeShared`, `TreeParamError`, `CommandTreeDraftStore`, `CommandTreeDraftStoreFromCacheLayer`, `VisibilityGuard`, `"positional"`, `"autocomplete"`, and `"modal"` modes, cascading menus, stateless 1–5 param modals, and 6+ param multi-modal wizards | Edge Workers, Bun, Node (zero `node:*` / Gateway imports) |
| `conducord/config`                | `defineConfig`, `defineCodegenPlugin`, `isCodegenPlugin`, `loadProjectConfig`, and `ConfigLoadError` for `conducord.config.{ts,mts,mjs,js}` and `codegen.plugins` | Dev / CI (`bun` / Node) |
| `conducord` (CLI bin)             | `conducord init`, `conducord dev` (`--hmr`, `--sync-guild`), `conducord generate`, `conducord sync`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Dev / CI (`bun` / Node)                                                 |

## Quick Start

### 0. Scaffold a New Project (`bunx conducord init`)

```bash
# Interactive (prompts for VPS vs Cloudflare Worker template)
bunx conducord init my-bot

# Non-interactive for CI or coding agents
bunx conducord init my-bot --template vps --yes
bunx conducord init my-worker-bot --template worker --yes
```

`conducord init` scaffolds `package.json`, `tsconfig.json`, `.oxlintrc.json` (with `conducord/lint`), `.vscode/settings.json`, starter `ping` command + `hello` action, template-specific `AGENTS.md`, `.agents/skills/conducord/SKILL.md`, `.env.example`, and runs initial route codegen immediately.

### 1. Define Commands, Ordered Middleware, Co-Located Context Menus, and Typed Actions

Configure `tsconfig.json` for `conducord/ui`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "conducord/ui"
  }
}
```

File-routed modules under `src/routes/bot/commands/` support role-segmented command constructors (`Command.slash`, `Command.subcommand`, `Command.userMenu`, `Command.messageMenu`), tree-walking up to 3 levels deep via `_group.ts` metadata files, and co-located context menus (`export const userMenu` / `export const messageMenu`) lifted to top-level routes by `conducord generate`:

- `src/routes/bot/commands/ping.tsx` (`Command.slash(...)`) -> `/ping`
- `src/routes/bot/commands/mod/_group.ts` (`CommandGroup.meta(...)`) + `src/routes/bot/commands/mod/wordcount.ts` (`Command.subcommand(...)` + optional `export const messageMenu = Command.messageMenu(...)`) -> `/mod wordcount` + top-level `"Count Words"` message context menu
- `src/routes/bot/commands/mod/role/_group.ts` (`SubcommandGroup.meta(...)`) + `src/routes/bot/commands/mod/role/add.ts` (`Command.subcommand(...)`) -> `/mod role add`

`src/routes/bot/commands/mod/_group.ts`:

```ts
import { Permission } from "effecord/model/permission";
import { CommandGroup, Guards, Middleware } from "conducord";

export default CommandGroup.meta({
  description: "Moderation commands",
  defaultMemberPermissions: Permission.of("ManageRoles"),
  registration: "guild",
  middleware: Middleware.from(Guards.guildOnly()).pipe(
    Middleware.andThen(Guards.requirePermissions(["ManageRoles"])),
  ),
});
```

`src/routes/bot/commands/mod/wordcount.ts`:

```ts
import { Effect, Option } from "effect";
import { Command, CommandOption, DeferredResponder, InitialResponder, Invocation } from "conducord";

const countWords = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

export default Command.subcommand({
  description: "Count words in a message",
  options: {
    topic: CommandOption.string({
      description: "Topic filter",
      required: true,
      autocomplete: true,
    }),
  },
  autocomplete: {
    topic: ({ focused }) =>
      Effect.succeed([{ name: `Match: ${focused}`, value: focused || "general" }]),
  },
  ackPolicy: (invocation) =>
    Effect.succeed(Option.isSome(Invocation.guildId(invocation)) ? "DeferEphemeral" : "Defer"),
  handler: ({ options }) =>
    Effect.gen(function* () {
      const deferred = yield* DeferredResponder;
      yield* deferred.editReply(`Word count: ${String(countWords(options.topic))}`);
    }),
});

export const messageMenu = Command.messageMenu({
  name: "Count Words",
  registration: "guild",
  handler: ({ invocation }) =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply({
        content: `Word count: ${String(countWords(invocation.targetMessage.content))}`,
        ephemeral: true,
      });
    }),
});
```

`src/routes/bot/actions/confirm.ts`:

```ts
import { Effect, Schema } from "effect";
import { Action, InitialResponder, SnowflakeBase62 } from "conducord";

export default Action.button({
  id: "confirm",
  params: [SnowflakeBase62, Schema.FiniteFromString] as const,
  ackPolicy: "Immediate",
  handler: ({ params: [guildId, page] }) =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply({ content: `Confirmed guild ${guildId} page ${String(page)}` });
    }),
});
```

`src/routes/bot/commands/ping.tsx`:

```tsx
import { Effect, Option } from "effect";
import { Command, CommandOption, InitialResponder } from "conducord";
import { ActionRow, Button, Message, Ui } from "conducord/ui";
import confirmAction from "../actions/confirm";

export default Command.slash({
  name: "ping",
  description: "Replies with a button",
  options: {
    note: CommandOption.string({ description: "Optional note" }),
  },
  handler: ({ options }) =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      const customId = yield* confirmAction.customId(["123456789012345678", 1]);
      const payload = yield* Ui.serialize(
        <Message content={Option.getOrElse(options.note, () => "Pong!")} ephemeral>
          <ActionRow>
            <Button label="Confirm" customId={customId} />
          </ActionRow>
        </Message>,
      );

      yield* responder.reply(payload);
    }),
});
```

### 2. Compose Full-Stack Plugins, App Middleware, and `commandDefaults`

Bundle Discord routes, `Layer.scoped` services, phased middleware stacks, background `daemons` (`startAfter: "boot" | "ready"`), `ingressInterceptors`, typed RPC groups, and raw HTTP routes in plugins—or attach `rpcGroup`/`rpcGroups`, `rawRoutes`, and `ingressInterceptors` directly on `Conducord.make`. Plugin layers compose left-to-right via `Layer.provideMerge`, allowing later plugins to depend on services from `appLayer` or earlier plugins:

```ts
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Rpc, RpcGroup } from "effect/rpc";
import { Conducord, Middleware, Plugin } from "conducord";
import { botRoutes } from "./conducord.bot.gen";

const HealthRpc = Rpc.make("healthCheck", {
  success: Schema.Struct({ ok: Schema.Boolean }),
});

const HealthGroup = RpcGroup.make(HealthRpc);

const healthPlugin = Plugin.make({
  name: "health",
  rpcGroup: HealthGroup,
  rawRoutes: [HttpRouter.route("GET", "/healthz", HttpServerResponse.text("ok"))],
  layer: HealthGroup.toLayer({
    healthCheck: () => Effect.succeed({ ok: true }),
  }),
});

const appMiddleware = Middleware.empty.pipe(
  Middleware.andThen(
    Middleware.make({
      name: "request-timer",
      phase: "pre-ack",
      scope: "all",
      run: (_invocation, next) => next,
    }),
  ),
);

const app = Conducord.make({
  routes: botRoutes,
  plugins: [healthPlugin],
  middleware: appMiddleware,
  commandDefaults: {
    contexts: ["guild", "bot-dm", "private-channel"],
    integrationTypes: ["guild", "user"],
  },
  appLayer: Layer.empty,
});
```

### 3. Static Discord JSX Linting (`conducord/lint`)

Enable the Effect-native `oxlint` plugin in `.oxlintrc.json`:

```json
{
  "jsPlugins": ["conducord/lint"],
  "extends": ["./node_modules/conducord/dist/lint/recommended.json"]
}
```

### 4. Run on Cloudflare Workers (HTTP-Only Edge or Unified `HttpEdge.fromApp`)

Use `WorkerHandler.make` for pure Discord interaction Workers, or `HttpEdge.fromApp` to serve Discord interactions, plugin/app RPC groups, and raw HTTP routes on one shared `Layer.MemoMap`:

```ts
import { Effect, Layer } from "effect";
import { Conducord, RuntimeBindings, WorkerHandler } from "conducord";
import { Observability } from "conducord/observability";
import { botRoutes } from "./conducord.bot.gen";

interface Env {
  readonly DISCORD_PUBLIC_KEY: string;
}

const AppEnv = RuntimeBindings.tag<Env>("AppEnv");

const app = await Effect.runPromise(
  Conducord.make({
    routes: botRoutes,
    appLayer: Observability.layer({ mode: "prod", service: "my-bot" }),
  }),
);

export default WorkerHandler.make<Env>(app, {
  publicKey: (env) => env.DISCORD_PUBLIC_KEY,
  requestLayer: (_request, env) => Layer.succeed(AppEnv, env),
  interactionsPath: "/interactions",
});
```

### 5. Run on Bun / Node VPS (Gateway + HTTP/RPC Dashboard)

```ts
import { Effect } from "effect";
import { BotRunner, Conducord } from "conducord";
import { Observability } from "conducord/observability";
import { botRoutes } from "./conducord.bot.gen";

const program = Effect.gen(function* () {
  const app = yield* Conducord.make({
    routes: botRoutes,
    appLayer: Observability.layer({ mode: "dev", verbosity: "concise" }),
  });

  const runner = BotRunner.make(app);
  yield* runner.start;
});
```

`BotRunner.make` consumes `app.appLayer`, provides `ReadinessGate` (completed on the first Gateway `"Ready"` event), runs plugin `daemons` (`startAfter: "boot" | "ready"`), enforces `IngressInterceptor` hooks, drains in-flight deferred Phase 2 followups on shutdown (`shutdownDrainTimeout`), supports decoupled topologies and bounded concurrency (`eventsOnly`, `interactionConcurrency`, `eventConcurrency`, `memoMap`), computes `runner.requiredGatewayEvents` (always including `"Ready"`), and emits a structured startup log with registered `commands`, `actions`, `events`, and `shards`.

### 6. Colocated RPC Edge & Zero-Dep Browser / SSR Client

Server (`conducord/http`) — use `HttpEdge.fromApp` (with optional global `middleware`, `requestLayer`, or `requestContext`) for unified interactions + HTTP/RPC, or `HttpEdge.httpFromApp` to serve app RPC and raw HTTP routes standalone without Discord interaction verification:

```ts
import { HttpEdge } from "conducord/http";

const edge = HttpEdge.fromApp(app, {
  publicKey: (env) => env.DISCORD_PUBLIC_KEY,
  interactionsPath: "/interactions",
  rpcPath: "/api/rpc",
});

export default { fetch: edge.fetch };
```

Non-Effect browser and SSR dashboards (`conducord/client`, zero Effect runtime; Effect clients can use `effect/rpc`'s `RpcClient.make` directly):

```ts
import { Client } from "conducord/client";
import type { RpcContract } from "./conducord.api.gen";

const api = Client.make<RpcContract>({
  url: "https://api.example.com/api/rpc",
  credentials: "include",
  timeoutMs: 5_000,
});

const result = await api.healthCheck();

// SSR request header forwarding (cookie, authorization, traceparent) & per-call options:
const ssrApi = Client.fromRequest<RpcContract>(request, { url: "https://api.example.com/api/rpc" });
const scopedApi = Client.withOptions(ssrApi, { timeoutMs: 2_000, headers: { "x-source": "ssr" } });
```

## CLI

```bash
# Scaffold a new VPS or Cloudflare Worker project
bunx conducord init [dir] [--template vps|worker] [--yes] [--force]

# Run debounced route codegen + dev server (auto-detects wrangler.jsonc/json/toml vs VPS)
conducord dev [--routes ./src/routes] [--out ./src] [--entry ./src/index.ts] [--target vps|worker]

# Hot-reload Gateway bot routes via Vite without reconnecting Discord shards + auto-sync guild commands
conducord dev --hmr --sync-guild <GUILD_ID>

# Generate split static manifests (reads conducord.config.ts if present, incl. codegen.plugins)
conducord generate --routes ./src/routes --out ./src [--config ./conducord.config.ts] [--watch]

# Preview command sync against Discord (manifest or full ConducordApp with plugins & commandDefaults)
conducord sync --manifest ./src/conducord.bot.gen.ts --guild <GUILD_ID> --dry-run
conducord sync --app ./src/app.ts --guild <GUILD_ID> --dry-run

# Sync commands to a guild or globally (requires DISCORD_TOKEN or DISCORD_BOT_TOKEN, plus DISCORD_APPLICATION_ID)
conducord sync --manifest ./src/conducord.bot.gen.ts --guild <GUILD_ID>
conducord sync --app ./src/app.ts --global
```

## AI-Friendly Documentation

`conducord` ships a canonical [`llms.txt`](./llms.txt) directly in the npm package (`node_modules/conducord/llms.txt`), referenced by scaffolded `AGENTS.md` and `.agents/skills/conducord/SKILL.md` files so coding agents stay aligned with the installed framework version.

## Architecture & Development

See [`docs/designs/v0.1.0-architecture.md`](./docs/designs/v0.1.0-architecture.md), [`docs/designs/v0.2.0-architecture.md`](./docs/designs/v0.2.0-architecture.md), [`docs/designs/v0.3.0-architecture.md`](./docs/designs/v0.3.0-architecture.md), [`docs/designs/v0.4.0-architecture.md`](./docs/designs/v0.4.0-architecture.md), [`docs/designs/v0.5.0-architecture.md`](./docs/designs/v0.5.0-architecture.md), [`docs/designs/analytics-plugin.md`](./docs/designs/analytics-plugin.md), [`docs/designs/v0.5.1-dx-and-testing.md`](./docs/designs/v0.5.1-dx-and-testing.md), [`docs/designs/v0.6.0-activity-ipc.md`](./docs/designs/v0.6.0-activity-ipc.md), [`docs/designs/v0.7.0-command-tree-architecture.md`](./docs/designs/v0.7.0-command-tree-architecture.md), [`docs/designs/v0.7.0-tier2-dx-and-runtime-ergonomics-rfc.md`](./docs/designs/v0.7.0-tier2-dx-and-runtime-ergonomics-rfc.md), and [`docs/designs/v0.7.0-treegen-plugins-and-command-tree-dx.md`](./docs/designs/v0.7.0-treegen-plugins-and-command-tree-dx.md) for the full design specifications.

```bash
bun run validate
```

## License

MIT
