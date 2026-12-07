# Vendored anti-slop Oxlint plugins

- **Source repository:** [`dmmulroy/anti-slop`](https://github.com/dmmulroy/anti-slop)
- **Source revision:** commit `63dbb09f73438e550a6991dc6d778f979ffbf183` (recorded in `skills-lock.json` for `install-anti-slop`, `computedHash`: `3d0294ca7cca885e1c676fe52ca49f127089ec7aa6e6e3e5fb2d9a38333ad1b3`)
- **Copied from bundled skill assets:** `.agents/skills/install-anti-slop/assets/anti-slop/` via `node .agents/skills/install-anti-slop/scripts/install.mjs`
- **Installed plugin entry points:**
  - Generic plugin (`anti-slop`): `./tools/oxlint/anti-slop/index.ts`
  - Effect plugin (`anti-slop-effect`): `./tools/oxlint/anti-slop/effect/index.ts`
- **Nested vendored dependency:** `vendor/eslint-stylistic/` retains its upstream `LICENSE` and `UPSTREAM.md` (`eslint-stylistic` commit `435c3ea0fd26a5fef9042c4b36b6e165fbbf8d08`).
- **Intentional deviations:**
  - `shared/dictionary-types.ts`: Guard `unsafeMembers[0]` in `unsafeDirectValue` against `undefined` so the vendored plugin compiles cleanly under the repository's `tsconfig.json` `"noUncheckedIndexedAccess": true` setting (`TS2322`). All other copied plugin, rule, shared, and vendor files are unmodified from the bundled snapshot at the commit above.
- **Note on Effect rule coverage:** `anti-slop-effect/no-service-constructor-imports` checks relative project imports; `tsconfig.json` path-alias imports (`@/*`) are a known upstream limitation.
