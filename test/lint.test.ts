import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { Data, Effect, Schema } from "effect";
import defaultPlugin, { conducordLintPlugin, recommendedRules } from "../src/lint/index";

class OxlintProcessError extends Data.TaggedError("OxlintProcessError")<{
  readonly reason: string;
}> {}

const OxlintDiagnosticSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  severity: Schema.String,
});

const OxlintJsonOutputSchema = Schema.Struct({
  diagnostics: Schema.Array(OxlintDiagnosticSchema),
});

interface LintRunResult {
  readonly exitCode: number;
  readonly diagnostics: ReadonlyArray<{
    readonly code: string;
    readonly message: string;
    readonly severity: string;
  }>;
  readonly stderr: string;
}

const OXLINT_BIN = resolve(process.cwd(), "node_modules/.bin/oxlint");
const PLUGIN_DIST_PATH = resolve(process.cwd(), "dist/lint/index.js");
const RECOMMENDED_DIST_PATH = resolve(process.cwd(), "dist/lint/recommended.json");

interface RawOxlintProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const runOxlintProcess = (
  configPath: string,
  fixturePath: string,
): Promise<RawOxlintProcessResult> =>
  new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(OXLINT_BIN, ["-c", configPath, "--format", "json", fixturePath], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Array<string> = [];
    const stderrChunks: Array<string> = [];

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk: string) => {
      stderrChunks.push(chunk);
    });

    child.on("error", rejectPromise);

    child.on("close", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: stdoutChunks.join("").trim(),
        stderr: stderrChunks.join(""),
      });
    });
  });

