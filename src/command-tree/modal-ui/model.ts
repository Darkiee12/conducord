import { Data, Option, Predicate, Schema } from "effect";
import { ChannelId } from "effecord/model/channel";
import type { SelectDefaultValue } from "effecord/model/message";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";
import type { UiNode } from "#ui/nodes";
import type { FlattenedLeaf } from "#command-tree/compile/shared";
import type { CommandTreeDraftRecord, DraftFieldPrimitive } from "#command-tree/draft/index";
import type { AnyTreeParamDescriptor, EntityParamKind } from "#command-tree/params/index";
import { truncateSurrogateSafe } from "#command-tree/util";

export type EntitySelectKind = Exclude<EntityParamKind, "mentionable">;

export interface SelectChoiceModel {
  readonly label: string;
  readonly value: string;
  readonly description: Option.Option<string>;
  readonly isDefault: boolean;
}

export type ControlPrefill = Data.TaggedEnum<{
  readonly None: {};
  readonly Text: { readonly value: string };
  readonly Numeric: { readonly value: string };
  readonly Choice: { readonly value: string };
  readonly Boolean: { readonly value: boolean };
  readonly Entity: { readonly defaultValues: ReadonlyArray<SelectDefaultValue> };
  readonly MultiChoice: { readonly selected: ReadonlySet<string> };
  readonly Color: { readonly value: number };
  readonly Attachment: { readonly hasSaved: boolean };
}>;

export const ControlPrefill = Data.taggedEnum<ControlPrefill>();

export type ModalControlModel = Data.TaggedEnum<{
  readonly TextInput: {
    readonly field: string;
    readonly required: boolean;
    readonly multiline: boolean;
    readonly placeholder: Option.Option<string>;
    readonly minLength: Option.Option<number>;
    readonly maxLength: Option.Option<number>;
    readonly value: Option.Option<string>;
  };
  readonly StringSelect: {
    readonly field: string;
    readonly required: boolean;
    readonly placeholder: Option.Option<string>;
    readonly choices: ReadonlyArray<SelectChoiceModel>;
  };
  readonly Checkbox: {
    readonly field: string;
    readonly defaultValue: Option.Option<boolean>;
  };
  readonly RadioGroup: {
    readonly field: string;
    readonly required: boolean;
    readonly selected: Option.Option<boolean>;
  };
  readonly EntitySelect: {
    readonly field: string;
    readonly required: boolean;
    readonly kind: EntitySelectKind;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
  };
  readonly MentionableSelect: {
    readonly field: string;
    readonly required: boolean;
  };
  readonly FileUpload: {
    readonly field: string;
    readonly required: boolean;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly fileTypes: Option.Option<ReadonlyArray<string>>;
  };
  readonly ColorPicker: {
    readonly field: string;
    readonly required: boolean;
    readonly defaultValue: Option.Option<number>;
  };
  readonly CheckboxGroup: {
    readonly field: string;
    readonly required: boolean;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly choices: ReadonlyArray<SelectChoiceModel>;
  };
}>;

export const ModalControlModel = Data.taggedEnum<ModalControlModel>();

export interface WizardCardUiOptions<E, R, AckR, AutoR> {
  readonly leaf: FlattenedLeaf<E, R, AckR, AutoR>;
  readonly draft: CommandTreeDraftRecord;
  readonly sectionButtonIds: ReadonlyArray<string>;
  readonly submitCustomId: string;
  readonly cancelCustomId: string;
  readonly clearFileCustomIds: ReadonlyMap<string, string>;
  readonly ephemeral: boolean;
  readonly errorNotice: Option.Option<string>;
}

export interface ActionSelectMenuOption {
  readonly label: string;
  readonly value: string;
  readonly description: string;
}

export interface ActionSelectMenuUiOptions {
  readonly customId: string;
  readonly placeholder: string;
  readonly header: string;
  readonly options: ReadonlyArray<ActionSelectMenuOption>;
  readonly ephemeral: boolean;
  readonly renderMenu?: (selectRow: UiNode) => UiNode;
}

const decodeUserIdOption = Schema.decodeUnknownOption(UserId);

const decodeRoleIdOption = Schema.decodeUnknownOption(RoleId);

const decodeChannelIdOption = Schema.decodeUnknownOption(ChannelId);

