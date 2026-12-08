import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Option } from "effect";
import { ComponentType } from "effecord/model/message";
import {
  ActionRow,
  Button,
  Container,
  MediaGallery,
  Modal,
  Section,
  Separator,
  StringSelect,
  TextDisplay,
  TextInput,
  Thumbnail,
  UserSelect,
  serializeModal,
  serializeUi,
} from "../src/ui/index";

describe("conducord/ui TSX runtime and serializer", () => {
  it("serializes classic ActionRow with buttons and selects without IS_COMPONENTS_V2", async () => {
    const view = (
      <>
        <ActionRow>
          <Button style="primary" customId="c1:approve:1" label="Approve" />
          <Button style="danger" customId="c1:reject:1" label="Reject" />
          <Button style="link" url="https://example.com" label="Docs" />
        </ActionRow>
        <ActionRow>
          <StringSelect
            customId="c1:region"
            placeholder="Pick a region"
            options={[
              { label: "Singapore", value: "sgp" },
              { label: "Tokyo", value: "tyo" },
            ]}
          />
        </ActionRow>
        <ActionRow>
          <UserSelect customId="c1:assignee" placeholder="Assign moderator" />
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
        <Section accessory={<Button style="secondary" customId="c1:refresh" label="Refresh" />}>
          <TextDisplay content="Server status: healthy" />
        </Section>
        <Separator divider spacing="small" />
        <MediaGallery
          items={[{ url: "https://example.com/chart.png", description: "Latency chart" }]}
        />
        <ActionRow>
          <Button style="success" customId="c1:ack" label="Acknowledge" />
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

    const thumbSerialized = await Effect.runPromise(serializeUi(withThumb));
    expect(thumbSerialized.componentsV2).toBe(true);
  });

  it("serializes Modal with TextInput children", async () => {
    const modalView = (
      <Modal customId="c1:feedback" title="Send Feedback">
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
          <Button customId="r1" label="1" />
        </ActionRow>
        <ActionRow>
          <Button customId="r2" label="2" />
        </ActionRow>
        <ActionRow>
          <Button customId="r3" label="3" />
        </ActionRow>
        <ActionRow>
          <Button customId="r4" label="4" />
        </ActionRow>
        <ActionRow>
          <Button customId="r5" label="5" />
        </ActionRow>
        <ActionRow>
          <Button customId="r6" label="6" />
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
        <Button customId="b1" label="1" />
        <Button customId="b2" label="2" />
        <Button customId="b3" label="3" />
        <Button customId="b4" label="4" />
        <Button customId="b5" label="5" />
        <Button customId="b6" label="6" />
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
        <Button customId="m1" label="Click" />
        <UserSelect customId="m2" />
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
        <Button customId="dup:1" label="First" />
        <Button customId="dup:1" label="Second" />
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
});
