import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Layer, Option, Predicate, Schema } from "effect";
import { ApplicationCommandType, Interaction, InteractionType } from "effecord/model/interaction";
import { extractPathname } from "../src/app";
import {
  Command,
  Conducord,
  CustomId,
  InitialResponder,
  InteractionDispatcher,
} from "../src/index";
import {
  ActionRow,
  Button,
  Container,
  Embed,
  EmbedAuthor,
  EmbedDescription,
  EmbedField,
  EmbedFooter,
  EmbedImage,
  EmbedThumbnail,
  EmbedTitle,
  File,
  Format,
  Label,
  MediaGallery,
  MediaGalleryItem,
  Message,
  Modal,
  ModalStringSelect,
  Section,
  SelectOption,
  Separator,
  ShortInput,
  StringSelect,
  TextDisplay,
  Thumbnail,
  Ui,
} from "../src/ui/index";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeSlashInteraction = (name: string): Interaction =>
  decodeInteraction({
    id: "100000000000000701",
    application_id: "100000000000000702",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-token",
    version: 1,
    data: {
      id: "100000000000000703",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

describe("UI serialization parity and skipComponentValidation / validateUi optimizations", () => {
  it("produces identical V1 output with default validation and skipComponentValidation: true", async () => {
    const v1Tree = (
      <Message content="Classic V1 message" ephemeral>
        <ActionRow>
          <Button
            customId={CustomId.unsafeButton("c1:v1:1")}
            label="Primary"
            style="primary"
            emoji={{ id: "123456789012345678", name: "spark" }}
          />
          <Button
            customId={CustomId.unsafeButton("c1:v1:2")}
            label="Secondary"
            style="secondary"
            emoji="🔥"
          />
          <Button
            customId={CustomId.unsafeButton("c1:v1:3")}
            label="Success"
            style="success"
            disabled
          />
          <Button customId={CustomId.unsafeButton("c1:v1:4")} label="Danger" style="danger" />
          <Button url="https://example.com/v1" label="Link" style="link" />
        </ActionRow>
        <ActionRow>
          <StringSelect
            customId={CustomId.unsafeSelect("c1:v1:sel")}
            placeholder="Pick one"
            minValues={1}
            maxValues={2}
          >
            <SelectOption label="Alpha" value="alpha" description="First" emoji="🅰️" default />
            <SelectOption
              label="Beta"
              value="beta"
              description="Second"
              emoji={{ id: "223456789012345678", name: "beta", animated: true }}
            />
          </StringSelect>
        </ActionRow>
      </Message>
    );

    const validated = await Effect.runPromise(Ui.serialize(v1Tree));

    const skipped = await Effect.runPromise(
      Ui.serialize(v1Tree, { skipComponentValidation: true }),
    );

    expect(skipped).toEqual(validated);

    const editValidated = await Effect.runPromise(Ui.toEditMessageBody(v1Tree));

    const editSkipped = await Effect.runPromise(
      Ui.toEditMessageBody(v1Tree, { skipComponentValidation: true }),
    );

    expect(editSkipped).toEqual(editValidated);
  });

  it("produces identical V2 output across Container, TextDisplay, Separator, ActionRow, Button, StringSelect, Section, MediaGallery, and File", async () => {
    const attachmentBlob = new Blob(["hello conducord"], { type: "text/plain" });

    const v2Tree = (
      <Message>
        <Container accentColor={0x5865f2} spoiler={false}>
          <TextDisplay>
            <Format bold>Dashboard</Format> — live status
          </TextDisplay>
          <Separator divider spacing="small" />
          <Section
            accessory={
              <Button
                customId={CustomId.unsafeButton("c1:sec:btn")}
                label="Inspect"
                style="secondary"
                emoji="🔍"
              />
            }
          >
            <TextDisplay>Section with button accessory</TextDisplay>
            <TextDisplay>Secondary line</TextDisplay>
          </Section>
          <Section
            accessory={Thumbnail({
              url: "https://example.com/thumb.png",
              description: "Preview thumbnail",
              spoiler: true,
            })}
          >
            <TextDisplay>Section with thumbnail accessory</TextDisplay>
          </Section>
          <MediaGallery>
            <MediaGalleryItem url="https://example.com/a.png" description="Image A" />
            <MediaGalleryItem url="https://example.com/b.png" description="Image B" spoiler />
          </MediaGallery>
          <File file={{ data: attachmentBlob, filename: "report.txt", description: "Export" }} />
          <Separator divider={false} spacing="large" />
          <ActionRow>
            <Button
              customId={CustomId.unsafeButton("c1:v2:1")}
              label="Refresh"
              style="primary"
              emoji={{ id: "323456789012345678", name: "refresh" }}
            />
            <Button customId={CustomId.unsafeButton("c1:v2:2")} label="Pause" style="secondary" />
            <Button customId={CustomId.unsafeButton("c1:v2:3")} label="Resume" style="success" />
            <Button customId={CustomId.unsafeButton("c1:v2:4")} label="Stop" style="danger" />
            <Button url="https://example.com/docs" label="Docs" style="link" />
          </ActionRow>
          <ActionRow>
            <StringSelect
              customId={CustomId.unsafeSelect("c1:v2:sel")}
              placeholder="Category"
              minValues={1}
              maxValues={3}
            >
              <SelectOption label="Overview" value="overview" default />
              <SelectOption label="Alerts" value="alerts" description="Active alerts" />
              <SelectOption label="Logs" value="logs" />
              <SelectOption label="Members" value="members" />
              <SelectOption label="Roles" value="roles" />
              <SelectOption label="Settings" value="settings" />
            </StringSelect>
          </ActionRow>
        </Container>
      </Message>
    );

    const validated = await Effect.runPromise(Ui.serialize(v2Tree));

    const skipped = await Effect.runPromise(
      Ui.serialize(v2Tree, { skipComponentValidation: true }),
    );

    expect(skipped).toEqual(validated);

    const editValidated = await Effect.runPromise(Ui.toEditMessageBody(v2Tree));

    const editSkipped = await Effect.runPromise(
      Ui.toEditMessageBody(v2Tree, { skipComponentValidation: true }),
    );

    expect(editSkipped).toEqual(editValidated);

    const webhookValidated = await Effect.runPromise(Ui.toEditWebhookMessageBody(v2Tree));

    const webhookSkipped = await Effect.runPromise(
      Ui.toEditWebhookMessageBody(v2Tree, { skipComponentValidation: true }),
    );

    expect(webhookSkipped).toEqual(webhookValidated);
  });

  it("produces identical Embed and Modal output with skipComponentValidation: true", async () => {
    const embedMessage = (
      <Message content="Report ready">
        <Embed color={0x00ff99} url="https://example.com/report">
          <EmbedAuthor name="Conducord" url="https://example.com" />
          <EmbedTitle>
            <Format bold>Daily Summary</Format>
          </EmbedTitle>
          <EmbedDescription>All systems nominal.</EmbedDescription>
          <EmbedField name="Latency" value="12ms" inline />
          <EmbedField name="Uptime" value="99.99%" inline />
          <EmbedThumbnail url="https://example.com/icon.png" />
          <EmbedImage url="https://example.com/chart.png" />
          <EmbedFooter text="Generated automatically" />
        </Embed>
      </Message>
    );

    const embedValidated = await Effect.runPromise(Ui.serialize(embedMessage));

    const embedSkipped = await Effect.runPromise(
      Ui.serialize(embedMessage, { skipComponentValidation: true }),
    );

    expect(embedSkipped).toEqual(embedValidated);

    const modalTree = (
      <Modal customId={CustomId.unsafeModal("c1:perf:modal")} title="Quick Feedback">
        <TextDisplay>Share a brief note below.</TextDisplay>
        <Label label="Summary" description="One-line title">
          <ShortInput field="summary" placeholder="Short summary" required />
        </Label>
        <Label label="Topic">
          <ModalStringSelect field="topic" placeholder="Select topic">
            <SelectOption label="Bug" value="bug" />
            <SelectOption label="Feature" value="feature" default />
          </ModalStringSelect>
        </Label>
      </Modal>
    );

    const modalValidated = await Effect.runPromise(Ui.serializeModal(modalTree));

    const modalSkipped = await Effect.runPromise(
      Ui.serializeModal(modalTree, { skipComponentValidation: true }),
    );

    expect(modalSkipped).toEqual(modalValidated);
  });

  it("still enforces structural, duplicate customId, and Snowflake checks when skipComponentValidation is true", async () => {
    const duplicateTree = (
      <Message>
        <ActionRow>
          <Button customId={CustomId.unsafeButton("c1:dup:1")} label="A" style="primary" />
          <Button customId={CustomId.unsafeButton("c1:dup:1")} label="B" style="secondary" />
        </ActionRow>
      </Message>
    );

    const dupExit = await Effect.runPromiseExit(
      Ui.serialize(duplicateTree, { skipComponentValidation: true }),
    );

    expect(Exit.isFailure(dupExit)).toBe(true);

    if (Exit.isFailure(dupExit)) {
      const err = Cause.findErrorOption(dupExit.cause);

      expect(Option.isSome(err)).toBe(true);

      if (Option.isSome(err)) {
        expect(err.value.code).toBe("DUPLICATE_CUSTOM_ID");
      }
    }

    const badEmojiTree = (
      <Message>
        <ActionRow>
          <Button
            customId={CustomId.unsafeButton("c1:emoji:1")}
            label="Bad"
            style="primary"
            emoji={{ id: "not-a-snowflake", name: "bad" }}
          />
        </ActionRow>
      </Message>
    );

    const emojiExit = await Effect.runPromiseExit(
      Ui.serialize(badEmojiTree, { skipComponentValidation: true }),
    );

    expect(Exit.isFailure(emojiExit)).toBe(true);
  });

  it("wires Conducord.make({ validateUi }) through InteractionDispatcher and defaults to true", async () => {
    const cardCommand = Command.slash({
      name: "card",
      description: "Render a V2 card",
      ackPolicy: "Immediate",
      handler: () =>
        InitialResponder.replyUi(
          <Message>
            <Container accentColor={0x5865f2}>
              <TextDisplay>Fast Worker Card</TextDisplay>
              <ActionRow>
                <Button customId={CustomId.unsafeButton("c1:card:ok")} label="OK" style="primary" />
              </ActionRow>
            </Container>
          </Message>,
        ),
    });

    const defaultApp = await Effect.runPromise(
      Conducord.make({
        routes: [cardCommand],
        appLayer: Layer.empty,
      }),
    );

    const fastApp = await Effect.runPromise(
      Conducord.make({
        routes: [cardCommand],
        appLayer: Layer.empty,
        validateUi: false,
      }),
    );

    expect(defaultApp.validateUi).toBe(true);
    expect(fastApp.validateUi).toBe(false);

    const defaultDispatcher = InteractionDispatcher.make(defaultApp.registry, {
      validateUi: defaultApp.validateUi,
    });

    const fastDispatcher = InteractionDispatcher.make(fastApp.registry, {
      validateUi: fastApp.validateUi,
    });

    const interaction = makeSlashInteraction("card");
    const defaultDispatch = defaultDispatcher.dispatchWithFollowup;
    const fastDispatch = fastDispatcher.dispatchWithFollowup;

    expect(Predicate.isNotUndefined(defaultDispatch)).toBe(true);
    expect(Predicate.isNotUndefined(fastDispatch)).toBe(true);

    if (Predicate.isNotUndefined(defaultDispatch) && Predicate.isNotUndefined(fastDispatch)) {
      const defaultRes = await Effect.runPromise(defaultDispatch(interaction));
      const fastRes = await Effect.runPromise(fastDispatch(interaction));

      expect(fastRes.body).toEqual(defaultRes.body);
      expect(fastRes.files).toEqual(defaultRes.files);
    }
  });

  it("extracts URL pathnames identically to new URL without allocating URL instances", () => {
    const cases = [
      "https://worker.example.com/interactions",
      "https://worker.example.com/interactions?foo=bar&baz=1",
      "https://worker.example.com/interactions#section",
      "https://worker.example.com/api/rpc?v=1#frag",
      "https://worker.example.com/api/rpc#frag?notquery",
      "https://worker.example.com",
      "https://worker.example.com/",
      "http://localhost:8787/interactions/",
    ];

    for (const raw of cases) {
      expect(extractPathname(raw)).toBe(new URL(raw).pathname);
    }
  });
});
