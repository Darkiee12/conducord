import { Effect, Option, Result } from "effect";
import type { ModalFields } from "effecord/interactions";
import type { ModalSubmitInteraction } from "effecord/model/interaction";
import type { Attachment } from "effecord/model/message";
import {
  type CommandTreeDraftRecord,
  type DraftFieldPrimitive,
  type DraftFieldValue,
  type SavedDraftAttachment,
  toSavedDraftAttachment,
} from "./draft-store.ts";
import { toDefaultDraftValue, wrapDraftValueForDescriptor } from "./modal-wire.ts";
import {
  type AnyTreeParamDescriptor,
  TreeParamError,
  decodeInlineParamValue,
  expectedLabelForParam,
} from "./params.ts";
import type { TreeValueRecord } from "./types.ts";

interface SingleExtractedParam {
  readonly value: DraftFieldValue;
  readonly savedAttachments?: ReadonlyArray<SavedDraftAttachment>;
}

export interface ExtractedModalResult {
  readonly values: Record<string, DraftFieldValue>;
  readonly attachments: Record<string, ReadonlyArray<SavedDraftAttachment>>;
  readonly firstError: Option.Option<TreeParamError>;
}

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
      value: wrapDraftValueForDescriptor(param, decoded),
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
      value: wrapDraftValueForDescriptor(param, val),
    });
  }

  const radio = modalFields.getRadio(param.name);

  if (Option.isNone(radio)) {
    return missingOrDefaultParam(action, param, "boolean");
  }

  return Effect.succeed({
    value: wrapDraftValueForDescriptor(param, radio.value === "true"),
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
        value: wrapDraftValueForDescriptor(param, existingAttachments),
        savedAttachments: existingAttachments,
      });
    }

    return missingOrDefaultParam(action, param, "attachment");
  }

  const saved = attachments.map(toSavedDraftAttachment);

  return Effect.succeed({
    value: wrapDraftValueForDescriptor(param, saved),
    savedAttachments: saved,
  });
};

const extractEntityModalParam = (
  action: string,
  param: AnyTreeParamDescriptor,
  kind: "user" | "role" | "channel" | "mentionable",
  modalFields: ModalFields,
): Effect.Effect<SingleExtractedParam, TreeParamError> => {
  let list: Option.Option<ReadonlyArray<DraftFieldPrimitive>>;

  switch (kind) {
    case "user":
      list = modalFields.getUsers(param.name);
      break;

    case "role":
      list = modalFields.getRoles(param.name);
      break;

    case "channel":
      list = modalFields.getChannels(param.name);
      break;

    case "mentionable":
      list = modalFields.getMentionables(param.name);
      break;
  }

  const first = Option.isSome(list) ? list.value[0] : undefined;

  return first === undefined
    ? missingOrDefaultParam(action, param, kind)
    : Effect.succeed({ value: wrapDraftValueForDescriptor(param, first) });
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
        : Effect.succeed({ value: wrapDraftValueForDescriptor(param, first) });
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
        : Effect.succeed({ value: wrapDraftValueForDescriptor(param, color.value) });
    }

    case "multiChoice": {
      const group = modalFields.getCheckboxGroup(param.name);
      const values: ReadonlyArray<string> = Option.getOrElse(group, () => []);

      return values.length === 0
        ? missingOrDefaultParam(action, param, expectedLabelForParam(param))
        : Effect.succeed({ value: wrapDraftValueForDescriptor(param, values) });
    }
  }
};

export const extractModalBatch = (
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

export const isParamSatisfied = (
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

export const claimWizardDraft = (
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

export const buildFinalWizardParams = (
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

export const clearDraftField = (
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