const entityDefaultDecoders: Readonly<
  Record<EntitySelectKind, (raw: string) => Option.Option<SelectDefaultValue>>
> = {
  user: (raw) =>
    Option.map(decodeUserIdOption(raw), (id): SelectDefaultValue => ({ id, type: "user" })),
  role: (raw) =>
    Option.map(decodeRoleIdOption(raw), (id): SelectDefaultValue => ({ id, type: "role" })),
  channel: (raw) =>
    Option.map(decodeChannelIdOption(raw), (id): SelectDefaultValue => ({ id, type: "channel" })),
};

export const decodeSelectDefaultValues = (
  saved: Option.Option<DraftFieldPrimitive>,
  kind: EntitySelectKind,
): Option.Option<ReadonlyArray<SelectDefaultValue>> =>
  Option.flatMap(saved, (value) =>
    Predicate.isString(value) || Predicate.isBigInt(value)
      ? Option.map(entityDefaultDecoders[kind](String(value)), (entry) => [entry])
      : Option.none(),
  );

const toChoiceModels = (
  param: Extract<AnyTreeParamDescriptor, { readonly kind: "choices" | "multiChoice" }>,
  limit: number,
  isSelected: (value: string) => boolean,
): ReadonlyArray<SelectChoiceModel> =>
  param.choices.slice(0, limit).map((choice) => ({
    label: truncateSurrogateSafe(choice.name, 100),
    value: choice.value,
    description: Option.map(Option.fromUndefinedOr(choice.description), (text) =>
      truncateSurrogateSafe(text, 100),
    ),
    isDefault: isSelected(choice.value),
  }));

export const toControlPrefill = (
  param: AnyTreeParamDescriptor,
  saved: Option.Option<DraftFieldPrimitive>,
  hasSavedAttachment: boolean,
): ControlPrefill => {
  switch (param.kind) {
    case "string":
      return Option.match(saved, {
        onNone: () => ControlPrefill.None(),
        onSome: (value) =>
          Predicate.isString(value) ? ControlPrefill.Text({ value }) : ControlPrefill.None(),
      });

    case "integer":
    case "number":
      return Option.match(saved, {
        onNone: () => ControlPrefill.None(),
        onSome: (value) =>
          Predicate.isNumber(value)
            ? ControlPrefill.Numeric({ value: String(value) })
            : ControlPrefill.None(),
      });

    case "choices":
      return Option.match(saved, {
        onNone: () => ControlPrefill.None(),
        onSome: (value) =>
          Predicate.isString(value) ? ControlPrefill.Choice({ value }) : ControlPrefill.None(),
      });

    case "boolean":
      return Option.match(saved, {
        onNone: () => ControlPrefill.None(),
        onSome: (value) =>
          Predicate.isBoolean(value) ? ControlPrefill.Boolean({ value }) : ControlPrefill.None(),
      });

    case "user":
    case "role":
    case "channel":
      return Option.match(decodeSelectDefaultValues(saved, param.kind), {
        onNone: () => ControlPrefill.None(),
        onSome: (defaultValues) => ControlPrefill.Entity({ defaultValues }),
      });

    case "mentionable":
      return ControlPrefill.None();

    case "attachment":
      return ControlPrefill.Attachment({ hasSaved: hasSavedAttachment });

    case "color":
      return Option.match(saved, {
        onNone: () => ControlPrefill.None(),
        onSome: (value) =>
          Predicate.isNumber(value) ? ControlPrefill.Color({ value }) : ControlPrefill.None(),
      });

    case "multiChoice":
      return Option.match(saved, {
        onNone: () => ControlPrefill.MultiChoice({ selected: new Set<string>() }),
        onSome: (value) =>
          ControlPrefill.MultiChoice({
            selected: new Set(Array.isArray(value) ? value.filter(Predicate.isString) : []),
          }),
      });
  }
};

const buildEntitySelectModel = (
  kind: EntitySelectKind,
  param: Extract<AnyTreeParamDescriptor, { readonly kind: "user" | "role" | "channel" }>,
  prefill: ControlPrefill,
): ModalControlModel =>
  ModalControlModel.EntitySelect({
    field: param.name,
    required: param.required,
    kind,
    defaultValues: ControlPrefill.$is("Entity")(prefill)
      ? Option.some(prefill.defaultValues)
      : Option.none(),
  });

