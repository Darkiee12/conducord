import { Option, Predicate, Schema } from "effect";
import { ChannelId } from "effecord/model/channel";
import type { SelectDefaultValue } from "effecord/model/message";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";
import { CustomId } from "#custom-id/codec";
import {
  ActionRow,
  Button,
  Container,
  Message,
  Modal,
  Section,
  SelectOption,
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
import type {
  CommandTreeDraftRecord,
  DraftFieldPrimitive,
  DraftFieldValue,
  SavedDraftAttachment,
} from "./draft-store.ts";
import { isParamSatisfied } from "./modal-extract.ts";
import {
  MODAL_FIELD_LIMIT,
  modalPageCount,
  sliceModalPage,
  unwrapDraftFieldValue,
} from "./modal-wire.ts";
import type { AnyTreeParamDescriptor } from "./params.ts";
import { type FlattenedLeaf, truncateSurrogateSafe } from "./shared.ts";
import type { TreeValueRecord } from "./types.ts";

const decodeUserIdOption = Schema.decodeUnknownOption(UserId);
const decodeRoleIdOption = Schema.decodeUnknownOption(RoleId);
const decodeChannelIdOption = Schema.decodeUnknownOption(ChannelId);

type EntitySelectType = "user" | "role" | "channel";

const toSelectDefaultValues = (
  saved: DraftFieldPrimitive | undefined,
  type: EntitySelectType,
): ReadonlyArray<SelectDefaultValue> | undefined => {
  if (saved === undefined || (!Predicate.isString(saved) && !Predicate.isBigInt(saved))) {
    return undefined;
  }

  const raw = String(saved);

  switch (type) {
    case "user":
      return Option.getOrUndefined(
        Option.map(decodeUserIdOption(raw), (id): ReadonlyArray<SelectDefaultValue> => [
          { id, type: "user" },
        ]),
      );

    case "role":
      return Option.getOrUndefined(
        Option.map(decodeRoleIdOption(raw), (id): ReadonlyArray<SelectDefaultValue> => [
          { id, type: "role" },
        ]),
      );

    case "channel":
      return Option.getOrUndefined(
        Option.map(decodeChannelIdOption(raw), (id): ReadonlyArray<SelectDefaultValue> => [
          { id, type: "channel" },
        ]),
      );
  }
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

type MutableTextInputProps = Mutable<Parameters<typeof ShortInput>[0]>;

type MutableSelectOptionProps = Mutable<Parameters<typeof SelectOption>[0]>;

type MutableModalStringSelectProps = Mutable<Parameters<typeof ModalStringSelect>[0]>;

type MutableFileUploadProps = Mutable<Parameters<typeof FileUpload>[0]>;

type MutableCheckboxGroupProps = Mutable<Parameters<typeof CheckboxGroup>[0]>;

const buildStringControl = (
  param: AnyTreeParamDescriptor,
  unwrapped: DraftFieldPrimitive | undefined,
): SubNode => {
  const props: MutableTextInputProps = {
    field: param.name,
    required: param.required,
  };

  if (param.placeholder !== undefined) {
    props.placeholder = param.placeholder;
  }

  if (param.minLength !== undefined) {
    props.minLength = param.minLength;
  }

  if (param.maxLength !== undefined) {
    props.maxLength = param.maxLength;
  }

  if (Predicate.isString(unwrapped)) {
    props.value = unwrapped;
  }

  return param.multiline === true ? ParagraphInput(props) : ShortInput(props);
};

const buildNumericControl = (
  param: AnyTreeParamDescriptor,
  unwrapped: DraftFieldPrimitive | undefined,
): SubNode => {
  const props: MutableTextInputProps = {
    field: param.name,
    required: param.required,
  };

  if (param.placeholder !== undefined) {
    props.placeholder = param.placeholder;
  }

  if (Predicate.isNumber(unwrapped)) {
    props.value = String(unwrapped);
  }

  return ShortInput(props);
};

const buildChoicesControl = (
  param: AnyTreeParamDescriptor,
  unwrapped: DraftFieldPrimitive | undefined,
): SubNode => {
  const options = (param.choices ?? []).slice(0, 25).map((choice) => {
    const optProps: MutableSelectOptionProps = {
      label: truncateSurrogateSafe(choice.name, 100),
      value: choice.value,
    };

    if (choice.description !== undefined) {
      optProps.description = truncateSurrogateSafe(choice.description, 100);
    }

    if (unwrapped === choice.value) {
      optProps.default = true;
    }

    return SelectOption(optProps);
  });

  const selectProps: MutableModalStringSelectProps = {
    field: param.name,
    required: param.required,
    children: options,
  };

  if (param.placeholder !== undefined) {
    selectProps.placeholder = param.placeholder;
  }

  return ModalStringSelect(selectProps);
};

const buildBooleanControl = (
  param: AnyTreeParamDescriptor,
  unwrapped: DraftFieldPrimitive | undefined,
): SubNode => {
  if (param.checkbox === true) {
    return Predicate.isBoolean(unwrapped)
      ? Checkbox({ field: param.name, default: unwrapped })
      : Checkbox({ field: param.name });
  }

  const trueOpt =
    unwrapped === true
      ? RadioGroupOption({ label: "Yes", value: "true", default: true })
      : RadioGroupOption({ label: "Yes", value: "true" });

  const falseOpt =
    unwrapped === false
      ? RadioGroupOption({ label: "No", value: "false", default: true })
      : RadioGroupOption({ label: "No", value: "false" });

  return RadioGroup({
    field: param.name,
    required: param.required,
    children: [trueOpt, falseOpt],
  });
};

const buildAttachmentControl = (
  param: AnyTreeParamDescriptor,
  hasSavedAttachment: boolean,
): SubNode => {
  const props: MutableFileUploadProps = {
    field: param.name,
    required: hasSavedAttachment ? false : param.required,
  };

  if (param.minValues !== undefined) {
    props.minValues = param.minValues;
  }

  if (param.maxValues !== undefined) {
    props.maxValues = param.maxValues;
  }

  if (param.fileTypes !== undefined) {
    props.fileTypes = param.fileTypes;
  }

  return FileUpload(props);
};

const buildMultiChoiceControl = (
  param: AnyTreeParamDescriptor,
  unwrapped: DraftFieldPrimitive | undefined,
): SubNode => {
  const selectedStrings: Array<string> = [];

  if (Array.isArray(unwrapped)) {
    for (const item of unwrapped) {
      if (Predicate.isString(item)) {
        selectedStrings.push(item);
      }
    }
  }

  const selectedSet = new Set(selectedStrings);

  const options = (param.choices ?? []).slice(0, 10).map((choice) => {
    const optProps: MutableSelectOptionProps = {
      label: truncateSurrogateSafe(choice.name, 100),
      value: choice.value,
    };

    if (choice.description !== undefined) {
      optProps.description = truncateSurrogateSafe(choice.description, 100);
    }

    if (selectedSet.has(choice.value)) {
      optProps.default = true;
    }

    return CheckboxGroupOption(optProps);
  });

  const props: MutableCheckboxGroupProps = {
    field: param.name,
    required: param.required,
    children: options,
  };

  if (param.minValues !== undefined) {
    props.minValues = param.minValues;
  }

  if (param.maxValues !== undefined) {
    props.maxValues = param.maxValues;
  }

  return CheckboxGroup(props);
};

const buildModalControlForParam = (
  param: AnyTreeParamDescriptor,
  savedValue: DraftFieldValue | undefined,
  hasSavedAttachment: boolean,
): SubNode => {
  const unwrapped = unwrapDraftFieldValue(savedValue);

  switch (param.kind) {
    case "string":
      return buildStringControl(param, unwrapped);

    case "integer":
    case "number":
      return buildNumericControl(param, unwrapped);

    case "choices":
      return buildChoicesControl(param, unwrapped);

    case "boolean":
      return buildBooleanControl(param, unwrapped);

    case "user": {
      const defaults = toSelectDefaultValues(unwrapped, "user");

      return defaults !== undefined
        ? ModalUserSelect({ field: param.name, required: param.required, defaultValues: defaults })
        : ModalUserSelect({ field: param.name, required: param.required });
    }

    case "role": {
      const defaults = toSelectDefaultValues(unwrapped, "role");

      return defaults !== undefined
        ? ModalRoleSelect({ field: param.name, required: param.required, defaultValues: defaults })
        : ModalRoleSelect({ field: param.name, required: param.required });
    }

    case "channel": {
      const defaults = toSelectDefaultValues(unwrapped, "channel");

      return defaults !== undefined
        ? ModalChannelSelect({
            field: param.name,
            required: param.required,
            defaultValues: defaults,
          })
        : ModalChannelSelect({ field: param.name, required: param.required });
    }

    case "mentionable":
      return ModalMentionableSelect({ field: param.name, required: param.required });

    case "attachment":
      return buildAttachmentControl(param, hasSavedAttachment);

    case "color":
      return Predicate.isNumber(unwrapped)
        ? ColorPicker({ field: param.name, required: param.required, default: unwrapped })
        : ColorPicker({ field: param.name, required: param.required });

    case "multiChoice":
      return buildMultiChoiceControl(param, unwrapped);
  }
};

export const buildModalUiForParams = (
  customId: string,
  title: string,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
  savedFields: TreeValueRecord = {},
  savedAttachments: Readonly<Record<string, ReadonlyArray<SavedDraftAttachment>>> = {},
): UiNode =>
  Modal({
    customId: CustomId.unsafeModal(customId),
    title: truncateSurrogateSafe(title, 45),
    children: params.slice(0, MODAL_FIELD_LIMIT).map((param) =>
      Label({
        label: truncateSurrogateSafe(param.name, 45),
        description: truncateSurrogateSafe(param.description, 100),
        children: buildModalControlForParam(
          param,
          savedFields[param.name],
          (savedAttachments[param.name]?.length ?? 0) > 0,
        ),
      }),
    ),
  });

export const buildWizardCardUi = <E, R, AckR, AutoR>(
  leaf: FlattenedLeaf<E, R, AckR, AutoR>,
  draft: CommandTreeDraftRecord,
  sectionButtonIds: ReadonlyArray<string>,
  submitCustomId: string,
  cancelCustomId: string,
  clearFileCustomIdFor: (paramName: string) => string,
  ephemeral: boolean,
  errorNotice: Option.Option<string>,
): UiNode => {
  const params = leaf.node.params;
  const pageCount = modalPageCount(params.length);
  const missingNames: Array<string> = [];
  const sectionButtons: Array<UiNode> = [];

  for (let page = 0; page < pageCount; page += 1) {
    const slice = sliceModalPage(params, page);
    const missingInPage = slice.filter((p) => !isParamSatisfied(p, draft));

    for (const m of missingInPage) {
      missingNames.push(m.name);
    }

    const start = page * MODAL_FIELD_LIMIT + 1;
    const end = page * MODAL_FIELD_LIMIT + slice.length;

    const label =
      missingInPage.length === 0
        ? `${String(start)}–${String(end)}`
        : `${String(start)}–${String(end)} (${String(missingInPage.length)} required)`;

    sectionButtons.push(
      Button({
        customId: CustomId.unsafeButton(sectionButtonIds[page] ?? ""),
        label,
        style: missingInPage.length === 0 ? "success" : "secondary",
      }),
    );
  }

  const cardChildren: Array<UiNode> = [
    TextDisplay({
      children: `**${leaf.path}** — ${leaf.node.description}`,
    }),
  ];

  if (Option.isSome(errorNotice)) {
    cardChildren.push(TextDisplay({ children: errorNotice.value }));
  }

  if (missingNames.length > 0) {
    cardChildren.push(TextDisplay({ children: `Missing required: ${missingNames.join(", ")}` }));
  }

  for (const param of params) {
    if (param.kind !== "attachment") {
      continue;
    }

    const saved = draft.attachments[param.name];

    if (saved !== undefined && saved.length > 0) {
      const names = saved.map((a) => a.filename).join(", ");

      cardChildren.push(
        Section({
          accessory: Button({
            customId: CustomId.unsafeButton(clearFileCustomIdFor(param.name)),
            label: "Clear file",
            style: "secondary",
          }),
          children: [TextDisplay({ children: `**${param.name}**: ${names}` })],
        }),
      );
    }
  }

  for (let i = 0; i < sectionButtons.length; i += MODAL_FIELD_LIMIT) {
    cardChildren.push(ActionRow({ children: sectionButtons.slice(i, i + MODAL_FIELD_LIMIT) }));
  }

  cardChildren.push(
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
  );

  return Message({
    ephemeral,
    children: [Container({ children: cardChildren })],
  });
};
