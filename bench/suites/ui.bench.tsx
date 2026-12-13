import { Effect, Schema } from "effect";
import { ChannelId } from "effecord/model/channel";
import { UserId } from "effecord/model/user";
import { CustomId } from "../../src/index.ts";
import {
  ActionRow,
  Button,
  Checkbox,
  CheckboxGroup,
  CheckboxGroupOption,
  CodeBlock,
  Container,
  Embed,
  EmbedAuthor,
  EmbedDescription,
  EmbedField,
  EmbedFooter,
  EmbedTitle,
  Format,
  Label,
  MediaGallery,
  MediaGalleryItem,
  Mention,
  Message,
  Modal,
  ModalStringSelect,
  ParagraphInput,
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
  Timestamp,
  Ui,
} from "../../src/ui/index.ts";
import { bench, defineSuite } from "../harness.ts";

const decodeUserId = Schema.decodeUnknownSync(UserId);
const decodeChannelId = Schema.decodeUnknownSync(ChannelId);
const SAMPLE_USER_ID = decodeUserId("123456789012345678");
const SAMPLE_CHANNEL_ID = decodeChannelId("987654321098765432");

const makeClassicMediumTree = () => (
  <Message>
    <Embed color={0x5865f2}>
      <EmbedAuthor name="Conducord Bot" />
      <EmbedTitle>Server Status</EmbedTitle>
      <EmbedDescription>All shards operational across 3 regions.</EmbedDescription>
      <EmbedField name="Latency" value="24ms" inline />
      <EmbedField name="Guilds" value="1,248" inline />
      <EmbedField name="Uptime" value="99.98%" inline />
      <EmbedField name="Memory" value="128 MB" inline />
      <EmbedField name="Queue" value="0 pending" inline />
      <EmbedFooter text="Updated just now" />
    </Embed>
    <ActionRow>
      <Button label="Refresh" style="primary" customId={CustomId.unsafeButton("c1:a:1")} />
      <Button label="Metrics" style="secondary" customId={CustomId.unsafeButton("c1:a:2")} />
      <Button label="Restart" style="danger" customId={CustomId.unsafeButton("c1:a:3")} />
      <Button label="Docs" style="link" url="https://darkiee12.github.io/conducord/" />
    </ActionRow>
    <ActionRow>
      <StringSelect
        customId={CustomId.unsafeSelect<"string">("c1:s:1")}
        placeholder="Select region"
      >
        {Array.from({ length: 10 }, (_, i) => (
          <SelectOption label={`Region ${String(i + 1)}`} value={`r-${String(i + 1)}`} />
        ))}
      </StringSelect>
    </ActionRow>
  </Message>
);

const makeV2Dashboard40Tree = () => (
  <Message ephemeral>
    <Container accentColor={0x5865f2}>
      <TextDisplay>
        <Format bold>Conducord Production Dashboard</Format>
      </TextDisplay>
      <Separator spacing="small" divider />
      <Section
        accessory={
          <Thumbnail
            url="https://cdn.discordapp.com/embed/avatars/0.png"
            description="Bot avatar"
          />
        }
      >
        <TextDisplay>Cluster A: healthy across 16 shards</TextDisplay>
        <TextDisplay>Gateway latency: 21ms p50 / 48ms p99</TextDisplay>
      </Section>
      <Section
        accessory={
          <Button label="Inspect" style="secondary" customId={CustomId.unsafeButton("c1:v2:1")} />
        }
      >
        <TextDisplay>Cache hit rate: 98.4%</TextDisplay>
        <TextDisplay>Rate-limit denials: 12 / min</TextDisplay>
      </Section>
      <Separator spacing="large" divider />
      <MediaGallery>
        <MediaGalleryItem
          url="https://cdn.discordapp.com/embed/avatars/1.png"
          description="Chart 1"
        />
        <MediaGalleryItem
          url="https://cdn.discordapp.com/embed/avatars/2.png"
          description="Chart 2"
        />
      </MediaGallery>
      <ActionRow>
        <Button label="Refresh" style="primary" customId={CustomId.unsafeButton("c1:v2:2")} />
        <Button label="Flush Cache" style="secondary" customId={CustomId.unsafeButton("c1:v2:3")} />
        <Button label="Sync" style="success" customId={CustomId.unsafeButton("c1:v2:4")} />
        <Button label="Drain" style="danger" customId={CustomId.unsafeButton("c1:v2:5")} />
      </ActionRow>
    </Container>
    <Container accentColor={0x22c55e}>
      <TextDisplay>Recent Deployments</TextDisplay>
      <TextDisplay>v0.4.2 deployed to Cloudflare Workers (0 errors)</TextDisplay>
      <TextDisplay>v0.4.2 deployed to Bun VPS Gateway (16/16 shards)</TextDisplay>
      <Separator spacing="small" divider />
      <ActionRow>
        <StringSelect customId={CustomId.unsafeSelect<"string">("c1:v2:sel")} placeholder="Filter">
          {Array.from({ length: 20 }, (_, i) => (
            <SelectOption label={`Shard ${String(i)}`} value={`shard-${String(i)}`} />
          ))}
        </StringSelect>
      </ActionRow>
    </Container>
  </Message>
);

