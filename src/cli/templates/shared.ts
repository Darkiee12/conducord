import { Schema } from "effect";

export const InitTemplate = Schema.Literals(["vps", "worker"]);

export type InitTemplate = typeof InitTemplate.Type;

export interface TemplateFile {
  readonly path: string;
  readonly content: string;
}

export const CONDUCORD_VERSION = "^0.3.0";
export const EFFECT_VERSION = "^4.2.0";
export const EFFECORD_VERSION = "github:Darkiee12/effecord#main";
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

export const renderHelloAction = (): string =>
  [
    'import { Effect } from "effect";',
    'import { Action, UpdateResponder } from "conducord";',
    'import { Message, TextDisplay, Ui } from "conducord/ui";',
    "",
    "export default Action.make({",
    '  id: "hello",',
    '  ackPolicy: "Immediate",',
    "  handler: () =>",
    "    Effect.gen(function* () {",
    "      const responder = yield* UpdateResponder;",
    "",
    "      const payload = yield* Ui.serialize(",
    "        <Message>",
    "          <TextDisplay>Hello from Conducord!</TextDisplay>",
    "        </Message>,",
    "      );",
    "",
    "      yield* responder.update(payload);",
    "    }),",
    "});",
    "",
  ].join("\n");

export const renderPingCommand = (): string =>
  [
    'import { Effect } from "effect";',
    'import { Command, InitialResponder } from "conducord";',
    'import { ActionRow, Button, Message, TextDisplay, Ui } from "conducord/ui";',
    'import helloAction from "../actions/hello";',
    "",
    "export default Command.make({",
    '  name: "ping",',
    '  description: "Check bot responsiveness",',
    "  handler: () =>",
    "    Effect.gen(function* () {",
    "      const responder = yield* InitialResponder;",
    "      const customId = yield* helloAction.link([]);",
    "",
    "      const payload = yield* Ui.serialize(",
    "        <Message>",
    "          <TextDisplay>Pong!</TextDisplay>",
    "          <ActionRow>",
    '            <Button customId={customId} label="Say Hello" style="primary" />',
    "          </ActionRow>",
    "        </Message>,",
    "      );",
    "",
    "      yield* responder.reply(payload);",
    "    }),",
    "});",
    "",
  ].join("\n");

export const renderSkillFile = (): string =>
  [
    "---",
    "name: conducord",
    "description: Conducord v0.2.0 Effect v4 Discord bot development rules and API reference.",
    "---",
    "",
    "# Conducord Project Skill",
    "",
    "Before editing routes, UI components, plugins, or runtime wiring:",
    "",
    "1. Read `AGENTS.md` at the repository root for project layout, scripts, target runtime rules, and hard invariants.",
    "2. Read `node_modules/conducord/llms.txt` for the canonical, version-matched `conducord` API, `conducord/ui` JSX props/limits, `conducord/lint` rules, and CLI reference.",
    "",
  ].join("\n");

export const buildSharedFiles = (): ReadonlyArray<TemplateFile> => [
  { path: ".oxlintrc.json", content: renderOxlintConfig() },
  { path: ".vscode/settings.json", content: renderVscodeSettings() },
  { path: ".gitignore", content: renderGitignore() },
  { path: "src/routes/bot/actions/hello.tsx", content: renderHelloAction() },
  { path: "src/routes/bot/commands/ping.tsx", content: renderPingCommand() },
  { path: ".agents/skills/conducord/SKILL.md", content: renderSkillFile() },
];
