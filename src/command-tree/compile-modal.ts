import { Effect, HashMap, Option, Predicate, Result, Schema } from "effect";
import type { ModalFields } from "effecord/interactions";
import { ChannelId } from "effecord/model/channel";
import type {
  ApplicationCommandOptionChoice,
  ModalSubmitInteraction,
} from "effecord/model/interaction";
import type { Attachment, SelectDefaultValue } from "effecord/model/message";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";
import { Action, type ActionRouteDefinition } from "#bot/action";
import { buildDynamicSubcommandRoute } from "#bot/command/leaf";
import type { LeafCommandRouteDefinition } from "#bot/command/types";
import { Guards } from "#bot/guards";
import { Invocation } from "#bot/invocation";
import type { AnyMiddleware } from "#bot/middleware";
import {
  CommandOption,
  type AnyCommandOptionDescriptor,
  type CommandOptionsSchema,
  type InferAutocompleteOptions,
  type InferCommandOptions,
} from "#bot/options";
import type { AckPolicy, AllResponders } from "#bot/primitives";
import { InitialResponder, UpdateResponder } from "#bot/responders";
import { CustomId, decodeSnowflakeBase62, encodeSnowflakeBase62 } from "#custom-id/codec";
import type { AckPolicyViolationError, GuardError, UiValidationError } from "#errors";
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
  COMMAND_TREE_DRAFT_TTL_MS,
  type CommandTreeDraftRecord,
  CommandTreeDraftStore,
  type DraftFieldPrimitive,
  type DraftFieldValue,
  type SavedDraftAttachment,
  buildDraftKey,
  createWizardId,
  toSavedDraftAttachment,
} from "./draft-store.ts";
import {
  type AnyTreeParamDescriptor,
  type AnyTreeSharedDescriptor,
  TreeParamError,
  decodeCompactSharedValue,
  decodeInlineParamValue,
  encodeCompactSharedValue,
  expectedLabelForParam,
} from "./params.ts";
import {
  type FlattenedLeaf,
  MAX_AUTOCOMPLETE_CHOICES,
  dispatchParamError,
  evaluateFilterableVisibility,
  executeLeafWithMiddleware,
  extractSharedValuesFromSlash,
  flattenBranchLeaves,
  formatTreeParamErrorMessage,
  toCommandOptionDescriptor,
  truncateChoice,
  truncateSurrogateSafe,
  truncateTailPreserving,
} from "./shared.ts";
import type { AnyCommandTreeBranchNode, TreeValueRecord } from "./types.ts";

const PAGE_SIZE = 25;
const MODAL_FIELD_LIMIT = 5;

const decodeUserIdOption = Schema.decodeUnknownOption(UserId);
const decodeRoleIdOption = Schema.decodeUnknownOption(RoleId);
const decodeChannelIdOption = Schema.decodeUnknownOption(ChannelId);

export type ModalBranchError<E> = E | GuardError | AckPolicyViolationError | UiValidationError;

export interface CompiledModalBranch<E, R, AckR, AutoR> {
  readonly subcommand: LeafCommandRouteDefinition<
    ModalBranchError<E>,
    Exclude<R, AllResponders>,
    AckR,
    AutoR | R
  >;
  readonly actions: ReadonlyArray<
    ActionRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders>, never, AckR>
  >;
}

const verifyOwner = (invocation: Invocation, ownerB62: string): Effect.Effect<UserId, GuardError> =>
  Effect.gen(function* () {
    const userId = Invocation.userId(invocation);

    if (Option.isNone(userId)) {
      return yield* Guards.deny(
        "NOT_INVOKER",
        "Only the user who opened this menu can interact with it.",
      );
    }

    const decodedOwner = yield* Effect.option(decodeSnowflakeBase62(ownerB62));

    if (Option.isNone(decodedOwner) || BigInt(decodedOwner.value) !== userId.value) {
      return yield* Guards.deny(
        "NOT_INVOKER",
        "Only the user who opened this menu can interact with it.",
      );
    }

    return userId.value;
  });

const encodeOwnerB62 = (invocation: Invocation): Effect.Effect<string> =>
  Effect.gen(function* () {
    const userId = Invocation.userId(invocation);

    if (Option.isNone(userId)) {
      return "";
    }

    const encoded = yield* Effect.option(encodeSnowflakeBase62(String(userId.value)));

    return Option.getOrElse(encoded, () => "");
  });

const packCompactShared = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  sharedValues: TreeValueRecord,
): ReadonlyArray<string> =>
  sharedOptions.map((desc) => encodeCompactSharedValue(desc, sharedValues[desc.name]));

const toDefaultDraftValue = (
  desc: AnyTreeSharedDescriptor | AnyTreeParamDescriptor,
): DraftFieldValue => {
  const val = desc.defaultValue;

  if (
    Predicate.isString(val) ||
    Predicate.isNumber(val) ||
    Predicate.isBoolean(val) ||
    Predicate.isBigInt(val)
  ) {
    return val;
  }

  if (Array.isArray(val) && val.every(Predicate.isString)) {
    return val;
  }

  return Option.none();
};

