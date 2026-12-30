---
name: conducord
description: Build Effect v4 Discord bots with Conducord — CLI scaffolding, file-based routing, segmented Command constructors & co-located context menus, ordered MiddlewareStack, Discord JSX UI & Modal V2, typed Actions & ActionLinks, Plugins (cache, rate-limit, tasks, prefix, analytics), Discord Embedded Activities (conducord/activity), lifecycle daemons & ingress interceptors, and VPS Gateway or Cloudflare Worker runtimes.
---

# Conducord Agent Skill

Conducord is an Effect v4 Discord bot framework built on Effecord (`effecord@^0.4.2`). Always follow this workflow and check the focused reference files before reading framework source code.

## 1. CLI-First Project Workflow

Do **not** hand-write project scaffolding, entrypoints, `tsconfig.json`, or `*.gen.ts` manifests. Use the CLI:

Pass `--actor ai` (or set `CONDUCORD_ACTOR=ai`) on CLI commands for compact single-line, ANSI-free output.

1. **Scaffold**: `conducord init <dir> --template worker --yes --actor ai` (HTTP interactions on Cloudflare Workers) or `--template vps --yes --actor ai` (Gateway on Bun/Node).
2. **Add routes** as `export default` modules under `src/routes/bot/`:
   - `commands/<name>.tsx` -> `/<name>` (`Command.slash`, `name` optional—bound from filename; or top-level `Command.userMenu` / `Command.messageMenu`)
   - `commands/<group>/_group.ts` (`CommandGroup.meta`) + `commands/<group>/<sub>.tsx` (`Command.subcommand`) -> `/<group> <sub>`
   - `commands/<group>/<subgroup>/_group.ts` (`SubcommandGroup.meta`) + `commands/<group>/<subgroup>/<sub>.tsx` (`Command.subcommand`) -> `/<group> <subgroup> <sub>`
   - Depth 4+ command trees (`commandTreeCodegen()` in `conducord.config.ts` via `defineConfig` from `"conducord/config"`): `commands/<group>/<branch>/_branch.ts` (`CommandTree.defineBranch`), optional nested `<subbranch>/_branch.ts` (`CommandTree.defineSubBranch`), and `<leaf>.tsx` (`branch.leaf(...)`) — compiled routes & modal actions fold automatically into `conducord.bot.gen.ts`.
   - Any command file under `commands/` may also export co-located `export const userMenu = Command.userMenu(...)` and/or `export const messageMenu = Command.messageMenu(...)`, which `conducord generate` lifts to top-level routes automatically.
   - `actions/<name>.tsx` -> `Action.button` / `Action.menuItem` / `Action.select` / `Action.modal`
   - `events/<name>.ts` -> `Event.make` (VPS Gateway only)
3. **Regenerate manifests**: `conducord generate` emits `src/conducord.bot.gen.ts` (using namespace imports with `Command.collectRouteModule` / `Command.collectContextMenus`), `src/conducord.api.gen.ts`, and `src/conducord.actions.gen.ts` (`ActionLinks`).
4. **Verify**:
   - Typecheck: `bun run typecheck` (`tsc -p tsconfig.json --noEmit`)
   - Lint Discord JSX & bounds: `bun run lint` (`oxlint -c .oxlintrc.json src`)
5. **Dev & Sync**:
   - `conducord dev [--target vps|worker] [--hmr] [--sync-guild <id>]`
   - `conducord sync --app ./src/app.ts --guild <id> [--dry-run] [--actor ai]` (use `--app` when `commandDefaults` or plugins add commands)
   - `conducord skills sync [dir] [--out .agents/skills/conducord] [--actor ai]` (copies version-matched skills offline from installed `conducord`)

## 2. Hard Invariants

