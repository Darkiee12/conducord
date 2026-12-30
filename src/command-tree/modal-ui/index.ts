import { Array as Arr, Option, Record as Rec } from "effect";
import type { SelectDefaultValue } from "effecord/model/message";
import { CustomId } from "#custom-id/codec";
import {
  ActionRow,
  Button,
  Container,
  Message,
  Modal,
  Section,
  SelectOption,
  StringSelect,
  TextDisplay,
} from "#ui/components";
import {
  Checkbox,
  CheckboxGroup,
  CheckboxGroupOption,
  ColorPicker,
  FileUpload,
  Label,
  ModalChannelSelect,
  ModalMentionableSelect,
  ModalRoleSelect,
  ModalStringSelect,
  ModalUserSelect,
  ParagraphInput,
  RadioGroup,
  RadioGroupOption,
  ShortInput,
} from "#ui/modal";
import type { SubNode, UiNode } from "#ui/nodes";
import {
  type DraftAttachmentRecord,
  isParamSatisfied,
  readDraftPrimitive,
} from "#command-tree/draft/index";
import type { AnyTreeParamDescriptor } from "#command-tree/params/index";
import type { TreeValueRecord } from "#command-tree/types";
import {
  MODAL_FIELD_LIMIT,
  modalPageCount,
  sliceModalPage,
  truncateSurrogateSafe,
} from "#command-tree/util";
import {
  type ActionSelectMenuUiOptions,
  type EntitySelectKind,
  ModalControlModel,
  type SelectChoiceModel,
  type WizardCardUiOptions,
  toModalControlModel,
} from "./model.ts";

export * from "./model.ts";

const renderChoiceOption = (choice: SelectChoiceModel) => {
  const base = Option.match(choice.description, {
    onNone: () => ({ label: choice.label, value: choice.value }),
    onSome: (description) => ({ label: choice.label, value: choice.value, description }),
  });

  return choice.isDefault ? { ...base, default: true } : base;
};

const entitySelectRenderers: Readonly<
  Record<
    EntitySelectKind,
    (
      field: string,
      required: boolean,
      defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>,
    ) => SubNode
  >
> = {
  user: (field, required, defaultValues) =>
    Option.match(defaultValues, {
      onNone: () => ModalUserSelect({ field, required }),
      onSome: (values) => ModalUserSelect({ field, required, defaultValues: values }),
    }),
  role: (field, required, defaultValues) =>
    Option.match(defaultValues, {
      onNone: () => ModalRoleSelect({ field, required }),
      onSome: (values) => ModalRoleSelect({ field, required, defaultValues: values }),
    }),
  channel: (field, required, defaultValues) =>
    Option.match(defaultValues, {
      onNone: () => ModalChannelSelect({ field, required }),
      onSome: (values) => ModalChannelSelect({ field, required, defaultValues: values }),
    }),
};