const unpackCompactShared = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  rawSegments: ReadonlyArray<string>,
): TreeValueRecord => {
  const result: Record<string, DraftFieldValue> = {};

  for (let i = 0; i < sharedOptions.length; i += 1) {
    const desc = sharedOptions[i];

    if (desc === undefined) {
      continue;
    }

    const raw = rawSegments[i] ?? "";
    const decoded = decodeCompactSharedValue(desc, raw);

    if (Option.isSome(decoded)) {
      const inner = decoded.value;

      result[desc.name] =
        desc.required || desc.hasDefault
          ? inner
          : Option.isOption(inner)
            ? inner
            : Option.some(inner);
    } else if (desc.hasDefault) {
      result[desc.name] = toDefaultDraftValue(desc);
    } else if (!desc.required) {
      result[desc.name] = Option.none();
    }
  }

  return result;
};

const unwrapDraftFieldValue = (
  saved: DraftFieldValue | undefined,
): DraftFieldPrimitive | undefined => {
  if (saved === undefined) {
    return undefined;
  }

  return Option.isOption(saved) ? Option.getOrUndefined(saved) : saved;
};

const toSelectDefaultValues = (
  saved: DraftFieldPrimitive | undefined,
  type: "user" | "role" | "channel",
): ReadonlyArray<SelectDefaultValue> | undefined => {
  if (saved === undefined || (!Predicate.isString(saved) && !Predicate.isBigInt(saved))) {
    return undefined;
  }

  const rawId = String(saved);

  if (type === "user") {
    const parsed = decodeUserIdOption(rawId);

    return Option.isSome(parsed) ? [{ id: parsed.value, type: "user" }] : undefined;
  }

  if (type === "role") {
    const parsed = decodeRoleIdOption(rawId);

    return Option.isSome(parsed) ? [{ id: parsed.value, type: "role" }] : undefined;
  }

  const parsed = decodeChannelIdOption(rawId);

  return Option.isSome(parsed) ? [{ id: parsed.value, type: "channel" }] : undefined;
};

interface MutableTextInputProps {
  field: string;
  required: boolean;
  placeholder?: string;
  minLength?: number;
  maxLength?: number;
  value?: string;
}

interface MutableNumericInputProps {
  field: string;
  required: boolean;
  placeholder?: string;
  value?: string;
}

interface MutableSelectOptionProps {
  label: string;
  value: string;
  description?: string;
  default?: boolean;
}

interface MutableFileUploadProps {
  field: string;
  required: boolean;
  minValues?: number;
  maxValues?: number;
  fileTypes?: ReadonlyArray<string>;
}

interface MutableCheckboxGroupProps {
  field: string;
  required: boolean;
  minValues?: number;
  maxValues?: number;
  children: ReadonlyArray<SubNode>;
}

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
  const props: MutableNumericInputProps = {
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

  if (param.placeholder !== undefined) {
    return ModalStringSelect({
      field: param.name,
      required: param.required,
      placeholder: param.placeholder,
      children: options,
    });
  }

  return ModalStringSelect({
    field: param.name,
    required: param.required,
    children: options,
  });
};

