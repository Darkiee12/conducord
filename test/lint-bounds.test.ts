import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { Data, Effect, Schema } from "effect";

class OxlintBoundsProcessError extends Data.TaggedError("OxlintBoundsProcessError")<{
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

const runOxlintProcess = (
  configPath: string,
  fixturePath: string,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> =>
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
      Effect.promise(() => mkdtemp(join(tmpdir(), "conducord-lint-bounds-"))),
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
              new OxlintBoundsProcessError({ reason: `oxlint failed: ${String(cause)}` }),
          });

          if (raw.stdout.length === 0) {
            return { exitCode: raw.exitCode, diagnostics: [], stderr: raw.stderr };
          }

          const parsed = yield* Schema.decodeEffect(Schema.fromJsonString(OxlintJsonOutputSchema))(
            raw.stdout,
          );

          return { exitCode: raw.exitCode, diagnostics: parsed.diagnostics, stderr: raw.stderr };
        }),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

describe("conducord/lint Discord bounds (proven errors vs dynamic warnings)", () => {
  it("flags proven underflow cases as errors", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        CheckboxGroup,
        Container,
        Label,
        MediaGallery,
        Modal,
        Poll,
        PollAnswer,
        PollQuestion,
        RadioGroup,
        RadioGroupOption,
        Section,
        StringSelect,
        Thumbnail,
      } from "conducord/ui";

      export const emptyRow = () => <ActionRow />;
      export const emptySection = () => <Section accessory={<Thumbnail url="https://example.com/a.png" />} />;
      export const emptyContainer = () => <Container />;
      export const emptyGallery = () => <MediaGallery />;
      export const emptyGalleryProp = () => <MediaGallery items={[]} />;
      export const emptySelect = () => <ActionRow><StringSelect customId="s1" /></ActionRow>;
      export const emptySelectProp = () => <ActionRow><StringSelect customId="s2" options={[]} /></ActionRow>;
      export const emptyModal = () => <Modal customId="m1" title="Empty" />;
      export const emptyCheckboxGroup = () => (
        <Modal customId="m2" title="CG">
          <Label label="Choices"><CheckboxGroup field="cg" /></Label>
        </Modal>
      );
      export const oneRadioOption = () => (
        <Modal customId="m3" title="RG">
          <Label label="Choice">
            <RadioGroup field="rg">
              <RadioGroupOption label="Only one" value="1" />
            </RadioGroup>
          </Label>
        </Modal>
      );
      export const pollNoAnswers = () => <Poll><PollQuestion text="Q?" /></Poll>;
      export const pollNoQuestion = () => <Poll><PollAnswer text="A" /></Poll>;
    `);

    const boundsErrors = result.diagnostics.filter(
      (d) => d.code === "conducord(component-bounds)" && d.severity === "error",
    );

    expect(result.exitCode).toBe(1);
    expect(boundsErrors).toHaveLength(12);
  });

  it("flags proven overflow cases and prop+children conflicts as errors (even when dynamic items are also present)", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        CheckboxGroup,
        CheckboxGroupOption,
        Container,
        Embed,
        EmbedAuthor,
        EmbedField,
        Label,
        MediaGallery,
        MediaGalleryItem,
        Message,
        Modal,
        Poll,
        PollAnswer,
        PollQuestion,
        RadioGroup,
        RadioGroupOption,
        Section,
        SelectOption,
        Separator,
        ShortInput,
        StringSelect,
        TextDisplay,
        Thumbnail,
      } from "conducord/ui";

      export const section4 = () => (
        <Section accessory={<Thumbnail url="https://example.com/a.png" />}>
          <TextDisplay>1</TextDisplay>
          <TextDisplay>2</TextDisplay>
          <TextDisplay>3</TextDisplay>
          <TextDisplay>4</TextDisplay>
        </Section>
      );

      export const container11 = () => (
        <Container>
          <Separator /><Separator /><Separator /><Separator /><Separator />
          <Separator /><Separator /><Separator /><Separator /><Separator />
          <Separator />
        </Container>
      );

      export const gallery11PlusDynamic = (extra: ReadonlyArray<never>) => (
        <MediaGallery>
          <MediaGalleryItem url="https://example.com/1.png" />
          <MediaGalleryItem url="https://example.com/2.png" />
          <MediaGalleryItem url="https://example.com/3.png" />
          <MediaGalleryItem url="https://example.com/4.png" />
          <MediaGalleryItem url="https://example.com/5.png" />
          <MediaGalleryItem url="https://example.com/6.png" />
          <MediaGalleryItem url="https://example.com/7.png" />
          <MediaGalleryItem url="https://example.com/8.png" />
          <MediaGalleryItem url="https://example.com/9.png" />
          <MediaGalleryItem url="https://example.com/10.png" />
          <MediaGalleryItem url="https://example.com/11.png" />
          {extra}
        </MediaGallery>
      );

      export const selectPropAndChildren = () => (
        <ActionRow>
          <StringSelect customId="s1" options={[{ label: "A", value: "a" }]}>
            <SelectOption label="B" value="b" />
          </StringSelect>
        </ActionRow>
      );

      export const modal6 = () => (
        <Modal customId="m1" title="6">
          <Label label="1"><ShortInput field="f1" /></Label>
          <Label label="2"><ShortInput field="f2" /></Label>
          <Label label="3"><ShortInput field="f3" /></Label>
          <Label label="4"><ShortInput field="f4" /></Label>
          <Label label="5"><ShortInput field="f5" /></Label>
          <Label label="6"><ShortInput field="f6" /></Label>
        </Modal>
      );

      export const checkbox11 = () => (
        <Modal customId="m2" title="CG11">
          <Label label="C">
            <CheckboxGroup field="cg">
              <CheckboxGroupOption label="1" value="1" />
              <CheckboxGroupOption label="2" value="2" />
              <CheckboxGroupOption label="3" value="3" />
              <CheckboxGroupOption label="4" value="4" />
              <CheckboxGroupOption label="5" value="5" />
              <CheckboxGroupOption label="6" value="6" />
              <CheckboxGroupOption label="7" value="7" />
              <CheckboxGroupOption label="8" value="8" />
              <CheckboxGroupOption label="9" value="9" />
              <CheckboxGroupOption label="10" value="10" />
              <CheckboxGroupOption label="11" value="11" />
            </CheckboxGroup>
          </Label>
        </Modal>
      );

      export const radio11 = () => (
        <Modal customId="m3" title="RG11">
          <Label label="R">
            <RadioGroup field="rg">
              <RadioGroupOption label="1" value="1" />
              <RadioGroupOption label="2" value="2" />
              <RadioGroupOption label="3" value="3" />
              <RadioGroupOption label="4" value="4" />
              <RadioGroupOption label="5" value="5" />
              <RadioGroupOption label="6" value="6" />
              <RadioGroupOption label="7" value="7" />
              <RadioGroupOption label="8" value="8" />
              <RadioGroupOption label="9" value="9" />
              <RadioGroupOption label="10" value="10" />
              <RadioGroupOption label="11" value="11" />
            </RadioGroup>
          </Label>
        </Modal>
      );

      export const embeds11 = () => (
        <Message>
          <Embed title="1" /><Embed title="2" /><Embed title="3" /><Embed title="4" /><Embed title="5" />
          <Embed title="6" /><Embed title="7" /><Embed title="8" /><Embed title="9" /><Embed title="10" />
          <Embed title="11" />
        </Message>
      );

      export const dupEmbedAuthor = () => (
        <Embed title="Dup">
          <EmbedAuthor name="A" />
          <EmbedAuthor name="B" />
        </Embed>
      );

      export const pollOverflow = () => (
        <Poll>
          <PollQuestion text="Q1" />
          <PollQuestion text="Q2" />
          <PollAnswer text="1" /><PollAnswer text="2" /><PollAnswer text="3" /><PollAnswer text="4" />
          <PollAnswer text="5" /><PollAnswer text="6" /><PollAnswer text="7" /><PollAnswer text="8" />
          <PollAnswer text="9" /><PollAnswer text="10" /><PollAnswer text="11" />
        </Poll>
      );

      export const v2Over40 = () => (
        <Message>
          <Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator />
          <Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator />
          <Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator />
          <Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator /><Separator />
          <Separator />
        </Message>
      );

      export const embedFields26 = () => (
        <Embed title="26">
          <EmbedField name="1">v</EmbedField><EmbedField name="2">v</EmbedField><EmbedField name="3">v</EmbedField><EmbedField name="4">v</EmbedField><EmbedField name="5">v</EmbedField>
          <EmbedField name="6">v</EmbedField><EmbedField name="7">v</EmbedField><EmbedField name="8">v</EmbedField><EmbedField name="9">v</EmbedField><EmbedField name="10">v</EmbedField>
          <EmbedField name="11">v</EmbedField><EmbedField name="12">v</EmbedField><EmbedField name="13">v</EmbedField><EmbedField name="14">v</EmbedField><EmbedField name="15">v</EmbedField>
          <EmbedField name="16">v</EmbedField><EmbedField name="17">v</EmbedField><EmbedField name="18">v</EmbedField><EmbedField name="19">v</EmbedField><EmbedField name="20">v</EmbedField>
          <EmbedField name="21">v</EmbedField><EmbedField name="22">v</EmbedField><EmbedField name="23">v</EmbedField><EmbedField name="24">v</EmbedField><EmbedField name="25">v</EmbedField>
          <EmbedField name="26">v</EmbedField>
        </Embed>
      );
    `);

    const boundsErrors = result.diagnostics.filter(
      (d) => d.code === "conducord(component-bounds)" && d.severity === "error",
    );

    expect(result.exitCode).toBe(1);
    expect(boundsErrors).toHaveLength(13);
  });

  it("flags unprovable dynamic loops, dynamic props, and conditional underflow as warnings (exitCode 0)", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        Button,
        Container,
        MediaGallery,
        MediaGalleryItem,
        Poll,
        PollAnswer,
        PollQuestion,
        RadioGroup,
        RadioGroupOption,
        Section,
        StringSelect,
        TextDisplay,
        Thumbnail,
      } from "conducord/ui";

      export const dynamicRow = (items: ReadonlyArray<string>) => (
        <ActionRow>
          {items.map((id) => <Button customId={id} label={id} />)}
        </ActionRow>
      );

      export const conditionalRowUnderflow = (show: boolean) => (
        <ActionRow>
          {show && <Button customId="only" label="Only" />}
        </ActionRow>
      );

      export const conditionalSectionUnderflow = (show: boolean) => (
        <Section accessory={<Thumbnail url="https://example.com/a.png" />}>
          {show && <TextDisplay>Maybe</TextDisplay>}
        </Section>
      );

      export const dynamicGallery = (urls: ReadonlyArray<string>) => (
        <MediaGallery>
          {urls.map((url) => <MediaGalleryItem url={url} />)}
        </MediaGallery>
      );

      export const dynamicSelectProp = (opts: ReadonlyArray<{ readonly label: string; readonly value: string }>) => (
        <ActionRow>
          <StringSelect customId="s1" options={opts} />
        </ActionRow>
      );

      export const dynamicContainer = (lines: ReadonlyArray<string>) => (
        <Container>
          {lines.map((line) => <TextDisplay>{line}</TextDisplay>)}
        </Container>
      );

      export const conditionalRadioUnderflow = (extra: boolean) => (
        <RadioGroup field="rg">
          <RadioGroupOption label="One" value="1" />
          {extra && <RadioGroupOption label="Two" value="2" />}
        </RadioGroup>
      );

      export const conditionalPollUnderflow = (hasAnswer: boolean) => (
        <Poll>
          <PollQuestion text="Q?" />
          {hasAnswer && <PollAnswer text="A" />}
        </Poll>
      );
    `);

    const warnings = result.diagnostics.filter(
      (d) => d.code === "conducord(dynamic-component-bounds)" && d.severity === "warning",
    );

    const errors = result.diagnostics.filter((d) => d.severity === "error");

    expect(result.exitCode).toBe(0);
    expect(errors).toHaveLength(0);
    expect(warnings).toHaveLength(8);
  });

  it("produces zero diagnostics on valid exact-boundary static trees", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        CheckboxGroup,
        CheckboxGroupOption,
        Container,
        Embed,
        EmbedAuthor,
        EmbedDescription,
        EmbedField,
        Label,
        MediaGallery,
        MediaGalleryItem,
        Message,
        Modal,
        Poll,
        PollAnswer,
        PollQuestion,
        RadioGroup,
        RadioGroupOption,
        Section,
        SelectOption,
        Separator,
        StringSelect,
        TextDisplay,
        Thumbnail,
      } from "conducord/ui";

      export const validV2 = () => (
        <Message>
          <Container>
            <Section accessory={<Thumbnail url="https://example.com/a.png" />}>
              <TextDisplay>1</TextDisplay>
              <TextDisplay>2</TextDisplay>
              <TextDisplay>3</TextDisplay>
            </Section>
            <MediaGallery>
              <MediaGalleryItem url="https://example.com/1.png" />
              <MediaGalleryItem url="https://example.com/2.png" />
            </MediaGallery>
            <ActionRow>
              <StringSelect customId="s1">
                <SelectOption label="A" value="a" />
                <SelectOption label="B" value="b" />
              </StringSelect>
            </ActionRow>
            <Separator />
          </Container>
        </Message>
      );

      export const validModal = () => (
        <Modal customId="m1" title="Valid">
          <Label label="CG">
            <CheckboxGroup field="cg">
              <CheckboxGroupOption label="A" value="a" />
            </CheckboxGroup>
          </Label>
          <Label label="RG">
            <RadioGroup field="rg">
              <RadioGroupOption label="Yes" value="y" />
              <RadioGroupOption label="No" value="n" />
            </RadioGroup>
          </Label>
        </Modal>
      );

      export const validEmbedAndPoll = () => (
        <Message content="Ok">
          <Embed title="T">
            <EmbedAuthor name="A" />
            <EmbedDescription>D</EmbedDescription>
            <EmbedField name="F">V</EmbedField>
          </Embed>
          <Poll>
            <PollQuestion text="Ship?" />
            <PollAnswer text="Yes" />
            <PollAnswer text="No" />
          </Poll>
        </Message>
      );
    `);

    expect(result.diagnostics).toEqual([]);
    expect(result.exitCode).toBe(0);
  });

  it("flags Embed combining title prop with <EmbedTitle> or duplicate <EmbedTitle>", async () => {
    const result = await lintFixture(`
      import { Embed, EmbedTitle } from "conducord/ui";

      export const titleConflict = () => (
        <Embed title="Prop">
          <EmbedTitle>Child</EmbedTitle>
        </Embed>
      );

      export const duplicateTitle = () => (
        <Embed>
          <EmbedTitle>One</EmbedTitle>
          <EmbedTitle>Two</EmbedTitle>
        </Embed>
      );

      export const okTitle = () => (
        <Embed>
          <EmbedTitle>Only One</EmbedTitle>
        </Embed>
      );
    `);

    const errors = result.diagnostics.filter(
      (d) => d.code === "conducord(component-bounds)" && d.severity === "error",
    );

    expect(result.exitCode).toBe(1);
    expect(errors).toHaveLength(2);
  });

  it("flags duplicate option values (literals and static member refs) and multiple RadioGroup defaults", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        CheckboxGroup,
        CheckboxGroupOption,
        Label,
        Modal,
        ModalStringSelect,
        RadioGroup,
        RadioGroupOption,
        SelectOption,
        StringSelect,
      } from "conducord/ui";

      const Constants = {
        EVERYONE: "everyone",
        ONLY_ME: "only_me",
      } as const;

      export const dupStringSelectLiteral = () => (
        <ActionRow>
          <StringSelect customId="s1">
            <SelectOption label="A" value="same" />
            <SelectOption label="B" value="same" />
          </StringSelect>
        </ActionRow>
      );

      export const dupModalSelectMemberRef = (cond: boolean) => (
        <Modal customId="m1" title="Settings">
          <Label label="Editors">
            <ModalStringSelect field="editors">
              <SelectOption label="Everyone" value={Constants.EVERYONE} />
              <SelectOption label="Only Me" value={Constants.ONLY_ME} />
              {cond && <SelectOption label="Everyone Again" value={Constants.EVERYONE} />}
            </ModalStringSelect>
          </Label>
        </Modal>
      );

      export const dupOptionsProp = () => (
        <ActionRow>
          <StringSelect
            customId="s2"
            options={[
              { label: "A", value: Constants.EVERYONE },
              { label: "B", value: Constants.EVERYONE },
            ]}
          />
        </ActionRow>
      );

      export const dupCheckboxAndRadio = () => (
        <Modal customId="m2" title="Choices">
          <Label label="CG">
            <CheckboxGroup field="cg">
              <CheckboxGroupOption label="One" value="x" default />
              <CheckboxGroupOption label="Two" value="x" default />
            </CheckboxGroup>
          </Label>
          <Label label="RG">
            <RadioGroup field="rg">
              <RadioGroupOption label="One" value="a" default />
              <RadioGroupOption label="Two" value="b" default={true} />
            </RadioGroup>
          </Label>
        </Modal>
      );

      export const validMutuallyExclusive = (cond: boolean) => (
        <Modal customId="m3" title="Valid">
          <Label label="Pick">
            <ModalStringSelect field="pick">
              {cond ? (
                <SelectOption label="A" value={Constants.EVERYONE} />
              ) : (
                <SelectOption label="B" value={Constants.EVERYONE} />
              )}
              <SelectOption label="C" value={Constants.ONLY_ME} />
            </ModalStringSelect>
          </Label>
          <Label label="RG">
            <RadioGroup field="rg">
              {cond ? (
                <RadioGroupOption label="A" value="a" default />
              ) : (
                <RadioGroupOption label="B" value="a" default />
              )}
              <RadioGroupOption label="C" value="c" />
            </RadioGroup>
          </Label>
        </Modal>
      );
    `);

    const errors = result.diagnostics.filter(
      (d) => d.code === "conducord(component-bounds)" && d.severity === "error",
    );

    expect(result.exitCode).toBe(1);
    expect(errors).toHaveLength(5);
    expect(errors.map((e) => e.message)).toEqual([
      'Duplicate option value "same" in StringSelect.',
      "Duplicate option value Constants.EVERYONE in ModalStringSelect.",
      "Duplicate option value Constants.EVERYONE in StringSelect.",
      'Duplicate option value "x" in CheckboxGroup.',
      "RadioGroup can have at most 1 default option.",
    ]);
  });
});
