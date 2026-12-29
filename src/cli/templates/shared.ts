import { Schema } from "effect";

export const InitTemplate = Schema.Literals(["vps", "worker"]);

export type InitTemplate = typeof InitTemplate.Type;

export interface TemplateFile {
  readonly path: string;
  readonly content: string;
}

export const CONDUCORD_VERSION = "^0.7.0-rc.5";
export const EFFECT_VERSION = "^4.2.0";
export const EFFECORD_VERSION = "^0.4.2";
export const OXLINT_VERSION = "1.96.0";
export const TYPESCRIPT_VERSION = "7.0.2";

export const renderOxlintConfig = (): string =>
  `${JSON.stringify(
    {
      jsPlugins: ["conducord/lint"],
      extends: ["./node_modules/conducord/dist/lint/recommended.json"],
    },
    null,
    2,
  )}\n`;

export const renderVscodeSettings = (): string =>
  `${JSON.stringify(
    {
      "search.exclude": {
        "**/*.gen.ts": true,
      },
      "files.watcherExclude": {
        "**/*.gen.ts": true,
      },
      "files.readonlyInclude": {
        "**/*.gen.ts": true,
      },
    },
    null,
    2,
  )}\n`;

export const renderGitignore = (): string =>
  ["node_modules", "dist", ".env", ".dev.vars", ".wrangler", "*.log", ""].join("\n");

export const renderConducordConfig = (): string =>
  [
    'import { defineConfig } from "conducord/config";',
    'import { commandTreeCodegen } from "conducord/command-tree";',
    "",
    "export default defineConfig({",
    "  codegen: {",
    "    plugins: [commandTreeCodegen()],",
    "  },",
    "});",
    "",
  ].join("\n");

export const renderHelloAction = (): string =>
  [
    'import { Action, UpdateResponder } from "conducord";',
    'import { Message, TextDisplay } from "conducord/ui";',
    "",
    "export default Action.button({",
    '  id: "hello",',
    '  ackPolicy: "Immediate",',
    "  handler: () =>",
    "    UpdateResponder.updateUi(",
    "      <Message>",
    "        <TextDisplay>Hello from Conducord!</TextDisplay>",
    "      </Message>,",
    "    ),",
    "});",
    "",
  ].join("\n");

export const renderPingCommand = (): string =>
  [
    'import { Command, InitialResponder } from "conducord";',
    'import { ActionRow, Button, Message, TextDisplay } from "conducord/ui";',
    'import { ActionLinks } from "../../../conducord.actions.gen";',
    "",
    "export default Command.slash({",
    '  description: "Check bot responsiveness",',
    "  handler: () =>",
    "    InitialResponder.replyUi(",
    "      <Message>",
    "        <TextDisplay>Pong!</TextDisplay>",
    "        <ActionRow>",
    '          <Button customId={ActionLinks.hello()} label="Say Hello" style="primary" />',
    "        </ActionRow>",
    "      </Message>,",
    "    ),",
    "});",
    "",
  ].join("\n");

export const renderSkillFile = (): string =>
  [
    "---",
    "name: conducord",
    "description: Conducord Effect v4 Discord bot development rules and API reference.",
    "---",
    "",
    "# Conducord Project Skill",
    "",
    "Before editing routes, UI components, plugins, or runtime wiring:",
    "",
    "1. Read `AGENTS.md` at the repository root for project layout, scripts, target runtime rules, and hard invariants.",
    "2. Read `node_modules/conducord/.agents/skills/conducord/SKILL.md` (and its `references/` files) for the version-matched Conducord workflow, Modal V2, plugins, and runtime patterns.",
    "3. Fall back to `node_modules/conducord/llms.txt` for the full flat API & lint rule index.",
    "",
  ].join("\n");

export const buildSharedFiles = (): ReadonlyArray<TemplateFile> => [
  { path: ".oxlintrc.json", content: renderOxlintConfig() },
  { path: ".vscode/settings.json", content: renderVscodeSettings() },
  { path: ".gitignore", content: renderGitignore() },
  { path: "conducord.config.ts", content: renderConducordConfig() },
  { path: "src/routes/bot/actions/hello.tsx", content: renderHelloAction() },
  { path: "src/routes/bot/commands/ping.tsx", content: renderPingCommand() },
  { path: ".agents/skills/conducord/SKILL.md", content: renderSkillFile() },
];
