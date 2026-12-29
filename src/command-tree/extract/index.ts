import { Array as Arr, Effect, Option, Record as Rec, Result } from "effect";
import type { ModalFields } from "effecord/interactions";
import type { ModalSubmitInteraction } from "effecord/model/interaction";
import type { Attachment } from "effecord/model/message";
import {
  type DraftAttachmentRecord,
  type DraftFieldPrimitive,
  toDefaultDraftValue,
  toSavedDraftAttachment,
  wrapDraftValueForDescriptor,
} from "#command-tree/draft/index";
import {
  type AnyTreeParamDescriptor,
  type EntityParamKind,
  TreeParamError,
  decodeInlineParamValue,
  expectedLabelForParam,
} from "#command-tree/params/index";
import {
  type ActionPath,
  type ModalBatchOutcome,
  type ModalExtractInput,
  ParsedModalField,
  RawModalField,
} from "./model.ts";

export * from "./model.ts";

const ENTITY_FIELD_READERS: Record<
  EntityParamKind,
  (fields: ModalFields, name: string) => Option.Option<ReadonlyArray<DraftFieldPrimitive>>
> = {
  user: (fields, name) => fields.getUsers(name),
  role: (fields, name) => fields.getRoles(name),
  channel: (fields, name) => fields.getChannels(name),
  mentionable: (fields, name) => fields.getMentionables(name),
};

const EMPTY_ATTACHMENTS: DraftAttachmentRecord = {};

const resolveModalAttachments = (
  interaction: ModalSubmitInteraction,
  modalFields: ModalFields,
  fieldName: string,
): ReadonlyArray<Attachment> =>
  Option.match(modalFields.getFiles(fieldName), {
    onNone: () => [],
    onSome: (fileIds) =>
      Option.match(Option.fromUndefinedOr(interaction.data.resolved?.attachments), {
        onNone: () => [],
        onSome: (resolvedMap) =>
          Arr.filterMap(fileIds, (id) =>
            Option.match(Rec.get(resolvedMap, String(id)), {
              onNone: () => Result.failVoid,
              onSome: Result.succeed,
            }),
          ),
      }),
  });

const collectRawField = (
  input: ModalExtractInput,
  param: AnyTreeParamDescriptor,
): RawModalField => {
  const { interaction, modalFields } = input;
  const existingMap = input.existingAttachments ?? EMPTY_ATTACHMENTS;

  switch (param.kind) {
    case "string":
    case "integer":
    case "number":
      return RawModalField.Text({ value: modalFields.getText(param.name) });

    case "choices":
      return RawModalField.Choice({
        selected: Option.flatMap(modalFields.getStringSelect(param.name), Arr.head),
      });

    case "boolean":
      return (param.checkbox ?? false)
        ? RawModalField.Checkbox({
            checked: Option.getOrElse(modalFields.getCheckbox(param.name), () => false),
          })
        : RawModalField.RadioBoolean({
            selected: Option.map(modalFields.getRadio(param.name), (raw) => raw === "true"),
          });

    case "user":
    case "role":
    case "channel":
    case "mentionable":
      return RawModalField.Entity({
        kind: param.kind,
        value: Option.flatMap(ENTITY_FIELD_READERS[param.kind](modalFields, param.name), Arr.head),
      });

    case "attachment":
      return RawModalField.Attachments({
        uploaded: resolveModalAttachments(interaction, modalFields, param.name),
        existing: Rec.get(existingMap, param.name),
      });

    case "color":
      return RawModalField.Color({ value: modalFields.getColor(param.name) });

    case "multiChoice":
      return RawModalField.MultiChoice({
        values: Option.getOrElse(modalFields.getCheckboxGroup(param.name), () => []),
      });
  }
};

const missingOrDefault = (
  action: ActionPath,
  param: AnyTreeParamDescriptor,
  expected: string,
): Effect.Effect<ParsedModalField, TreeParamError> =>
  param.required
    ? Effect.fail(
        TreeParamError.MissingRequired({
          action,
          param: param.name,
          expected,
        }),
      )
    : Effect.succeed(
        ParsedModalField.Value({
          value: param.hasDefault ? toDefaultDraftValue(param) : Option.none(),
        }),
      );

