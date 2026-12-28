import { Effect, Option, Record as EffectRecord, Schema } from "effect";
import type { ModalFields } from "effecord/interactions";
import type { ChannelId } from "effecord/model/channel";
import type { AttachmentId } from "effecord/model/message";
import type { RoleId } from "effecord/model/role";
import type { Snowflake as SnowflakeSchema } from "effecord/model/snowflake";
import type { UserId } from "effecord/model/user";
import type { ModalFieldHandle, ModalFieldKind } from "#bot/ui-protocol";
import { ModalFieldDecodeError, StaleInteractionError } from "#errors";

export const ModalFieldDescriptorTypeId: unique symbol = Symbol.for(
  "conducord/ModalFieldDescriptor",
);

export interface ModalFieldOptions<Required extends boolean = boolean> {
  readonly required?: Required | undefined;
}

export interface ModalFieldDescriptor<
  Kind extends ModalFieldKind = ModalFieldKind,
  Required extends boolean = boolean,
  A = string,
> {
  readonly [ModalFieldDescriptorTypeId]?: {
    readonly kind?: Kind;
    readonly required?: Required;
    readonly decoded?: () => A;
  };
  readonly kind: Kind;
  readonly required: Required;
  readonly schema?: Schema.Codec<A, string, never, never> | undefined;
}

export interface AnyModalFieldDescriptor {
  readonly kind: ModalFieldKind;
  readonly required: boolean;
  readonly schema?: Schema.Codec<unknown, string, never, never> | undefined;
}

function makeDescriptor<Kind extends ModalFieldKind>(kind: Kind) {
  function create(): ModalFieldDescriptor<Kind, true, string>;
  function create<const Required extends boolean = true>(
    options: ModalFieldOptions<Required>,
  ): ModalFieldDescriptor<Kind, Required, string>;
  function create(
    options?: ModalFieldOptions<boolean>,
  ): ModalFieldDescriptor<Kind, boolean, string> {
    return {
      kind,
      required: options?.required ?? true,
    };
  }

  return create;
}

function makeTextDescriptor() {
  function create(): ModalFieldDescriptor<"text", true, string>;
  function create<const Required extends boolean = true>(options: {
    readonly required?: Required | undefined;
    readonly schema?: undefined;
  }): ModalFieldDescriptor<"text", Required, string>;
  function create<A>(options: {
    readonly required?: true | undefined;
    readonly schema: Schema.Codec<A, string, never, never>;
  }): ModalFieldDescriptor<"text", true, A>;
  function create<A>(options: {
    readonly required: false;
    readonly schema: Schema.Codec<A, string, never, never>;
  }): ModalFieldDescriptor<"text", false, A>;
  function create<A, const Required extends boolean = true>(options: {
    readonly required?: Required | undefined;
    readonly schema: Schema.Codec<A, string, never, never>;
  }): ModalFieldDescriptor<"text", Required, A>;
  function create(options?: {
    readonly required?: boolean | undefined;
    readonly schema?: Schema.Codec<unknown, string, never, never> | undefined;
  }): ModalFieldDescriptor<"text", boolean, unknown> {
    return {
      kind: "text",
      required: options?.required ?? true,
      schema: options?.schema,
    };
  }

  return create;
}

export const ModalField = {
  text: makeTextDescriptor(),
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

export type ModalFieldsRecord = Readonly<Record<string, AnyModalFieldDescriptor>>;

export type ModalFieldsInput = ReadonlyArray<string> | ModalFieldsRecord;

export type ModalFieldValueFor<D extends AnyModalFieldDescriptor> =
  D extends ModalFieldDescriptor<"text", infer Req, infer A>
    ? Req extends false
      ? Option.Option<A>
      : A
    : D extends ModalFieldDescriptor<"radio", infer Req, string>
      ? Req extends false
        ? Option.Option<string>
        : string
      : D extends ModalFieldDescriptor<"stringSelect", boolean, string>
        ? ReadonlyArray<string>
        : D extends ModalFieldDescriptor<"userSelect", boolean, string>
          ? ReadonlyArray<UserId>
          : D extends ModalFieldDescriptor<"roleSelect", boolean, string>
            ? ReadonlyArray<RoleId>
            : D extends ModalFieldDescriptor<"channelSelect", boolean, string>
              ? ReadonlyArray<ChannelId>
              : D extends ModalFieldDescriptor<"mentionableSelect", boolean, string>
                ? ReadonlyArray<typeof SnowflakeSchema.Type>
                : D extends ModalFieldDescriptor<"fileUpload", boolean, string>
                  ? ReadonlyArray<AttachmentId>
                  : D extends ModalFieldDescriptor<"checkboxGroup", boolean, string>
                    ? ReadonlyArray<string>
                    : D extends ModalFieldDescriptor<"checkbox", boolean, string>
                      ? boolean
                      : D extends ModalFieldDescriptor<"colorPicker", infer Req, string>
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

const decodeTextValue = (
  key: string,
  val: string,
  descriptor: AnyModalFieldDescriptor,
  routeKey: string,
): Effect.Effect<unknown, ModalFieldDecodeError> => {
  if (!descriptor.required && val.length === 0) {
    return Effect.succeedNone;
  }

  const schema = descriptor.schema;

  if (schema === undefined) {
    return Effect.succeed(descriptor.required ? val : Option.some(val));
  }

  return Schema.decodeEffect(schema)(val).pipe(
    Effect.map((decoded) => (descriptor.required ? decoded : Option.some(decoded))),
    Effect.mapError(
      (issue) =>
        new ModalFieldDecodeError({
          field: key,
          reason: issue.message,
          routeKey,
        }),
    ),
  );
};

const extractSingleModalField = (
  key: string,
  descriptor: AnyModalFieldDescriptor,
  modalFields: ModalFields,
  routeKey: string,
): Effect.Effect<unknown, StaleInteractionError | ModalFieldDecodeError> => {
  switch (descriptor.kind) {
    case "text":
      return Option.match(modalFields.getText(key), {
        onSome: (val) => decodeTextValue(key, val, descriptor, routeKey),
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
): Effect.Effect<ModalFieldValues<Fields>, StaleInteractionError | ModalFieldDecodeError>;
export function extractDeclaredModalFields(
  declared: Option.Option<ModalFieldsInput>,
  modalFields: ModalFields,
  routeKey: string,
): Effect.Effect<object, StaleInteractionError | ModalFieldDecodeError> {
  return Option.match(declared, {
    onNone: () => Effect.succeed(EffectRecord.empty<string, unknown>()),
    onSome: (fields) => {
      const entries: ReadonlyArray<readonly [string, AnyModalFieldDescriptor]> = isFieldsArray(
        fields,
      )
        ? fields.map((key) => [key, ModalField.text()] as const)
        : Object.entries(fields);

      return Effect.forEach(entries, ([key, descriptor]) =>
        extractSingleModalField(key, descriptor, modalFields, routeKey).pipe(
          Effect.map((value) => [key, value] as const),
        ),
      ).pipe(Effect.map(EffectRecord.fromEntries));
    },
  });
}