const lintFixture = (source: string): Promise<LintRunResult> =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "conducord-lint-"))),
      (dir) =>
        Effect.gen(function* () {
          const configPath = join(dir, ".oxlintrc.json");
          const fixturePath = join(dir, "fixture.tsx");

          const config = {
            jsPlugins: [PLUGIN_DIST_PATH],
            extends: [RECOMMENDED_DIST_PATH],
          };

          yield* Effect.promise(() =>
            Promise.all([
              writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`),
              writeFile(fixturePath, source),
            ]),
          );

          const raw = yield* Effect.tryPromise({
            try: () => runOxlintProcess(configPath, fixturePath),
            catch: (cause) =>
              new OxlintProcessError({ reason: `oxlint process failed: ${String(cause)}` }),
          });

          if (raw.stdout.length === 0) {
            return {
              exitCode: raw.exitCode,
              diagnostics: [],
              stderr: raw.stderr,
            };
          }

          const parsed = yield* Schema.decodeEffect(Schema.fromJsonString(OxlintJsonOutputSchema))(
            raw.stdout,
          );

          return {
            exitCode: raw.exitCode,
            diagnostics: parsed.diagnostics,
            stderr: raw.stderr,
          };
        }),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

const diagnosticCodes = (result: LintRunResult): ReadonlyArray<string> =>
  result.diagnostics.map((item) => item.code);

describe("conducord/lint", () => {
  it("exports plugin metadata, rules, and recommendedRules", () => {
    expect(defaultPlugin).toBe(conducordLintPlugin);
    expect(conducordLintPlugin.meta.name).toBe("conducord");
    expect(Object.keys(conducordLintPlugin.rules).sort()).toEqual([
      "component-bounds",
      "dynamic-component-bounds",
      "max-action-row-children",
      "max-top-level-rows",
      "no-duplicate-static-custom-id",
      "no-invalid-child",
      "no-v2-with-content",
      "prefer-jsx-format",
      "text-limits",
      "valid-ack-policy-responder",
      "valid-action-link",
      "valid-middleware-responder",
      "valid-modal-label",
      "valid-responder-root",
      "valid-text-slot",
    ]);
    expect(recommendedRules).toEqual({
      "conducord/no-invalid-child": "error",
      "conducord/max-action-row-children": "error",
      "conducord/max-top-level-rows": "error",
      "conducord/no-v2-with-content": "error",
      "conducord/no-duplicate-static-custom-id": "error",
      "conducord/valid-text-slot": "error",
      "conducord/valid-modal-label": "error",
      "conducord/valid-responder-root": "error",
      "conducord/component-bounds": "error",
      "conducord/dynamic-component-bounds": "warn",
      "conducord/text-limits": "error",
      "conducord/prefer-jsx-format": "warn",
      "conducord/valid-ack-policy-responder": "error",
      "conducord/valid-action-link": "error",
      "conducord/valid-middleware-responder": "error",
    });
    expect(
      conducordLintPlugin.configs.recommended.rules["conducord/dynamic-component-bounds"],
    ).toBe("warn");
    expect(conducordLintPlugin.configs.recommended.rules["conducord/prefer-jsx-format"]).toBe(
      "warn",
    );
    expect(conducordLintPlugin.configs.recommended.jsPlugins).toEqual([
      { name: "conducord", specifier: "conducord/lint" },
    ]);
    expect(Object.keys(conducordLintPlugin.configs.recommended.rules).sort()).toEqual(
      Object.keys(recommendedRules).sort(),
    );
  });

  describe("conducord/no-invalid-child", () => {
    it("flags invalid children across ActionRow, Section, Container, Modal, and Message", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button, Container, Message, Modal, Section, TextDisplay, Thumbnail } from "conducord/ui";

        export const a = () => <ActionRow><Container><TextDisplay>x</TextDisplay></Container></ActionRow>;
        export const b = () => <Section accessory={<Thumbnail url="https://example.com/a.png" />}><Button customId="b1" label="Bad" /></Section>;
        export const c = () => <Section accessory={<TextDisplay>bad</TextDisplay>}><TextDisplay>ok</TextDisplay></Section>;
        export const d = () => <Container><Button customId="b2" label="Bad" /></Container>;
        export const e = () => <Modal customId="m1" title="Title"><Button customId="b3" label="Bad" /></Modal>;
        export const f = () => <><Message content="wrapped" /></>;
        export const g = () => <Container><Message content="nested" /></Container>;
      `);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(no-invalid-child)",
      );

      expect(codes).toHaveLength(7);
    });

    it("resolves aliased imports, namespace imports, and conditional expressions", async () => {
      const result = await lintFixture(`
        import { ActionRow as Row, Container as Box, Button as Btn } from "conducord/ui";
        import * as Ui from "conducord/ui";

        export const a = (cond: boolean) => (
          <Row>
            {cond && <Box><Ui.TextDisplay>x</Ui.TextDisplay></Box>}
          </Row>
        );

        export const b = (cond: boolean) => (
          <Ui.ActionRow>
            {cond ? <Ui.Container /> : <Btn customId="ok" label="OK" />}
          </Ui.ActionRow>
        );
      `);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(no-invalid-child)",
      );

      expect(codes).toHaveLength(2);
    });

    it("does not flag valid trees, user wrapper components, or non-conducord components", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button, Container, File, Message, Modal, Section, Separator, TextDisplay, TextInput, Thumbnail } from "conducord/ui";
        import { ActionRow as CustomRow, Container as CustomBox } from "./custom-ui";

        const ConfirmButtons = () => (
          <>
            <Button customId="yes" label="Yes" />
            <Button customId="no" label="No" />
          </>
        );

        export const validWrapper = () => (
          <ActionRow>
            <ConfirmButtons />
          </ActionRow>
        );

        export const validNonConducord = () => (
          <CustomRow>
            <CustomBox />
          </CustomRow>
        );

        export const validV2 = () => (
          <Message>
            <Container>
              <Section accessory={<Thumbnail url="https://example.com/a.png" />}>
                <TextDisplay>Hello</TextDisplay>
              </Section>
              <Separator />
              <ActionRow>
                <Button customId="go" label="Go" />
              </ActionRow>
              <File url="attachment://report.pdf" />
            </Container>
          </Message>
        );

        export const validModal = () => (
          <Modal customId="feedback" title="Feedback">
            <TextInput customId="subject" label="Subject" />
            <ActionRow>
              <TextInput customId="body" label="Body" />
            </ActionRow>
          </Modal>
        );
      `);

      expect(result.diagnostics).toEqual([]);
      expect(result.exitCode).toBe(0);
    });
  });

  describe("conducord/max-action-row-children", () => {
    it("flags >5 buttons, >1 select menu, and mixing buttons with selects", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button as UiBtn, ChannelSelect, MentionableSelect, RoleSelect, StringSelect, UserSelect } from "conducord/ui";
        import * as Ui from "conducord/ui";

        export const sixButtons = (cond: boolean) => (
          <ActionRow>
            <UiBtn customId="b1" label="1" />
            <UiBtn customId="b2" label="2" />
            <UiBtn customId="b3" label="3" />
            <UiBtn customId="b4" label="4" />
            <UiBtn customId="b5" label="5" />
            {cond && <Ui.Button customId="b6" label="6" />}
          </ActionRow>
        );

        export const twoSelects = () => (
          <ActionRow>
            <StringSelect customId="s1" options={[]} />
            <RoleSelect customId="s2" />
          </ActionRow>
        );

        export const twoEntitySelects = () => (
          <ActionRow>
            <UserSelect customId="u1" />
            <ChannelSelect customId="c1" />
          </ActionRow>
        );

        export const mixedRow = (cond: boolean) => (
          <ActionRow>
            <UiBtn customId="m1" label="1" />
            {cond && <MentionableSelect customId="m2" />}
          </ActionRow>
        );
      `);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(max-action-row-children)",
      );

      expect(codes).toHaveLength(4);
    });

    it("allows <=5 buttons, single select, mutually exclusive ternaries, and non-conducord rows", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button, StringSelect } from "conducord/ui";
        import { ActionRow as OtherRow, Button as OtherButton } from "./other-ui";

        export const fiveButtons = () => (
          <ActionRow>
            <Button customId="b1" label="1" />
            <Button customId="b2" label="2" />
            <Button customId="b3" label="3" />
            <Button customId="b4" label="4" />
            <Button customId="b5" label="5" />
          </ActionRow>
        );

        export const singleBranch = (cond: boolean) => (
          <ActionRow>
            {cond ? <Button customId="x" label="X" /> : <StringSelect customId="y" options={[{ label: "A", value: "a" }]} />}
          </ActionRow>
        );

        export const nonConducord = () => (
          <OtherRow>
            <OtherButton />
            <OtherButton />
            <OtherButton />
            <OtherButton />
            <OtherButton />
            <OtherButton />
          </OtherRow>
        );
      `);

      expect(result.diagnostics).toEqual([]);
      expect(result.exitCode).toBe(0);
    });

    it("flags >1 TextInput or mixed TextInput in a modal ActionRow, and allows 1 TextInput", async () => {
      const invalidResult = await lintFixture(`
        import { ActionRow, Button, Modal, StringSelect, TextInput } from "conducord/ui";

        export const twoInputs = () => (
          <Modal customId="m1" title="Form">
            <ActionRow>
              <TextInput customId="f1" label="One" />
              <TextInput customId="f2" label="Two" />
            </ActionRow>
          </Modal>
        );

        export const conditionalSecondInput = (extra: boolean) => (
          <Modal customId="m2" title="Form">
            <ActionRow>
              <TextInput customId="f3" label="One" />
              {extra && <TextInput customId="f4" label="Two" />}
            </ActionRow>
          </Modal>
        );

        export const mixedInputAndButton = () => (
          <Modal customId="m3" title="Form">
            <ActionRow>
              <TextInput customId="f5" label="One" />
              <Button customId="b1" label="Submit" />
            </ActionRow>
          </Modal>
        );

        export const mixedInputAndSelect = () => (
          <Modal customId="m4" title="Form">
            <ActionRow>
              <TextInput customId="f6" label="One" />
              <StringSelect customId="s1" options={[]} />
            </ActionRow>
          </Modal>
        );
      `);

      const codes = diagnosticCodes(invalidResult).filter(
        (code) => code === "conducord(max-action-row-children)",
      );

      expect(codes).toHaveLength(4);

      const validResult = await lintFixture(`
        import { ActionRow, Modal, TextInput } from "conducord/ui";

        export const singleInput = () => (
          <Modal customId="m1" title="Form">
            <ActionRow>
              <TextInput customId="f1" label="One" />
            </ActionRow>
          </Modal>
        );

        export const exclusiveInputs = (long: boolean) => (
          <Modal customId="m2" title="Form">
            <ActionRow>
              {long ? (
                <TextInput customId="f2" label="Long" style="paragraph" />
              ) : (
                <TextInput customId="f3" label="Short" style="short" />
              )}
            </ActionRow>
          </Modal>
        );
      `);

      expect(validResult.diagnostics).toEqual([]);
      expect(validResult.exitCode).toBe(0);
    });
  });

  describe("conducord/max-top-level-rows", () => {
    it("flags >5 ActionRows in classic Message and top-level classic Fragment", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button, Message } from "conducord/ui";
        import * as Ui from "conducord/ui";

        export const tooManyInMessage = (cond: boolean) => (
          <Message content="Too many rows">
            <ActionRow><Button customId="r1" label="1" /></ActionRow>
            <ActionRow><Button customId="r2" label="2" /></ActionRow>
            <ActionRow><Button customId="r3" label="3" /></ActionRow>
            <ActionRow><Button customId="r4" label="4" /></ActionRow>
            <ActionRow><Button customId="r5" label="5" /></ActionRow>
            {cond && <Ui.ActionRow><Button customId="r6" label="6" /></Ui.ActionRow>}
          </Message>
        );

        export const tooManyInFragment = () => (
          <>
            <ActionRow><Button customId="f1" label="1" /></ActionRow>
            <ActionRow><Button customId="f2" label="2" /></ActionRow>
            <ActionRow><Button customId="f3" label="3" /></ActionRow>
            <ActionRow><Button customId="f4" label="4" /></ActionRow>
            <ActionRow><Button customId="f5" label="5" /></ActionRow>
            <ActionRow><Button customId="f6" label="6" /></ActionRow>
          </>
        );
      `);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(max-top-level-rows)",
      );

      expect(codes).toHaveLength(2);
    });

    it("allows <=5 classic ActionRows and >5 ActionRows when v2 children are present", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button, Message, TextDisplay } from "conducord/ui";

        export const fiveClassic = (cond: boolean) => (
          <Message content="Valid">
            <ActionRow><Button customId="r1" label="1" /></ActionRow>
            <ActionRow><Button customId="r2" label="2" /></ActionRow>
            <ActionRow><Button customId="r3" label="3" /></ActionRow>
            <ActionRow><Button customId="r4" label="4" /></ActionRow>
            {cond ? <ActionRow><Button customId="r5a" label="5a" /></ActionRow> : <ActionRow><Button customId="r5b" label="5b" /></ActionRow>}
          </Message>
        );

        export const v2WithSixRows = () => (
          <Message>
            <TextDisplay>V2 header</TextDisplay>
            <ActionRow><Button customId="v1" label="1" /></ActionRow>
            <ActionRow><Button customId="v2" label="2" /></ActionRow>
            <ActionRow><Button customId="v3" label="3" /></ActionRow>
            <ActionRow><Button customId="v4" label="4" /></ActionRow>
            <ActionRow><Button customId="v5" label="5" /></ActionRow>
            <ActionRow><Button customId="v6" label="6" /></ActionRow>
          </Message>
        );
      `);

      expect(result.diagnostics).toEqual([]);
      expect(result.exitCode).toBe(0);
    });
  });

  describe("conducord/no-v2-with-content", () => {
    it("flags Message combining content or embeds with v2 children", async () => {
      const result = await lintFixture(`
        import { ActionRow, Container, File, Message, Separator, TextDisplay } from "conducord/ui";

        export const withContent = () => (
          <Message content="Nope">
            <TextDisplay>V2</TextDisplay>
          </Message>
        );

        export const withEmbeds = () => (
          <Message embeds={[]}>
            <Container><TextDisplay>V2</TextDisplay></Container>
          </Message>
        );

        export const withConditionalV2 = (cond: boolean) => (
          <Message content="Nope">
            {cond && <File url="attachment://doc.pdf" />}
          </Message>
        );

        export const withTernaryV2 = (cond: boolean) => (
          <Message content="Nope">
            {cond ? <Separator /> : <ActionRow />}
          </Message>
        );
      `);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(no-v2-with-content)",
      );

      expect(codes).toHaveLength(4);
    });

    it("allows classic Message with content/embeds and pure v2 Message without content/embeds", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button, Container, Message, TextDisplay } from "conducord/ui";

        export const classic = () => (
          <Message content="Hello" embeds={[]}>
            <ActionRow><Button customId="ok" label="OK" /></ActionRow>
          </Message>
        );

        export const v2Only = () => (
          <Message>
            <Container><TextDisplay>Hello</TextDisplay></Container>
          </Message>
        );
      `);

      expect(result.diagnostics).toEqual([]);
      expect(result.exitCode).toBe(0);
    });
  });

  describe("conducord/no-duplicate-static-custom-id", () => {
    it("flags duplicate static customIds in the same root JSX tree including Section accessory", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button, Container, Message, Modal, RoleSelect, Section, TextDisplay, TextInput } from "conducord/ui";

        export const dupButtons = () => (
          <Message>
            <ActionRow>
              <Button customId="same" label="A" />
              <Button customId="same" label="B" />
            </ActionRow>
          </Message>
        );

        export const dupAccessory = () => (
          <Message>
            <Container>
              <Section accessory={<Button customId="acc" label="Accessory" />}>
                <TextDisplay>Info</TextDisplay>
              </Section>
              <ActionRow>
                <RoleSelect customId={"acc"} />
              </ActionRow>
            </Container>
          </Message>
        );

        export const dupConditional = (cond: boolean) => (
          <Message>
            <ActionRow>
              <Button customId={\`tpl\`} label="A" />
              {cond && <Button customId="tpl" label="B" />}
            </ActionRow>
          </Message>
        );

        export const dupModal = () => (
          <Modal customId="my-modal" title="Form">
            <TextInput customId="field" label="One" />
            <TextInput customId="field" label="Two" />
          </Modal>
        );
      `);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(no-duplicate-static-custom-id)",
      );

      expect(codes).toHaveLength(4);
    });

    it("allows unique ids, separate root trees, dynamic ids, mutually exclusive ternaries, and non-conducord buttons", async () => {
      const result = await lintFixture(`
        import { ActionRow, Button, Message } from "conducord/ui";
        import { Button as ReactButton } from "./react-ui";

        export const treeOne = () => (
          <Message>
            <ActionRow><Button customId="shared-across-trees" label="One" /></ActionRow>
          </Message>
        );

        export const treeTwo = () => (
          <Message>
            <ActionRow><Button customId="shared-across-trees" label="Two" /></ActionRow>
          </Message>
        );

        export const dynamicIds = (id: string) => (
          <ActionRow>
            <Button customId={id} label="A" />
            <Button customId={id} label="B" />
          </ActionRow>
        );

        export const mutuallyExclusive = (on: boolean) => (
          <ActionRow>
            {on ? <Button customId="toggle" label="On" /> : <Button customId="toggle" label="Off" />}
          </ActionRow>
        );

        export const nonConducordButtons = () => (
          <div>
            <ReactButton customId="dup" />
            <ReactButton customId="dup" />
          </div>
        );
      `);

      expect(result.diagnostics).toEqual([]);
      expect(result.exitCode).toBe(0);
    });
  });

  describe("conducord/valid-text-slot", () => {
    it("flags invalid text elements in rich/inline slots and any UI element in plain-text props", async () => {
      const result = await lintFixture(`
        import {
          Button,
          CodeBlock,
          Embed,
          EmbedField,
          EmbedTitle,
          Format,
          Mention,
          Message,
          Timestamp,
        } from "conducord/ui";

        export const badContent = () => <Message content={<Button customId="b1" label="Bad" />} />;
        export const badLabel = () => <Button customId="b2" label={<Format bold>Nope</Format>} />;
        export const badField = () => <EmbedField name="x" value={<Button customId="b3" label="No" />} />;
        export const badTitleLink = () => (
          <Embed>
            <EmbedTitle>
              <Format link="https://example.com">Nope</Format>
            </EmbedTitle>
          </Embed>
        );
        export const badTitlePropMention = () => <Embed title={<Mention target="here" />} />;
        export const badFieldNameCodeBlock = () => <EmbedField name={<CodeBlock>x</CodeBlock>} value="y" />;
        export const okRich = () => (
          <Message
            content={
              <>
                <Format bold>Good</Format> <Mention target="here" /> <Timestamp value={1700000000} />{" "}
                <CodeBlock language="ts">const x = 1;</CodeBlock>
              </>
            }
          >
            <Embed>
              <EmbedTitle>
                Title <Format code>v1</Format>
              </EmbedTitle>
              <EmbedField name={<Format bold>Key</Format>} value="Value" />
            </Embed>
          </Message>
        );
      `);

      const codes = diagnosticCodes(result).filter((code) => code === "conducord(valid-text-slot)");

      expect(codes).toHaveLength(6);
    });
  });

  describe("conducord/valid-modal-label", () => {
    it("flags empty Label and Label with >1 modal controls, and allows 1 control or ternary", async () => {
      const result = await lintFixture(`
        import { Label, Modal, ParagraphInput, ShortInput } from "conducord/ui";

        export const badLabels = () => (
          <Modal customId="m1" title="Form">
            <Label label="Empty" />
            <Label label="TooMany">
              <ShortInput field="a" />
              <ParagraphInput field="b" />
            </Label>
          </Modal>
        );

        export const okLabels = (long: boolean) => (
          <Modal customId="m2" title="Form">
            <Label label="Single">
              {long ? <ParagraphInput field="a" /> : <ShortInput field="b" />}
            </Label>
          </Modal>
        );
      `);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(valid-modal-label)",
      );

      expect(codes).toHaveLength(2);
    });
  });

  describe("conducord/valid-responder-root", () => {
    it("flags mismatched message/modal roots and Poll on editReplyUi/updateUi", async () => {
      const result = await lintFixture(`
        import { Message, Modal, Poll, PollAnswer, PollQuestion, Ui } from "conducord/ui";

        export const badCalls = (responder: any) => {
          responder.replyUi(<Modal customId="m1" title="Nope" />);
          responder.modalUi(<Message content="Nope" />);
          responder.editReplyUi(
            <Message>
              <Poll>
                <PollQuestion text="Q" />
                <PollAnswer text="A" />
              </Poll>
            </Message>,
          );
          Ui.makeModal(<Message content="Nope" />);
          Ui.make(<Message content="Ok" />);
        };
      `);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(valid-responder-root)",
      );

      expect(codes).toHaveLength(4);
    });
  });

  describe("conducord/prefer-jsx-format", () => {
    it("warns on raw Discord mentions, timestamps, fenced code blocks, and template-literal backticks while allowing plain prose", async () => {
      const fixture = [
        'import { Embed, EmbedDescription, Format, Mention, Message, TextDisplay, Timestamp } from "conducord/ui";',
        "",
        "export const bad = (userId: string, guildId: string, ts: number) => (",
        "  <Message content={`Hello <@${userId}>`}>",
        '    <TextDisplay>{"Ping <@123456789012345678> at <t:1700000000:R>"}</TextDisplay>',
        "    <TextDisplay>{`Guild: \\`${guildId}\\``}</TextDisplay>",
        "    <TextDisplay>{`Expires <t:${ts}:R>`}</TextDisplay>",
        "    <Embed>",
        '      <EmbedDescription>{"```ts\\nconst x = 1;\\n```"}</EmbedDescription>',
        "    </Embed>",
        "  </Message>",
        ");",
        "",
        "export const good = (userId: string, guildId: string, date: Date) => (",
        '  <Message content="Plain **bold** prose stays clean">',
        "    <TextDisplay>",
        "      Hello <Mention userId={userId} /> in <Format code>{guildId}</Format> at <Timestamp date={date} />",
        "    </TextDisplay>",
        "  </Message>",
        ");",
      ].join("\n");

      const result = await lintFixture(fixture);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(prefer-jsx-format)",
      );

      expect(codes).toHaveLength(5);
    });

    it("warns through parenthesized expressions, conditionals, fragments, and nested Format children", async () => {
      const fixture = [
        'import { Format, Message, TextDisplay } from "conducord/ui";',
        "",
        "export const wrapped = (flag: boolean, id: string) => (",
        "  <Message>",
        "    <TextDisplay>",
        '      <>{"<@123456789012345678>"}<Format bold>{flag ? `<t:${id}:R>` : "ok"}</Format></>',
        "    </TextDisplay>",
        "  </Message>",
        ");",
      ].join("\n");

      const result = await lintFixture(fixture);

      const codes = diagnosticCodes(result).filter(
        (code) => code === "conducord(prefer-jsx-format)",
      );

      expect(codes).toHaveLength(2);
    });
  });
});
