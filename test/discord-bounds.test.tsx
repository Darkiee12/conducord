import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Option } from "effect";
import { CustomId, type UiValidationError } from "../src/index";
import {
  ActionRow,
  Button,
  CheckboxGroup,
  CheckboxGroupOption,
  Container,
  Embed,
  EmbedDescription,
  EmbedField,
  File,
  Label,
  MediaGallery,
  MediaGalleryItem,
  Message,
  Modal,
  ModalStringSelect,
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
  Ui,
} from "../src/ui/index";

const expectUiFailure = async <A,>(effect: Effect.Effect<A, UiValidationError>): Promise<void> => {
  const exit = await Effect.runPromiseExit(effect);
  expect(Exit.isFailure(exit)).toBe(true);
};

describe("Discord runtime underflow and overflow bounds", () => {
  it("rejects underflow across ActionRow, Section, Container, MediaGallery, StringSelect, Modal, CheckboxGroup, RadioGroup, and Poll", async () => {
    await expectUiFailure(Ui.make(<ActionRow />));

    await expectUiFailure(
      Ui.make(<Section accessory={Thumbnail({ url: "https://example.com/a.png" })} />),
    );

    await expectUiFailure(Ui.make(<Container />));
    await expectUiFailure(Ui.make(<MediaGallery>{false}</MediaGallery>));
    await expectUiFailure(Ui.make(<MediaGallery items={[]} />));

    await expectUiFailure(
      Ui.make(
        <ActionRow>
          <StringSelect customId={CustomId.unsafeSelect("c1:empty")} options={[]} />
        </ActionRow>,
      ),
    );

    await expectUiFailure(
      Ui.makeModal(<Modal customId={CustomId.unsafeModal("c1:empty-modal")} title="Empty" />),
    );

    await expectUiFailure(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:empty-cg")} title="Empty CG">
          <Label label="Choices">
            <CheckboxGroup field="cg" options={[]} />
          </Label>
        </Modal>,
      ),
    );

    await expectUiFailure(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:one-rg")} title="One Radio">
          <Label label="Choice">
            <RadioGroup field="rg">
              <RadioGroupOption label="Only one" value="1" />
            </RadioGroup>
          </Label>
        </Modal>,
      ),
    );

    await expectUiFailure(
      Ui.makePoll(
        <Poll>
          <PollQuestion text="No answers?" />
        </Poll>,
      ),
    );

    await expectUiFailure(
      Ui.makePoll(
        <Poll>
          <PollAnswer text="No question" />
        </Poll>,
      ),
    );
  });

  it("rejects overflow across ActionRow, Section, Container, MediaGallery, StringSelect, Modal, CheckboxGroup, RadioGroup, V2 40-cap, Embed, Poll, and File", async () => {
    await expectUiFailure(
      Ui.make(
        <ActionRow>
          {Array.from({ length: 6 }, (_, i) => (
            <Button customId={CustomId.unsafeButton(`c1:b${String(i)}`)} label={`B${String(i)}`} />
          ))}
        </ActionRow>,
      ),
    );

    await expectUiFailure(
      Ui.make(
        <Section accessory={Thumbnail({ url: "https://example.com/a.png" })}>
          <TextDisplay>1</TextDisplay>
          <TextDisplay>2</TextDisplay>
          <TextDisplay>3</TextDisplay>
          <TextDisplay>4</TextDisplay>
        </Section>,
      ),
    );

    await expectUiFailure(
      Ui.make(
        <Container>
          {Array.from({ length: 11 }, (_, i) => (
            <TextDisplay>{`Line ${String(i)}`}</TextDisplay>
          ))}
        </Container>,
      ),
    );

    await expectUiFailure(
      Ui.make(
        <MediaGallery>
          {Array.from({ length: 11 }, (_, i) => (
            <MediaGalleryItem url={`https://example.com/${String(i)}.png`} />
          ))}
        </MediaGallery>,
      ),
    );

    await expectUiFailure(
      Ui.make(
        <ActionRow>
          <StringSelect customId={CustomId.unsafeSelect("c1:s26")}>
            {Array.from({ length: 26 }, (_, i) => (
              <SelectOption label={`Opt ${String(i)}`} value={`v${String(i)}`} />
            ))}
          </StringSelect>
        </ActionRow>,
      ),
    );

    await expectUiFailure(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:m6")} title="Too Many">
          {Array.from({ length: 6 }, (_, i) => (
            <Label label={`Field ${String(i)}`}>
              <ShortInput field={`f${String(i)}`} />
            </Label>
          ))}
        </Modal>,
      ),
    );

    await expectUiFailure(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:cg11")} title="CG 11">
          <Label label="Choices">
            <CheckboxGroup field="cg">
              {Array.from({ length: 11 }, (_, i) => (
                <CheckboxGroupOption label={`C${String(i)}`} value={`c${String(i)}`} />
              ))}
            </CheckboxGroup>
          </Label>
        </Modal>,
      ),
    );

    await expectUiFailure(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:rg11")} title="RG 11">
          <Label label="Choice">
            <RadioGroup field="rg">
              {Array.from({ length: 11 }, (_, i) => (
                <RadioGroupOption label={`R${String(i)}`} value={`r${String(i)}`} />
              ))}
            </RadioGroup>
          </Label>
        </Modal>,
      ),
    );

    await expectUiFailure(
      Ui.make(
        <Message>
          {Array.from({ length: 41 }, () => (
            <Separator />
          ))}
        </Message>,
      ),
    );

    await expectUiFailure(
      Ui.make(
        <Message>
          {Array.from({ length: 11 }, (_, i) => (
            <Embed title={`E${String(i)}`}>
              <EmbedDescription>Body</EmbedDescription>
            </Embed>
          ))}
        </Message>,
      ),
    );

    await expectUiFailure(
      Ui.makeEmbed(
        <Embed title="Fields 26">
          {Array.from({ length: 26 }, (_, i) => (
            <EmbedField name={`N${String(i)}`}>V</EmbedField>
          ))}
        </Embed>,
      ),
    );

    await expectUiFailure(
      Ui.makePoll(
        <Poll>
          <PollQuestion text="Too many answers?" />
          {Array.from({ length: 11 }, (_, i) => (
            <PollAnswer text={`A${String(i)}`} />
          ))}
        </Poll>,
      ),
    );

    await expectUiFailure(
      Ui.make(
        <Message>
          {Array.from({ length: 11 }, (_, i) => (
            <File file={{ filename: `f${String(i)}.txt`, data: new Blob(["x"]) }} />
          ))}
        </Message>,
      ),
    );
  });

  it("accepts exact Discord boundary counts (min and max)", async () => {
    const v2 = await Effect.runPromise(
      Ui.make(
        <Message>
          <Container>
            <Section accessory={Thumbnail({ url: "https://example.com/a.png" })}>
              <TextDisplay>1</TextDisplay>
              <TextDisplay>2</TextDisplay>
              <TextDisplay>3</TextDisplay>
            </Section>
            <MediaGallery>
              {Array.from({ length: 10 }, (_, i) => (
                <MediaGalleryItem url={`https://example.com/${String(i)}.png`} />
              ))}
            </MediaGallery>
            <ActionRow>
              <StringSelect customId={CustomId.unsafeSelect("c1:s25")}>
                {Array.from({ length: 25 }, (_, i) => (
                  <SelectOption label={`Opt ${String(i)}`} value={`v${String(i)}`} />
                ))}
              </StringSelect>
            </ActionRow>
            <Separator />
            <Separator />
            <Separator />
            <Separator />
            <Separator />
            <Separator />
            <Separator />
          </Container>
        </Message>,
      ),
    );

    expect(v2.componentsV2).toBe(true);

    const modal = await Effect.runPromise(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:m5")} title="Exact 5">
          <Label label="CG 10">
            <CheckboxGroup field="cg">
              {Array.from({ length: 10 }, (_, i) => (
                <CheckboxGroupOption label={`C${String(i)}`} value={`c${String(i)}`} />
              ))}
            </CheckboxGroup>
          </Label>
          <Label label="RG 2">
            <RadioGroup field="rg2">
              <RadioGroupOption label="Yes" value="y" />
              <RadioGroupOption label="No" value="n" />
            </RadioGroup>
          </Label>
          <Label label="RG 10">
            <RadioGroup field="rg10">
              {Array.from({ length: 10 }, (_, i) => (
                <RadioGroupOption label={`R${String(i)}`} value={`r${String(i)}`} />
              ))}
            </RadioGroup>
          </Label>
          <TextDisplay>Footer 1</TextDisplay>
          <TextDisplay>Footer 2</TextDisplay>
        </Modal>,
      ),
    );

    expect(modal.components).toHaveLength(5);

    const embed = await Effect.runPromise(
      Ui.makeEmbed(
        <Embed title="Exact 25">
          {Array.from({ length: 25 }, (_, i) => (
            <EmbedField name={`N${String(i)}`}>V</EmbedField>
          ))}
        </Embed>,
      ),
    );

    expect(embed.fields).toHaveLength(25);

    const poll = await Effect.runPromise(
      Ui.makePoll(
        <Poll>
          <PollQuestion text="Exact 10?" />
          {Array.from({ length: 10 }, (_, i) => (
            <PollAnswer text={`A${String(i)}`} />
          ))}
        </Poll>,
      ),
    );

    expect(poll.answers).toHaveLength(10);
  });

  it("rejects duplicate option values across StringSelect, ModalStringSelect, CheckboxGroup, and RadioGroup, and multiple RadioGroup defaults", async () => {
    const expectCode = async (
      effect: Effect.Effect<unknown, UiValidationError>,
      expectedCode: UiValidationError["code"],
    ): Promise<void> => {
      const exit = await Effect.runPromiseExit(effect);
      expect(Exit.isFailure(exit)).toBe(true);

      if (Exit.isFailure(exit)) {
        const err = Cause.findErrorOption(exit.cause);
        expect(Option.isSome(err) ? err.value.code : undefined).toBe(expectedCode);
      }
    };

    await expectCode(
      Ui.make(
        <ActionRow>
          <StringSelect customId={CustomId.unsafeSelect("c1:dup-str")}>
            <SelectOption label="One" value="same" />
            <SelectOption label="Two" value="same" />
          </StringSelect>
        </ActionRow>,
      ),
      "DUPLICATE_OPTION_VALUE",
    );

    await expectCode(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:dup-ms")} title="Dup Select">
          <Label label="Pick">
            <ModalStringSelect field="pick">
              <SelectOption label="A" value="dup" />
              <SelectOption label="B" value="dup" />
            </ModalStringSelect>
          </Label>
        </Modal>,
      ),
      "DUPLICATE_OPTION_VALUE",
    );

    await expectCode(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:dup-cg")} title="Dup CG">
          <Label label="Checks">
            <CheckboxGroup field="cg">
              <CheckboxGroupOption label="A" value="x" />
              <CheckboxGroupOption label="B" value="x" />
            </CheckboxGroup>
          </Label>
        </Modal>,
      ),
      "DUPLICATE_OPTION_VALUE",
    );

    await expectCode(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:dup-rg")} title="Dup RG">
          <Label label="Radio">
            <RadioGroup field="rg">
              <RadioGroupOption label="A" value="r" />
              <RadioGroupOption label="B" value="r" />
            </RadioGroup>
          </Label>
        </Modal>,
      ),
      "DUPLICATE_OPTION_VALUE",
    );

    await expectCode(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:rg-2def")} title="Two Defaults">
          <Label label="Radio">
            <RadioGroup field="rg">
              <RadioGroupOption label="A" value="a" default />
              <RadioGroupOption label="B" value="b" default />
            </RadioGroup>
          </Label>
        </Modal>,
      ),
      "BUILDER_VALIDATION",
    );
  });
});
