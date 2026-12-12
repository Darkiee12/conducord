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

## Coding Standards

- **Zero comments in `src/`**: no `//`, `/* */`, or JSDoc comments in production source files.
- **Effect v4 idioms**: prefer `Data.TaggedEnum`, `Match.valueTags` / `Match.discriminatorsExhaustive`, `Record as EffectRecord`, `Struct.Mutable<T>`, `Option.*`, `Predicate.*`, and `Schema.*`.
- **No unsafe escape hatches**: no `any`, `as` casts, non-null assertions (`!`), or `Object.fromEntries`.
- **Minimal types**: avoid classic TypeScript function overloads unless genuinely needed for conditional return types, and avoid unnecessary wrapper types.
- **Bundle isolation**: keep `src/client/` zero-Effect and within the browser bundle budget enforced by `test/bundle-isolation.test.ts`. Any browser-shared subpath (such as a pure UI renderer) must also avoid Node and Effect runtime imports.

## Parallel Feature Branch Guidelines

- Put each new official plugin or subpath module in its own directory under `src/<module>/` with dedicated tests in `test/<module>.test.ts`.
- Avoid modifying core files (`src/app.ts`, `src/bot/*`, `src/http/*`) from plugin branches; compose via `Plugin.make`, `Middleware.make`, `Action.*`, `Guards`, `HttpEdge.fromApp`, and `WorkerHandler.make`.
- `package.json` `exports` is the primary shared merge point for new subpaths; keep export entries sorted and matching the existing `{ types, workerd, node, default }` (or `browser` when applicable) structure.
