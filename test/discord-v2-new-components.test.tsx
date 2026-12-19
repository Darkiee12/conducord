import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { Cause, Data, Effect, Exit, Layer, Option, Schema } from "effect";
import { InteractionCallbackType, Interaction, InteractionType } from "effecord/model/interaction";
import { ComponentType, MenuActionItemStyle, ThumbnailSize } from "effecord/model/message";
import { TestInvocation } from "../src/testing/index";
import {
  Action,
  ActionKind,
  Conducord,
  CustomId,
  InitialResponder,
  InteractionDispatcher,
  ModalField,
  StaleInteractionError,
  type MenuItemCustomId,
} from "../src/index";
import {
  ActionRow,
  Button,
  Collapsible,
  CollapsibleItem,
  ColorPicker,
  Container,
  File,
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

describe("Discord v2 new components (JSX AST, serialization, routing, modals, and Oxlint)", () => {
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
    expect(Exit.isSuccess(exit)).toBe(true);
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

    `);

    expect(result.exitCode).toBe(1);
    const messages = result.diagnostics.map((d) => d.message);
    expect(messages.some((m) => m.includes("Collapsible items requires at least 1"))).toBe(true);
    expect(messages.some((m) => m.includes("CollapsibleItem children requires at least 1"))).toBe(
      true,
    );
    expect(messages.some((m) => m.includes("OverflowMenu items allows at most 8"))).toBe(true);

    const exact40 = await lintFixture(`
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

      const row = (prefix: string) => (
        <ActionRow>
          <OverflowMenu>
            <OverflowMenuGroup label="G1">
              <MenuActionItem customId={prefix + "1"} label="1" />
              <MenuActionItem customId={prefix + "2"} label="2" />
              <MenuActionItem customId={prefix + "3"} label="3" />
              <MenuActionItem customId={prefix + "4"} label="4" />
            </OverflowMenuGroup>
            <OverflowMenuGroup label="G2">
              <MenuActionItem customId={prefix + "5"} label="5" />
              <MenuActionItem customId={prefix + "6"} label="6" />
              <MenuActionItem customId={prefix + "7"} label="7" />
              <MenuActionItem customId={prefix + "8"} label="8" />
            </OverflowMenuGroup>
          </OverflowMenu>
        </ActionRow>
      );

      export const exact40Tree = () => (
        <Message>
          <Collapsible>
            <CollapsibleItem label="One">
              <TextDisplay>1</TextDisplay>
              <TextDisplay>2</TextDisplay>
              <TextDisplay>3</TextDisplay>
              <TextDisplay>4</TextDisplay>
              <TextDisplay>5</TextDisplay>
              <TextDisplay>6</TextDisplay>
              <TextDisplay>7</TextDisplay>
              <TextDisplay>8</TextDisplay>
              <TextDisplay>9</TextDisplay>
              <TextDisplay>10</TextDisplay>
              <TextDisplay>11</TextDisplay>
              <TextDisplay>12</TextDisplay>
              <TextDisplay>13</TextDisplay>
              <TextDisplay>14</TextDisplay>
              <TextDisplay>15</TextDisplay>
              <TextDisplay>16</TextDisplay>
              <TextDisplay>17</TextDisplay>
              <TextDisplay>18</TextDisplay>
              <TextDisplay>19</TextDisplay>
              <TextDisplay>20</TextDisplay>
              <TextDisplay>21</TextDisplay>
              <TextDisplay>22</TextDisplay>
              <TextDisplay>23</TextDisplay>
              <TextDisplay>24</TextDisplay>
              <TextDisplay>25</TextDisplay>
              <TextDisplay>26</TextDisplay>
              <TextDisplay>27</TextDisplay>
              <TextDisplay>28</TextDisplay>
              <TextDisplay>29</TextDisplay>
            </CollapsibleItem>
          </Collapsible>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup label="G1">
                <MenuActionItem customId="m1" label="1" />
                <MenuActionItem customId="m2" label="2" />
                <MenuActionItem customId="m3" label="3" />
                <MenuActionItem customId="m4" label="4" />
              </OverflowMenuGroup>
              <OverflowMenuGroup label="G2">
                <MenuActionItem customId="m5" label="5" />
                <MenuActionItem customId="m6" label="6" />
                <MenuActionItem customId="m7" label="7" />
                <MenuActionItem customId="m8" label="8" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
        </Message>
      );

      export const sixRowsWithOverflowMenu = () => (
        <Message>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="r0" label="More" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="r1" label="More" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="r2" label="More" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="r3" label="More" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="r4" label="More" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="r5" label="More" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
        </Message>
      );

      export const unusedHelper = row;
    `);

    expect(exact40.exitCode).toBe(0);
    expect(exact40.diagnostics).toEqual([]);

    const over40WithMenuItems = await lintFixture(`
      import {
        ActionRow,
        ColorPicker,
        Label,
        MenuActionItem,
        Message,
        Modal,
        OverflowMenu,
        OverflowMenuGroup,
      } from "conducord/ui";

      export const fiftyViaActionRowsOnly = () => (
        <Message>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="a1" label="1" />
                <MenuActionItem customId="a2" label="2" />
                <MenuActionItem customId="a3" label="3" />
                <MenuActionItem customId="a4" label="4" />
                <MenuActionItem customId="a5" label="5" />
                <MenuActionItem customId="a6" label="6" />
                <MenuActionItem customId="a7" label="7" />
                <MenuActionItem customId="a8" label="8" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="b1" label="1" />
                <MenuActionItem customId="b2" label="2" />
                <MenuActionItem customId="b3" label="3" />
                <MenuActionItem customId="b4" label="4" />
                <MenuActionItem customId="b5" label="5" />
                <MenuActionItem customId="b6" label="6" />
                <MenuActionItem customId="b7" label="7" />
                <MenuActionItem customId="b8" label="8" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="c1" label="1" />
                <MenuActionItem customId="c2" label="2" />
                <MenuActionItem customId="c3" label="3" />
                <MenuActionItem customId="c4" label="4" />
                <MenuActionItem customId="c5" label="5" />
                <MenuActionItem customId="c6" label="6" />
                <MenuActionItem customId="c7" label="7" />
                <MenuActionItem customId="c8" label="8" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="d1" label="1" />
                <MenuActionItem customId="d2" label="2" />
                <MenuActionItem customId="d3" label="3" />
                <MenuActionItem customId="d4" label="4" />
                <MenuActionItem customId="d5" label="5" />
                <MenuActionItem customId="d6" label="6" />
                <MenuActionItem customId="d7" label="7" />
                <MenuActionItem customId="d8" label="8" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId="e1" label="1" />
                <MenuActionItem customId="e2" label="2" />
                <MenuActionItem customId="e3" label="3" />
                <MenuActionItem customId="e4" label="4" />
                <MenuActionItem customId="e5" label="5" />
                <MenuActionItem customId="e6" label="6" />
                <MenuActionItem customId="e7" label="7" />
                <MenuActionItem customId="e8" label="8" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
        </Message>
      );

      export const badColorDefaults = () => (
        <Modal customId="bad-colors" title="Colors">
          <Label label="Negative">
            <ColorPicker field="c1" default={-1} />
          </Label>
          <Label label="TooHigh">
            <ColorPicker field="c2" default={0x1000000} />
          </Label>
          <Label label="Float">
            <ColorPicker field="c3" default={1.5} />
          </Label>
        </Modal>
      );
    `);

    expect(over40WithMenuItems.exitCode).toBe(1);
    const overMessages = over40WithMenuItems.diagnostics.map((d) => d.message);
    expect(overMessages.some((m) => m.includes("at most 40"))).toBe(true);
    expect(overMessages.some((m) => m.includes("received -1"))).toBe(true);
    expect(overMessages.some((m) => m.includes("received 16777216"))).toBe(true);
    expect(overMessages.some((m) => m.includes("received 1.5"))).toBe(true);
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
    expect(result.diagnostics.some((d) => d.message.includes("same-color"))).toBe(true);
  });

  it("serializes Collapsible, OverflowMenu, Thumbnail.size, and ColorPicker end-to-end with effecord 0.4.0", async () => {
    const upload = {
      filename: "report.txt",
      data: new Blob(["ok"]),
    };

    const serialized = await Effect.runPromise(
      Ui.make(
        <Message>
          <Container accentColor={0x5865f2}>
            <Collapsible>
              <CollapsibleItem label="Details" description="Expand for info" expanded>
                <Section
                  accessory={
                    <Thumbnail
                      url="https://example.com/thumb.png"
                      description="Preview"
                      size="medium-responsive"
                    />
                  }
                >
                  <TextDisplay>Inside collapsible</TextDisplay>
                </Section>
                <File file={upload} />
              </CollapsibleItem>
            </Collapsible>
          </Container>
          <ActionRow>
            <Button customId={CustomId.unsafeButton("btn:ok")} label="Primary" />
            <OverflowMenu>
              <OverflowMenuGroup label="Actions">
                <MenuActionItem
                  customId={CustomId.unsafeMenuItem("mi:edit")}
                  label="Edit"
                  description="Modify item"
                  emoji="✏️"
                />
                <MenuActionItem
                  style="danger"
                  customId={CustomId.unsafeMenuItem("mi:delete")}
                  label="Delete"
                  disabled
                />
              </OverflowMenuGroup>
              <OverflowMenuGroup>
                <MenuActionItem url="https://example.com/docs" label="Docs" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
          <Section
            accessory={
              <OverflowMenu>
                <OverflowMenuGroup>
                  <MenuActionItem
                    customId={CustomId.unsafeMenuItem("mi:sec")}
                    label="Section Action"
                  />
                </OverflowMenuGroup>
              </OverflowMenu>
            }
          >
            <TextDisplay>Section with overflow</TextDisplay>
          </Section>
        </Message>,
      ),
    );

    expect(serialized.componentsV2).toBe(true);
    expect(serialized.files?.map((f) => f.filename)).toEqual(["report.txt"]);
    expect(serialized.components.length).toBe(3);

    expect(serialized.components[0]).toMatchObject({
      type: ComponentType.enums.Container,
      components: [
        {
          type: ComponentType.enums.Collapsible,
          items: [
            {
              label: "Details",
              description: "Expand for info",
              expanded: true,
              components: [
                {
                  type: ComponentType.enums.Section,
                  accessory: {
                    type: ComponentType.enums.Thumbnail,
                    size: ThumbnailSize.enums.MediumResponsive,
                  },
                },
                {
                  type: ComponentType.enums.File,
                },
              ],
            },
          ],
        },
      ],
    });

    expect(serialized.components[1]).toMatchObject({
      type: ComponentType.enums.ActionRow,
      components: [
        { type: ComponentType.enums.Button },
        {
          type: ComponentType.enums.OverflowMenu,
          groups: [
            {
              label: "Actions",
              components: [
                {
                  type: ComponentType.enums.MenuActionItem,
                  style: MenuActionItemStyle.enums.Default,
                  customId: "mi:edit",
                  label: "Edit",
                  description: "Modify item",
                },
                {
                  type: ComponentType.enums.MenuActionItem,
                  style: MenuActionItemStyle.enums.Danger,
                  customId: "mi:delete",
                  label: "Delete",
                  disabled: true,
                },
              ],
            },
            {
              components: [
                {
                  type: ComponentType.enums.MenuActionItem,
                  style: MenuActionItemStyle.enums.Link,
                  url: "https://example.com/docs",
                  label: "Docs",
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("serializes ColorPicker inside Modal Label with effecord 0.4.0", async () => {
    const modalData = await Effect.runPromise(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:theme")} title="Theme">
          <Label label="Accent Color" description="Pick a 24-bit RGB color">
            <ColorPicker field="accent" required default={0x5865f2} />
          </Label>
        </Modal>,
      ),
    );

    expect(modalData.components.length).toBe(1);
    const labelComp = modalData.components[0];
    expect(labelComp?.type).toBe(ComponentType.enums.Label);

    if (labelComp?.type === ComponentType.enums.Label) {
      expect(labelComp.component.type).toBe(ComponentType.enums.ColorPicker);

      if (labelComp.component.type === ComponentType.enums.ColorPicker) {
        expect(labelComp.component.customId).toBe("accent");
        expect(labelComp.component.required).toBe(true);
        expect(labelComp.component.default).toBe(0x5865f2);
      }
    }
  });

  it("enforces runtime validation for V2+content conflict, 40-cap, duplicate customIds, OverflowMenu bounds, and ColorPicker bounds", async () => {
    const v2ConflictExit = await Effect.runPromiseExit(
      Ui.make(
        <Message content="classic">
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId={CustomId.unsafeMenuItem("m:2")} label="Two" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
        </Message>,
      ),
    );

    expect(Exit.isFailure(v2ConflictExit)).toBe(true);

    if (Exit.isFailure(v2ConflictExit)) {
      expect(String(Cause.squash(v2ConflictExit.cause))).toContain("content");
    }

    const dupInAccessoryExit = await Effect.runPromiseExit(
      Ui.make(
        <Message>
          <Section
            accessory={
              <OverflowMenu>
                <OverflowMenuGroup>
                  <MenuActionItem customId={CustomId.unsafeMenuItem("dup:1")} label="A" />
                </OverflowMenuGroup>
              </OverflowMenu>
            }
          >
            <TextDisplay>One</TextDisplay>
          </Section>
          <ActionRow>
            <Button customId={CustomId.unsafeButton("dup:1")} label="B" />
          </ActionRow>
        </Message>,
      ),
    );

    expect(Exit.isFailure(dupInAccessoryExit)).toBe(true);

    if (Exit.isFailure(dupInAccessoryExit)) {
      expect(String(Cause.squash(dupInAccessoryExit.cause))).toContain("Duplicate custom_id");
    }

    const tooManyOverflowItemsExit = await Effect.runPromiseExit(
      Ui.make(
        <Message>
          <ActionRow>
            <OverflowMenu>
              <OverflowMenuGroup>
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:1")} label="1" />
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:2")} label="2" />
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:3")} label="3" />
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:4")} label="4" />
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:5")} label="5" />
              </OverflowMenuGroup>
              <OverflowMenuGroup>
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:6")} label="6" />
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:7")} label="7" />
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:8")} label="8" />
                <MenuActionItem customId={CustomId.unsafeMenuItem("o:9")} label="9" />
              </OverflowMenuGroup>
            </OverflowMenu>
          </ActionRow>
        </Message>,
        { skipComponentValidation: true },
      ),
    );

    expect(Exit.isFailure(tooManyOverflowItemsExit)).toBe(true);

    if (Exit.isFailure(tooManyOverflowItemsExit)) {
      expect(String(Cause.squash(tooManyOverflowItemsExit.cause))).toContain(
        "at most 8 total MenuActionItem",
      );
    }

    const over40WithSectionAccessoryExit = await Effect.runPromiseExit(
      Ui.make(
        <Message>
          {[0, 1, 2, 3].map((idx) => (
            <Section
              accessory={
                <OverflowMenu>
                  <OverflowMenuGroup>
                    {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                      <MenuActionItem
                        customId={CustomId.unsafeMenuItem(`s:${String(idx)}:${String(i)}`)}
                        label={`Item ${String(i)}`}
                      />
                    ))}
                  </OverflowMenuGroup>
                </OverflowMenu>
              }
            >
              <TextDisplay>{`Section ${String(idx)}`}</TextDisplay>
            </Section>
          ))}
        </Message>,
      ),
    );

    expect(Exit.isFailure(over40WithSectionAccessoryExit)).toBe(true);

    if (Exit.isFailure(over40WithSectionAccessoryExit)) {
      expect(String(Cause.squash(over40WithSectionAccessoryExit.cause))).toContain("40");
    }

    const exact40WithWrappersExit = await Effect.runPromiseExit(
      Ui.make(
        <Message>
          <Collapsible>
            <CollapsibleItem label="Group A">
              <ActionRow>
                <OverflowMenu>
                  <OverflowMenuGroup label="A1">
                    {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                      <MenuActionItem
                        customId={CustomId.unsafeMenuItem(`ex40:a1:${String(i)}`)}
                        label={`A1-${String(i)}`}
                      />
                    ))}
                  </OverflowMenuGroup>
                </OverflowMenu>
              </ActionRow>
              <ActionRow>
                <OverflowMenu>
                  <OverflowMenuGroup label="A2">
                    {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                      <MenuActionItem
                        customId={CustomId.unsafeMenuItem(`ex40:a2:${String(i)}`)}
                        label={`A2-${String(i)}`}
                      />
                    ))}
                  </OverflowMenuGroup>
                </OverflowMenu>
              </ActionRow>
            </CollapsibleItem>
            <CollapsibleItem label="Group B">
              <ActionRow>
                <OverflowMenu>
                  <OverflowMenuGroup label="B1">
                    {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                      <MenuActionItem
                        customId={CustomId.unsafeMenuItem(`ex40:b1:${String(i)}`)}
                        label={`B1-${String(i)}`}
                      />
                    ))}
                  </OverflowMenuGroup>
                </OverflowMenu>
              </ActionRow>
              <ActionRow>
                <OverflowMenu>
                  <OverflowMenuGroup label="B2">
                    {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                      <MenuActionItem
                        customId={CustomId.unsafeMenuItem(`ex40:b2:${String(i)}`)}
                        label={`B2-${String(i)}`}
                      />
                    ))}
                  </OverflowMenuGroup>
                </OverflowMenu>
              </ActionRow>
            </CollapsibleItem>
          </Collapsible>
        </Message>,
      ),
    );

    expect(Exit.isSuccess(exact40WithWrappersExit)).toBe(true);

    const badColorExit = await Effect.runPromiseExit(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:bad-color")} title="Bad">
          <Label label="Color">
            <ColorPicker field="c" default={0x1000000} />
          </Label>
        </Modal>,
      ),
    );

    expect(Exit.isFailure(badColorExit)).toBe(true);

    if (Exit.isFailure(badColorExit)) {
      expect(String(Cause.squash(badColorExit.cause))).toContain("0xffffff");
    }
  });

  it("extracts ModalField.colorPicker values from ModalSubmitInteraction via effecord 0.4.0", async () => {
    const received: Array<{ readonly primary: number; readonly secondary: Option.Option<number> }> =
      [];

    const themeModal = Action.modal({
      id: "theme-colors",
      fields: {
        primary: ModalField.colorPicker(),
        secondary: ModalField.colorPicker({ required: false }),
      },
      ackPolicy: "Immediate",
      handler: ({ fields }) =>
        Effect.gen(function* () {
          const initial = yield* InitialResponder;
          received.push({ primary: fields.primary, secondary: fields.secondary });

          yield* initial.reply(`primary=${String(fields.primary)}`);
        }),
    });

    const modalCustomId = await Effect.runPromise(themeModal.customId([]));

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [themeModal],
        appLayer: Layer.empty,
      }),
    );

    const staleErrors: Array<StaleInteractionError> = [];

    const dispatcher = InteractionDispatcher.make(app.registry, {
      onError: ({ cause }) => {
        const err = Cause.squash(cause);

        if (err instanceof StaleInteractionError) {
          staleErrors.push(err);
        }

        return { content: "stale" };
      },
    });

    const makeColorModalInteraction = (
      id: string,
      primaryValue: number | null,
      secondaryValue: number | null,
    ) =>
      Schema.decodeSync(Interaction)({
        id,
        application_id: "200000000000000099",
        type: InteractionType.enums.ModalSubmit,
        token: `test-color-modal-token-${id}`,
        version: 1,
        data: {
          custom_id: String(modalCustomId),
          components: [
            {
              type: 18,
              component: {
                type: 28,
                custom_id: "primary",
                value: primaryValue,
              },
            },
            {
              type: 18,
              component: {
                type: 28,
                custom_id: "secondary",
                value: secondaryValue,
              },
            },
          ],
        },
      });

    const res = await Effect.runPromise(
      dispatcher.dispatch(makeColorModalInteraction("100000000000000201", 0x5865f2, null)),
    );

    expect(res.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(received.length).toBe(1);
    expect(received[0]?.primary).toBe(0x5865f2);
    expect(Option.isNone(received[0]?.secondary ?? Option.some(0))).toBe(true);

    const resBoth = await Effect.runPromise(
      dispatcher.dispatch(makeColorModalInteraction("100000000000000202", 0x00ff00, 0x123456)),
    );

    expect(resBoth.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(received.length).toBe(2);
    expect(received[1]?.primary).toBe(0x00ff00);
    expect(Option.isSome(received[1]?.secondary ?? Option.none())).toBe(true);
    expect(Option.getOrUndefined(received[1]?.secondary ?? Option.none())).toBe(0x123456);

    const resMissingRequired = await Effect.runPromise(
      dispatcher.dispatch(makeColorModalInteraction("100000000000000203", null, null)),
    );

    expect(resMissingRequired.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(received.length).toBe(2);
    expect(staleErrors.length).toBe(1);
  });

  it("supports Action.menuItem with MenuItemCustomId branding, Action.link, and componentType 26 dispatch", async () => {
    const handled: Array<string> = [];

    const editItem = Action.menuItem({
      id: "menu-edit",
      params: [Schema.String],
      ackPolicy: "Immediate",
      handler: ({ params }) =>
        Effect.gen(function* () {
          const initial = yield* InitialResponder;
          handled.push(params[0]);

          yield* initial.reply(`edited:${params[0]}`);
        }),
    });

    expect(ActionKind.$is("MenuItem")(editItem.actionKind)).toBe(true);

    const id: MenuItemCustomId = await Effect.runPromise(editItem.customId(["doc-42"]));
    expect(String(id)).toBe("c1:menu-edit:doc-42");

    const bound = Action.bindPath(editItem, "actions/menu-edit");
    const link = Action.link<typeof bound>("actions/menu-edit", "fallback-hash");
    const linkedId: MenuItemCustomId = link("doc-99");
    expect(String(linkedId)).toBe("c1:menu-edit:doc-99");

    const menuNode = <MenuActionItem customId={linkedId} label="Edit" />;
    expect(menuNode._tag).toBe("MenuActionItem");

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [editItem],
        appLayer: Layer.empty,
      }),
    );

    const staleErrors: Array<StaleInteractionError> = [];

    const dispatcher = InteractionDispatcher.make(app.registry, {
      onError: ({ cause }) => {
        const err = Cause.squash(cause);

        if (err instanceof StaleInteractionError) {
          staleErrors.push(err);
        }

        return { content: "stale" };
      },
    });

    const baseButtonInteraction = Schema.decodeSync(Interaction)({
      id: "100000000000000099",
      application_id: "200000000000000099",
      type: InteractionType.enums.MessageComponent,
      token: "test-menu-item-token",
      version: 1,
      message: {
        id: "400000000000000099",
        channel_id: "500000000000000099",
        author: {
          id: "600000000000000099",
          username: "conducord-bot",
          discriminator: "0",
          global_name: null,
          avatar: null,
        },
        content: "",
        timestamp: "2026-12-19T00:00:00.000Z",
        edited_timestamp: null,
        tts: false,
        mention_everyone: false,
        mentions: [],
        mention_roles: [],
        attachments: [],
        embeds: [],
        pinned: false,
        type: 0,
      },
      data: {
        custom_id: String(id),
        component_type: 2,
      },
    });

    const wrongTypeRes = await Effect.runPromise(dispatcher.dispatch(baseButtonInteraction));
    expect(wrongTypeRes.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(staleErrors.length).toBe(1);
    expect(staleErrors[0]?.expected).toBe("menu-item");
    expect(staleErrors[0]?.actual).toBe("componentType:2");
    expect(handled).toEqual([]);

    const menuItemInteraction = Schema.decodeSync(Interaction)({
      id: "100000000000000100",
      application_id: "200000000000000099",
      type: InteractionType.enums.MessageComponent,
      token: "test-menu-item-token-26",
      version: 1,
      message: {
        id: "400000000000000099",
        channel_id: "500000000000000099",
        author: {
          id: "600000000000000099",
          username: "conducord-bot",
          discriminator: "0",
          global_name: null,
          avatar: null,
        },
        content: "",
        timestamp: "2026-12-19T00:00:00.000Z",
        edited_timestamp: null,
        tts: false,
        mention_everyone: false,
        mentions: [],
        mention_roles: [],
        attachments: [],
        embeds: [],
        pinned: false,
        type: 0,
      },
      data: {
        custom_id: String(id),
        component_type: 26,
      },
    });

    const okResult = await Effect.runPromise(dispatcher.dispatch(menuItemInteraction));
    expect(okResult.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(handled).toEqual(["doc-42"]);

    const testInv = TestInvocation.menuItem({ customId: String(id) });
    expect(testInv.interaction.data.componentType).toBe(26);
  });

  it("flags text limit overflows on Effecord v2 new component builder helpers", async () => {
    const result = await lintFixture(`
      import {
        collapsibleItem,
        collapsibleItemOf,
        colorPicker,
        dangerMenuActionItem,
        defaultMenuActionItem,
        linkMenuActionItem,
        overflowMenuGroup,
      } from "effecord/builders";

      export const badHelpers = () => [
        defaultMenuActionItem({ label: "a".repeat(81), customId: "b".repeat(101) }),
        dangerMenuActionItem({ label: "ok", customId: "ok", description: "d".repeat(101) }),
        linkMenuActionItem({ label: "ok", url: "https://example.com/" + "u".repeat(500) }),
        overflowMenuGroup({ label: "g".repeat(81), components: [] }),
        collapsibleItem({ label: "c".repeat(101), description: "e".repeat(101), components: [] }),
        collapsibleItemOf({ label: "f".repeat(101), components: [], description: "h".repeat(101) }),
        colorPicker({ customId: "k".repeat(101) }),
      ];
    `);

    expect(result.exitCode).toBe(1);
    const messages = result.diagnostics.map((d) => d.message);
    expect(messages.some((m) => m.includes("defaultMenuActionItem label"))).toBe(true);
    expect(messages.some((m) => m.includes("defaultMenuActionItem customId"))).toBe(true);
    expect(messages.some((m) => m.includes("dangerMenuActionItem description"))).toBe(true);
    expect(messages.some((m) => m.includes("linkMenuActionItem url"))).toBe(true);
    expect(messages.some((m) => m.includes("overflowMenuGroup label"))).toBe(true);
    expect(messages.some((m) => m.includes("collapsibleItem label"))).toBe(true);
    expect(messages.some((m) => m.includes("collapsibleItem description"))).toBe(true);
    expect(messages.some((m) => m.includes("collapsibleItemOf label"))).toBe(true);
    expect(messages.some((m) => m.includes("collapsibleItemOf description"))).toBe(true);
    expect(messages.some((m) => m.includes("colorPicker customId"))).toBe(true);
  });
});
