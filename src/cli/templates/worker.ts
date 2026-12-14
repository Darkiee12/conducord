import {
  buildSharedFiles,
  CONDUCORD_VERSION,
  EFFECORD_VERSION,
  EFFECT_VERSION,
  OXLINT_VERSION,
  type TemplateFile,
  TYPESCRIPT_VERSION,
} from "./shared.ts";

const renderWorkerPackageJson = (projectName: string): string =>
  `${JSON.stringify(
    {
      name: projectName,
      version: "0.1.0",
      private: true,
      type: "module",
      scripts: {
        dev: "conducord dev --target worker",
        build: "wrangler deploy --dry-run",
        start: "wrangler dev",
        generate: "conducord generate",
        sync: "conducord sync",
        lint: "oxlint -c .oxlintrc.json src",
        typecheck: "tsc -p tsconfig.json --noEmit",
      },
      dependencies: {
        conducord: CONDUCORD_VERSION,
        effecord: EFFECORD_VERSION,
        effect: EFFECT_VERSION,
      },
      devDependencies: {
        "@cloudflare/workers-types": "latest",
        "@types/node": "latest",
        oxlint: OXLINT_VERSION,
        typescript: TYPESCRIPT_VERSION,
        wrangler: "latest",
      },
    },
    null,
    2,
  )}\n`;

const renderWorkerTsconfig = (): string =>
  `${JSON.stringify(
    {
      compilerOptions: {
        lib: ["ESNext", "WebWorker"],
        target: "ESNext",
        module: "Preserve",
        moduleDetection: "force",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        jsxImportSource: "conducord/ui",
        types: ["node"],
        verbatimModuleSyntax: true,
        noEmit: true,
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        skipLibCheck: true,
      },
      include: ["src"],
    },
    null,
    2,
  )}\n`;

const renderWranglerConfig = (projectName: string): string =>
  `${JSON.stringify(
    {
      name: projectName,
      main: "src/worker.ts",
      compatibility_date: "2026-01-01",
      compatibility_flags: ["nodejs_compat"],
    },
    null,
    2,
  )}\n`;

const renderWorkerEntry = (): string =>
  [
    'import { Effect, Layer } from "effect";',
    'import { Conducord, RuntimeBindings, WorkerHandler } from "conducord";',
    'import { Observability } from "conducord/observability";',
    'import { botRoutes } from "./conducord.bot.gen";',
    "",
    "export interface Env {",
    "  readonly DISCORD_PUBLIC_KEY: string;",
    "}",
    "",
    'export const EnvBindings = RuntimeBindings.tag<Env, "app/Env">("app/Env");',
    "",
    "export const app = Conducord.make({",
    "  routes: botRoutes,",
    '  appLayer: Observability.layer({ mode: "prod" }),',
    "});",
    "",
    "const builtApp = Effect.runSync(app);",
    "",
    "export default WorkerHandler.make(builtApp, {",
    "  publicKey: (env: Env) => env.DISCORD_PUBLIC_KEY,",
    "  requestLayer: (_request, env: Env) => Layer.succeed(EnvBindings, env),",
    "});",
    "",
  ].join("\n");