const makeModalV2Tree = () => (
  <Modal title="Incident Report" customId={CustomId.unsafeModal("c1:m:incident")}>
    <Label label="Summary" description="Short incident title">
      <ShortInput field="summary" placeholder="Gateway latency spike" required maxLength={100} />
    </Label>
    <Label label="Details">
      <ParagraphInput field="details" placeholder="Describe impact and timeline" required />
    </Label>
    <Label label="Severity">
      <RadioGroup field="severity" required>
        <RadioGroupOption label="SEV-1 Critical" value="sev1" />
        <RadioGroupOption label="SEV-2 Major" value="sev2" default />
        <RadioGroupOption label="SEV-3 Minor" value="sev3" />
      </RadioGroup>
    </Label>
    <Label label="Affected Regions">
      <CheckboxGroup field="regions">
        <CheckboxGroupOption label="US-East" value="us-east" />
        <CheckboxGroupOption label="EU-West" value="eu-west" />
        <CheckboxGroupOption label="AP-Southeast" value="ap-se" />
      </CheckboxGroup>
    </Label>
    <Label label="Notify On-Call">
      <Checkbox field="notify" default />
    </Label>
  </Modal>
);

const makeModalSelectTree = () => (
  <Modal title="Configure Alert" customId={CustomId.unsafeModal("c1:m:alert")}>
    <TextDisplay>Pick the channels and severity levels to route alerts to.</TextDisplay>
    <Label label="Rule Name">
      <ShortInput field="rule" required />
    </Label>
    <Label label="Categories">
      <ModalStringSelect field="categories" minValues={1} maxValues={5}>
        {Array.from({ length: 20 }, (_, i) => (
          <SelectOption label={`Category ${String(i + 1)}`} value={`cat-${String(i + 1)}`} />
        ))}
      </ModalStringSelect>
    </Label>
  </Modal>
);

const makeRichTextTree = () => (
  <Message>
    <TextDisplay>
      <Format bold>Deployment</Format> by <Mention target={{ user: SAMPLE_USER_ID }} /> in{" "}
      <Mention target={{ channel: SAMPLE_CHANNEL_ID }} /> at{" "}
      <Timestamp value={1765584000} style="R" />{" "}
      <Format italic underline>
        status: healthy
      </Format>{" "}
      <Format link="https://darkiee12.github.io/conducord/">docs</Format>
      <CodeBlock language="ts">{`const ok = true;\n// \`\`\` escaped fence`}</CodeBlock>
    </TextDisplay>
  </Message>
);

const makePlainTextPropTree = () => (
  <Message>
    <TextDisplay content="Deployment by user in channel: status healthy" />
  </Message>
);

const makePollTree = () => (
  <Poll duration={24} allowMultiselect>
    <PollQuestion text="Which runtime do you deploy Conducord on?" />
    <PollAnswer emoji="⚡" text="Cloudflare Workers" />
    <PollAnswer emoji="🥟" text="Bun VPS" />
    <PollAnswer emoji="🟢" text="Node.js VPS" />
    <PollAnswer emoji="🔀" text="Hybrid (Workers + VPS)" />
  </Poll>
);

const prebuiltClassic = makeClassicMediumTree();
const prebuiltV2 = makeV2Dashboard40Tree();
const prebuiltModal = makeModalV2Tree();
const prebuiltModalSelect = makeModalSelectTree();
const prebuiltRichText = makeRichTextTree();
const prebuiltPlainText = makePlainTextPropTree();
const prebuiltPoll = makePollTree();

export const uiSuite = defineSuite({
  name: "ui",
  setup: () => {
    const validatedV2 = Effect.runSync(Ui.serialize(prebuiltV2));
    const skippedV2 = Effect.runSync(Ui.serialize(prebuiltV2, { skipComponentValidation: true }));
    if (!Bun.deepEquals(validatedV2, skippedV2)) {
      throw new Error("V2 validated vs skipComponentValidation output mismatch");
    }
  },
  cases: [
    bench("JSX construct: Classic Embed + 2 ActionRows", () => makeClassicMediumTree()),
    bench("JSX construct: V2 Dashboard", () => makeV2Dashboard40Tree()),
    bench("Ui.serialize: Classic (validated)", () => Effect.runSync(Ui.serialize(prebuiltClassic))),
    bench("Ui.serialize: Classic (skipValidation)", () =>
      Effect.runSync(Ui.serialize(prebuiltClassic, { skipComponentValidation: true }))),
    bench("Ui.serialize: V2 Dashboard (validated)", () => Effect.runSync(Ui.serialize(prebuiltV2))),
    bench("Ui.serialize: V2 Dashboard (skipValidation)", () =>
      Effect.runSync(Ui.serialize(prebuiltV2, { skipComponentValidation: true }))),
    bench("Ui.serializeModal: Modal V2 (validated)", () =>
      Effect.runSync(Ui.serializeModal(prebuiltModal))),
    bench("Ui.serializeModal: Modal V2 (skipValidation)", () =>
      Effect.runSync(Ui.serializeModal(prebuiltModal, { skipComponentValidation: true }))),
    bench("Ui.serializeModal: Modal Select x20 (validated)", () =>
      Effect.runSync(Ui.serializeModal(prebuiltModalSelect))),
    bench("Ui.serialize: TextDisplay rich Format/CodeBlock", () =>
      Effect.runSync(Ui.serialize(prebuiltRichText))),
    bench("Ui.serialize: TextDisplay content prop fast-path", () =>
      Effect.runSync(Ui.serialize(prebuiltPlainText))),
    bench("Ui.makePoll: 4 answers", () => Effect.runSync(Ui.makePoll(prebuiltPoll))),
  ],
});