- **Default exports (+ optional co-located menus)**: Every file under `src/routes/bot/` or `src/routes/api/` must `export default` its route definition (`Command.slash`, `Command.subcommand`, `Command.userMenu`, `Command.messageMenu`, `CommandGroup.meta`, `SubcommandGroup.meta`, `Action.*`, `Event.make`, or RPC). Command files may also export named `userMenu` and/or `messageMenu`. Prefix helper files with `_` (except `_group.ts`/`.tsx` and `_branch.ts`/`.tsx` in `commands/`).
- **Never edit `*.gen.ts`**: Always run `conducord generate`.
- **Zero `console.*`**: Use `Effect.logInfo`, `Effect.logWarn`, `Effect.logError`, or `Console.log` from `"effect"`.
- **No HTML tags in TSX**: `jsxImportSource` is `"conducord/ui"`. Render only `conducord/ui` components or wrappers returning `UiChild`.
- **Prefer JSX formatting over raw Discord markdown**: Use `<Format bold|code|italic|link|...>`, `<CodeBlock language?>`, `<Mention target={...} />`, and `<Timestamp value={...} style? />` from `"conducord/ui"` instead of template-literal backticks, raw `<@...>`, or `<t:...>` strings (checked by `conducord/prefer-jsx-format`).
- **Modal V2 uses `field`, never `customId`**: Every modal control (`<ShortInput>`, `<ParagraphInput>`, `<ModalStringSelect>`, etc.) must be wrapped in `<Label label="...">` and passed `field={modalAction.fields.<name>}`.
- **`ActionLinks` are always synchronous**: Both zero-parameter (`ActionLinks.hello()`) and parameterized (`ActionLinks.confirm(guildId, page)`) links return a branded `CustomId` synchronously (no `yield*`) and automatically run the route's `Schema` codecs (including `SnowflakeBase62`) once `Action.bindPath` runs. If an action references its own `ActionLinks.<self>`, add an explicit return type on its `handler` (`Effect.Effect<void, ...>`) or UI helper (`UiNode`) to avoid TS circular inference.
- **Action IDs**: Omit `id` on modal and ephemeral actions (auto-hashed by path); set explicit `id` on persistent public-card actions that must survive file moves.

## 3. Core API Quick Reference

### Role-Segmented `Command` Constructors & Co-Location
```tsx
import { Effect } from "effect";
import { Command, CommandOption, Guards, InitialResponder, Middleware } from "conducord";
import { Format, Mention, Message, TextDisplay, Timestamp } from "conducord/ui";

export default Command.slash({
  description: "Greet a user",
  registration: "guild", // discriminated union: "guild" rejects integrationTypes: ["user"] / UserInstall
  options: {
    // Discord option keys must be lowercase (enforced at compile time via ConducordTypeError)
    target: CommandOption.user({ description: "User to greet", required: false }),
    tone: CommandOption.string({
      description: "Greeting tone",
      required: true,
      choices: [
        { name: "Casual", value: "casual" },
        { name: "Formal", value: "formal" },
      ], // inferred as "casual" | "formal" (no manual re-decoding needed)
    }),
  },
  ackPolicy: "Immediate", // default; or "Defer" | "DeferEphemeral" | "DeferUpdate" | (inv) => Effect<AckPolicy>
  middleware: Middleware.from(Guards.guildOnly()),
  handler: ({ invocation }) =>
    InitialResponder.replyUi(
      <Message ephemeral>
        <TextDisplay>
          Route <Format code>{invocation.routeKey}</Format> ran at <Timestamp value={new Date()} style="R" />
        </TextDisplay>
      </Message>,
    ),
});

// Optional co-located User Context Menu in the same route file (lifted to top-level by codegen):
export const userMenu = Command.userMenu({
  name: "Greet User",
  registration: "guild",
  handler: ({ invocation }) =>
    InitialResponder.replyUi(
      <Message ephemeral>
        <TextDisplay>
          Hello <Mention target={{ user: invocation.targetUser.id }} />!
        </TextDisplay>
      </Message>,
    ),
});
```
- **`Command.slash`**: Top-level slash command (`name` optional for file routing; accepts `registration`, `integrationTypes`, `contexts`, `defaultMemberPermissions`, `nsfw`, localizations, `options`, `autocomplete`).
- **`Command.subcommand`**: Nested slash subcommand inside a `CommandGroup` or `SubcommandGroup` (`name` optional for file routing; excludes top-level-only metadata like `nsfw`, `contexts`, `registration`, `integrationTypes`, `defaultMemberPermissions` at compile time).
- **`Command.userMenu` / `Command.messageMenu`**: Top-level context menus (`name` required, 1–32 chars; no `description`, `options`, or `autocomplete`; `invocation` narrows to `UserMenuInvocationValue` with `targetUser`/`targetMember` or `MessageMenuInvocationValue` with `targetMessage`).
- **`CommandGroup.make` / `SubcommandGroup.make`**: Unified constructors accepting either inline `{ name, description, middleware?, subcommands, ... }` or `{ name, meta, subcommands }` (`subcommands` is a non-empty **tuple** `[sub1, sub2]`, not a record; use `CommandGroup.meta` / `SubcommandGroup.meta` for `_group.ts` files).
- Every `CommandOption` defaults to `required: false`, typing that field as Effect `Option.Option<T>` in `options` (unwrap with `Option.getOrElse` / `Option.match`). Pass `required: true` to unwrap directly to `T`. Static `choices` on `CommandOption.string` / `integer` / `number` narrow `T` to the literal union of choice values (empty `choices: []` falls back to `string` / `number`).
- `autocomplete: true` on `string`/`integer`/`number` options requires a matching `autocomplete: { [optName]: ({ focused, options, invocation }) => Effect<ReadonlyArray<Choice>> }`.

