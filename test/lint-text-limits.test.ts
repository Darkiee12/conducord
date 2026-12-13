import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { Data, Effect, Schema } from "effect";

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
      Effect.promise(() => mkdtemp(join(tmpdir(), "conducord-text-limits-"))),
      (dir) =>
        Effect.gen(function* () {
          const configPath = join(dir, ".oxlintrc.json");
          const fixturePath = join(dir, "fixture.tsx");

          const config = {
            jsPlugins: [{ name: "conducord", specifier: PLUGIN_DIST_PATH }],
            rules: {
              "conducord/text-limits": "error",
            },
          };

          yield* Effect.promise(() => writeFile(configPath, JSON.stringify(config, null, 2)));
          yield* Effect.promise(() => writeFile(fixturePath, source));

          const raw = yield* Effect.tryPromise({
            try: () => runOxlintProcess(configPath, fixturePath),
            catch: (cause) =>
              new OxlintProcessError({
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
          });

          const parsedJson: unknown = JSON.parse(raw.stdout);
          const parsed = yield* Schema.decodeUnknownEffect(OxlintJsonOutputSchema)(parsedJson);

          return {
            exitCode: raw.exitCode,
            diagnostics: parsed.diagnostics,
            stderr: raw.stderr,
          };
        }),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

describe("conducord/text-limits", () => {
  describe("JSX UI", () => {
    it("allows valid JSX UI strings within Discord limits", async () => {
      const result = await lintFixture(`
        import {
          ActionRow,
          Button,
          Embed,
          EmbedAuthor,
          EmbedDescription,
          EmbedField,
          EmbedFooter,
          Label,
          Message,
          Modal,
          Poll,
          PollAnswer,
          PollQuestion,
          SelectOption,
          ShortInput,
          StringSelect,
          TextDisplay,
        } from "conducord/ui";

        export const msg = () => (
          <Message content={"x".repeat(2000)}>
            <Embed title={"t".repeat(256)}>
              <EmbedAuthor name={"a".repeat(256)} />
              <EmbedDescription>{"d".repeat(4096)}</EmbedDescription>
              <EmbedField name={"n".repeat(256)} value={"v".repeat(1024)} />
              <EmbedFooter text={"f".repeat(100)} />
            </Embed>
            <ActionRow>
              <Button customId={"id".repeat(50)} label={"b".repeat(80)} />
            </ActionRow>
            <ActionRow>
              <StringSelect customId="sel" placeholder={"p".repeat(150)}>
                <SelectOption label={"l".repeat(100)} value={"v".repeat(100)} description={"d".repeat(100)} />
              </StringSelect>
            </ActionRow>
            <Poll>
              <PollQuestion>{"q".repeat(300)}</PollQuestion>
              <PollAnswer>{"a".repeat(55)}</PollAnswer>
            </Poll>
          </Message>
        );

        export const v2 = (dyn: string) => (
          <Message>
            <TextDisplay>{\`Hello \${dyn}\`}</TextDisplay>
          </Message>
        );

        export const modal = () => (
          <Modal customId="m1" title={"m".repeat(45)}>
            <Label label={"l".repeat(45)} description={"d".repeat(100)}>
              <ShortInput customId="i1" placeholder={"p".repeat(100)} value={"v".repeat(4000)} />
            </Label>
          </Modal>
        );
      `);

      expect(result.diagnostics).toEqual([]);
      expect(result.exitCode).toBe(0);
    });

    it("flags oversized JSX embed, message, component, modal, and poll strings", async () => {
      const result = await lintFixture(`
        import {
          ActionRow,
          Button,
          Embed,
          EmbedAuthor,
          EmbedDescription,
          EmbedField,
          EmbedFooter,
          EmbedTitle,
          Label,
          Message,
          Modal,
          Poll,
          PollAnswer,
          PollQuestion,
          SelectOption,
          ShortInput,
          StringSelect,
          TextDisplay,
        } from "conducord/ui";

        export const a = () => <Message content={"x".repeat(2001)} />;
        export const b = () => (
          <Embed title={"t".repeat(257)}>
            <EmbedTitle>{"t".repeat(257)}</EmbedTitle>
            <EmbedAuthor name={"a".repeat(257)} />
            <EmbedDescription>{"d".repeat(4097)}</EmbedDescription>
            <EmbedField name={"n".repeat(257)} value={"v".repeat(1025)} />
            <EmbedFooter text={"f".repeat(2049)} />
          </Embed>
        );
        export const c = () => (
          <ActionRow>
            <Button customId={"c".repeat(101)} label={"b".repeat(81)} />
            <StringSelect customId={"s".repeat(101)} placeholder={"p".repeat(151)}>
              <SelectOption label={"l".repeat(101)} value={"v".repeat(101)} description={"d".repeat(101)} />
            </StringSelect>
          </ActionRow>
        );
        export const d = () => (
          <Modal customId={"m".repeat(101)} title={"t".repeat(46)}>
            <Label label={"l".repeat(46)} description={"d".repeat(101)}>
              <ShortInput customId={"i".repeat(101)} placeholder={"p".repeat(101)} value={"v".repeat(4001)} />
            </Label>
          </Modal>
        );
        export const e = () => (
          <Poll>
            <PollQuestion>{"q".repeat(301)}</PollQuestion>
            <PollAnswer>{"a".repeat(56)}</PollAnswer>
          </Poll>
        );
        export const f = () => (
          <Message>
            <TextDisplay>{"x".repeat(2500)}</TextDisplay>
            <TextDisplay>{"y".repeat(1600)}</TextDisplay>
          </Message>
        );
      `);

      const messages = result.diagnostics
        .filter((d) => d.code === "conducord(text-limits)")
        .map((d) => d.message);

      expect(messages).toContain(
        "Message content exceeds Discord's 2000-character limit (2001 characters).",
      );
      expect(messages).toContain(
        "Embed title exceeds Discord's 256-character limit (257 characters).",
      );
      expect(messages).toContain(
        "EmbedTitle exceeds Discord's 256-character limit (257 characters).",
      );
      expect(messages).toContain(
        "EmbedAuthor name exceeds Discord's 256-character limit (257 characters).",
      );
      expect(messages).toContain(
        "EmbedDescription exceeds Discord's 4096-character limit (4097 characters).",
      );
      expect(messages).toContain(
        "EmbedField name exceeds Discord's 256-character limit (257 characters).",
      );
      expect(messages).toContain(
        "EmbedField value exceeds Discord's 1024-character limit (1025 characters).",
      );
      expect(messages).toContain(
        "EmbedFooter text exceeds Discord's 2048-character limit (2049 characters).",
      );
      expect(messages).toContain(
        "Button label exceeds Discord's 80-character limit (81 characters).",
      );
      expect(messages).toContain(
        "Button customId exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "StringSelect placeholder exceeds Discord's 150-character limit (151 characters).",
      );
      expect(messages).toContain(
        "SelectOption label exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "SelectOption value exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "SelectOption description exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "Modal title exceeds Discord's 45-character limit (46 characters).",
      );
      expect(messages).toContain(
        "Modal customId exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "Label text exceeds Discord's 45-character limit (46 characters).",
      );
      expect(messages).toContain(
        "Label description exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "ShortInput placeholder exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "ShortInput value exceeds Discord's 4000-character limit (4001 characters).",
      );
      expect(messages).toContain(
        "PollQuestion exceeds Discord's 300-character limit (301 characters).",
      );
      expect(messages).toContain(
        "PollAnswer exceeds Discord's 55-character limit (56 characters).",
      );
      expect(messages).toContain(
        "Combined Message TextDisplay content exceeds Discord's 4000-character limit (4100 characters).",
      );
    });

    it("flags combined 6000-char embed budget across multiple JSX embeds and static template prefixes", async () => {
      const result = await lintFixture(`
        import * as UI from "conducord/ui";

        export const combined = (user: string) => (
          <UI.Message>
            <UI.Embed>
              <UI.EmbedDescription>{"a".repeat(3500)}</UI.EmbedDescription>
            </UI.Embed>
            <UI.Embed>
              <UI.EmbedDescription>{"b".repeat(3000)}</UI.EmbedDescription>
            </UI.Embed>
          </UI.Message>
        );

        export const templateOverflow = (name: string) => (
          <UI.Button customId="b1" label={\`\${"x".repeat(81)} \${name}\`} />
        );
      `);

      const messages = result.diagnostics
        .filter((d) => d.code === "conducord(text-limits)")
        .map((d) => d.message);

      expect(messages).toContain(
        "Combined Message embed text exceeds Discord's 6000-character limit (6500 characters).",
      );
      expect(messages).toContain(
        "Button label exceeds Discord's 80-character limit (82 characters).",
      );
    });
  });

  describe("Effecord builders", () => {
    it("allows valid Effecord builder chains and helper calls", async () => {
      const result = await lintFixture(`
        import {
          EmbedBuilder,
          MessageBuilder,
          ModalBuilder,
          primaryButton,
          selectOption,
          stringSelect,
          textDisplay,
          textInput,
        } from "effecord/builders";

        export const e = EmbedBuilder.empty()
          .title("t".repeat(256))
          .description("d".repeat(4096))
          .field("n".repeat(256), "v".repeat(1024))
          .footer("f".repeat(200))
          .author("a".repeat(100));

        export const cleared = new EmbedBuilder()
          .field("n", "v".repeat(1000))
          .field("n", "v".repeat(1000))
          .clearFields()
          .description("d".repeat(4096));

        export const msg = MessageBuilder.content("c".repeat(2000));
        export const modal = ModalBuilder.empty().customId("m1").title("t".repeat(45));
        export const btn = primaryButton({ customId: "b1", label: "x".repeat(80) });
        export const sel = stringSelect({
          customId: "s1",
          placeholder: "p".repeat(150),
          options: [selectOption({ label: "l".repeat(100), value: "v".repeat(100) })],
        });
        export const inp = textInput({
          customId: "i1",
          label: "l".repeat(45),
          placeholder: "p".repeat(100),
          value: "v".repeat(4000),
        });
        export const td = textDisplay("x".repeat(4000));
      `);

      expect(result.diagnostics).toEqual([]);
      expect(result.exitCode).toBe(0);
    });

    it("flags oversized strings on EmbedBuilder, ModalBuilder, MessageBuilder, and helper calls", async () => {
      const result = await lintFixture(`
        import {
          EmbedBuilder,
          MessageBuilder,
          ModalBuilder,
          label,
          primaryButton,
          selectOption,
          stringSelect,
          textDisplay,
          textInput,
        } from "effecord/builders";

        export const e1 = new EmbedBuilder()
          .title("t".repeat(257))
          .description("d".repeat(4097))
          .field("n".repeat(257), "v".repeat(1025))
          .footer("f".repeat(2049))
          .author("a".repeat(257));

        export const e2 = EmbedBuilder.make({
          title: "t".repeat(200),
          description: "d".repeat(4000),
          fields: [
            { name: "f1", value: "v".repeat(1000) },
            { name: "f2", value: "v".repeat(1000) },
          ],
        });

        export const msg = MessageBuilder.content("c".repeat(2001)).embeds([
          EmbedBuilder.empty().description("a".repeat(3500)),
          EmbedBuilder.empty().description("b".repeat(3000)),
        ]);

        export const modal = ModalBuilder.make({
          customId: "m".repeat(101),
          title: "t".repeat(46),
        }).label("l".repeat(46), {} as never, "d".repeat(101));

        export const btn = primaryButton({ customId: "b".repeat(101), label: "l".repeat(81) });
        export const opt = selectOption("l".repeat(101), "v".repeat(101), "d".repeat(101));
        export const sel = stringSelect({ customId: "s".repeat(101), placeholder: "p".repeat(151), options: [] });
        export const inp = textInput({
          customId: "i".repeat(101),
          label: "l".repeat(46),
          placeholder: "p".repeat(101),
          value: "v".repeat(4001),
        });
        export const lbl = label({ label: "l".repeat(46), description: "d".repeat(101), component: {} as never });
        export const td = textDisplay("t".repeat(4001));
      `);

      const messages = result.diagnostics
        .filter((d) => d.code === "conducord(text-limits)")
        .map((d) => d.message);

      expect(messages).toContain(
        "EmbedBuilder title exceeds Discord's 256-character limit (257 characters).",
      );
      expect(messages).toContain(
        "EmbedBuilder description exceeds Discord's 4096-character limit (4097 characters).",
      );
      expect(messages).toContain(
        "EmbedBuilder field name exceeds Discord's 256-character limit (257 characters).",
      );
      expect(messages).toContain(
        "EmbedBuilder field value exceeds Discord's 1024-character limit (1025 characters).",
      );
      expect(messages).toContain(
        "EmbedBuilder footer text exceeds Discord's 2048-character limit (2049 characters).",
      );
      expect(messages).toContain(
        "EmbedBuilder author name exceeds Discord's 256-character limit (257 characters).",
      );
      expect(messages).toContain(
        "Total EmbedBuilder text exceeds Discord's 6000-character limit (6204 characters).",
      );
      expect(messages).toContain(
        "MessageBuilder content exceeds Discord's 2000-character limit (2001 characters).",
      );
      expect(messages).toContain(
        "Combined MessageBuilder embed text exceeds Discord's 6000-character limit (6500 characters).",
      );
      expect(messages).toContain(
        "ModalBuilder title exceeds Discord's 45-character limit (46 characters).",
      );
      expect(messages).toContain(
        "ModalBuilder customId exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "ModalBuilder label exceeds Discord's 45-character limit (46 characters).",
      );
      expect(messages).toContain(
        "ModalBuilder label description exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "primaryButton label exceeds Discord's 80-character limit (81 characters).",
      );
      expect(messages).toContain(
        "primaryButton customId exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "selectOption label exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "selectOption value exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "selectOption description exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "stringSelect placeholder exceeds Discord's 150-character limit (151 characters).",
      );
      expect(messages).toContain(
        "textInput label exceeds Discord's 45-character limit (46 characters).",
      );
      expect(messages).toContain(
        "textInput placeholder exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "textInput value exceeds Discord's 4000-character limit (4001 characters).",
      );
      expect(messages).toContain(
        "label text exceeds Discord's 45-character limit (46 characters).",
      );
      expect(messages).toContain(
        "label description exceeds Discord's 100-character limit (101 characters).",
      );
      expect(messages).toContain(
        "textDisplay content exceeds Discord's 4000-character limit (4001 characters).",
      );
    });

    it("supports namespace imports from effecord and ignores unrelated symbols", async () => {
      const result = await lintFixture(`
        import * as Effecord from "effecord";

        class LocalEmbedBuilder {
          title(_v: string) {
            return this;
          }
        }

        export const ignored = new LocalEmbedBuilder().title("x".repeat(500));
        export const flagged = Effecord.EmbedBuilder.empty().title("x".repeat(257));
      `);

      const messages = result.diagnostics
        .filter((d) => d.code === "conducord(text-limits)")
        .map((d) => d.message);

      expect(messages).toEqual([
        "EmbedBuilder title exceeds Discord's 256-character limit (257 characters).",
      ]);
    });
  });
});
