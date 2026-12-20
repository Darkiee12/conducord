import { Effect, Option, Record as EffectRecord } from "effect";
import type { ModalFields } from "effecord/interactions";
import type { ChannelId } from "effecord/model/channel";
import type { AttachmentId } from "effecord/model/message";
import type { RoleId } from "effecord/model/role";
import type { Snowflake as SnowflakeSchema } from "effecord/model/snowflake";
import type { UserId } from "effecord/model/user";
import type { ModalFieldHandle, ModalFieldKind } from "#bot/ui-protocol";
import { StaleInteractionError } from "#errors";

export interface ModalFieldOptions<Required extends boolean = boolean> {
  readonly required?: Required;
}

export interface ModalFieldDescriptor<
  Kind extends ModalFieldKind = ModalFieldKind,
  Required extends boolean = boolean,
> {
  readonly kind: Kind;
  readonly required: Required;
}

function makeDescriptor<Kind extends ModalFieldKind>(kind: Kind) {
  function create(): ModalFieldDescriptor<Kind, true>;
  function create<const Required extends boolean>(
    options: ModalFieldOptions<Required>,
  ): ModalFieldDescriptor<Kind, Required>;
  function create(options?: ModalFieldOptions<boolean>): ModalFieldDescriptor<Kind, boolean> {
    return {
      kind,
      required: options?.required ?? true,
    };
  }

  return create;
}

export const ModalField = {
  text: makeDescriptor("text"),
  stringSelect: makeDescriptor("stringSelect"),
  userSelect: makeDescriptor("userSelect"),
  roleSelect: makeDescriptor("roleSelect"),
  channelSelect: makeDescriptor("channelSelect"),
  mentionableSelect: makeDescriptor("mentionableSelect"),
  fileUpload: makeDescriptor("fileUpload"),
  radio: makeDescriptor("radio"),
  checkboxGroup: makeDescriptor("checkboxGroup"),
  checkbox: makeDescriptor("checkbox"),
  colorPicker: makeDescriptor("colorPicker"),
} as const;

export type ModalFieldsRecord = Readonly<Record<string, ModalFieldDescriptor>>;

export type ModalFieldsInput = ReadonlyArray<string> | ModalFieldsRecord;

export type ModalFieldValueFor<D extends ModalFieldDescriptor> =
  D extends ModalFieldDescriptor<"text", infer Req>
    ? Req extends false
      ? Option.Option<string>
      : string
    : D extends ModalFieldDescriptor<"radio", infer Req>
      ? Req extends false
        ? Option.Option<string>
        : string
      : D extends ModalFieldDescriptor<"stringSelect">
        ? ReadonlyArray<string>
        : D extends ModalFieldDescriptor<"userSelect">
          ? ReadonlyArray<UserId>
          : D extends ModalFieldDescriptor<"roleSelect">
            ? ReadonlyArray<RoleId>
            : D extends ModalFieldDescriptor<"channelSelect">
              ? ReadonlyArray<ChannelId>
              : D extends ModalFieldDescriptor<"mentionableSelect">
                ? ReadonlyArray<typeof SnowflakeSchema.Type>
                : D extends ModalFieldDescriptor<"fileUpload">
                  ? ReadonlyArray<AttachmentId>
                  : D extends ModalFieldDescriptor<"checkboxGroup">
                    ? ReadonlyArray<string>
                    : D extends ModalFieldDescriptor<"checkbox">
                      ? boolean
                      : D extends ModalFieldDescriptor<"colorPicker", infer Req>
                        ? Req extends false
                          ? Option.Option<number>
                          : number
                        : never;

export type ModalFieldHandles<Fields extends ModalFieldsInput> =
  Fields extends ReadonlyArray<string>
    ? {
        readonly [K in Fields[number]]: K;
      }
    : Fields extends ModalFieldsRecord
      ? {
          readonly [K in keyof Fields & string]: ModalFieldHandle<K, Fields[K]["kind"]>;
        }
      : never;

export type ModalFieldValues<Fields extends ModalFieldsInput> =
  Fields extends ReadonlyArray<string>
    ? {
        readonly [K in Fields[number]]: string;
      }
    : Fields extends ModalFieldsRecord
      ? {
          readonly [K in keyof Fields & string]: ModalFieldValueFor<Fields[K]>;
        }
      : never;

type ModalFieldExtractedValue =
  | string
  | number
  | boolean
  | Option.Option<string | number>
  | ReadonlyArray<string>
  | ReadonlyArray<UserId>
  | ReadonlyArray<RoleId>
  | ReadonlyArray<ChannelId>
  | ReadonlyArray<typeof SnowflakeSchema.Type>
  | ReadonlyArray<AttachmentId>;

const missingModalFieldError = (
  routeKey: string,
  key: string,
  kind: ModalFieldKind,
): StaleInteractionError =>
  new StaleInteractionError({
    routeKey,
    expected: `modal:field:${key}:${kind}`,
    actual: "missing_or_mismatched_field",
    reason: `Expected ${kind} field "${key}" in modal submission.`,
  });