### Middleware, Guards, `Invocation.*` Accessors & Unit Testing
```ts
import { Effect } from "effect";
import { Guards, Invocation, Middleware, type GuardMiddleware } from "conducord";
import { TestInvocation, TestMiddleware } from "conducord/testing";

// Built-in guards & combinators (no effecord imports needed):
const staffOrAdmin: GuardMiddleware<AppConfig> = Guards.any(
  [
    Guards.requirePermissions(["Administrator"]),
    Guards.requireRoles(Effect.map(AppConfig, (cfg) => [cfg.staffRoleId])),
  ],
  "Staff or Administrator required.",
);

// Custom pre-ack guard using Invocation.* accessors and Guards.deny:
const customGuard: GuardMiddleware = Middleware.make({
  name: "custom-guard",
  phase: "pre-ack",
  scope: "execute",
  run: (inv, next) =>
    Invocation.hasPermissions(inv, ["ManageGuild"])
      ? next
      : Guards.deny("MISSING_PERMISSIONS", "Manage Server required."),
});

const modStack = Middleware.empty.pipe(
  Middleware.andThen(Guards.requireGuild(Effect.map(AppConfig, (cfg) => cfg.genesisGuildId))),
  Middleware.andThen(staffOrAdmin),
);

// Cast-free unit testing with conducord/testing:
const inv = TestInvocation.slash({ guildId: "300000000000000010", permissions: ["Administrator"] });
const { nextCalled } = await Effect.runPromise(TestMiddleware.run(customGuard, inv));
```
- **`Middleware.make<Provides, E, Requires>`, tuple arrays & `Middleware.chain`**: Always annotate `Middleware.make` — either with `: GuardMiddleware` or explicit type params (`Middleware.make<RequestTrace>({ ... })` / `Middleware.make<never, never, never>({ ... })`) — because even a zero-service unannotated `Middleware.make({ ... })` widens `R` to `unknown` (surfacing as a misleading `requestContext` error on `HttpEdge.fromApp`). You can pass plain tuple arrays (`middleware: [mwA, mwB]`), `Middleware.chain(mwA, mwB)`, or pipeable `Middleware.from(mwA).pipe(Middleware.andThen(mwB))` — all fold left-to-right (FIFO) so earlier middleware's provided services satisfy later middleware's requirements at compile time (respecting `phase: "pre-ack" | "post-ack"` and `scope: "all" | "execute"`). **Phase boundary**: For deferred policies (`"Defer" | "DeferEphemeral" | "DeferUpdate"`), `pre-ack` middleware completes and exits right after `ackPolicy` resolves — *before* Phase 2 deferred handlers run. Services provided in `pre-ack` carry into Phase 2 via captured context, but any `Effect.onExit` / `Effect.ensuring` / `Effect.acquireRelease` cleanup, timing, or lock-release wrapping deferred handlers **must** live in `phase: "post-ack"`.
- **`Guards`**: `isGuardError`, `deny`, `guildOnly`, `dmOnly`, `requirePermissions`, `requireGuild`, `requireRoles` (`mode?: "any" | "all"`, short-circuits before evaluating an Effect-backed `roles` list when `memberRoles` is empty), `ownersOnly`, and `any` (short-circuits on first passing guard, runs `next` once, propagates non-`GuardError` failures). Use `GuardMiddleware<R, E>` to annotate exported pre-ack guards cleanly. Note: `GuildId` and `RoleId` are branded `bigint`s from `effecord/model` — decode strings/bigints cleanly via `GuildId.from(str)` / `GuildId.fromOption(str)` / `RoleId.from(str)` (Effecord v0.3+).
- **`Invocation.*` accessors & `RouteMeta`**: `Invocation.guildId`, `Invocation.user`, `Invocation.userId`, `Invocation.member`, `Invocation.memberRoles`, `Invocation.memberPermissions`, `Invocation.hasPermissions`, `Invocation.hasRole`, `Invocation.hasAnyRole`, plus `Invocation.meta(inv, key)` / `Invocation.metaOrElse(inv, key, default)` for typed `RouteMeta.key<A>(name)` entries attached via `routeMeta: [RouteMeta.entry(key, value)]` (shallow-merged outer-to-inner across `CommandGroup` -> `SubcommandGroup` -> leaf/action; see `website/src/content/docs/core/commands.mdx`).
- **`conducord/testing`**: `TestInvocation.{slash,autocomplete,component,modal,userMenu,messageMenu}`, `TestMiddleware.{run,runWith}`, `makeTestErrorFormatterContext({ cause, traceId?, routeKey?, invocation?, interaction?, locale?, guildLocale? })`, `ERROR_FORMATTER_FALLBACK`, `isErrorFormatterFallback`, and end-to-end route harnesses `TestCommand.execute(cmd, { options?, layer?, propagateErrors? })`, `TestCommand.autocomplete(cmd, { focusedOptionName, focusedOptionValue?, options?, layer? })`, and `TestAction.execute(action, { params?, fields?, values?, layer?, propagateErrors? })` (unit-tests `Action.button`/`select`/`menuItem`/`modal` with typed params & wired `customId` directly) returning `CapturedInteractionResult` (`{ ack, ackPolicy, edits, followups, deletedReply, modal, outcome }`; compiled `CommandTree` branches work via `TestCommand.execute(compiled.subcommand, ...)` / `TestCommand.autocomplete(compiled.subcommand, ...)` and `TestAction.execute(action, ...)`; see `website/src/content/docs/core/testing.mdx`).