const buildNumericInputModel = (
  param: Extract<AnyTreeParamDescriptor, { readonly kind: "integer" | "number" }>,
  prefill: ControlPrefill,
): ModalControlModel =>
  ModalControlModel.TextInput({
    field: param.name,
    required: param.required,
    multiline: false,
    placeholder: Option.fromUndefinedOr(param.placeholder),
    minLength: Option.none(),
    maxLength: Option.none(),
    value: ControlPrefill.$is("Numeric")(prefill) ? Option.some(prefill.value) : Option.none(),
  });

const buildChoicesControlModel = (
  param: Extract<AnyTreeParamDescriptor, { readonly kind: "choices" }>,
  prefill: ControlPrefill,
): ModalControlModel => {
  const selected = ControlPrefill.$is("Choice")(prefill)
    ? Option.some(prefill.value)
    : Option.none<string>();

  return ModalControlModel.StringSelect({
    field: param.name,
    required: param.required,
    placeholder: Option.fromUndefinedOr(param.placeholder),
    choices: toChoiceModels(param, 25, (value) =>
      Option.match(selected, {
        onNone: () => false,
        onSome: (current) => current === value,
      }),
    ),
  });
};

const buildBooleanControlModel = (
  param: Extract<AnyTreeParamDescriptor, { readonly kind: "boolean" }>,
  prefill: ControlPrefill,
): ModalControlModel => {
  const selected = ControlPrefill.$is("Boolean")(prefill)
    ? Option.some(prefill.value)
    : Option.none<boolean>();

  return (param.checkbox ?? false)
    ? ModalControlModel.Checkbox({
        field: param.name,
        defaultValue: selected,
      })
    : ModalControlModel.RadioGroup({
        field: param.name,
        required: param.required,
        selected,
      });
};

const buildModalControlModel = (
  param: AnyTreeParamDescriptor,
  prefill: ControlPrefill,
): ModalControlModel => {
  switch (param.kind) {
    case "string":
      return ModalControlModel.TextInput({
        field: param.name,
        required: param.required,
        multiline: param.multiline ?? false,
        placeholder: Option.fromUndefinedOr(param.placeholder),
        minLength: Option.fromUndefinedOr(param.minLength),
        maxLength: Option.fromUndefinedOr(param.maxLength),
        value: ControlPrefill.$is("Text")(prefill) ? Option.some(prefill.value) : Option.none(),
      });

    case "integer":
    case "number":
      return buildNumericInputModel(param, prefill);

    case "choices":
      return buildChoicesControlModel(param, prefill);

    case "boolean":
      return buildBooleanControlModel(param, prefill);

    case "user":
      return buildEntitySelectModel("user", param, prefill);

    case "role":
      return buildEntitySelectModel("role", param, prefill);

    case "channel":
      return buildEntitySelectModel("channel", param, prefill);

    case "mentionable":
      return ModalControlModel.MentionableSelect({
        field: param.name,
        required: param.required,
      });

    case "attachment": {
      const hasSaved = ControlPrefill.$is("Attachment")(prefill) ? prefill.hasSaved : false;

      return ModalControlModel.FileUpload({
        field: param.name,
        required: hasSaved ? false : param.required,
        minValues: Option.fromUndefinedOr(param.minValues),
        maxValues: Option.fromUndefinedOr(param.maxValues),
        fileTypes: Option.fromUndefinedOr(param.fileTypes),
      });
    }

    case "color":
      return ModalControlModel.ColorPicker({
        field: param.name,
        required: param.required,
        defaultValue: ControlPrefill.$is("Color")(prefill)
          ? Option.some(prefill.value)
          : Option.none(),
      });

    case "multiChoice": {
      const selected = ControlPrefill.$is("MultiChoice")(prefill)
        ? prefill.selected
        : new Set<string>();

      return ModalControlModel.CheckboxGroup({
        field: param.name,
        required: param.required,
        minValues: Option.fromUndefinedOr(param.minValues),
        maxValues: Option.fromUndefinedOr(param.maxValues),
        choices: toChoiceModels(param, 10, (value) => selected.has(value)),
      });
    }
  }
};

export const toModalControlModel = (
  param: AnyTreeParamDescriptor,
  saved: Option.Option<DraftFieldPrimitive>,
  hasSavedAttachment: boolean,
): ModalControlModel =>
  buildModalControlModel(param, toControlPrefill(param, saved, hasSavedAttachment));
