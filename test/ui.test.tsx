import { CustomId } from "../src/index";
import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Option, Predicate, Schema } from "effect";
import { KnownChannelType } from "effecord/model/channel";
import {
  ComponentType,
  MessageBitSet,
  SelectDefaultValue,
  type TextDisplayComponent,
} from "effecord/model/message";
import {
  ActionRow,
  Button,
  ChannelSelect,
  Container,
  File,
  MediaGallery,
  MentionableSelect,
  Message,
  Modal,
  RoleSelect,
  Section,
  Separator,
  StringSelect,
  TextDisplay,
  TextInput,
  Thumbnail,
  UserSelect,
  serializeModal,
  serializeUi,
  UiNode,
  type TextDisplayNode,
} from "../src/ui/index";

describe("conducord/ui TSX runtime and serializer", () => {
  it("serializes classic ActionRow with buttons and selects without IS_COMPONENTS_V2", async () => {
    const view = (
      <>
        <ActionRow>
          <Button
            style="primary"
            customId={CustomId.unsafeButton("c1:approve:1")}
            label="Approve"
          />
          <Button style="danger" customId={CustomId.unsafeButton("c1:reject:1")} label="Reject" />
          <Button style="link" url="https://example.com" label="Docs" />
        </ActionRow>
        <ActionRow>
          <StringSelect
            customId={CustomId.unsafeSelect("c1:region")}
            placeholder="Pick a region"
            options={[
              { label: "Singapore", value: "sgp" },
              { label: "Tokyo", value: "tyo" },
            ]}
          />
        </ActionRow>
        <ActionRow>
          <UserSelect
            customId={CustomId.unsafeSelect("c1:assignee")}
            placeholder="Assign moderator"
          />
        </ActionRow>
      </>
    );

    const serialized = await Effect.runPromise(serializeUi(view));

    expect(serialized.componentsV2).toBe(false);
    expect(serialized.flags).toBeUndefined();
    expect(serialized.components).toHaveLength(3);
    expect(serialized.components[0]?.type).toBe(ComponentType.enums.ActionRow);
  });

  it("serializes Components v2 trees and emits IS_COMPONENTS_V2 flag", async () => {
    const view = (
      <Container accentColor={0x5865f2}>
        <Section
          accessory={
            <Button
              style="secondary"
              customId={CustomId.unsafeButton("c1:refresh")}
              label="Refresh"
            />
          }
        >
          <TextDisplay content="Server status: healthy" />
        </Section>
        <Separator divider spacing="small" />
        <MediaGallery
          items={[{ url: "https://example.com/chart.png", description: "Latency chart" }]}
        />
        <ActionRow>
          <Button style="success" customId={CustomId.unsafeButton("c1:ack")} label="Acknowledge" />
        </ActionRow>
      </Container>
    );

    const serialized = await Effect.runPromise(serializeUi(view));

    expect(serialized.componentsV2).toBe(true);
    expect(serialized.flags?.has("IsComponentsV2")).toBe(true);
    expect(serialized.components).toHaveLength(1);
    expect(serialized.components[0]?.type).toBe(ComponentType.enums.Container);

    const withThumb = (
      <Section accessory={Thumbnail({ url: "https://example.com/thumb.png", description: "Icon" })}>
        <TextDisplay content="With thumbnail" />
      </Section>
    );

    const withJsxThumb = (
      <Section accessory={<Thumbnail url="https://example.com/thumb.png" description="Icon" />}>
        <TextDisplay content="With JSX thumbnail" />
      </Section>
    );

    const thumbSerialized = await Effect.runPromise(serializeUi(withThumb));
    const jsxThumbSerialized = await Effect.runPromise(serializeUi(withJsxThumb));
    expect(thumbSerialized.componentsV2).toBe(true);
    expect(jsxThumbSerialized.componentsV2).toBe(true);
    expect(jsxThumbSerialized.components).toHaveLength(1);
  });

  it("serializes Modal with TextInput children", async () => {
    const modalView = (
      <Modal customId={CustomId.unsafeModal("c1:feedback")} title="Send Feedback">
        <TextInput customId="summary" label="Summary" style="short" required />
        <TextInput customId="details" label="Details" style="paragraph" maxLength={500} />
      </Modal>
    );

    const serialized = await Effect.runPromise(serializeModal(modalView));

    expect(serialized.customId).toBe("c1:feedback");
    expect(serialized.title).toBe("Send Feedback");
    expect(serialized.components).toHaveLength(2);
  });

  it("fails with UiValidationError for row overflow, button overflow, mixed row children, v2 cap, and duplicate custom_id", async () => {
    const sixRows = (
      <>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("r1")} label="1" />
        </ActionRow>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("r2")} label="2" />
        </ActionRow>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("r3")} label="3" />
        </ActionRow>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("r4")} label="4" />
        </ActionRow>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("r5")} label="5" />
        </ActionRow>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("r6")} label="6" />
        </ActionRow>
      </>
    );

    const rowExit = await Effect.runPromiseExit(serializeUi(sixRows));
    expect(Exit.isFailure(rowExit)).toBe(true);

    if (Exit.isFailure(rowExit)) {
      const err = Cause.findErrorOption(rowExit.cause);
      expect(Option.isSome(err) && err.value.code === "MAX_ACTION_ROWS").toBe(true);
    }

    const sixButtons = (
      <ActionRow>
        <Button customId={CustomId.unsafeButton("b1")} label="1" />
        <Button customId={CustomId.unsafeButton("b2")} label="2" />
        <Button customId={CustomId.unsafeButton("b3")} label="3" />
        <Button customId={CustomId.unsafeButton("b4")} label="4" />
        <Button customId={CustomId.unsafeButton("b5")} label="5" />
        <Button customId={CustomId.unsafeButton("b6")} label="6" />
      </ActionRow>
    );

    const buttonExit = await Effect.runPromiseExit(serializeUi(sixButtons));
    expect(Exit.isFailure(buttonExit)).toBe(true);

    if (Exit.isFailure(buttonExit)) {
      const err = Cause.findErrorOption(buttonExit.cause);
      expect(Option.isSome(err) && err.value.code === "MAX_BUTTONS_PER_ROW").toBe(true);
    }

    const mixedRow = (
      <ActionRow>
        <Button customId={CustomId.unsafeButton("m1")} label="Click" />
        <UserSelect customId={CustomId.unsafeSelect("m2")} />
      </ActionRow>
    );

    const mixedExit = await Effect.runPromiseExit(serializeUi(mixedRow));
    expect(Exit.isFailure(mixedExit)).toBe(true);

    if (Exit.isFailure(mixedExit)) {
      const err = Cause.findErrorOption(mixedExit.cause);
      expect(Option.isSome(err) && err.value.code === "MIXED_ROW_CHILDREN").toBe(true);
    }

    const duplicateIds = (
      <ActionRow>
        <Button customId={CustomId.unsafeButton("dup:1")} label="First" />
        <Button customId={CustomId.unsafeButton("dup:1")} label="Second" />
      </ActionRow>
    );

    const dupExit = await Effect.runPromiseExit(serializeUi(duplicateIds));
    expect(Exit.isFailure(dupExit)).toBe(true);

    if (Exit.isFailure(dupExit)) {
      const err = Cause.findErrorOption(dupExit.cause);
      expect(Option.isSome(err) && err.value.code === "DUPLICATE_CUSTOM_ID").toBe(true);
    }

    const fortyOneV2 = (
      <Container>
        {Array.from({ length: 40 }, (_, index) => (
          <TextDisplay content={`line ${String(index)}`} />
        ))}
      </Container>
    );

    const v2CapExit = await Effect.runPromiseExit(serializeUi(fortyOneV2));
    expect(Exit.isFailure(v2CapExit)).toBe(true);

    if (Exit.isFailure(v2CapExit)) {
      const err = Cause.findErrorOption(v2CapExit.cause);
      expect(Option.isSome(err) && err.value.code === "MAX_V2_COMPONENTS").toBe(true);
    }
  });

  it("enforces discriminated ButtonProps variants and preserves v0.1 link shorthand", async () => {
    const validButtons = (
      <ActionRow>
        <Button customId={CustomId.unsafeButton("btn:default")} label="Default Primary" />
        <Button customId={CustomId.unsafeButton("btn:emoji")} emoji="🔥" />
        <Button url="https://example.com/docs" label="Docs" />
        <Button style="link" url="https://example.com/blog" emoji="📰" />
        <Button style="premium" skuId="123456789012345678" />
      </ActionRow>
    );

    const serialized = await Effect.runPromise(serializeUi(validButtons));
    expect(serialized.components).toHaveLength(1);

    const checkInvalidButtonTypes = () => {
      // @ts-expect-error link button cannot accept customId
      const badLink = <Button style="link" customId={CustomId.unsafeButton("x")} label="bad" />;
      // @ts-expect-error premium button cannot accept label
      const badPremium = <Button style="premium" skuId="123" label="bad" />;
      // @ts-expect-error interactive button cannot accept url
      const badInteractive = <Button style="primary" url="https://x" label="bad" />;

      return [badLink, badPremium, badInteractive];
    };

    expect(Predicate.isFunction(checkInvalidButtonTypes)).toBe(true);
  });

  it("serializes RoleSelect, ChannelSelect, MentionableSelect, and UserSelect with defaultValues and required", async () => {
    const decodeDefault = Schema.decodeSync(SelectDefaultValue);
    const defaultUser = decodeDefault({ id: "123456789012345678", type: "user" });
    const defaultRole = decodeDefault({ id: "223456789012345678", type: "role" });
    const defaultChannel = decodeDefault({ id: "323456789012345678", type: "channel" });

    const view = (
      <>
        <ActionRow>
          <UserSelect
            customId={CustomId.unsafeSelect("sel:user")}
            defaultValues={[defaultUser]}
            required
          />
        </ActionRow>
        <ActionRow>
          <RoleSelect
            customId={CustomId.unsafeSelect("sel:role")}
            placeholder="Pick roles"
            defaultValues={[defaultRole]}
          />
        </ActionRow>
        <ActionRow>
          <ChannelSelect
            customId={CustomId.unsafeSelect("sel:channel")}
            channelTypes={[KnownChannelType.enums.GuildText, KnownChannelType.enums.GuildVoice]}
            defaultValues={[defaultChannel]}
            minValues={1}
            maxValues={2}
            required
          />
        </ActionRow>
        <ActionRow>
          <MentionableSelect
            customId={CustomId.unsafeSelect("sel:mention")}
            placeholder="Pick target"
            disabled
          />
        </ActionRow>
      </>
    );

    const serialized = await Effect.runPromise(serializeUi(view));
    expect(serialized.componentsV2).toBe(false);
    expect(serialized.components).toHaveLength(4);

    const duplicateSelects = (
      <>
        <ActionRow>
          <RoleSelect customId={CustomId.unsafeSelect("sel:dup")} />
        </ActionRow>
        <ActionRow>
          <ChannelSelect customId={CustomId.unsafeSelect("sel:dup")} />
        </ActionRow>
      </>
    );

    const dupExit = await Effect.runPromiseExit(serializeUi(duplicateSelects));
    expect(Exit.isFailure(dupExit)).toBe(true);

    if (Exit.isFailure(dupExit)) {
      const err = Cause.findErrorOption(dupExit.cause);
      expect(Option.isSome(err) && err.value.code === "DUPLICATE_CUSTOM_ID").toBe(true);
    }
  });

  it("serializes v2 File component at top level and inside Container", async () => {
    const topLevelFile = <File url="attachment://report.pdf" spoiler />;
    const topSerialized = await Effect.runPromise(serializeUi(topLevelFile));

    expect(topSerialized.componentsV2).toBe(true);
    expect(topSerialized.flags?.has("IsComponentsV2")).toBe(true);
    expect(topSerialized.components).toHaveLength(1);
    expect(topSerialized.components[0]?.type).toBe(ComponentType.enums.File);

    const containerFile = (
      <Container>
        <TextDisplay content="Attached report:" />
        <File url="attachment://summary.csv" />
      </Container>
    );

    const containerSerialized = await Effect.runPromise(serializeUi(containerFile));

    expect(containerSerialized.componentsV2).toBe(true);
    expect(containerSerialized.components).toHaveLength(1);
    expect(containerSerialized.components[0]?.type).toBe(ComponentType.enums.Container);
  });

  it("decodes string and custom Snowflake emojis on Button and StringSelect, and rejects invalid emoji IDs", async () => {
    const validView = (
      <>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("em:1")} label="Fire" emoji="🔥" />
          <Button
            customId={CustomId.unsafeButton("em:2")}
            label="Custom"
            emoji={{ id: "123456789012345678", name: "spark", animated: true }}
          />
          <Button url="https://example.com" label="Link" emoji="🔗" />
        </ActionRow>
        <ActionRow>
          <StringSelect
            customId={CustomId.unsafeSelect("em:select")}
            required
            options={[
              { label: "Fast", value: "fast", emoji: "⚡" },
              {
                label: "Custom",
                value: "custom",
                emoji: { id: "987654321098765432", name: "bolt", animated: false },
              },
            ]}
          />
        </ActionRow>
      </>
    );

    const serialized = await Effect.runPromise(serializeUi(validView));
    expect(serialized.components).toHaveLength(2);

    const invalidButtonEmoji = (
      <ActionRow>
        <Button
          customId={CustomId.unsafeButton("em:bad")}
          label="Bad"
          emoji={{ id: "not-a-snowflake", name: "bad" }}
        />
      </ActionRow>
    );

    const badBtnExit = await Effect.runPromiseExit(serializeUi(invalidButtonEmoji));
    expect(Exit.isFailure(badBtnExit)).toBe(true);

    if (Exit.isFailure(badBtnExit)) {
      const err = Cause.findErrorOption(badBtnExit.cause);
      expect(Option.isSome(err) && err.value.code === "BUILDER_VALIDATION").toBe(true);
    }

    const invalidSelectEmoji = (
      <ActionRow>
        <StringSelect
          customId={CustomId.unsafeSelect("em:bad-select")}
          options={[{ label: "Bad", value: "bad", emoji: { id: "abc" } }]}
        />
      </ActionRow>
    );

    const badSelectExit = await Effect.runPromiseExit(serializeUi(invalidSelectEmoji));
    expect(Exit.isFailure(badSelectExit)).toBe(true);

    if (Exit.isFailure(badSelectExit)) {
      const err = Cause.findErrorOption(badSelectExit.cause);
      expect(Option.isSome(err) && err.value.code === "BUILDER_VALIDATION").toBe(true);
    }
  });

  it("handles TextDisplay children with strings, numbers, conditional falsy values, and rejects invalid runtime children", async () => {
    const showExtra = "a".length > 2;

    const view = (
      <TextDisplay>
        Count: {42}
        {showExtra && "nope"}
        {null}
        {undefined}
      </TextDisplay>
    );

    const serialized = await Effect.runPromise(serializeUi(view));
    expect(serialized.componentsV2).toBe(true);
    expect(serialized.components).toHaveLength(1);

    const textComponent = serialized.components[0];
    expect(textComponent?.type).toBe(ComponentType.enums.TextDisplay);

    if (textComponent?.type === ComponentType.enums.TextDisplay) {
      const typed: TextDisplayComponent = textComponent;
      expect(typed.content).toBe("Count: 42");
    }

    const invalidNode: TextDisplayNode = UiNode.TextDisplay({
      content: "",
      invalidChild: true,
    });

    const invalidExit = await Effect.runPromiseExit(serializeUi(invalidNode));
    expect(Exit.isFailure(invalidExit)).toBe(true);

    if (Exit.isFailure(invalidExit)) {
      const err = Cause.findErrorOption(invalidExit.cause);
      expect(Option.isSome(err) && err.value.code === "INVALID_TEXT_CHILD").toBe(true);
    }
  });

  it("serializes Message root with classic fields, v2 flag composition, empty children, and rejects invalid nesting or v2 incompatible fields", async () => {
    const classicMsg = (
      <Message content="Choose an option" ephemeral tts>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("msg:ok")} label="OK" />
        </ActionRow>
      </Message>
    );

    const classicSerialized = await Effect.runPromise(serializeUi(classicMsg));
    expect(classicSerialized.content).toBe("Choose an option");
    expect(classicSerialized.ephemeral).toBe(true);
    expect(classicSerialized.tts).toBe(true);
    expect(classicSerialized.componentsV2).toBe(false);
    expect(classicSerialized.flags?.has("Ephemeral")).toBe(true);
    expect(classicSerialized.flags?.has("IsComponentsV2")).toBe(false);
    expect(classicSerialized.components).toHaveLength(1);

    const v2Msg = (
      <Message ephemeral flags={MessageBitSet.of("SuppressNotifications")}>
        <TextDisplay>Hello v2</TextDisplay>
      </Message>
    );

    const v2Serialized = await Effect.runPromise(serializeUi(v2Msg));
    expect(v2Serialized.componentsV2).toBe(true);
    expect(v2Serialized.ephemeral).toBe(true);
    expect(v2Serialized.flags?.has("Ephemeral")).toBe(true);
    expect(v2Serialized.flags?.has("IsComponentsV2")).toBe(true);
    expect(v2Serialized.flags?.has("SuppressNotifications")).toBe(true);
    expect(v2Serialized.components).toHaveLength(1);

    const emptyChildrenMsg = <Message content="Hi" ephemeral />;
    const emptySerialized = await Effect.runPromise(serializeUi(emptyChildrenMsg));
    expect(emptySerialized.content).toBe("Hi");
    expect(emptySerialized.ephemeral).toBe(true);
    expect(emptySerialized.flags?.has("Ephemeral")).toBe(true);
    expect(emptySerialized.componentsV2).toBe(false);
    expect(emptySerialized.components).toHaveLength(0);

    const v2WithContent = (
      <Message content="Not allowed">
        <TextDisplay>Conflict</TextDisplay>
      </Message>
    );

    const v2ContentExit = await Effect.runPromiseExit(serializeUi(v2WithContent));
    expect(Exit.isFailure(v2ContentExit)).toBe(true);

    if (Exit.isFailure(v2ContentExit)) {
      const err = Cause.findErrorOption(v2ContentExit.cause);
      expect(Option.isSome(err) && err.value.code === "V2_INCOMPATIBLE_FIELDS").toBe(true);
    }

    const v2WithEmbeds = (
      <Message embeds={[{ title: "Not allowed" }]}>
        <File url="attachment://test.txt" />
      </Message>
    );

    const v2EmbedsExit = await Effect.runPromiseExit(serializeUi(v2WithEmbeds));
    expect(Exit.isFailure(v2EmbedsExit)).toBe(true);

    if (Exit.isFailure(v2EmbedsExit)) {
      const err = Cause.findErrorOption(v2EmbedsExit.cause);
      expect(Option.isSome(err) && err.value.code === "V2_INCOMPATIBLE_FIELDS").toBe(true);
    }

    const nestedMsg = (
      <Container>
        <Message content="Nested" />
      </Container>
    );

    const nestedExit = await Effect.runPromiseExit(serializeUi(nestedMsg));
    expect(Exit.isFailure(nestedExit)).toBe(true);

    if (Exit.isFailure(nestedExit)) {
      const err = Cause.findErrorOption(nestedExit.cause);
      expect(Option.isSome(err) && err.value.code === "INVALID_NESTING").toBe(true);
    }

    const fragmentWrappedMsg = (
      <>
        <Message content="Wrapped" />
      </>
    );

    const fragmentExit = await Effect.runPromiseExit(serializeUi(fragmentWrappedMsg));
    expect(Exit.isFailure(fragmentExit)).toBe(true);

    if (Exit.isFailure(fragmentExit)) {
      const err = Cause.findErrorOption(fragmentExit.cause);
      expect(Option.isSome(err) && err.value.code === "INVALID_NESTING").toBe(true);
    }
  });
});
