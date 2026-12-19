import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { Data, Effect, Option, Schema } from "effect";
import { CustomId, ModalField } from "../src/index";
import {
  ActionRow,
  Button,
  Collapsible,
  CollapsibleItem,
  ColorPicker,
  Container,
  Label,
  MenuActionItem,
  Message,
  Modal,
  OverflowMenu,
  OverflowMenuGroup,
  Section,
  TextDisplay,
  Thumbnail,
  Ui,
  UiNode,
  UiPart,
} from "../src/ui/index";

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
      Effect.promise(() => mkdtemp(join(tmpdir(), "conducord-v2-new-"))),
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
              new OxlintProcessError({
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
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

describe("Discord v2 new components (Phase A: JSX AST, branded IDs, and Oxlint)", () => {
  it("constructs AST nodes for Collapsible, OverflowMenu, MenuActionItem, Thumbnail.size, and ColorPicker", async () => {
    const thumb = <Thumbnail url="https://example.com/a.png" size="medium" />;
    expect(thumb._tag).toBe("SubNode");

    if (UiNode.$is("SubNode")(thumb) && UiPart.$is("Thumbnail")(thumb.part)) {
      expect(Option.getOrUndefined(thumb.part.thumbnail.size)).toBe("medium");
    }

    const menuId = CustomId.unsafeMenuItem("item:edit");

    const tree = (
      <Message>
        <Container>
          <Collapsible>
            <CollapsibleItem label="Details" description="Expand for info" expanded>
              <TextDisplay>Hello world</TextDisplay>
            </CollapsibleItem>
          </Collapsible>
          <Section
            accessory={
              <OverflowMenu>
                <OverflowMenuGroup label="Actions">
                  <MenuActionItem customId={menuId} label="Edit" style="default" />
                  <MenuActionItem
                    customId={CustomId.unsafeMenuItem("item:delete")}
                    label="Delete"
                    style="danger"
                    description="Permanent"
                    disabled
                  />
                </OverflowMenuGroup>
                <OverflowMenuGroup>
                  <MenuActionItem url="https://docs.discord.com" label="Docs" />
                </OverflowMenuGroup>
              </OverflowMenu>
            }
          >
            <TextDisplay>Summary</TextDisplay>
          </Section>
          <ActionRow>
            <Button customId={CustomId.unsafeButton("btn:1")} label="Save" />
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId={CustomId.unsafeMenuItem("item:more")} label="More" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
        </Container>
      </Message>
    );

    expect(tree._tag).toBe("Message");

    if (UiNode.$is("Message")(tree)) {
      expect(tree.children.length).toBe(1);
    }

    const colorDescriptor = ModalField.colorPicker({ required: false });
    expect(colorDescriptor).toEqual({ kind: "colorPicker", required: false });

    const modal = (
      <Modal customId={CustomId.unsafeModal("modal:theme")} title="Theme">
        <Label label="Accent">
          <ColorPicker field="accent" default={0x5865f2} required={false} />
        </Label>
      </Modal>
    );

    const exit = await Effect.runPromiseExit(Ui.makeModal(modal));
    expect(exit._tag).toBe("Failure");
  });

  it("passes oxlint with zero diagnostics on valid Collapsible, OverflowMenu, ColorPicker, and Thumbnail.size trees", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        Button,
        Collapsible,
        CollapsibleItem,
        ColorPicker,
        Container,
        Label,
        MenuActionItem,
        Message,
        Modal,
        OverflowMenu,
        OverflowMenuGroup,
        Section,
        TextDisplay,
        Thumbnail,
      } from "conducord/ui";

      export const msg = () => (
        <Message>
          <Collapsible>
            <CollapsibleItem label="FAQ 1" description="Plain text">
              <TextDisplay>Answer 1</TextDisplay>
            </CollapsibleItem>
          </Collapsible>
          <Container>
            <Collapsible>
              <CollapsibleItem label="Inside Container">
                <TextDisplay>Works</TextDisplay>
              </CollapsibleItem>
            </Collapsible>
            <Section accessory={<Thumbnail url="https://example.com/a.png" size="small" />}>
              <TextDisplay>Sized thumbnail</TextDisplay>
            </Section>
            <Section
              accessory={
                <OverflowMenu>
                  <OverflowMenuGroup label="Group A">
                    <MenuActionItem customId="a1" label="One" />
                    <MenuActionItem customId="a2" label="Two" />
                    <MenuActionItem customId="a3" label="Three" />
                    <MenuActionItem customId="a4" label="Four" />
                  </OverflowMenuGroup>
                  <OverflowMenuGroup label="Group B">
                    <MenuActionItem customId="b1" label="Five" />
                    <MenuActionItem customId="b2" label="Six" />
                    <MenuActionItem customId="b3" label="Seven" />
                    <MenuActionItem url="https://example.com" label="Eight" />
                  </OverflowMenuGroup>
                </OverflowMenu>
              }
            >
              <TextDisplay>With overflow accessory</TextDisplay>
            </Section>
            <ActionRow>
              <Button customId="btn1" label="1" />
              <Button customId="btn2" label="2" />
              <Button customId="btn3" label="3" />
              <Button customId="btn4" label="4" />
              <OverflowMenu>
                <OverflowMenuGroup>
                  <MenuActionItem customId="row1" label="More" />
                </OverflowMenuGroup>
              </OverflowMenu>
            </ActionRow>
          </Container>
        </Message>
      );

      export const modal = () => (
        <Modal customId="color-modal" title="Pick Color">
          <Label label="Primary color">
            <ColorPicker field="primary" default={0x5865f2} />
          </Label>
        </Modal>
      );
    `);

    expect(result.exitCode).toBe(0);
    expect(result.diagnostics).toEqual([]);
  });

  it("flags invalid nesting, ActionRow mixing/overflow, and V2+content conflicts", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        Button,
        Collapsible,
        CollapsibleItem,
        ColorPicker,
        Container,
        MenuActionItem,
        Message,
        Modal,
        OverflowMenu,
        OverflowMenuGroup,
        StringSelect,
        TextDisplay,
      } from "conducord/ui";

      export const nestedCollapsible = () => (
        <Collapsible>
          <CollapsibleItem label="Outer">
            <Collapsible>
              <CollapsibleItem label="Inner">
                <TextDisplay>Nope</TextDisplay>
              </CollapsibleItem>
            </Collapsible>
          </CollapsibleItem>
        </Collapsible>
      );

      export const containerInCollapsible = () => (
        <Collapsible>
          <CollapsibleItem label="Bad">
            <Container>
              <TextDisplay>Nope</TextDisplay>
            </Container>
          </CollapsibleItem>
        </Collapsible>
      );

      export const directMenuActionItem = () => (
        <ActionRow>
          <OverflowMenu>
            <MenuActionItem customId="direct" label="Missing group" />
          </OverflowMenu>
        </ActionRow>
      );

      export const rowTooManyWithOverflow = () => (
        <ActionRow>
          <Button customId="b1" label="1" />
          <Button customId="b2" label="2" />
          <Button customId="b3" label="3" />
          <Button customId="b4" label="4" />
          <OverflowMenu>
            <OverflowMenuGroup>
              <MenuActionItem customId="m1" label="A" />
            </OverflowMenuGroup>
          </OverflowMenu>
          <OverflowMenu>
            <OverflowMenuGroup>
              <MenuActionItem customId="m2" label="B" />
            </OverflowMenuGroup>
          </OverflowMenu>
        </ActionRow>
      );

      export const rowMixedWithSelect = () => (
        <ActionRow>
          <OverflowMenu>
            <OverflowMenuGroup>
              <MenuActionItem customId="m3" label="A" />
            </OverflowMenuGroup>
          </OverflowMenu>
          <StringSelect customId="s1" options={[{ label: "A", value: "a" }]} />
        </ActionRow>
      );

      export const v2WithContent = () => (
        <Message content="classic">
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="m4" label="A" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
        </Message>
      );

      export const bareColorPicker = () => (
        <Modal customId="m" title="Bad">
          <ColorPicker field="c" />
        </Modal>
      );
    `);

    expect(result.exitCode).toBe(1);
    const codes = result.diagnostics.map((d) => d.code);
    expect(codes).toContain("conducord(no-invalid-child)");
    expect(codes).toContain("conducord(max-action-row-children)");
    expect(codes).toContain("conducord(no-v2-with-content)");
  });

  it("enforces component bounds and V2 40-component counting excluding wrapper nodes", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        Collapsible,
        CollapsibleItem,
        MenuActionItem,
        Message,
        OverflowMenu,
        OverflowMenuGroup,
        TextDisplay,
      } from "conducord/ui";

      export const emptyCollapsible = () => <Collapsible />;
      export const emptyCollapsibleItem = () => (
        <Collapsible>
          <CollapsibleItem label="Empty" />
        </Collapsible>
      );

      export const tooManyOverflowItemsAcrossGroups = () => (
        <ActionRow>
          <OverflowMenu>
            <OverflowMenuGroup label="G1">
              <MenuActionItem customId="i1" label="1" />
              <MenuActionItem customId="i2" label="2" />
              <MenuActionItem customId="i3" label="3" />
              <MenuActionItem customId="i4" label="4" />
              <MenuActionItem customId="i5" label="5" />
            </OverflowMenuGroup>
            <OverflowMenuGroup label="G2">
              <MenuActionItem customId="i6" label="6" />
              <MenuActionItem customId="i7" label="7" />
              <MenuActionItem customId="i8" label="8" />
              <MenuActionItem customId="i9" label="9" />
            </OverflowMenuGroup>
          </OverflowMenu>
        </ActionRow>
      );

      export const exactly40WithWrappers = () => (
        <Message>
          <Collapsible>
            {Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])}
            <CollapsibleItem label="1">
              <TextDisplay>1</TextDisplay>
              <TextDisplay>2</TextDisplay>
              <TextDisplay>3</TextDisplay>
              <TextDisplay>4</TextDisplay>
              <TextDisplay>5</TextDisplay>
            </CollapsibleItem>
          </Collapsible>
        </Message>
      );
    `);

    expect(result.exitCode).toBe(1);
    const messages = result.diagnostics.map((d) => d.message);
    expect(messages.some((m) => m.includes("Collapsible items requires at least 1"))).toBe(true);
    expect(messages.some((m) => m.includes("CollapsibleItem children requires at least 1"))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes("OverflowMenu items allows at most 8"))).toBe(true);
  });

  it("flags duplicate static customIds, formatted plain-text slots, and text limit overflows", async () => {
    const result = await lintFixture(`
      import {
        ActionRow,
        Collapsible,
        CollapsibleItem,
        ColorPicker,
        Format,
        Label,
        MenuActionItem,
        Modal,
        OverflowMenu,
        OverflowMenuGroup,
        Section,
        TextDisplay,
      } from "conducord/ui";

      export const dupAndText = () => (
        <Section
          accessory={
            <OverflowMenu>
              <OverflowMenuGroup label={"g".repeat(81)}>
                <MenuActionItem
                  customId="dup-id"
                  label={"l".repeat(81)}
                  description={"d".repeat(101)}
                />
              </OverflowMenuGroup>
            </OverflowMenu>
          }
        >
          <TextDisplay>Body</TextDisplay>
        </Section>
      );

      export const dupIds = () => (
        <ActionRow>
          <OverflowMenu>
            <OverflowMenuGroup>
              <MenuActionItem customId="same" label="A" />
              <MenuActionItem customId="same" label="B" />
              <MenuActionItem url={"https://example.com/" + "a".repeat(500)} label="Link" />
            </OverflowMenuGroup>
          </OverflowMenu>
        </ActionRow>
      );

      export const badPlainText = () => (
        <Collapsible>
          <CollapsibleItem label={<Format bold>Nope</Format>} description={"x".repeat(101)}>
            <TextDisplay>Body</TextDisplay>
          </CollapsibleItem>
        </Collapsible>
      );

      export const dupColorPicker = () => (
        <Modal customId="m" title="Colors">
          <Label label="One">
            <ColorPicker field={"c".repeat(101)} />
          </Label>
          <Label label="Two">
            <ColorPicker field="same-color" />
          </Label>
          <Label label="Three">
            <ColorPicker field="same-color" />
          </Label>
        </Modal>
      );
    `);

    expect(result.exitCode).toBe(1);
    const codes = result.diagnostics.map((d) => d.code);
    expect(codes).toContain("conducord(no-duplicate-static-custom-id)");
    expect(codes).toContain("conducord(valid-text-slot)");
    expect(codes).toContain("conducord(text-limits)");
  });
});