### `Action.button`, `Action.menuItem`, `Action.select`, `Action.modal`
- Handler context keys: `Command.slash` / `Command.subcommand` receive `{ invocation, options }`; `Command.userMenu` / `Command.messageMenu` receive `{ invocation }`; `Action.button` and `Action.menuItem` receive `{ interaction, invocation, params, customId }`; `Action.select` adds `values`; `Action.modal` adds `fields` & `modalFields`.
- `Action.button({ id?, params?: [SnowflakeBase62, Schema.String] as const, ackPolicy?, middleware?, handler })` — default `ackPolicy: "DeferUpdate"`. Inside an action's own `handler` (e.g. pagination buttons), call `yield* customId([param1, param2])` from the handler context to avoid `TS7022` self-reference and circular `ActionLinks` imports; outside the handler (or when not using generated `ActionLinks`), call `yield* action.customId([param1, param2])` (returns `Effect<CustomId, ...>` and takes a tuple even for 1 param).
- `Action.select({ id?, kind: "string" | "user" | "role" | "channel" | "mentionable", params?, ackPolicy?, middleware?, handler })` — receives typed `values`.
- `Action.modal({ id?, fields, params?, ackPolicy?, middleware?, routeMeta?, onError?, handler })` — default `ackPolicy: "DeferEphemeral"`; accepts `readonly string[]` or `Record<string, ModalFieldDescriptor>` including `ModalField.text({ schema, required? })` (automatic Effect `Schema` decoding; fails with `ModalFieldDecodeError`, optional empty strings bypass schema to `Option.none()`).

### `Event.make` (VPS Gateway Only)
```ts
import { Effect } from "effect";
import { Event } from "conducord";

export default Event.make({
  event: "Ready",
  handler: ({ data }) => Effect.logInfo(`Logged in as ${data.user.username}`),
});
```
- Effecord Gateway events wrap the Discord payload in `{ data }` (always destructure `({ data })`). `BotRunner` automatically wraps every `Event.make` handler in `Effect.catchCause` + `Effect.logError` so failures/defects never crash the shard or sibling handlers.

### Custom Effect v4 Services (`appLayer`)
```ts
import { Context, Effect, Layer } from "effect";

export class AppState extends Context.Service<AppState, { readonly count: Effect.Effect<number> }>()("app/AppState") {}
export const AppStateLive = Layer.sync(AppState, () => ({ count: Effect.succeed(0) }));
```
- Use `Context.Service` + `Layer.sync`/`Layer.effect` for app services (reserve `RuntimeBindings.tag` strictly for Cloudflare Worker `Env` bindings).