const resolveOptionValue = (
  action: ActionPath,
  param: AnyTreeParamDescriptor,
  expected: string,
  maybeValue: Option.Option<DraftFieldPrimitive>,
): Effect.Effect<ParsedModalField, TreeParamError> =>
  Option.match(maybeValue, {
    onNone: () => missingOrDefault(action, param, expected),
    onSome: (primitive) =>
      Effect.succeed(
        ParsedModalField.Value({
          value: wrapDraftValueForDescriptor(param, primitive),
        }),
      ),
  });

const parseRawField = (
  action: ActionPath,
  param: AnyTreeParamDescriptor,
  raw: RawModalField,
): Effect.Effect<ParsedModalField, TreeParamError> =>
  RawModalField.$match(raw, {
    Text: ({ value }) =>
      Option.match(
        Option.filter(value, (text) => text.trim().length > 0),
        {
          onNone: () => missingOrDefault(action, param, expectedLabelForParam(param)),
          onSome: (text) =>
            decodeInlineParamValue(action, param, text).pipe(
              Effect.map((decoded) =>
                ParsedModalField.Value({
                  value: wrapDraftValueForDescriptor(param, decoded),
                }),
              ),
            ),
        },
      ),

    Choice: ({ selected }) =>
      resolveOptionValue(action, param, expectedLabelForParam(param), selected),

    Checkbox: ({ checked }) =>
      Effect.succeed(
        ParsedModalField.Value({
          value: wrapDraftValueForDescriptor(param, checked),
        }),
      ),

    RadioBoolean: ({ selected }) => resolveOptionValue(action, param, "boolean", selected),

    Entity: ({ kind, value }) => resolveOptionValue(action, param, kind, value),

    Attachments: ({ uploaded, existing }) => {
      if (Arr.isReadonlyArrayNonEmpty(uploaded)) {
        const saved = Arr.map(uploaded, toSavedDraftAttachment);

        return Effect.succeed(
          ParsedModalField.Attachments({
            value: wrapDraftValueForDescriptor(param, saved),
            saved,
          }),
        );
      }

      return Option.match(Option.filter(existing, Arr.isReadonlyArrayNonEmpty), {
        onNone: () => missingOrDefault(action, param, "attachment"),
        onSome: (saved) =>
          Effect.succeed(
            ParsedModalField.Attachments({
              value: wrapDraftValueForDescriptor(param, saved),
              saved,
            }),
          ),
      });
    },

    Color: ({ value }) => resolveOptionValue(action, param, "color", value),

    MultiChoice: ({ values }) =>
      Arr.isReadonlyArrayNonEmpty(values)
        ? Effect.succeed(
            ParsedModalField.Value({
              value: wrapDraftValueForDescriptor(param, values),
            }),
          )
        : missingOrDefault(action, param, expectedLabelForParam(param)),
  });

const EMPTY_BATCH_OUTCOME: ModalBatchOutcome = {
  values: {},
  attachments: {},
  firstError: Option.none(),
};

const applyParsedField = (
  state: ModalBatchOutcome,
  paramName: string,
  parsed: ParsedModalField,
): ModalBatchOutcome =>
  ParsedModalField.$match(parsed, {
    Value: ({ value }) => ({
      ...state,
      values: { ...state.values, [paramName]: value },
    }),
    Attachments: ({ value, saved }) => ({
      ...state,
      values: { ...state.values, [paramName]: value },
      attachments: { ...state.attachments, [paramName]: saved },
    }),
  });

const runModalBatch = (
  input: ModalExtractInput,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
): Effect.Effect<ModalBatchOutcome> =>
  Effect.reduce(
    params,
    () => EMPTY_BATCH_OUTCOME,
    (state, param) =>
      Effect.result(parseRawField(input.action, param, collectRawField(input, param))).pipe(
        Effect.map(
          Result.match({
            onSuccess: (parsed) => applyParsedField(state, param.name, parsed),
            onFailure: (error) => ({
              ...state,
              firstError: Option.orElse(state.firstError, () => Option.some(error)),
            }),
          }),
        ),
      ),
  );

export const ModalExtract = {
  collectRaw: collectRawField,
  parseField: parseRawField,
  batch: runModalBatch,
} as const;
