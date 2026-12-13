---
name: conducord
description: Build Effect v4 Discord bots with Conducord — CLI scaffolding, file-based routing, Discord JSX UI & Modal V2, typed Actions & ActionLinks, phased Middleware & Guards, Plugins (cache, rate-limit, tasks, prefix), and VPS Gateway or Cloudflare Worker runtimes.
---

# Conducord Agent Skill

Conducord is an Effect v4 Discord bot framework built on Effecord (`effecord@^0.1.0`). Always follow this workflow and check the focused reference files before reading framework source code.

## 1. CLI-First Project Workflow

Do **not** hand-write project scaffolding, entrypoints, `tsconfig.json`, or `*.gen.ts` manifests. Use the CLI:

Pass `--actor ai` (or set `CONDUCORD_ACTOR=ai`) on CLI commands for compact single-line, ANSI-free output.

1. **Scaffold**: `conducord init <dir> --template worker --yes --actor ai` (HTTP interactions on Cloudflare Workers) or `--template vps --yes --actor ai` (Gateway on Bun/Node).
2. **Add routes** as `export default` modules under `src/routes/bot/`:
   - `commands/<name>.tsx` -> `/<name>` (`Command.make`, `name` optional—bound from filename)
   - `commands/<group>/_group.ts` (`CommandGroup.meta`) + `commands/<group>/<sub>.tsx` -> `/<group> <sub>`
   - `commands/<group>/<subgroup>/_group.ts` (`SubcommandGroup.meta`) + `commands/<group>/<subgroup>/<sub>.tsx` -> `/<group> <subgroup> <sub>`
   - `actions/<name>.tsx` -> `Action.button` / `Action.select` / `Action.modal`
   - `events/<name>.ts` -> `Event.make` (VPS Gateway only)
3. **Regenerate manifests**: `conducord generate` emits `src/conducord.bot.gen.ts`, `src/conducord.api.gen.ts`, and `src/conducord.actions.gen.ts` (`ActionLinks`).
4. **Verify**:
   - Typecheck: `bun run typecheck` (`tsc -p tsconfig.json --noEmit`)
   - Lint Discord JSX & bounds: `bun run lint` (`oxlint -c .oxlintrc.json src`)
5. **Dev & Sync**:
   - `conducord dev [--target vps|worker] [--hmr] [--sync-guild <id>]`
   - `conducord sync --app ./src/app.ts --guild <id> [--dry-run] [--actor ai]` (use `--app` when `commandDefaults` or plugins add commands)
   - `conducord skills sync [dir] [--out .agents/skills/conducord] [--actor ai]` (copies version-matched skills offline from installed `conducord`)

## 2. Hard Invariants

- **Default exports**: Every file under `src/routes/bot/` or `src/routes/api/` must `export default` its route definition. Prefix helper files with `_` (except `_group.ts`/`.tsx` in `commands/`).
- **Never edit `*.gen.ts`**: Always run `conducord generate`.
- **Zero `console.*`**: Use `Effect.logInfo`, `Effect.logWarn`, `Effect.logError`, or `Console.log` from `"effect"`.
- **No HTML tags in TSX**: `jsxImportSource` is `"conducord/ui"`. Render only `conducord/ui` components or wrappers returning `UiChild`.
- **Modal V2 uses `field`, never `customId`**: Every modal control (`<ShortInput>`, `<ParagraphInput>`, `<ModalStringSelect>`, etc.) must be wrapped in `<Label label="...">` and passed `field={modalAction.fields.<name>}`.
- **`ActionLinks` are always synchronous**: Both zero-parameter (`ActionLinks.hello()`) and parameterized (`ActionLinks.confirm(guildId, page)`) links return a branded `CustomId` synchronously (no `yield*`) and automatically run the route's `Schema` codecs (including `SnowflakeBase62`) once `Action.bindPath` runs. If an action references its own `ActionLinks.<self>`, add an explicit return type on its `handler` (`Effect.Effect<void, ...>`) or UI helper (`UiNode`) to avoid TS circular inference.
- **Action IDs**: Omit `id` on modal and ephemeral actions (auto-hashed by path); set explicit `id` on persistent public-card actions that must survive file moves.

## 3. Core API Quick Reference

### `Command.make`
```tsx
import { Effect } from "effect";
import { Command, CommandOption, Guards, InitialResponder } from "conducord";
import { Message, TextDisplay } from "conducord/ui";

export default Command.make({
  description: "Greet a user",
  options: {
    target: CommandOption.user({ description: "User to greet", required: false }),
  },
  ackPolicy: "Immediate", // default; or "Defer" | "DeferEphemeral" | "DeferUpdate" | (inv) => Effect<AckPolicy>
  middleware: [Guards.guildOnly()],
  handler: ({ options }) =>
    InitialResponder.replyUi(
      <Message ephemeral>
        <TextDisplay>Hello!</TextDisplay>
      </Message>,
    ),
});
```
- `triggers`: default `["slash"]`; supports `"user-menu"` (`invocation.targetUser`/`targetMember`) and `"message-menu"` (`invocation.targetMessage`).
- `required: false` on any `CommandOption` types that field as Effect `Option.Option<T>` in `options` (unwrap with `Option.getOrElse` / `Option.match`; required options default to `required: true` and unwrap directly to `T`).
- `autocomplete: true` on `string`/`integer`/`number` options requires a matching `autocomplete: { [optName]: ({ focused, options, invocation }) => Effect<ReadonlyArray<Choice>> }`.