const renderModalControl = (model: ModalControlModel): SubNode =>
  ModalControlModel.$match(model, {
    TextInput: (input) => {
      const props = {
        field: input.field,
        required: input.required,
        ...Option.match(input.placeholder, {
          onNone: () => ({}),
          onSome: (placeholder) => ({ placeholder }),
        }),
        ...Option.match(input.minLength, {
          onNone: () => ({}),
          onSome: (minLength) => ({ minLength }),
        }),
        ...Option.match(input.maxLength, {
          onNone: () => ({}),
          onSome: (maxLength) => ({ maxLength }),
        }),
        ...Option.match(input.value, {
          onNone: () => ({}),
          onSome: (value) => ({ value }),
        }),
      };

      return input.multiline ? ParagraphInput(props) : ShortInput(props);
    },

    StringSelect: (select) =>
      ModalStringSelect({
        field: select.field,
        required: select.required,
        children: select.choices.map((choice) => SelectOption(renderChoiceOption(choice))),
        ...Option.match(select.placeholder, {
          onNone: () => ({}),
          onSome: (placeholder) => ({ placeholder }),
        }),
      }),

    Checkbox: (checkbox) =>
      Option.match(checkbox.defaultValue, {
        onNone: () => Checkbox({ field: checkbox.field }),
        onSome: (value) => Checkbox({ field: checkbox.field, default: value }),
      }),

    RadioGroup: (radio) => {
      const trueOpt = Option.match(radio.selected, {
        onNone: () => RadioGroupOption({ label: "Yes", value: "true" }),
        onSome: (value) =>
          value
            ? RadioGroupOption({ label: "Yes", value: "true", default: true })
            : RadioGroupOption({ label: "Yes", value: "true" }),
      });

      const falseOpt = Option.match(radio.selected, {
        onNone: () => RadioGroupOption({ label: "No", value: "false" }),
        onSome: (value) =>
          value
            ? RadioGroupOption({ label: "No", value: "false" })
            : RadioGroupOption({ label: "No", value: "false", default: true }),
      });

      return RadioGroup({
        field: radio.field,
        required: radio.required,
        children: [trueOpt, falseOpt],
      });
    },

    EntitySelect: (entity) =>
      entitySelectRenderers[entity.kind](entity.field, entity.required, entity.defaultValues),

    MentionableSelect: (mentionable) =>
      ModalMentionableSelect({
        field: mentionable.field,
        required: mentionable.required,
      }),

    FileUpload: (upload) =>
      FileUpload({
        field: upload.field,
        required: upload.required,
        ...Option.match(upload.minValues, {
          onNone: () => ({}),
          onSome: (minValues) => ({ minValues }),
        }),
        ...Option.match(upload.maxValues, {
          onNone: () => ({}),
          onSome: (maxValues) => ({ maxValues }),
        }),
        ...Option.match(upload.fileTypes, {
          onNone: () => ({}),
          onSome: (fileTypes) => ({ fileTypes }),
        }),
      }),

    ColorPicker: (picker) =>
      Option.match(picker.defaultValue, {
        onNone: () => ColorPicker({ field: picker.field, required: picker.required }),
        onSome: (value) =>
          ColorPicker({ field: picker.field, required: picker.required, default: value }),
      }),

    CheckboxGroup: (group) =>
      CheckboxGroup({
        field: group.field,
        required: group.required,
        children: group.choices.map((choice) => CheckboxGroupOption(renderChoiceOption(choice))),
        ...Option.match(group.minValues, {
          onNone: () => ({}),
          onSome: (minValues) => ({ minValues }),
        }),
        ...Option.match(group.maxValues, {
          onNone: () => ({}),
          onSome: (maxValues) => ({ maxValues }),
        }),
      }),
  });

export interface PrecompiledStaticModal {
  readonly title: string;
  readonly children: ReadonlyArray<UiNode>;
}

export interface PrecompiledWizardField {
  readonly param: AnyTreeParamDescriptor;
  readonly label: string;
  readonly description: string;
}

export interface PrecompiledWizardPage {
  readonly title: string;
  readonly params: ReadonlyArray<AnyTreeParamDescriptor>;
  readonly fields: ReadonlyArray<PrecompiledWizardField>;
}

export const compileStaticParamModal = (
  title: string,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
): PrecompiledStaticModal => ({
  title: truncateSurrogateSafe(title, 45),
  children: params.slice(0, MODAL_FIELD_LIMIT).map((param) =>
    Label({
      label: truncateSurrogateSafe(param.name, 45),
      description: truncateSurrogateSafe(param.description, 100),
      children: renderModalControl(toModalControlModel(param, Option.none(), false)),
    }),
  ),
});

export const instantiateStaticParamModal = (
  customId: string,
  compiled: PrecompiledStaticModal,
): UiNode =>
  Modal({
    customId: CustomId.unsafeModal(customId),
    title: compiled.title,
    children: compiled.children,
  });

export const compileWizardPages = (
  leafPath: string,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
): ReadonlyArray<PrecompiledWizardPage> => {
  const pageCount = modalPageCount(params.length);

  return Arr.makeBy(pageCount, (page) => {
    const slice = sliceModalPage(params, page);

    return {
      title: truncateSurrogateSafe(`${leafPath} (${String(page + 1)} of ${String(pageCount)})`, 45),
      params: slice,
      fields: slice.map((param) => ({
        param,
        label: truncateSurrogateSafe(param.name, 45),
        description: truncateSurrogateSafe(param.description, 100),
      })),
    };
  });
};

export const instantiateWizardPageModal = (
  customId: string,
  page: PrecompiledWizardPage,
  savedFields: TreeValueRecord,
  savedAttachments: DraftAttachmentRecord,
): UiNode =>
  Modal({
    customId: CustomId.unsafeModal(customId),
    title: page.title,
    children: page.fields.map((field) =>
      Label({
        label: field.label,
        description: field.description,
        children: renderModalControl(
          toModalControlModel(
            field.param,
            readDraftPrimitive(savedFields, field.param.name),
            Option.match(Rec.get(savedAttachments, field.param.name), {
              onNone: () => false,
              onSome: (items) => items.length > 0,
            }),
          ),
        ),
      }),
    ),
  });