const renderWorkerAgentsMd = (projectName: string): string =>
  [
    `# ${projectName} (Conducord Cloudflare Worker Bot)`,
    "",
    "Canonical framework reference: `node_modules/conducord/llms.txt` (always consult for exact APIs, `conducord/ui` props/limits, and `Plugin.make`).",
    "",
    "## Project Layout",
    "",
    "- `src/worker.ts`: Worker fetch entrypoint wiring `Conducord.make`, `WorkerHandler.make`, and `RuntimeBindings.tag<Env>()`.",
    "- `wrangler.jsonc`: Cloudflare Workers deployment and bindings configuration.",
    "- `src/routes/bot/commands/**/*.tsx`: Slash, context-menu, and nested subcommand trees (`Command.slash`, `Command.subcommand`, `Command.userMenu`, `Command.messageMenu`, `_group.ts` with `CommandGroup.meta` / `SubcommandGroup.meta`).",
    "- `src/routes/bot/actions/*.tsx`: Interactive button, select, and modal handlers (`Action.button`, `Action.select`, `Action.modal`).",
    "- `src/conducord.bot.gen.ts`, `src/conducord.api.gen.ts`, & `src/conducord.actions.gen.ts`: Auto-generated route and `ActionLinks` manifests.",
    "",
    "## Scripts",
    "",
    "- `bun run dev`: Run debounced route codegen alongside `wrangler dev`.",
    "- `bun run generate`: Regenerate `src/conducord.bot.gen.ts`, `src/conducord.api.gen.ts`, and `src/conducord.actions.gen.ts`.",
    "- `bun run sync`: Sync Discord application commands (use `conducord sync --app <path>` when `commandDefaults` or plugins add commands).",
    "- `bun run typecheck`: Typecheck with `tsc -p tsconfig.json --noEmit`.",
    "- `bun run lint`: Lint with `oxlint` and `conducord/lint` Discord JSX rules.",
    "- `bun run build` / `bun run start`: Dry-run bundle check or start local `wrangler dev`.",
    "",
    "## Runtime Rules (Cloudflare Workers)",
    "",
    "- Access per-request Worker bindings (`Env`, KV, D1, secrets) by yielding `EnvBindings` (`RuntimeBindings.tag<Env>()`) provided via `WorkerHandler.make(..., { requestLayer })`.",
    "- Do not use `Event.make` (Gateway events require a persistent Gateway connection, not HTTP interactions).",
    "- Keep Worker code free of `node:fs` / `effecord/gateway` imports; `appLayer` initializes lazily per isolate and Workers isolates do not invoke shutdown finalizers.",
    "",
    "## Hard Invariants",
    "",
    "1. **Route exports:** Every file under `src/routes/bot/` MUST `export default` its route definition (command files under `commands/` may also co-locate named `userMenu` and/or `messageMenu` exports, or export only those context menus). Prefix helper files or folders with `_` to exclude them from codegen (except `_group.ts` / `_group.tsx` inside `commands/`).",
    "2. **Never edit `*.gen.ts`:** Always run `bun run generate` (or `bun run dev`) to update manifests.",
    "3. **Zero `console.*`:** Use `Effect.logInfo`, `Effect.logWarn`, `Effect.logError`, or `Console.log` from `effect`.",
    "4. **No HTML tags in TSX:** `jsxImportSource` is `conducord/ui`; only render `conducord/ui` components or typed wrappers returning `UiChild`.",
    "5. **Typed `ActionLinks` & JSX responders:** Reference interactive actions via generated `ActionLinks` from `src/conducord.actions.gen.ts` instead of importing action route modules directly, and send JSX with `InitialResponder.replyUi` / `UpdateResponder.updateUi` (or `DeferredResponder.editReplyUi` / `FollowupResponder.followupUi`).",
    '6. **Match `AckPolicy` to responders:** `Immediate` uses `InitialResponder` / `UpdateResponder` / `FollowupResponder`; deferred policies use `DeferredResponder` / `FollowupResponder`. Dynamic `ackPolicy` resolves after `pre-ack` middleware; responder-requiring middleware must declare `scope: "execute"`.',
    "",
  ].join("\n");

const renderWorkerEnvExample = (): string =>
  [
    "DISCORD_PUBLIC_KEY=",
    "DISCORD_TOKEN=",
    "DISCORD_APPLICATION_ID=",
    "DISCORD_GUILD_ID=",
    "",
  ].join("\n");

export const buildWorkerTemplate = (projectName: string): ReadonlyArray<TemplateFile> => [
  { path: "package.json", content: renderWorkerPackageJson(projectName) },
  { path: "tsconfig.json", content: renderWorkerTsconfig() },
  { path: "src/worker.ts", content: renderWorkerEntry() },
  { path: "wrangler.jsonc", content: renderWranglerConfig(projectName) },
  { path: "AGENTS.md", content: renderWorkerAgentsMd(projectName) },
  { path: ".env.example", content: renderWorkerEnvExample() },
  ...buildSharedFiles(),
];