### Common Effecord Helpers
- Prefer `Invocation.guildId(inv)`, `Invocation.user(inv)`, `Invocation.userId(inv)`, `Invocation.memberRoles(inv)`, `Invocation.hasPermissions(inv, [...])`, and `Invocation.hasRole(inv, roleId)` from `"conducord"` (Effecord IDs are `bigint`, so convert with `String(id)` when passing to `SnowflakeBase62` or `Cache` keys).
- `getNativeDate(snowflake)` from `"effecord/model/snowflake"` (converts a Discord snowflake to a `Date`).
- `userAvatarUrl({ userId, avatar })` & `defaultUserAvatarUrl({ userId })` from `"effecord/util"` (user display name: `user.globalName ?? user.username`).
- `DiscordRest.layerFetch(Redacted.make(token))`, `DiscordJsonErrorCode`, and `DiscordApiError.{is,hasStatus,hasCode,isUnauthorized,isForbidden,isNotFound,isRateLimited}` from `"effecord/rest"` (use with `Effect.catchIf`).

### AckPolicy -> Responder Mapping
- **Static `*Ui` vs yielded instance methods**: Only `*Ui` helpers (`InitialResponder.replyUi`, `InitialResponder.modalUi`, `UpdateResponder.updateUi`, `DeferredResponder.editReplyUi`, `FollowupResponder.followupUi`, `FollowupResponder.editFollowupUi`) are static. All non-UI methods (`reply`, `modal`, `update`, `editReply`, `deleteReply`, `getOriginal`, `followup`, `editFollowup`, `getFollowup`, `deleteFollowup`) are **instance methods** on the yielded service (e.g. `const responder = yield* InitialResponder; yield* responder.reply(...)`; see `website/src/content/docs/core/responders.mdx`).
- `"Immediate"` -> `InitialResponder`, `UpdateResponder` (on components/component-triggered modals), `FollowupResponder`.
- `"Defer" | "DeferEphemeral" | "DeferUpdate"` -> `DeferredResponder` (`editReply`, `getOriginal`, and lazy `Effect` property `yield* deferred.deleteReply`) and `FollowupResponder` (`followup`, `editFollowup`, `getFollowup`, `deleteFollowup`).