const extractCollectionField = <T>(
  value: Option.Option<ReadonlyArray<T>>,
  required: boolean,
  routeKey: string,
  key: string,
  kind: ModalFieldKind,
): Effect.Effect<ReadonlyArray<T>, StaleInteractionError> =>
  Option.match(value, {
    onSome: (items) => Effect.succeed(items),
    onNone: () =>
      required ? Effect.fail(missingModalFieldError(routeKey, key, kind)) : Effect.succeed([]),
  });

const extractSingleModalField = (
  key: string,
  descriptor: ModalFieldDescriptor,
  modalFields: ModalFields,
  routeKey: string,
): Effect.Effect<ModalFieldExtractedValue, StaleInteractionError> => {
  switch (descriptor.kind) {
    case "text":
      return Option.match(modalFields.getText(key), {
        onSome: (val) =>
          descriptor.required
            ? Effect.succeed(val)
            : Effect.succeed(val.length > 0 ? Option.some(val) : Option.none()),
        onNone: () =>
          descriptor.required
            ? Effect.fail(missingModalFieldError(routeKey, key, "text"))
            : Effect.succeedNone,
      });
    case "radio":
      return Option.match(modalFields.getRadio(key), {
        onSome: (val) => Effect.succeed(descriptor.required ? val : Option.some(val)),
        onNone: () =>
          descriptor.required
            ? Effect.fail(missingModalFieldError(routeKey, key, "radio"))
            : Effect.succeedNone,
      });
    case "stringSelect":
      return extractCollectionField(
        modalFields.getStringSelect(key),
        descriptor.required,
        routeKey,
        key,
        "stringSelect",
      );
    case "userSelect":
      return extractCollectionField(
        modalFields.getUsers(key),
        descriptor.required,
        routeKey,
        key,
        "userSelect",
      );
    case "roleSelect":
      return extractCollectionField(
        modalFields.getRoles(key),
        descriptor.required,
        routeKey,
        key,
        "roleSelect",
      );
    case "channelSelect":
      return extractCollectionField(
        modalFields.getChannels(key),
        descriptor.required,
        routeKey,
        key,
        "channelSelect",
      );
    case "mentionableSelect":
      return extractCollectionField(
        modalFields.getMentionables(key),
        descriptor.required,
        routeKey,
        key,
        "mentionableSelect",
      );
    case "fileUpload":
      return extractCollectionField(
        modalFields.getFiles(key),
        descriptor.required,
        routeKey,
        key,
        "fileUpload",
      );
    case "checkboxGroup":
      return extractCollectionField(
        modalFields.getCheckboxGroup(key),
        descriptor.required,
        routeKey,
        key,
        "checkboxGroup",
      );
    case "checkbox":
      return Option.match(modalFields.getCheckbox(key), {
        onSome: (checked) => Effect.succeed(checked),
        onNone: () =>
          descriptor.required
            ? Effect.fail(missingModalFieldError(routeKey, key, "checkbox"))
            : Effect.succeed(false),
      });
    case "colorPicker":
      return Option.match(modalFields.getColor(key), {
        onSome: (val) => Effect.succeed(descriptor.required ? val : Option.some(val)),
        onNone: () =>
          descriptor.required
            ? Effect.fail(missingModalFieldError(routeKey, key, "colorPicker"))
            : Effect.succeedNone,
      });
  }
};

const isFieldsArray = (fields: ModalFieldsInput): fields is ReadonlyArray<string> =>
  Array.isArray(fields);

export function buildModalFieldHandles<const Fields extends ModalFieldsInput>(
  fields: Option.Option<Fields>,
): ModalFieldHandles<Fields>;
export function buildModalFieldHandles(
  fields: Option.Option<ModalFieldsInput>,
): Record<string, string> {
  return Option.match(fields, {
    onNone: () => EffectRecord.empty<string, string>(),
    onSome: (declared) => {
      const keys = isFieldsArray(declared) ? declared : Object.keys(declared);

      return EffectRecord.fromIterableWith(keys, (key) => [key, key]);
    },
  });
}

export function extractDeclaredModalFields<const Fields extends ModalFieldsInput>(
  declared: Option.Option<Fields>,
  modalFields: ModalFields,
  routeKey: string,
): Effect.Effect<ModalFieldValues<Fields>, StaleInteractionError>;
export function extractDeclaredModalFields(
  declared: Option.Option<ModalFieldsInput>,
  modalFields: ModalFields,
  routeKey: string,
): Effect.Effect<Record<string, ModalFieldExtractedValue>, StaleInteractionError> {
  return Option.match(declared, {
    onNone: () => Effect.succeed(EffectRecord.empty<string, ModalFieldExtractedValue>()),
    onSome: (fields) => {
      const entries: ReadonlyArray<readonly [string, ModalFieldDescriptor]> = isFieldsArray(fields)
        ? fields.map((key) => [key, { kind: "text", required: true }] as const)
        : Object.entries(fields);

      return Effect.forEach(entries, ([key, descriptor]) =>
        extractSingleModalField(key, descriptor, modalFields, routeKey).pipe(
          Effect.map((value) => [key, value] as const),
        ),
      ).pipe(Effect.map(EffectRecord.fromEntries));
    },
  });
}