export const buildParamModalUi = (
  customId: string,
  title: string,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
  savedFields: TreeValueRecord = {},
  savedAttachments: DraftAttachmentRecord = {},
): UiNode =>
  Modal({
    customId: CustomId.unsafeModal(customId),
    title: truncateSurrogateSafe(title, 45),
    children: params.slice(0, MODAL_FIELD_LIMIT).map((param) =>
      Label({
        label: truncateSurrogateSafe(param.name, 45),
        description: truncateSurrogateSafe(param.description, 100),
        children: renderModalControl(
          toModalControlModel(
            param,
            readDraftPrimitive(savedFields, param.name),
            Option.match(Rec.get(savedAttachments, param.name), {
              onNone: () => false,
              onSome: (items) => items.length > 0,
            }),
          ),
        ),
      }),
    ),
  });

export const buildWizardCardUi = <E, R, AckR, AutoR>(
  options: WizardCardUiOptions<E, R, AckR, AutoR>,
): UiNode => {
  const {
    leaf,
    draft,
    sectionButtonIds,
    submitCustomId,
    cancelCustomId,
    clearFileCustomIds,
    ephemeral,
    errorNotice,
  } = options;

  const params = leaf.node.params;
  const pageCount = modalPageCount(params.length);

  const pages = Arr.makeBy(pageCount, (page) => {
    const slice = sliceModalPage(params, page);
    const missingInPage = slice.filter((param) => !isParamSatisfied(param, draft));
    const start = page * MODAL_FIELD_LIMIT + 1;
    const end = page * MODAL_FIELD_LIMIT + slice.length;

    const label =
      missingInPage.length === 0
        ? `${String(start)}–${String(end)}`
        : `${String(start)}–${String(end)} (${String(missingInPage.length)} required)`;

    return {
      missingNames: missingInPage.map((param) => param.name),
      button: Button({
        customId: CustomId.unsafeButton(sectionButtonIds[page] ?? ""),
        label,
        style: missingInPage.length === 0 ? "success" : "secondary",
      }),
    };
  });

  const missingNames = pages.flatMap((page) => page.missingNames);
  const sectionButtons = pages.map((page) => page.button);

  const sectionRows = Arr.makeBy(Math.ceil(sectionButtons.length / MODAL_FIELD_LIMIT), (rowIdx) =>
    ActionRow({
      children: sectionButtons.slice(rowIdx * MODAL_FIELD_LIMIT, (rowIdx + 1) * MODAL_FIELD_LIMIT),
    }),
  );

  const attachmentSections: ReadonlyArray<UiNode> = params.flatMap((param) => {
    if (param.kind !== "attachment") {
      return [];
    }

    return Option.match(Rec.get(draft.attachments, param.name), {
      onNone: () => [],
      onSome: (saved) =>
        saved.length > 0
          ? [
              Section({
                accessory: Button({
                  customId: CustomId.unsafeButton(clearFileCustomIds.get(param.name) ?? ""),
                  label: "Clear file",
                  style: "secondary",
                }),
                children: [
                  TextDisplay({
                    children: `**${param.name}**: ${saved.map((item) => item.filename).join(", ")}`,
                  }),
                ],
              }),
            ]
          : [],
    });
  });

  const cardChildren: ReadonlyArray<UiNode> = [
    TextDisplay({
      children: `**${leaf.path}** — ${leaf.node.description}`,
    }),
    ...Option.match(errorNotice, {
      onNone: () => [],
      onSome: (notice) => [TextDisplay({ children: notice })],
    }),
    ...(missingNames.length > 0
      ? [TextDisplay({ children: `Missing required: ${missingNames.join(", ")}` })]
      : []),
    ...attachmentSections,
    ...sectionRows,
    ActionRow({
      children: [
        Button({
          customId: CustomId.unsafeButton(submitCustomId),
          label: truncateSurrogateSafe(`Run ${leaf.path}`, 80),
          style: "primary",
          disabled: missingNames.length > 0,
        }),
        Button({
          customId: CustomId.unsafeButton(cancelCustomId),
          label: "Cancel",
          style: "danger",
        }),
      ],
    }),
  ];

  return Message({
    ephemeral,
    children: [Container({ children: cardChildren })],
  });
};

export const buildActionSelectMenuUi = (options: ActionSelectMenuUiOptions): UiNode => {
  const selectRow = ActionRow({
    children: [
      StringSelect({
        customId: CustomId.unsafeSelect<"string">(options.customId),
        placeholder: options.placeholder,
        children: options.options.map((option) =>
          SelectOption({
            label: option.label,
            value: option.value,
            description: option.description,
          }),
        ),
      }),
    ],
  });

  const body =
    options.renderMenu !== undefined
      ? options.renderMenu(selectRow)
      : Container({
          children: [TextDisplay({ children: options.header }), selectRow],
        });

  return Message({
    ephemeral: options.ephemeral,
    children: [body],
  });
};
