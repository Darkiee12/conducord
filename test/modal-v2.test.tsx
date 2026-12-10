import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { ComponentType } from "effecord/model/message";
import { Action, CustomId, ModalField } from "../src/index";
import {
  Checkbox,
  CheckboxGroup,
  CheckboxGroupOption,
  FileUpload,
  Label,
  Modal,
  ModalChannelSelect,
  ModalMentionableSelect,
  ModalRoleSelect,
  ModalStringSelect,
  ModalUserSelect,
  ParagraphInput,
  RadioGroup,
  RadioGroupOption,
  SelectOption,
  ShortInput,
  TextDisplay,
  Ui,
} from "../src/ui/index";

describe("Modal V2 controls, Label, and typed ModalField round-trip", () => {
  it("compiles Modal V2 JSX trees with Label and all 11 controls via Ui.makeModal", async () => {
    const form = Action.modal({
      id: "incident",
      fields: {
        title: ModalField.text(),
        notes: ModalField.text({ required: false }),
        severity: ModalField.stringSelect(),
        assignee: ModalField.userSelect(),
        role: ModalField.roleSelect(),
        channel: ModalField.channelSelect(),
        mention: ModalField.mentionableSelect(),
        evidence: ModalField.fileUpload(),
        urgent: ModalField.checkbox(),
        tags: ModalField.checkboxGroup(),
        environment: ModalField.radio(),
      },
      handler: ({ fields }) => {
        const title: string = fields.title;
        const urgent: boolean = fields.urgent;
        expect(title).toBeDefined();
        expect(urgent).toBeDefined();

        return Effect.void;
      },
    });

    const modalOne = await Effect.runPromise(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:incident-1")} title="Incident Part 1">
          <TextDisplay>Fill out the incident fields below.</TextDisplay>
          <Label label="Title">
            <ShortInput field={form.fields.title} required />
          </Label>
          <Label label="Notes" description="Detailed timeline">
            <ParagraphInput field={form.fields.notes} />
          </Label>
          <Label label="Severity">
            <ModalStringSelect field={form.fields.severity}>
              <SelectOption label="High" value="high" />
              <SelectOption label="Low" value="low" />
            </ModalStringSelect>
          </Label>
          <Label label="Assignee">
            <ModalUserSelect field={form.fields.assignee} />
          </Label>
        </Modal>,
      ),
    );

    expect(modalOne.title).toBe("Incident Part 1");
    expect(modalOne.components).toHaveLength(5);
    expect(modalOne.components[0]?.type).toBe(ComponentType.enums.TextDisplay);
    expect(modalOne.components[1]?.type).toBe(ComponentType.enums.Label);

    const modalTwo = await Effect.runPromise(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:incident-2")} title="Incident Part 2">
          <Label label="Role">
            <ModalRoleSelect field={form.fields.role} />
          </Label>
          <Label label="Channel">
            <ModalChannelSelect field={form.fields.channel} />
          </Label>
          <Label label="Mention">
            <ModalMentionableSelect field={form.fields.mention} />
          </Label>
          <Label label="Evidence">
            <FileUpload field={form.fields.evidence} maxValues={3} />
          </Label>
        </Modal>,
      ),
    );

    expect(modalTwo.components).toHaveLength(4);

    const modalThree = await Effect.runPromise(
      Ui.makeModal(
        <Modal customId={CustomId.unsafeModal("c1:incident-3")} title="Incident Part 3">
          <Label label="Urgent">
            <Checkbox field={form.fields.urgent} default />
          </Label>
          <Label label="Tags">
            <CheckboxGroup field={form.fields.tags}>
              <CheckboxGroupOption label="Backend" value="be" />
              <CheckboxGroupOption label="Edge" value="edge" />
            </CheckboxGroup>
          </Label>
          <Label label="Environment">
            <RadioGroup field={form.fields.environment}>
              <RadioGroupOption label="Prod" value="prod" />
              <RadioGroupOption label="Staging" value="staging" />
            </RadioGroup>
          </Label>
        </Modal>,
      ),
    );

    expect(modalThree.components).toHaveLength(3);
  });

  it("preserves legacy v0.4.0 string-array modal field handles", () => {
    const legacy = Action.modal({
      id: "legacy",
      fields: ["reason"] as const,
      handler: ({ fields }) => {
        const value: string = fields.reason;
        expect(value).toBeDefined();

        return Effect.void;
      },
    });

    expect(legacy.fields.reason).toBe("reason");
  });
});
