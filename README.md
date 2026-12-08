# conducord

Effect v4-native, full-stack Discord framework built on [`effecord`](https://github.com/Darkiee12/effecord) and `effect` (`^4.1.7`).

`conducord` provides one typed application model for both serverless HTTP-only edge runtimes (Cloudflare Workers, Vercel, Supabase Edge) and long-running Bun/Node VPS deployments (Gateway + HTTP/RPC dashboard edge).

## Package Subpaths

`conducord` ships as a single package (`"sideEffects": false`) with tree-shakeable subpath exports:

| Subpath | Contents | Runtime Notes |
| --- | --- | --- |
| `conducord` | `Conducord`, `WorkerHandler`, `BotRunner`, `Command`, `Action`, `Page`, `Event`, `Middleware`, `CommandOption`, `CustomId`, `SnowflakeBase62`, `RuntimeBindings`, `GatewayCapability`, responders, typed errors | Edge Workers, Bun, Node (`BotRunner` tree-shakes out of Worker bundles) |
| `conducord/ui` | `jsxImportSource` TSX runtime, classic + Components v2 elements, `Ui.serialize` / `Ui.serializeModal`, `UiValidationError` | Edge Workers, Bun, Node |
| `conducord/http` | `HttpEdge.layer`, `HttpEdge.toWebHandler`, `RpcContractEntry`, re-exports of `effect/http` & `effect/rpc` | Edge Workers, Bun, Node |
| `conducord/client` | `Client.make<RpcContract>` typed JSON-RPC 2.0 `fetch` proxy | **Zero runtime dependencies** (browser, SSR, Bun, Node) |
| `conducord/observability` | `Observability.layer`, `ConsoleLogger`, `StructuredJsonLogger`, `currentTraceId`, `withCorrelation` | Edge Workers, Bun, Node |
| `conducord` (CLI bin) | `conducord generate` and `conducord sync` | Dev / CI (`bun`) |

## Quick Start

### 1. Define a Command, Action, and TSX UI

Configure `tsconfig.json` for `conducord/ui`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "conducord/ui"
  }
}
```

File-routed modules under `src/routes/bot/` and `src/routes/api/` use default exports so `conducord generate` can emit static manifests.

`src/routes/bot/actions/confirm.ts`:

```ts
import { Effect, Schema } from "effect";
import { Action, InitialResponder, SnowflakeBase62 } from "conducord";

export default Action.make({
  routePath: "actions/confirm",
  params: [SnowflakeBase62, Schema.FiniteFromString] as const,
  handler: ({ params: [guildId, page] }) =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply({ content: `Confirmed guild ${guildId} page ${String(page)}` });
    }),
});
```

`src/routes/bot/commands/ping.tsx`:

```tsx
import { Effect } from "effect";
import { Command, CommandOption, InitialResponder } from "conducord";
import { ActionRow, Button, Ui } from "conducord/ui";
import confirmAction from "../actions/confirm";

export default Command.make({
  name: "ping",
  description: "Replies with a button",
  options: {
    note: CommandOption.string({ description: "Optional note" }),
  },
  handler: ({ options }) =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      const customId = yield* confirmAction.link(["123456789012345678", 1]);
      const payload = yield* Ui.serialize(
        <ActionRow>
          <Button label="Confirm" customId={customId} />
        </ActionRow>,
      );

      yield* responder.reply({
        ...payload,
        content: options.note ?? "Pong!",
      });
    }),
});
```

### 2. Run on Cloudflare Workers (HTTP-Only Edge)

Routes can require both long-lived `AppLayer` services and per-request `RequestLayer` services (such as a typed `RuntimeBindings.tag<Env>(...)` or per-request `DiscordRest`):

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

### 3. Run on Bun / Node VPS (Gateway + HTTP/RPC Dashboard)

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

`BotRunner.make` consumes `app.appLayer`, tracks deferred Phase 2 followups inside a scoped `FiberSet` for clean shutdown, and computes `runner.requiredGatewayEvents` from registered routes.

### 4. Colocated RPC Edge & Zero-Dep Browser Client

Server (`conducord/http`):

```ts
import { HttpEdge, Rpc, RpcGroup } from "conducord/http";
import { Schema } from "effect";

const HealthRpc = Rpc.make("healthCheck", {
  success: Schema.Struct({ ok: Schema.Boolean }),
});

const apiGroup = RpcGroup.make(HealthRpc);
```

Browser (`conducord/client`):

```ts
import { Client } from "conducord/client";
import type { RpcContract } from "./conducord.api.gen";

const api = Client.make<RpcContract>({
  url: "https://api.example.com/api/rpc",
});

const result = await api.healthCheck();
```

## CLI

```bash
# Generate split static manifests (conducord.bot.gen.ts & conducord.api.gen.ts)
conducord generate --routes ./src/routes --out ./src

# Watch for route changes
conducord generate --routes ./src/routes --out ./src --watch

# Preview command sync against Discord
conducord sync --manifest ./src/conducord.bot.gen.ts --guild <GUILD_ID> --dry-run

# Sync commands to a guild or globally (requires DISCORD_BOT_TOKEN & DISCORD_APPLICATION_ID)
conducord sync --manifest ./src/conducord.bot.gen.ts --guild <GUILD_ID>
conducord sync --manifest ./src/conducord.bot.gen.ts --global
```

## Architecture & Development

See [`docs/designs/v0.1.0-architecture.md`](./docs/designs/v0.1.0-architecture.md) for the full v0.1.0 architecture specification.

```bash
bun run build
bun run typecheck
bun run lint
bun run fmt:check
bun test
```

## License

MIT