### `Conducord.make`, Lifecycle & Runtimes
```tsx
import { Effect } from "effect";
import { DiscordClient } from "effecord";
import { BotRunner, Conducord } from "conducord";
import { Container, Message, TextDisplay, Ui } from "conducord/ui";
import { botRoutes } from "./conducord.bot.gen";

export const app = Conducord.make({
  routes: botRoutes,
  appLayer: AppStateLive,
  daemons: [
    { name: "reconcile", startAfter: "ready", run: reconcileLoop }, // shares runner.memoMap & Scope
  ],
  // Auto-delivers ephemeral reply (Immediate/pre-ack) or editReply (Defer*):
  onError: ({ cause, routeKey }) =>
    Effect.gen(function* () {
      yield* Effect.logError("Interaction failed", cause).pipe(Effect.annotateLogs({ route: routeKey }));
      return yield* Ui.make(
        <Message ephemeral>
          <Container accentColor={0xef4444}>
            <TextDisplay>Something went wrong. Please try again.</TextDisplay>
          </Container>
        </Message>,
      );
    }),
});

const runner = BotRunner.make(Effect.runSync(app));
void DiscordClient.run(runner.start, { eventTypes: runner.requiredGatewayEvents });
```
- `Conducord.make({ routes: botRoutes, plugins?, middleware?, ingressInterceptors?, rpcGroup?, rpcGroups?, rawRoutes?, daemons?, commandDefaults?, defaultAllowedMentions?, validateUi?, appLayer, runtimeLayer?, onError? })` — use `runtimeLayer` for `DiscordRest`-dependent services (composed by `BotRunner.make` with shared `memoMap`, ignored by `HttpEdge`/`WorkerHandler`/`CommandSync`). accepts heterogeneous route tuples/arrays directly, composes `plugins` layers left-to-right via `Layer.provideMerge` (so later plugins can depend on `appLayer` or earlier plugins), merges top-level `daemons` with plugin daemons, and validates top-level `rpcGroup`/`rpcGroups`/`rawRoutes` collisions eagerly.
- `IngressInterceptor` (`{ name?, onInteraction?, onGatewayEvent? }`) returns `IngressDecision` (`Allow`/`Deny`, helpers `allow`, `deny`, `denyEphemeral`, `denyRaw`) with `IngressDenyResponse` (`Default`/`Ephemeral`/`Raw`), supported on `Conducord.make`, `Plugin.make`, `InteractionDispatcher.make`, and `BotRunner.make`.
- `onError: ({ cause, traceId, interaction, routeKey, invocation, locale, guildLocale, fallback }) => ErrorFormatterResult | Effect<ErrorFormatterResult, UiValidationError, R>`: `traceId`, `routeKey`, and `invocation` are `Option.Option<...>` (`locale` / `guildLocale` are `Option.Option<string>`; `Cause.findErrorOption(cause)` extracts the typed failure in Effect v4; see `website/src/content/docs/core/events.mdx`). Supported on `Conducord.make` AND scoped on `Command.*`, `Action.*`, `CommandGroup.*`, `SubcommandGroup.*`, and `CommandTree.{branch,defineBranch}` (walked inner-to-outer `leaf/branch -> SubcommandGroup -> CommandGroup -> app -> built-in default`; return `ctx.fallback()` — sentinel `ERROR_FORMATTER_FALLBACK`, guard `isErrorFormatterFallback` — to delegate outward). Automatically delivers an ephemeral initial reply on `Immediate` / pre-ack failures and `editReply` on `Defer*` failures. `ErrorFormatterResult` accepts `FollowupEditInput`, `UiSerializable` (`<Message>...</Message>` JSX or `Ui.make(<Message>...</Message>)`), or `ErrorFormatterFallback` (no raw `string`; no `.pipe(Effect.orDie)` needed — `UiValidationError` falls back cleanly). Use `GuardError.is(err)` or `Guards.isGuardError(err)` to match `GuardError`.
- **`AckPolicyResolver`**: Pass `(invocation: Invocation) => Effect.Effect<AckPolicy, E, R>` to `ackPolicy` on `Command.*` / `Action.*` to pick `"Immediate" | "Defer" | "DeferEphemeral" | "DeferUpdate"` dynamically using services provided by `phase: "pre-ack"` middleware.
- **Worker / HTTP Edge**: `export default WorkerHandler.make(Effect.runSync(app), { publicKey: (env) => env.DISCORD_PUBLIC_KEY, requestLayer: (_req, env) => Layer.succeed(EnvBindings, env) })`, `HttpEdge.fromApp(Effect.runSync(app), { publicKey, middleware?, requestLayer?, requestContext?, ... })` (interactions + RPC + raw HTTP), `HttpEdge.httpFromApp(app, { rpcPath?, basePath?, middleware?, memoMap? })` (standalone HTTP/RPC), or `HttpEdge.fromRuntime(app, runtime, { rpcPath?, basePath?, middleware?, routerConfig? })` (reuses an existing `ManagedRuntime` without disposing it). For Effect-native RPC calls with Fiber interruption -> `AbortSignal`, use `EffectClient` from `conducord/client/effect`.
- **VPS**: Call `DiscordClient.run(runner.start, { eventTypes: runner.requiredGatewayEvents })` directly at the top-level process boundary (`const runner = BotRunner.make(Effect.runSync(app), ...)` — never nest `Effect.promise(() => DiscordClient.run(...))` inside `Effect.gen`). For Effect-native composition inside an Effect program, compose `DiscordClient.supervise(runner.start)` with `DiscordClient.layer(...)` / `DiscordClient.layerConfig` + `FetchHttpClient.layer`. Prefer `Conducord.make({ daemons })` or `Plugin.make({ daemons })` (`startAfter: "boot" | "ready"`) for background fibers so they share `runner.memoMap`, `appLayer`, `ReadinessGate`, and graceful shutdown automatically (`runner.requiredGatewayEvents` always includes `"Ready"`).

## 4. Reference Routing Map

Read the focused reference file before digging into `src/`:
- **JSX UI, Components V2, Modal V2, and `conducord/lint`**: read `references/ui-and-modals.md`.
- **Plugins (`cache`, `rate-limit`, `tasks` incl. `Task.spec`/`TaskProducer`, `prefix`, `analytics`, `command-tree`), `Plugin.make`, `conducord/http`, `conducord/client`, `conducord/client/effect`, and `conducord/observability`**: read `references/plugins-and-observability.md`.
- **Full prose guides (in repo)**: `website/src/content/docs/{getting-started,core,ui,plugins,operations}/`.
