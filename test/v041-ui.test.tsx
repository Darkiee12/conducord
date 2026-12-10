import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { ChannelId } from "effecord/model/channel";
import { ComponentType } from "effecord/model/message";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";
import { CustomId } from "../src/index";
import {
  ActionRow,
  Button,
  CodeBlock,
  Container,
  DefaultValue,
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
  MediaGallery,
  MediaGalleryItem,
  Mention,
  Message,
  Poll,
  PollAnswer,
  PollQuestion,
  SelectOption,
  StringSelect,
  TextDisplay,
  Timestamp,
  Ui,
  UserSelect,
} from "../src/ui/index";

const decodeUserId = Schema.decodeSync(UserId);
const decodeRoleId = Schema.decodeSync(RoleId);
const decodeChannelId = Schema.decodeSync(ChannelId);

describe("Conducord v0.4.1 UI (Ui.make, Format, Embed, Poll, JSX options, File uploads)", () => {
  it("formats inline markdown, headings, quotes, links, code blocks, mentions, and timestamps via <Format>, <CodeBlock>, <Mention>, and <Timestamp>", async () => {
    const userId = decodeUserId("100000000000000001");
    const roleId = decodeRoleId("200000000000000002");
    const channelId = decodeChannelId("300000000000000003");
    const date = new Date(1_700_000_000_000);

    const payload = await Effect.runPromise(
      Ui.make(
        <Message
          content={
            <>
              <Format heading={2}>Status</Format>
              {"\n"}
              <Format bold italic>
                Online
              </Format>{" "}
              <Format code>v0.4.1</Format> <Format link="https://example.com/docs">Docs</Format>{" "}
              <Mention target={{ user: userId }} /> <Mention target={{ role: roleId }} />{" "}
              <Mention target={{ channel: channelId }} /> <Timestamp value={date} style="R" />
              {"\n"}
              <CodeBlock language="ts">{"const x = `ok`; ```nope```"}</CodeBlock>
            </>
          }
        />,
      ),
    );

    expect(payload.content).toContain("## Status");
    expect(payload.content).toContain("***Online***");
    expect(payload.content).toContain("`v0.4.1`");
    expect(payload.content).toContain("[Docs](https://example.com/docs)");
    expect(payload.content).toContain("<@100000000000000001>");
    expect(payload.content).toContain("<@&200000000000000002>");
    expect(payload.content).toContain("<#300000000000000003>");
    expect(payload.content).toContain("<t:1700000000:R>");
    expect(payload.content).toContain("```ts\nconst x = `ok`; `\u200b``nope`\u200b``\n```");
  });

  it("rejects invalid link URLs in <Format link>", async () => {
    const exit = await Effect.runPromiseExit(
      Ui.make(<Message content={<Format link="https://example.com/bad)url">Bad</Format>} />),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("compiles <Embed> trees with Ui.makeEmbed and inside <Message>", async () => {
    const embed = await Effect.runPromise(
      Ui.makeEmbed(
        <Embed title="Deployment" color={0x5865f2} url="https://example.com">
          <EmbedAuthor name="Conducord" iconUrl="https://example.com/icon.png" />
          <EmbedDescription>
            Released <Format bold>v0.4.1</Format>
          </EmbedDescription>
          <EmbedField name="Region" inline>
            <Format code>sgp1</Format>
          </EmbedField>
          <EmbedImage url="https://example.com/banner.png" />
          <EmbedThumbnail url="https://example.com/thumb.png" />
          <EmbedFooter text="All checks passed" />
        </Embed>,
      ),
    );

    expect(embed.title).toBe("Deployment");
    expect(embed.description).toBe("Released **v0.4.1**");
    expect(embed.fields?.[0]?.value).toBe("`sgp1`");
    expect(embed.fields?.[0]?.inline).toBe(true);
    expect(embed.author?.name).toBe("Conducord");
    expect(embed.footer?.text).toBe("All checks passed");

    const msg = await Effect.runPromise(
      Ui.make(
        <Message content="Release">
          <Embed title="Notes">
            <EmbedDescription>Ready</EmbedDescription>
          </Embed>
        </Message>,
      ),
    );

    expect(msg.embeds).toHaveLength(1);
    expect(msg.embeds?.[0]?.title).toBe("Notes");
  });

  it("supports <EmbedTitle> and inline-formatted Embed.title / EmbedField.name while rejecting unsupported title syntax", async () => {
    const userId = decodeUserId("100000000000000001");

    const embed = await Effect.runPromise(
      Ui.makeEmbed(
        <Embed color={0x5865f2}>
          <EmbedTitle>
            Release (<Format code>v0.4.1</Format>)
          </EmbedTitle>
          <EmbedField
            name={
              <>
                <Format bold>Status</Format> (<Format code>ok</Format>)
              </>
            }
          >
            Live
          </EmbedField>
        </Embed>,
      ),
    );

    expect(embed.title).toBe("Release (`v0.4.1`)");
    expect(embed.fields?.[0]?.name).toBe("**Status** (`ok`)");

    const conflictExit = await Effect.runPromiseExit(
      Ui.makeEmbed(
        <Embed title="Prop">
          <EmbedTitle>Child</EmbedTitle>
        </Embed>,
      ),
    );

    expect(Exit.isFailure(conflictExit)).toBe(true);

    const mentionInTitleExit = await Effect.runPromiseExit(
      Ui.makeEmbed(
        <Embed>
          <EmbedTitle>
            Hello <Mention target={{ user: userId }} />
          </EmbedTitle>
        </Embed>,
      ),
    );

    expect(Exit.isFailure(mentionInTitleExit)).toBe(true);

    const linkInTitleExit = await Effect.runPromiseExit(
      Ui.makeEmbed(
        <Embed>
          <EmbedTitle>
            <Format link="https://example.com">Link</Format>
          </EmbedTitle>
        </Embed>,
      ),
    );

    expect(Exit.isFailure(linkInTitleExit)).toBe(true);

    const codeBlockInFieldNameExit = await Effect.runPromiseExit(
      Ui.makeEmbed(
        <Embed>
          <EmbedField name={<CodeBlock>x</CodeBlock>}>val</EmbedField>
        </Embed>,
      ),
    );

    expect(Exit.isFailure(codeBlockInFieldNameExit)).toBe(true);
  });

  it("compiles <Poll> via Ui.makePoll and rejects Poll in Ui.toEditMessageBody", async () => {
    const poll = await Effect.runPromise(
      Ui.makePoll(
        <Poll duration={24} allowMultiselect>
          <PollQuestion text="Favorite runtime?" />
          <PollAnswer text="Cloudflare Workers" />
          <PollAnswer text="Bun VPS" />
        </Poll>,
      ),
    );

    expect(poll.question.text).toBe("Favorite runtime?");
    expect(poll.answers).toHaveLength(2);
    expect(poll.allowMultiselect).toBe(true);

    const pollMessage = (
      <Message content="Vote now">
        <Poll>
          <PollQuestion text="Ship it?" />
          <PollAnswer text="Yes" />
        </Poll>
      </Message>
    );

    const withPoll = await Effect.runPromise(Ui.make(pollMessage));
    expect(withPoll.poll?.question.text).toBe("Ship it?");

    const editExit = await Effect.runPromiseExit(Ui.toEditMessageBody(pollMessage));
    expect(Exit.isFailure(editExit)).toBe(true);

    if (Exit.isFailure(editExit)) {
      const err = Cause.findErrorOption(editExit.cause);
      expect(Option.isSome(err)).toBe(true);

      if (Option.isSome(err)) {
        expect(err.value.code).toBe("POLL_NOT_ALLOWED_ON_EDIT");
      }
    }
  });

  it("supports JSX child options on StringSelect, UserSelect, MediaGallery, and File uploads", async () => {
    const userId = decodeUserId("100000000000000001");
    const upload = { filename: "report.txt", data: new Blob(["hi"]) };

    const view = (
      <Message>
        <Container>
          <TextDisplay>
            <Format bold>Summary</Format>
          </TextDisplay>
          <MediaGallery>
            <MediaGalleryItem url="https://example.com/a.png" description="Chart" />
          </MediaGallery>
          <File file={upload} />
          <ActionRow>
            <StringSelect customId={CustomId.unsafeSelect("c1:pick")} placeholder="Pick">
              <SelectOption label="Alpha" value="a" default />
              <SelectOption label="Beta" value="b" description="Second" />
            </StringSelect>
          </ActionRow>
          <ActionRow>
            <UserSelect customId={CustomId.unsafeSelect("c1:users")}>
              <DefaultValue id={userId} type="user" />
            </UserSelect>
          </ActionRow>
        </Container>
      </Message>
    );

    const payload = await Effect.runPromise(Ui.make(view));

    expect(payload.componentsV2).toBe(true);
    expect(payload.files).toHaveLength(1);
    expect(payload.files?.[0]?.filename).toBe("report.txt");

    const single = await Effect.runPromise(
      Ui.makeComponent(
        <ActionRow>
          <Button customId={CustomId.unsafeButton("c1:ok")} label="OK" />
        </ActionRow>,
      ),
    );

    expect(single.type).toBe(ComponentType.enums.ActionRow);
  });

  it("rejects duplicate uploaded file names", async () => {
    const dupA = { filename: "same.txt", data: new Blob(["a"]) };
    const dupB = { filename: "same.txt", data: new Blob(["b"]) };

    const exit = await Effect.runPromiseExit(
      Ui.make(
        <Message>
          <File file={dupA} />
          <File file={dupB} />
        </Message>,
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);

    if (Exit.isFailure(exit)) {
      const err = Cause.findErrorOption(exit.cause);
      expect(Option.isSome(err)).toBe(true);

      if (Option.isSome(err)) {
        expect(err.value.code).toBe("DUPLICATE_FILE_NAME");
      }
    }
  });
});