const buildBooleanControl = (
  param: AnyTreeParamDescriptor,
  unwrapped: DraftFieldPrimitive | undefined,
): SubNode => {
  if (param.checkbox === true) {
    if (Predicate.isBoolean(unwrapped)) {
      return Checkbox({ field: param.name, default: unwrapped });
    }

    return Checkbox({ field: param.name });
  }

  const trueOpt =
    unwrapped === true
      ? RadioGroupOption({ label: "True", value: "true", default: true })
      : RadioGroupOption({ label: "True", value: "true" });

  const falseOpt =
    unwrapped === false
      ? RadioGroupOption({ label: "False", value: "false", default: true })
      : RadioGroupOption({ label: "False", value: "false" });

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

const buildModalUiForParams = (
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

const resolveModalAttachments = (
  interaction: ModalSubmitInteraction,
  modalFields: ModalFields,
  fieldName: string,
): ReadonlyArray<Attachment> => {
  const fileIds = modalFields.getFiles(fieldName);

  if (Option.isNone(fileIds)) {
    return [];
  }

  const resolvedMap = interaction.data.resolved?.attachments;

  if (resolvedMap === undefined) {
    return [];
  }

  const out: Array<Attachment> = [];

  for (const id of fileIds.value) {
    const attachment = resolvedMap[String(id)];

    if (attachment !== undefined) {
      out.push(attachment);
    }
  }

  return out;
};

interface SingleExtractedParam {
  readonly value: DraftFieldValue;
  readonly savedAttachments?: ReadonlyArray<SavedDraftAttachment>;
}

interface ExtractedModalResult {
  readonly values: Record<string, DraftFieldValue>;
  readonly attachments: Record<string, ReadonlyArray<SavedDraftAttachment>>;
  readonly firstError: Option.Option<TreeParamError>;
}

const missingOrDefaultParam = (
  action: string,
  param: AnyTreeParamDescriptor,
  expected: string,
): Effect.Effect<SingleExtractedParam, TreeParamError> => {
  if (param.required) {
    return Effect.fail(
      TreeParamError.MissingRequired({
        action,
        param: param.name,
        expected,
      }),
    );
  }

  return Effect.succeed({
    value: param.hasDefault ? toDefaultDraftValue(param) : Option.none(),
  });
};

const wrapExtractedPrimitive = (
  param: AnyTreeParamDescriptor,
  value: DraftFieldPrimitive,
): DraftFieldValue => (param.required || param.hasDefault ? value : Option.some(value));

const extractTextModalParam = (
  action: string,
  param: AnyTreeParamDescriptor,
  modalFields: ModalFields,
): Effect.Effect<SingleExtractedParam, TreeParamError> => {
  const raw = modalFields.getText(param.name);

  if (Option.isNone(raw) || raw.value.trim().length === 0) {
    return missingOrDefaultParam(action, param, expectedLabelForParam(param));
  }

  return decodeInlineParamValue(action, param, raw.value).pipe(
    Effect.map((decoded) => ({
      value: wrapExtractedPrimitive(param, decoded),
    })),
  );
};

const extractBooleanModalParam = (
  action: string,
  param: AnyTreeParamDescriptor,
  modalFields: ModalFields,
): Effect.Effect<SingleExtractedParam, TreeParamError> => {
  if (param.checkbox === true) {
    const checked = modalFields.getCheckbox(param.name);
    const val = Option.getOrElse(checked, () => false);

    return Effect.succeed({
      value: wrapExtractedPrimitive(param, val),
    });
  }

  const radio = modalFields.getRadio(param.name);

  if (Option.isNone(radio)) {
    return missingOrDefaultParam(action, param, "boolean");
  }

  return Effect.succeed({
    value: wrapExtractedPrimitive(param, radio.value === "true"),
  });
};

const extractAttachmentModalParam = (
  action: string,
  param: AnyTreeParamDescriptor,
  interaction: ModalSubmitInteraction,
  modalFields: ModalFields,
  existingAttachments: ReadonlyArray<SavedDraftAttachment> | undefined,
): Effect.Effect<SingleExtractedParam, TreeParamError> => {
  const attachments = resolveModalAttachments(interaction, modalFields, param.name);

  if (attachments.length === 0) {
    if (existingAttachments !== undefined && existingAttachments.length > 0) {
      return Effect.succeed({
        value: wrapExtractedPrimitive(param, existingAttachments),
        savedAttachments: existingAttachments,
      });
    }

    return missingOrDefaultParam(action, param, "attachment");
  }

  const saved = attachments.map(toSavedDraftAttachment);

  return Effect.succeed({
    value: wrapExtractedPrimitive(param, saved),
    savedAttachments: saved,
  });
};

const extractEntityModalParam = (
  action: string,
  param: AnyTreeParamDescriptor,
  kind: "user" | "role" | "channel" | "mentionable",
  modalFields: ModalFields,
): Effect.Effect<SingleExtractedParam, TreeParamError> => {
  const getList = (): Option.Option<ReadonlyArray<DraftFieldPrimitive>> => {
    switch (kind) {
      case "user":
        return modalFields.getUsers(param.name);

      case "role":
        return modalFields.getRoles(param.name);

      case "channel":
        return modalFields.getChannels(param.name);

      case "mentionable":
        return modalFields.getMentionables(param.name);
    }
  };

  const list = getList();

  const first = Option.isSome(list) ? list.value[0] : undefined;

  return first === undefined
    ? missingOrDefaultParam(action, param, kind)
    : Effect.succeed({ value: wrapExtractedPrimitive(param, first) });
};

const extractSingleModalParam = (
  action: string,
  param: AnyTreeParamDescriptor,
  interaction: ModalSubmitInteraction,
  modalFields: ModalFields,
  existingAttachments: ReadonlyArray<SavedDraftAttachment> | undefined,
): Effect.Effect<SingleExtractedParam, TreeParamError> => {
  switch (param.kind) {
    case "string":
    case "integer":
    case "number":
      return extractTextModalParam(action, param, modalFields);

    case "choices": {
      const selected = modalFields.getStringSelect(param.name);
      const first = Option.isSome(selected) ? selected.value[0] : undefined;

      return first === undefined
        ? missingOrDefaultParam(action, param, expectedLabelForParam(param))
        : Effect.succeed({ value: wrapExtractedPrimitive(param, first) });
    }

    case "boolean":
      return extractBooleanModalParam(action, param, modalFields);

    case "user":
    case "role":
    case "channel":
    case "mentionable":
      return extractEntityModalParam(action, param, param.kind, modalFields);

    case "attachment":
      return extractAttachmentModalParam(
        action,
        param,
        interaction,
        modalFields,
        existingAttachments,
      );

    case "color": {
      const color = modalFields.getColor(param.name);

      return Option.isNone(color)
        ? missingOrDefaultParam(action, param, "color")
        : Effect.succeed({ value: wrapExtractedPrimitive(param, color.value) });
    }

    case "multiChoice": {
      const group = modalFields.getCheckboxGroup(param.name);
      const values: ReadonlyArray<string> = Option.getOrElse(group, () => []);

      return values.length === 0
        ? missingOrDefaultParam(action, param, expectedLabelForParam(param))
        : Effect.succeed({ value: wrapExtractedPrimitive(param, values) });
    }
  }
};

const extractModalBatch = (
  action: string,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
  interaction: ModalSubmitInteraction,
  modalFields: ModalFields,
  existingAttachments: Readonly<Record<string, ReadonlyArray<SavedDraftAttachment>>> = {},
): Effect.Effect<ExtractedModalResult> =>
  Effect.gen(function* () {
    const values: Record<string, DraftFieldValue> = {};
    const attachments: Record<string, ReadonlyArray<SavedDraftAttachment>> = {};
    let firstError: Option.Option<TreeParamError> = Option.none();

    for (const param of params) {
      const outcome = yield* Effect.result(
        extractSingleModalParam(
          action,
          param,
          interaction,
          modalFields,
          existingAttachments[param.name],
        ),
      );

      if (Result.isSuccess(outcome)) {
        values[param.name] = outcome.success.value;

        if (outcome.success.savedAttachments !== undefined) {
          attachments[param.name] = outcome.success.savedAttachments;
        }
      } else if (Option.isNone(firstError)) {
        firstError = Option.some(outcome.failure);
      }
    }

    return { values, attachments, firstError };
  });

const isParamSatisfied = (
  param: AnyTreeParamDescriptor,
  draft: CommandTreeDraftRecord,
): boolean => {
  if (!param.required) {
    return true;
  }

  if (param.kind === "attachment") {
    return (draft.attachments[param.name]?.length ?? 0) > 0;
  }

  const val = draft.fields[param.name];

  if (val === undefined) {
    return false;
  }

  return Option.isOption(val) ? Option.isSome(val) : true;
};

const buildWizardCardUi = <E, R, AckR, AutoR>(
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
  const pageCount = Math.ceil(params.length / MODAL_FIELD_LIMIT);
  const missingNames: Array<string> = [];
  const sectionButtons: Array<UiNode> = [];

  for (let page = 0; page < pageCount; page += 1) {
    const slice = params.slice(page * MODAL_FIELD_LIMIT, (page + 1) * MODAL_FIELD_LIMIT);
    const missingInPage = slice.filter((p) => !isParamSatisfied(p, draft));

    for (const m of missingInPage) {
      missingNames.push(m.name);
    }

    const start = page * MODAL_FIELD_LIMIT + 1;
    const end = page * MODAL_FIELD_LIMIT + slice.length;

    const label =
      missingInPage.length === 0
        ? `✓ ${String(start)}–${String(end)}`
        : `• ${String(start)}–${String(end)} (${String(missingInPage.length)} req)`;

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
    cardChildren.push(TextDisplay({ children: `⚠️ ${errorNotice.value}` }));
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
          children: [TextDisplay({ children: `📎 **${param.name}**: ${names}` })],
        }),
      );
    }
  }

  cardChildren.push(ActionRow({ children: sectionButtons }));
  cardChildren.push(
    ActionRow({
      children: [
        Button({
          customId: CustomId.unsafeButton(submitCustomId),
          label: "Submit",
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

const readFastActionOption = (
  options: InferCommandOptions<CommandOptionsSchema>,
  fastPath: boolean,
): string | undefined => {
  if (!fastPath) {
    return undefined;
  }

  const rawAction = options["action"];

  if (rawAction === undefined || Option.isNone(rawAction)) {
    return undefined;
  }

  return Predicate.isString(rawAction.value) ? rawAction.value.trim() : undefined;
};

const claimWizardDraft = (
  store: {
    readonly get: (key: string) => Effect.Effect<Option.Option<CommandTreeDraftRecord>>;
    readonly delete: (key: string) => Effect.Effect<void>;
    readonly claim?: (key: string) => Effect.Effect<Option.Option<CommandTreeDraftRecord>>;
  },
  key: string,
): Effect.Effect<Option.Option<CommandTreeDraftRecord>> => {
  if (store.claim !== undefined) {
    return store.claim(key);
  }

  return Effect.gen(function* () {
    const existing = yield* store.get(key);

    if (Option.isNone(existing) || existing.value.status !== "editing") {
      return Option.none<CommandTreeDraftRecord>();
    }

    yield* store.delete(key);

    return existing;
  });
};

const buildFinalWizardParams = (
  fields: TreeValueRecord,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
): TreeValueRecord => {
  const finalParams: Record<string, DraftFieldValue> = {};

  for (const [k, v] of Object.entries(fields)) {
    finalParams[k] = v;
  }

  for (const param of params) {
    if (finalParams[param.name] === undefined) {
      finalParams[param.name] = param.hasDefault ? toDefaultDraftValue(param) : Option.none();
    }
  }

  return finalParams;
};

const clearDraftField = (
  draft: CommandTreeDraftRecord,
  fieldName: string,
): CommandTreeDraftRecord => {
  const nextAttachments: Record<string, ReadonlyArray<SavedDraftAttachment>> = {};

  for (const [k, v] of Object.entries(draft.attachments)) {
    if (k !== fieldName) {
      nextAttachments[k] = v;
    }
  }

  const nextFields: Record<string, DraftFieldValue> = {};

  for (const [k, v] of Object.entries(draft.fields)) {
    if (k !== fieldName) {
      nextFields[k] = v;
    }
  }

  return {
    ...draft,
    fields: nextFields,
    attachments: nextAttachments,
  };
};

export const compileModalBranch = <E, R, AckR, AutoR>(
  rootName: string,
  branchPath: string,
  branch: AnyCommandTreeBranchNode<E, R, AckR, AutoR>,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>> = [],
): CompiledModalBranch<E, R, AckR, AutoR> => {
  const leaves = flattenBranchLeaves(branch, inheritedMiddleware);

  const leafByPath = new Map<string, FlattenedLeaf<E, R, AckR, AutoR>>(
    leaves.map((l) => [l.path, l]),
  );

  const leafByIdx = new Map<number, FlattenedLeaf<E, R, AckR, AutoR>>(
    leaves.map((l) => [l.nodeIdx, l]),
  );

  const hasWizardLeaf = leaves.some((l) => l.node.params.length > MODAL_FIELD_LIMIT);
  const needsDraftStore = hasWizardLeaf || branch.useDraftStore;

  const baseActionPath = `command-tree/${rootName}/${branchPath}`;

  const resolveModalAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (Invocation.$is("ModalInvocation")(invocation)) {
      const parts = invocation.interaction.data.customId.split(":");
      const idx = Number(parts[2] ?? "-1");
      const leaf = leafByIdx.get(idx);

      if (leaf !== undefined) {
        return Effect.succeed(leaf.node.ackPolicy);
      }
    }

    return Effect.succeed("Immediate");
  };

  const modalSubmitAction = Action.modal({
    id: `${baseActionPath}/modal`,
    ackPolicy: resolveModalAckPolicy,
    handler: ({ invocation, interaction, modalFields }) =>
      Effect.gen(function* () {
        const segments = interaction.data.customId.split(":");
        const nodeIdx = Number(segments[2] ?? "-1");
        const ownerB62 = segments[3] ?? "";
        const sharedRaw = segments.slice(4);

        yield* verifyOwner(invocation, ownerB62);

        const leaf = leafByIdx.get(nodeIdx);

        if (leaf === undefined) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: String(nodeIdx),
              validActions: leaves.map((l) => l.path),
            }),
            branch.onParamError,
            "initial",
          );
        }

        const extracted = yield* extractModalBatch(
          leaf.path,
          leaf.node.params,
          interaction,
          modalFields,
        );

        const errorMode =
          leaf.node.ackPolicy === "Defer" || leaf.node.ackPolicy === "DeferEphemeral"
            ? "deferred"
            : "initial";

        if (Option.isSome(extracted.firstError)) {
          return yield* dispatchParamError(
            extracted.firstError.value,
            branch.onParamError,
            errorMode,
          );
        }

        const parentRecord = unpackCompactShared(branch.sharedOptions, sharedRaw);

        return yield* executeLeafWithMiddleware(
          invocation,
          leaf.middleware,
          leaf.node.handler({
            invocation,
            parent: parentRecord,
            params: extracted.values,
          }),
          true,
        );
      }),
  });

  const makeModalCustomId = (
    leaf: FlattenedLeaf<E, R, AckR, AutoR>,
    ownerB62: string,
    sharedValues: TreeValueRecord,
  ): Effect.Effect<string> =>
    Effect.gen(function* () {
      const routeKey = yield* modalSubmitAction.routeKey;
      const packed = packCompactShared(branch.sharedOptions, sharedValues);

      return ["c1", routeKey, String(leaf.nodeIdx), ownerB62, ...packed].join(":");
    });

  const resolveWizardButtonAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (Invocation.$is("ComponentInvocation")(invocation)) {
      const parts = invocation.interaction.data.customId.split(":");
      const op = parts[5] ?? "";

      if (op === "submit") {
        const idx = Number(parts[2] ?? "-1");
        const leaf = leafByIdx.get(idx);

        if (leaf !== undefined) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate");
  };

  const resolveWizardSectionAckPolicy = (_invocation: Invocation): Effect.Effect<AckPolicy> =>
    Effect.succeed("Immediate");

  const wizardActions: Array<
    ActionRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders>, never, AckR>
  > = [];

  let wizardButtonRouteKey: Effect.Effect<string> = Effect.succeed("");
  let wizardSectionModalRouteKey: Effect.Effect<string> = Effect.succeed("");

  const buildWizardCardForDraft = (
    leaf: FlattenedLeaf<E, R, AckR, AutoR>,
    draft: CommandTreeDraftRecord,
    ownerB62: string,
    errorNotice: Option.Option<string>,
  ): Effect.Effect<UiNode> =>
    Effect.gen(function* () {
      const btnKey = yield* wizardButtonRouteKey;
      const pageCount = Math.ceil(leaf.node.params.length / MODAL_FIELD_LIMIT);
      const sectionIds: Array<string> = [];

      for (let p = 0; p < pageCount; p += 1) {
        sectionIds.push(
          ["c1", btnKey, String(leaf.nodeIdx), ownerB62, draft.wizardId, "open", String(p)].join(
            ":",
          ),
        );
      }

      const submitId = [
        "c1",
        btnKey,
        String(leaf.nodeIdx),
        ownerB62,
        draft.wizardId,
        "submit",
      ].join(":");

      const cancelId = [
        "c1",
        btnKey,
        String(leaf.nodeIdx),
        ownerB62,
        draft.wizardId,
        "cancel",
      ].join(":");

      return buildWizardCardUi(
        leaf,
        draft,
        sectionIds,
        submitId,
        cancelId,
        (paramName) =>
          ["c1", btnKey, String(leaf.nodeIdx), ownerB62, draft.wizardId, "clear", paramName].join(
            ":",
          ),
        branch.ephemeral,
        errorNotice,
      );
    });

  if (needsDraftStore) {
    const wizardSectionModalAction = Action.modal({
      id: `${baseActionPath}/wiz-modal`,
      ackPolicy: resolveWizardSectionAckPolicy,
      handler: ({ invocation, interaction, modalFields }) =>
        Effect.gen(function* () {
          const segments = interaction.data.customId.split(":");
          const nodeIdx = Number(segments[2] ?? "-1");
          const ownerB62 = segments[3] ?? "";
          const wizardId = segments[4] ?? "";
          const page = Number(segments[5] ?? "0");

          const userId = yield* verifyOwner(invocation, ownerB62);
          const leaf = leafByIdx.get(nodeIdx);

          if (leaf === undefined) {
            return;
          }

          const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

          if (Option.isNone(maybeStore)) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId }),
              branch.onParamError,
              interaction.message !== undefined ? "update" : "initial",
            );
          }

          const store = maybeStore.value;
          const key = buildDraftKey(Invocation.guildId(invocation), userId, wizardId);
          const maybeDraft = yield* store.get(key);

          if (Option.isNone(maybeDraft)) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId }),
              branch.onParamError,
              interaction.message !== undefined ? "update" : "initial",
            );
          }

          const draft = maybeDraft.value;

          const slice = leaf.node.params.slice(
            page * MODAL_FIELD_LIMIT,
            (page + 1) * MODAL_FIELD_LIMIT,
          );

          const extracted = yield* extractModalBatch(
            leaf.path,
            slice,
            interaction,
            modalFields,
            draft.attachments,
          );

          const updatedDraft: CommandTreeDraftRecord = {
            ...draft,
            fields: { ...draft.fields, ...extracted.values },
            attachments: { ...draft.attachments, ...extracted.attachments },
          };

          yield* store.set(key, updatedDraft, COMMAND_TREE_DRAFT_TTL_MS);

          const errorNotice = Option.map(extracted.firstError, formatTreeParamErrorMessage);
          const card = yield* buildWizardCardForDraft(leaf, updatedDraft, ownerB62, errorNotice);

          if (interaction.message !== undefined) {
            return yield* UpdateResponder.updateUi(card);
          }

          return yield* InitialResponder.replyUi(card);
        }),
    });

    wizardSectionModalRouteKey = wizardSectionModalAction.routeKey;
    wizardActions.push(wizardSectionModalAction);

    const wizardButtonAction = Action.button({
      id: `${baseActionPath}/wiz-btn`,
      ackPolicy: resolveWizardButtonAckPolicy,
      handler: ({ invocation, interaction }) =>
        Effect.gen(function* () {
          const parts = interaction.data.customId.split(":");
          const nodeIdx = Number(parts[2] ?? "-1");
          const ownerB62 = parts[3] ?? "";
          const wizardId = parts[4] ?? "";
          const op = parts[5] ?? "";
          const arg = parts[6] ?? "";

          const userId = yield* verifyOwner(invocation, ownerB62);
          const leaf = leafByIdx.get(nodeIdx);

          if (leaf === undefined) {
            return;
          }

          const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

          if (Option.isNone(maybeStore)) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId }),
              branch.onParamError,
              "initial",
            );
          }

          const store = maybeStore.value;
          const key = buildDraftKey(Invocation.guildId(invocation), userId, wizardId);

          if (op === "cancel") {
            yield* store.delete(key);

            return yield* UpdateResponder.updateUi(
              Message({
                ephemeral: branch.ephemeral,
                children: [TextDisplay({ children: `Cancelled \`${leaf.path}\`.` })],
              }),
            );
          }

          if (op === "submit") {
            const claimed = yield* claimWizardDraft(store, key);

            if (Option.isNone(claimed) || claimed.value.ownerId !== userId) {
              return yield* dispatchParamError(
                TreeParamError.DraftExpired({ wizardId }),
                branch.onParamError,
                "initial",
              );
            }

            const finalParams = buildFinalWizardParams(claimed.value.fields, leaf.node.params);

            return yield* executeLeafWithMiddleware(
              invocation,
              leaf.middleware,
              leaf.node.handler({
                invocation,
                parent: claimed.value.sharedValues,
                params: finalParams,
              }),
              true,
            ).pipe(Effect.ensuring(store.delete(key)));
          }

          const maybeDraft = yield* store.get(key);

          if (Option.isNone(maybeDraft) || maybeDraft.value.ownerId !== userId) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId }),
              branch.onParamError,
              "update",
            );
          }

          const draft = maybeDraft.value;

          if (op === "clear") {
            const updatedDraft = clearDraftField(draft, arg);

            yield* store.set(key, updatedDraft, COMMAND_TREE_DRAFT_TTL_MS);

            const card = yield* buildWizardCardForDraft(
              leaf,
              updatedDraft,
              ownerB62,
              Option.none(),
            );

            return yield* UpdateResponder.updateUi(card);
          }

          if (op === "open") {
            const page = Number(arg);

            const slice = leaf.node.params.slice(
              page * MODAL_FIELD_LIMIT,
              (page + 1) * MODAL_FIELD_LIMIT,
            );

            const modalRouteKey = yield* wizardSectionModalRouteKey;

            const customId = [
              "c1",
              modalRouteKey,
              String(leaf.nodeIdx),
              ownerB62,
              wizardId,
              String(page),
            ].join(":");

            const modalUi = buildModalUiForParams(
              customId,
              `${leaf.path} (${String(page + 1)})`,
              slice,
              draft.fields,
              draft.attachments,
            );

            return yield* InitialResponder.modalUi(modalUi);
          }
        }),
    });

    wizardButtonRouteKey = wizardButtonAction.routeKey;
    wizardActions.push(wizardButtonAction);
  }

  const resolveSelectAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (
      Invocation.$is("ComponentInvocation")(invocation) &&
      invocation.interaction.data.componentType === 3
    ) {
      const first = invocation.interaction.data.values[0];

      if (first !== undefined) {
        const leaf = leafByIdx.get(Number(first));

        if (leaf !== undefined && leaf.node.params.length === 0) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate");
  };

  const selectAction = Action.select({
    kind: "string",
    id: `${baseActionPath}/select`,
    ackPolicy: resolveSelectAckPolicy,
    handler: ({ invocation, interaction, values }) =>
      Effect.gen(function* () {
        const parts = interaction.data.customId.split(":");
        const ownerB62 = parts[3] ?? "";
        const sharedRaw = parts.slice(4);

        const userId = yield* verifyOwner(invocation, ownerB62);
        const selectedRaw = values[0];
        const leaf = selectedRaw !== undefined ? leafByIdx.get(Number(selectedRaw)) : undefined;

        if (leaf === undefined) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: selectedRaw !== undefined ? String(selectedRaw) : "",
              validActions: leaves.map((l) => l.path),
            }),
            branch.onParamError,
            "initial",
          );
        }

        const parentRecord = unpackCompactShared(branch.sharedOptions, sharedRaw);

        if (leaf.node.params.length === 0) {
          return yield* executeLeafWithMiddleware(
            invocation,
            leaf.middleware,
            leaf.node.handler({
              invocation,
              parent: parentRecord,
              params: {},
            }),
            true,
          );
        }

        if (leaf.node.params.length <= MODAL_FIELD_LIMIT) {
          const modalId = yield* makeModalCustomId(leaf, ownerB62, parentRecord);
          const modalUi = buildModalUiForParams(modalId, leaf.path, leaf.node.params);

          return yield* InitialResponder.modalUi(modalUi);
        }

        const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

        if (Option.isNone(maybeStore)) {
          return yield* dispatchParamError(
            TreeParamError.DraftExpired({ wizardId: "" }),
            branch.onParamError,
            "update",
          );
        }

        const wizardId = createWizardId();
        const key = buildDraftKey(Invocation.guildId(invocation), userId, wizardId);

        const draft: CommandTreeDraftRecord = {
          wizardId,
          ownerId: userId,
          status: "editing",
          leafPath: leaf.path,
          sharedValues: parentRecord,
          fields: {},
          attachments: {},
        };

        yield* maybeStore.value.set(key, draft, COMMAND_TREE_DRAFT_TTL_MS);

        const card = yield* buildWizardCardForDraft(leaf, draft, ownerB62, Option.none());

        return yield* UpdateResponder.updateUi(card);
      }),
  });

  const renderMenuForSlash = (
    invocation: Invocation,
    visibleLeaves: ReadonlyArray<FlattenedLeaf<E, R, AckR, AutoR>>,
    sharedValues: TreeValueRecord,
  ): Effect.Effect<UiNode> =>
    Effect.gen(function* () {
      const selectKey = yield* selectAction.routeKey;
      const ownerB62 = yield* encodeOwnerB62(invocation);
      const packed = packCompactShared(branch.sharedOptions, sharedValues);
      const selectCustomId = ["c1", selectKey, "0", ownerB62, ...packed].join(":");

      const selectUi = ActionRow({
        children: [
          StringSelect({
            customId: CustomId.unsafeSelect<"string">(selectCustomId),
            placeholder: `Select ${branch.name} action...`,
            children: visibleLeaves.slice(0, PAGE_SIZE).map((leaf) =>
              SelectOption({
                label: truncateTailPreserving(leaf.path, 100),
                value: String(leaf.nodeIdx),
                description: truncateSurrogateSafe(leaf.node.description, 100),
              }),
            ),
          }),
        ],
      });

      const body =
        branch.renderMenu !== undefined
          ? branch.renderMenu({
              breadcrumb: `/${rootName} ${branchPath}`,
              select: selectUi,
              pagination: Option.none(),
              back: Option.none(),
              missingSummary: Option.none(),
            })
          : Container({
              children: [
                TextDisplay({
                  children: `**/${rootName} ${branchPath}** — ${branch.description}`,
                }),
                selectUi,
              ],
            });

      return Message({
        ephemeral: branch.ephemeral,
        children: [body],
      });
    });

  const optionsRecord: Record<string, AnyCommandOptionDescriptor> = {};

  for (const shared of branch.sharedOptions) {
    optionsRecord[shared.name] = toCommandOptionDescriptor(shared);
  }

  if (branch.fastPath) {
    optionsRecord["action"] = CommandOption.string({
      description: "Optional action fast-path",
      required: false,
      autocomplete: true,
    });
  }

  const resolveSlashAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (branch.fastPath && Predicate.isTagged(invocation, "SlashInvocation")) {
      const rawAction = HashMap.get(invocation.options, "action");

      if (Option.isSome(rawAction) && Predicate.isTagged(rawAction.value, "String")) {
        const leaf = leafByPath.get(rawAction.value.value.trim());

        if (leaf !== undefined && leaf.node.params.length === 0) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate");
  };

  const handleFastAction = (
    invocation: Invocation,
    fastAction: string,
    sharedValues: TreeValueRecord,
  ): Effect.Effect<void, ModalBranchError<E>, R | AllResponders> =>
    Effect.gen(function* () {
      const leaf = leafByPath.get(fastAction);

      if (leaf === undefined) {
        return yield* dispatchParamError(
          TreeParamError.UnknownAction({
            input: fastAction,
            validActions: leaves.map((l) => l.path),
          }),
          branch.onParamError,
          "initial",
        );
      }

      if (leaf.node.params.length === 0) {
        return yield* executeLeafWithMiddleware(
          invocation,
          leaf.middleware,
          leaf.node.handler({
            invocation,
            parent: sharedValues,
            params: {},
          }),
          true,
        );
      }

      if (leaf.node.params.length <= MODAL_FIELD_LIMIT) {
        const ownerB62 = yield* encodeOwnerB62(invocation);
        const modalId = yield* makeModalCustomId(leaf, ownerB62, sharedValues);
        const modalUi = buildModalUiForParams(modalId, leaf.path, leaf.node.params);

        return yield* executeLeafWithMiddleware<ModalBranchError<E>, R | AllResponders>(
          invocation,
          leaf.middleware,
          InitialResponder.modalUi(modalUi),
          true,
        );
      }

      const userId = Invocation.userId(invocation);

      if (Option.isNone(userId)) {
        return yield* Guards.deny(
          "NOT_INVOKER",
          "Only the user who opened this menu can interact with it.",
        );
      }

      const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

      if (Option.isNone(maybeStore)) {
        return yield* dispatchParamError(
          TreeParamError.DraftExpired({ wizardId: "" }),
          branch.onParamError,
          "initial",
        );
      }

      const wizardId = createWizardId();
      const key = buildDraftKey(Invocation.guildId(invocation), userId.value, wizardId);

      const draft: CommandTreeDraftRecord = {
        wizardId,
        ownerId: userId.value,
        status: "editing",
        leafPath: leaf.path,
        sharedValues,
        fields: {},
        attachments: {},
      };

      yield* maybeStore.value.set(key, draft, COMMAND_TREE_DRAFT_TTL_MS);

      const ownerB62 = yield* encodeOwnerB62(invocation);
      const card = yield* buildWizardCardForDraft(leaf, draft, ownerB62, Option.none());

      return yield* InitialResponder.replyUi(card);
    });

  const autocompleteHandlers: Record<
    string,
    (context: {
      readonly invocation: Invocation;
      readonly focused: string | number;
      readonly options: InferAutocompleteOptions<CommandOptionsSchema>;
    }) => Effect.Effect<
      ReadonlyArray<ApplicationCommandOptionChoice>,
      ModalBranchError<E>,
      AutoR | R
    >
  > = {};

  if (branch.fastPath) {
    autocompleteHandlers["action"] = ({ invocation, focused }) =>
      Effect.gen(function* () {
        const query = String(focused).trim().toLowerCase();
        const choices: Array<ApplicationCommandOptionChoice> = [];

        for (const leaf of leaves) {
          if (query.length > 0 && !leaf.path.toLowerCase().includes(query)) {
            continue;
          }

          const visible = yield* evaluateFilterableVisibility(
            invocation,
            leaf.middleware,
            leaf.node.visibilityGuard,
          );

          if (visible) {
            choices.push(truncateChoice(truncateTailPreserving(leaf.path, 100), leaf.path));
          }

          if (choices.length >= MAX_AUTOCOMPLETE_CHOICES) {
            break;
          }
        }

        return choices;
      });
  }

  const slashHandler = ({
    invocation,
    options,
  }: {
    readonly invocation: Invocation;
    readonly options: InferCommandOptions<CommandOptionsSchema>;
  }): Effect.Effect<void, ModalBranchError<E>, R | AllResponders> =>
    Effect.gen(function* () {
      const sharedValues = extractSharedValuesFromSlash(branch.sharedOptions, options);
      const fastAction = readFastActionOption(options, branch.fastPath);

      if (fastAction !== undefined && fastAction.length > 0) {
        return yield* handleFastAction(invocation, fastAction, sharedValues);
      }

      const visibleLeaves: Array<FlattenedLeaf<E, R, AckR, AutoR>> = [];

      for (const leaf of leaves) {
        const visible = yield* evaluateFilterableVisibility(
          invocation,
          leaf.middleware,
          leaf.node.visibilityGuard,
        );

        if (visible) {
          visibleLeaves.push(leaf);
        }
      }

      if (visibleLeaves.length === 0) {
        return yield* InitialResponder.replyUi(
          Message({
            ephemeral: branch.ephemeral,
            children: [TextDisplay({ children: "No actions are available for you here." })],
          }),
        );
      }

      const menuUi = yield* renderMenuForSlash(invocation, visibleLeaves, sharedValues);

      return yield* InitialResponder.replyUi(menuUi);
    });

  const slashSubcommand = buildDynamicSubcommandRoute<
    ModalBranchError<E>,
    R | AllResponders,
    AckR,
    AutoR | R
  >(
    branch.fastPath
      ? {
          name: branch.name,
          description: branch.description,
          options: optionsRecord,
          resolveAckPolicy: resolveSlashAckPolicy,
          handler: slashHandler,
          autocomplete: autocompleteHandlers,
        }
      : {
          name: branch.name,
          description: branch.description,
          options: optionsRecord,
          resolveAckPolicy: resolveSlashAckPolicy,
          handler: slashHandler,
        },
  );

  return {
    subcommand: slashSubcommand,
    actions: [selectAction, modalSubmitAction, ...wizardActions],
  };
};