### `Action.button`, `Action.select`, `Action.modal`
- Handler context keys: `Command` receives `{ invocation, options }`; `Action.button` receives `{ interaction, invocation, params }`; `Action.select` adds `values`; `Action.modal` adds `fields` & `modalFields`.
- `Action.button({ id?, params?: [SnowflakeBase62, Schema.String] as const, ackPolicy?, middleware?, handler })` — default `ackPolicy: "DeferUpdate"`.
- `Action.select({ id?, kind: "string" | "user" | "role" | "channel" | "mentionable", params?, ackPolicy?, middleware?, handler })` — receives typed `values`.
- `Action.modal({ id?, fields: ["summary", "details"] as const, params?, ackPolicy?, middleware?, handler })` — default `ackPolicy: "DeferEphemeral"`; receives typed `fields` and exposes `action.fields.<name>` handles for Modal V2 JSX.

### `Event.make` (VPS Gateway Only)
```ts
import { Effect } from "effect";
import { Event } from "conducord";

export default Event.make({
  event: "Ready",
  handler: ({ data }) => Effect.logInfo(`Logged in as ${data.user.username}`),
});
```
- Effecord Gateway events wrap the Discord payload in `{ data }` (always destructure `({ data })`).

### Custom Effect v4 Services (`appLayer`)
```ts
import { Context, Effect, Layer } from "effect";

export class AppState extends Context.Service<AppState, { readonly count: Effect.Effect<number> }>()("app/AppState") {}
export const AppStateLive = Layer.sync(AppState, () => ({ count: Effect.succeed(0) }));
```
- Use `Context.Service` + `Layer.sync`/`Layer.effect` for app services (reserve `RuntimeBindings.tag` strictly for Cloudflare Worker `Env` bindings).

### Common Effecord Helpers
- `interactionGuildId(invocation.interaction)` & `interactionUser(invocation.interaction)` from `"effecord/model/interaction"` (`Invocation` has no direct `.guildId` field; Effecord IDs are `bigint`, so convert with `String(id)` when passing to `SnowflakeBase62` or `Cache` keys).
- `getNativeDate(snowflake)` from `"effecord/model/snowflake"` (converts a Discord snowflake to a `Date`).
- `userAvatarUrl({ userId, avatar })` & `defaultUserAvatarUrl({ userId })` from `"effecord/util"` (user display name: `user.globalName ?? user.username`).
- `DiscordRest.layerFetch(Redacted.make(token))` from `"effecord/rest"` (for REST calls inside Cloudflare Workers).

### AckPolicy -> Responder Mapping
- `"Immediate"` -> `InitialResponder` (`reply`, `replyUi`, `modal`, `modalUi`), `UpdateResponder` (`update`, `updateUi`, on components/component-triggered modals), `FollowupResponder` (`followup`, `followupUi`).
- `"Defer" | "DeferEphemeral" | "DeferUpdate"` -> `DeferredResponder` (`editReply`, `editReplyUi`), `FollowupResponder` (`followup`, `followupUi`).

### `Conducord.make` & Runtimes
- `Conducord.make({ routes: botRoutes, plugins?, middleware?, commandDefaults?, defaultAllowedMentions?, validateUi?, appLayer, onError? })` accepts heterogeneous route tuples/arrays directly (mixes `Immediate`, `Defer*`, commands, actions, events, and distinct `E`/`R` unions automatically).
- `onError: ({ cause, traceId, interaction, routeKey, invocation, locale, guildLocale }) => Effect<InteractionResponseInput>`.
- **Worker**: `export default WorkerHandler.make(Effect.runSync(app), { publicKey: (env) => env.DISCORD_PUBLIC_KEY, requestLayer: (_req, env) => Layer.succeed(EnvBindings, env) })` (or `HttpEdge.fromApp` from `conducord/http` when combining interactions + RPC + raw HTTP routes).
- **VPS**: `const runner = BotRunner.make(yield* app); yield* Effect.promise(() => DiscordClient.run(runner.start, { eventTypes: runner.requiredGatewayEvents }))`.

## 4. Reference Routing Map

Read the focused reference file before digging into `src/`:
- **JSX UI, Components V2, Modal V2, and `conducord/lint`**: read `references/ui-and-modals.md`.
- **Plugins (`cache`, `rate-limit`, `tasks`, `prefix`), `Plugin.make`, `conducord/http`, `conducord/client`, and `conducord/observability`**: read `references/plugins-and-observability.md`.
- **Full prose guides (in repo)**: `website/src/content/docs/{getting-started,core,ui,plugins,operations}/`.
