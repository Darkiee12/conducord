import { Option } from "effect";
import type { KnownChannelType } from "effecord/model/channel";
import type { SelectDefaultValue } from "effecord/model/message";
import {
  ModalControlPart,
  OptionPart,
  UiNode,
  UiPart,
  normalizeChildren,
  normalizeEmoji,
  type CheckboxGroupOptionNode,
  type LabelNode,
  type ModalFieldHandle,
  type RadioGroupOptionNode,
  type SelectOptionInput,
  type SelectOptionNode,
  type SubNode,
  type UiChild,
} from "#ui/nodes";

export interface LabelProps {
  readonly label: string;
  readonly description?: string;
  readonly children: UiChild | ReadonlyArray<UiChild>;
}

export const Label = (props: LabelProps): LabelNode =>
  UiNode.Label({
    label: props.label,
    description: Option.fromUndefinedOr(props.description),
    children: normalizeChildren(props.children),
  });

export interface ModalTextInputBaseProps {
  readonly field: ModalFieldHandle<string, "text"> | string;
  readonly placeholder?: string;
  readonly value?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly required?: boolean;
  readonly disabled?: never;
}

export const ShortInput = (props: ModalTextInputBaseProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.ShortInput({
        field: props.field,
        placeholder: Option.fromUndefinedOr(props.placeholder),
        value: Option.fromUndefinedOr(props.value),
        minLength: Option.fromUndefinedOr(props.minLength),
        maxLength: Option.fromUndefinedOr(props.maxLength),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

export const ParagraphInput = (props: ModalTextInputBaseProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.ParagraphInput({
        field: props.field,
        placeholder: Option.fromUndefinedOr(props.placeholder),
        value: Option.fromUndefinedOr(props.value),
        minLength: Option.fromUndefinedOr(props.minLength),
        maxLength: Option.fromUndefinedOr(props.maxLength),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

const normalizeModalSelectOption = (option: SelectOptionInput): SelectOptionNode => ({
  label: option.label,
  value: option.value,
  description: Option.fromUndefinedOr(option.description),
  emoji: Option.map(Option.fromUndefinedOr(option.emoji), normalizeEmoji),
  default: Option.fromUndefinedOr(option.default),
});

interface ModalSelectCommonProps {
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly disabled?: never;
}

export type ModalStringSelectProps = ModalSelectCommonProps &
  (
    | {
        readonly field: ModalFieldHandle<string, "stringSelect"> | string;
        readonly options: ReadonlyArray<SelectOptionInput>;
        readonly children?: never;
      }
    | {
        readonly field: ModalFieldHandle<string, "stringSelect"> | string;
        readonly options?: never;
        readonly children: UiChild | ReadonlyArray<UiChild>;
      }
  );

export const ModalStringSelect = (props: ModalStringSelectProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.StringSelect({
        field: props.field,
        options: props.options !== undefined ? props.options.map(normalizeModalSelectOption) : [],
        children: normalizeChildren(props.children),
        placeholder: Option.fromUndefinedOr(props.placeholder),
        minValues: Option.fromUndefinedOr(props.minValues),
        maxValues: Option.fromUndefinedOr(props.maxValues),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

type ModalEntitySelectDefaults =
  | {
      readonly defaultValues: ReadonlyArray<SelectDefaultValue>;
      readonly children?: never;
    }
  | {
      readonly defaultValues?: never;
      readonly children?: UiChild | ReadonlyArray<UiChild>;
    };

export type ModalUserSelectProps = ModalSelectCommonProps &
  ModalEntitySelectDefaults & {
    readonly field: ModalFieldHandle<string, "userSelect"> | string;
  };

export const ModalUserSelect = (props: ModalUserSelectProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.UserSelect({
        field: props.field,
        defaultValues: Option.fromUndefinedOr(props.defaultValues),
        children: normalizeChildren(props.children),
        placeholder: Option.fromUndefinedOr(props.placeholder),
        minValues: Option.fromUndefinedOr(props.minValues),
        maxValues: Option.fromUndefinedOr(props.maxValues),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

export type ModalRoleSelectProps = ModalSelectCommonProps &
  ModalEntitySelectDefaults & {
    readonly field: ModalFieldHandle<string, "roleSelect"> | string;
  };

export const ModalRoleSelect = (props: ModalRoleSelectProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.RoleSelect({
        field: props.field,
        defaultValues: Option.fromUndefinedOr(props.defaultValues),
        children: normalizeChildren(props.children),
        placeholder: Option.fromUndefinedOr(props.placeholder),
        minValues: Option.fromUndefinedOr(props.minValues),
        maxValues: Option.fromUndefinedOr(props.maxValues),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

export type ModalChannelSelectProps = ModalSelectCommonProps &
  ModalEntitySelectDefaults & {
    readonly field: ModalFieldHandle<string, "channelSelect"> | string;
    readonly channelTypes?: ReadonlyArray<KnownChannelType>;
  };

export const ModalChannelSelect = (props: ModalChannelSelectProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.ChannelSelect({
        field: props.field,
        channelTypes: Option.fromUndefinedOr(props.channelTypes),
        defaultValues: Option.fromUndefinedOr(props.defaultValues),
        children: normalizeChildren(props.children),
        placeholder: Option.fromUndefinedOr(props.placeholder),
        minValues: Option.fromUndefinedOr(props.minValues),
        maxValues: Option.fromUndefinedOr(props.maxValues),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

export type ModalMentionableSelectProps = ModalSelectCommonProps &
  ModalEntitySelectDefaults & {
    readonly field: ModalFieldHandle<string, "mentionableSelect"> | string;
  };

export const ModalMentionableSelect = (props: ModalMentionableSelectProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.MentionableSelect({
        field: props.field,
        defaultValues: Option.fromUndefinedOr(props.defaultValues),
        children: normalizeChildren(props.children),
        placeholder: Option.fromUndefinedOr(props.placeholder),
        minValues: Option.fromUndefinedOr(props.minValues),
        maxValues: Option.fromUndefinedOr(props.maxValues),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

export interface FileUploadProps {
  readonly field: ModalFieldHandle<string, "fileUpload"> | string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly fileTypes?: ReadonlyArray<string>;
  readonly disabled?: never;
}

export const FileUpload = (props: FileUploadProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.FileUpload({
        field: props.field,
        minValues: Option.fromUndefinedOr(props.minValues),
        maxValues: Option.fromUndefinedOr(props.maxValues),
        required: Option.fromUndefinedOr(props.required),
        fileTypes: Option.fromUndefinedOr(props.fileTypes),
      }),
    }),
  });

export interface CheckboxProps {
  readonly field: ModalFieldHandle<string, "checkbox"> | string;
  readonly default?: boolean;
  readonly disabled?: never;
}

export const Checkbox = (props: CheckboxProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.Checkbox({
        field: props.field,
        default: Option.fromUndefinedOr(props.default),
      }),
    }),
  });

export interface ChoiceOptionInput {
  readonly label: string;
  readonly value: string;
  readonly description?: string;
  readonly default?: boolean;
}

const normalizeChoiceOption = (input: ChoiceOptionInput): CheckboxGroupOptionNode => ({
  label: input.label,
  value: input.value,
  description: Option.fromUndefinedOr(input.description),
  default: Option.fromUndefinedOr(input.default),
});

export const CheckboxGroupOption = (props: ChoiceOptionInput): SubNode =>
  UiNode.SubNode({
    part: UiPart.Option({
      part: OptionPart.CheckboxGroupOption({
        option: normalizeChoiceOption(props),
      }),
    }),
  });

export const RadioGroupOption = (props: ChoiceOptionInput): SubNode =>
  UiNode.SubNode({
    part: UiPart.Option({
      part: OptionPart.RadioGroupOption({
        option: normalizeChoiceOption(props),
      }),
    }),
  });

export type CheckboxGroupProps =
  | {
      readonly field: ModalFieldHandle<string, "checkboxGroup"> | string;
      readonly options: ReadonlyArray<ChoiceOptionInput>;
      readonly children?: never;
      readonly minValues?: number;
      readonly maxValues?: number;
      readonly required?: boolean;
      readonly disabled?: never;
    }
  | {
      readonly field: ModalFieldHandle<string, "checkboxGroup"> | string;
      readonly options?: never;
      readonly children: UiChild | ReadonlyArray<UiChild>;
      readonly minValues?: number;
      readonly maxValues?: number;
      readonly required?: boolean;
      readonly disabled?: never;
    };

export const CheckboxGroup = (props: CheckboxGroupProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.CheckboxGroup({
        field: props.field,
        options: props.options !== undefined ? props.options.map(normalizeChoiceOption) : [],
        children: normalizeChildren(props.children),
        minValues: Option.fromUndefinedOr(props.minValues),
        maxValues: Option.fromUndefinedOr(props.maxValues),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

export type RadioGroupProps =
  | {
      readonly field: ModalFieldHandle<string, "radio"> | string;
      readonly options: ReadonlyArray<ChoiceOptionInput>;
      readonly children?: never;
      readonly required?: boolean;
      readonly disabled?: never;
    }
  | {
      readonly field: ModalFieldHandle<string, "radio"> | string;
      readonly options?: never;
      readonly children: UiChild | ReadonlyArray<UiChild>;
      readonly required?: boolean;
      readonly disabled?: never;
    };

export const RadioGroup = (props: RadioGroupProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.RadioGroup({
        field: props.field,
        options:
          props.options !== undefined
            ? props.options.map((item): RadioGroupOptionNode => normalizeChoiceOption(item))
            : [],
        children: normalizeChildren(props.children),
        required: Option.fromUndefinedOr(props.required),
      }),
    }),
  });

export interface ColorPickerProps {
  readonly field: ModalFieldHandle<string, "colorPicker"> | string;
  readonly required?: boolean;
  readonly default?: number;
  readonly disabled?: never;
}

export const ColorPicker = (props: ColorPickerProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.ModalControl({
      part: ModalControlPart.ColorPicker({
        field: props.field,
        required: Option.fromUndefinedOr(props.required),
        default: Option.fromUndefinedOr(props.default),
      }),
    }),
  });
