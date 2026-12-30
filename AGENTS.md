# Conducord Agent Guide

Conducord is an Effect v4-native Discord framework built on `effecord` and `effect` (`^4.2.0`), targeting both Cloudflare Workers (HTTP interactions + RPC/HTTP edge) and Bun/Node Gateway deployments.

## Verification Commands

Run all of these before finishing any change:

```bash
npx tsc --noEmit
npx tsc -p tsconfig.build.json
bun run --bun effect-tsgo oxlint --type-aware -c .oxlintrc.json src test
npx oxfmt --check src test
bun test
```

Notes:

- Always invoke oxlint through `bun run --bun effect-tsgo oxlint --type-aware -c .oxlintrc.json src test`. Raw `npx oxlint` will fail on the `effecttsgo` plugin.
- Format with `npx oxfmt --write src test`.

## Coding Standards (Conducord TypeScript & Effect v4 Style)

- **Zero comments in `src/`**: no `//`, `/* */`, or JSDoc comments in production source files.
- **Closed literal enums via `Schema.Literals`**: always define closed string/literal enums with `export const Foo = Schema.Literals(["a", "b"]); export type Foo = typeof Foo.Type;` (matching `MiddlewarePhase`, `MiddlewareScope`, `CommandRegistration`, `PluginDaemonStartPhase`) instead of raw string unions.
- **No `undefined` for domain semantics; zero runtime duck-typing**: never include `undefined` in value unions (such as log annotation values) or use `undefined` to encode a hidden default behavior. Model optional domain state with `Option.Option<T>`, empty maps with `{}` (checked via `EffectRecord.isEmptyRecord`), and multi-variant payloads with `Data.TaggedEnum` so callers never trigger `"key" in obj` or ad-hoc runtime type guards.
- **Namespace-first APIs & converters**: prefer namespace-scoped constructors and converters (`IngressDecision.allow`, `IngressDenyResponse.toInitialPayload`, `DispatchResult.immediate`, `BotRunner.make`, `WorkerHandler.make`) over free `to*` helper functions.
- **Flat `Effect.gen` over nested `flatMap` chains**: use `Effect.gen(function* () { ... })` with early returns instead of nested `.pipe(Effect.flatMap(...))` + ternary pyramids. For exhaustive tagged-union branching, use `Enum.$match` or `Match.value(...).pipe(Match.tagsExhaustive(...))`.
- **Effect v4 idioms**: prefer `Data.TaggedEnum`, `Match.valueTags` / `Match.discriminatorsExhaustive`, `Record as EffectRecord`, `Struct.Mutable<T>`, `Option.*`, `Predicate.*`, and `Schema.*`.
- **No unsafe escape hatches**: no `any`, `as` casts (except `as const`), non-null assertions (`!`), `console.*`, or `Object.fromEntries`.
- **Minimal types**: avoid classic TypeScript function overloads unless genuinely needed for conditional return types, and avoid unnecessary wrapper types or type gymnastics that obscure domain logic.
- **Bundle isolation**: keep `src/client/` zero-Effect and within the browser bundle budget enforced by `test/bundle-isolation.test.ts`. Any browser-shared subpath (such as a pure UI renderer) must also avoid Node and Effect runtime imports.

## Parallel Feature Branch Guidelines

- Put each new official plugin or subpath module in its own directory under `src/<module>/` with dedicated tests in `test/<module>.test.ts`.
- Avoid modifying core files (`src/app.ts`, `src/bot/*`, `src/http/*`) from plugin branches; compose via `Plugin.make`, `Middleware.make`, `Action.*`, `Guards`, `HttpEdge.fromApp`, and `WorkerHandler.make`.
- `package.json` `exports` is the primary shared merge point for new subpaths; keep export entries sorted and matching the existing `{ types, workerd, node, default }` (or `browser` when applicable) structure.

## Release, Docs & Doc-Comment Checklist

Whenever `CHANGELOG.md` is staged, `.githooks/pre-commit` runs automatically (bypass only for pure internal/bugfix releases with `SKIP_DOCS_CHECK=1`):

1. **Docs & examples coverage:** Update at least one file under `README.md`, `llms.txt`, `docs/`, `website/src/content/docs/`, or `.agents/skills/` in the commit or branch diff against `origin/master` (`master`). Check whether any new feature deserves a dedicated docs section with a runnable code snippet, and whether any changed API/option/function signature made existing docs, skills, or `llms.txt` stale.
2. **External docs over inline `src/` comments:** Keep `src/` strictly comment-free (per Coding Standards above); document all newly added public exports in `website/src/content/docs/`, `README.md`, `llms.txt`, and `.agents/skills/conducord/` instead of inline JSDoc comments.
3. **Modified/removed public signatures:** Any modified or removed `export` line in `src/` is printed as an audit reminder even when docs were edited—verify every affected signature across `docs/`, `website/src/content/docs/`, `README.md`, `.agents/skills/*`, and `llms.txt`.
