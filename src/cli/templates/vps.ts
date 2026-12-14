import {
  buildSharedFiles,
  CONDUCORD_VERSION,
  EFFECORD_VERSION,
  EFFECT_VERSION,
  OXLINT_VERSION,
  type TemplateFile,
  TYPESCRIPT_VERSION,
} from "./shared.ts";

const renderVpsPackageJson = (projectName: string): string =>
  `${JSON.stringify(
    {
      name: projectName,
      version: "0.1.0",
      private: true,
      type: "module",
      scripts: {
        dev: "conducord dev --target vps",
        build: "bun build --target=bun --outfile=dist/index.js src/index.ts",
        start: "bun dist/index.js",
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
        "@types/bun": "latest",
        oxlint: OXLINT_VERSION,
        typescript: TYPESCRIPT_VERSION,
      },
    },
    null,
    2,
  )}\n`;

const renderVpsTsconfig = (): string =>
  `${JSON.stringify(
    {
      compilerOptions: {
        lib: ["ESNext"],
        target: "ESNext",
        module: "Preserve",
        moduleDetection: "force",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        jsxImportSource: "conducord/ui",
        types: ["bun"],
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

const renderVpsEntry = (): string =>
  [
    'import { Effect } from "effect";',
    'import { DiscordClient } from "effecord";',
    'import { BotRunner, Conducord } from "conducord";',
    'import { Observability } from "conducord/observability";',
    'import { botRoutes } from "./conducord.bot.gen";',
    "",
    "export const app = Conducord.make({",
    "  routes: botRoutes,",
    '  appLayer: Observability.layer({ mode: "dev" }),',
    "});",
    "",
    "const main = Effect.gen(function* () {",
    "  const built = yield* app;",
    "  const runner = BotRunner.make(built);",
    "",
    "  yield* Effect.promise(() =>",
    "    DiscordClient.run(runner.start, {",
    "      eventTypes: runner.requiredGatewayEvents,",
    "    }),",
    "  );",
    "});",
    "",
    "void Effect.runPromise(main);",
    "",
  ].join("\n");

const renderVpsAgentsMd = (projectName: string): string =>
  [
    `# ${projectName} (Conducord VPS Gateway Bot)`,
    "",
    "Canonical framework reference: `node_modules/conducord/llms.txt` (always consult for exact APIs, `conducord/ui` props/limits, and `Plugin.make`).",
    "",
    "## Project Layout",
    "",
    "- `src/index.ts`: Gateway entrypoint wiring `Conducord.make`, `BotRunner.make`, and `DiscordClient.run`.",
    "- `src/routes/bot/commands/**/*.tsx`: Slash, context-menu, and nested subcommand trees (`Command.slash`, `Command.subcommand`, `Command.userMenu`, `Command.messageMenu`, `_group.ts` with `CommandGroup.meta` / `SubcommandGroup.meta`).",
    "- `src/routes/bot/actions/*.tsx`: Interactive button, select, and modal handlers (`Action.button`, `Action.select`, `Action.modal`).",
    "- `src/routes/bot/events/*.ts`: Gateway event listeners (`Event.make`).",
    "- `src/conducord.bot.gen.ts`, `src/conducord.api.gen.ts`, & `src/conducord.actions.gen.ts`: Auto-generated route and `ActionLinks` manifests.",
    "",
    "## Scripts",
    "",
    "- `bun run dev`: Run debounced route codegen alongside `bun --watch ./src/index.ts` (add `--hmr` with `vite` installed and `--sync-guild <id>` for instant guild sync).",
    "- `bun run generate`: Regenerate `src/conducord.bot.gen.ts`, `src/conducord.api.gen.ts`, and `src/conducord.actions.gen.ts`.",
    "- `bun run sync`: Sync Discord application commands (use `conducord sync --app <path>` when `commandDefaults` or plugins add commands).",
    "- `bun run typecheck`: Typecheck with `tsc -p tsconfig.json --noEmit`.",
    "- `bun run lint`: Lint with `oxlint` and `conducord/lint` Discord JSX rules.",
    "- `bun run build` / `bun run start`: Bundle and run the production Gateway server.",
    "",
    "## Runtime Rules (VPS Gateway)",
    "",
    "- `BotRunner.make(app)` derives `requiredGatewayEvents` from registered routes and logs startup telemetry (`commands`, `actions`, `events`, `shards`).",
    "- Provide shared services and lifecycle hooks via `Layer.scoped` + `Effect.acquireRelease` in `appLayer` or `Plugin.make({ layer })`.",
    "- Environment variables (`DISCORD_TOKEN`, `DISCORD_APPLICATION_ID`, `DISCORD_GUILD_ID`) are read from the process environment (see `.env.example`).",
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

const renderVpsEnvExample = (): string =>
  ["DISCORD_TOKEN=", "DISCORD_APPLICATION_ID=", "DISCORD_GUILD_ID=", ""].join("\n");

export const buildVpsTemplate = (projectName: string): ReadonlyArray<TemplateFile> => [
  { path: "package.json", content: renderVpsPackageJson(projectName) },
  { path: "tsconfig.json", content: renderVpsTsconfig() },
  { path: "src/index.ts", content: renderVpsEntry() },
  { path: "AGENTS.md", content: renderVpsAgentsMd(projectName) },
  { path: ".env.example", content: renderVpsEnvExample() },
  ...buildSharedFiles(),
];
