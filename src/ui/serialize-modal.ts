import { Effect, Option, Result, Schema, type Types } from "effect";
import {
  ComponentType,
  TextInputStyle,
  type ChannelSelectComponent,
  type CheckboxComponent,
  type CheckboxGroupComponent,
  type CheckboxGroupOption,
  type ColorPickerComponent,
  type FileUploadComponent,
  type LabelChildComponent,
  type LabelComponent,
  type MentionableSelectComponent,
  type PartialComponentEmoji,
  type RadioGroupComponent,
  type RadioGroupOption,
  type RoleSelectComponent,
  type SelectDefaultValue,
  type SelectOption,
  type StringSelectComponent,
  type TextDisplayComponent,
  type TextInputComponent,
  type UserSelectComponent,
} from "effecord/model/message";
import { InteractionModalCallbackData } from "effecord/rest";
import { UiValidationError } from "#errors";
import { serializeTextChildrenSync } from "#ui/format";
import {
  ModalControlPart,
  OptionPart,
  UiEmoji,
  UiNode,
  UiPart,
  parseEmojiIdSync,
  type CheckboxGroupOptionNode,
  type LabelNode,
  type ModalNode,
  type RadioGroupOptionNode,
  type SelectOptionNode,
  type TextDisplayNode,
  type TextInputNode,
  type TextInputVariant,
} from "#ui/nodes";

type ModalTopLevelComponent = InteractionModalCallbackData["components"][number];

const TEXT_INPUT_STYLES: Readonly<Record<TextInputVariant, TextInputStyle>> = {
  short: TextInputStyle.enums.Short,
  paragraph: TextInputStyle.enums.Paragraph,
};

const isFragmentNode = UiNode.$is("Fragment");
const isSubNode = UiNode.$is("SubNode");
const isLabelNode = UiNode.$is("Label");
const isTextDisplayNode = UiNode.$is("TextDisplay");
const isTextInputNode = UiNode.$is("TextInput");
const isActionRowNode = UiNode.$is("ActionRow");
const isOptionPart = UiPart.$is("Option");
const isModalControlPart = UiPart.$is("ModalControl");
const isSelectOptionPart = OptionPart.$is("SelectOption");
const isDefaultValuePart = OptionPart.$is("DefaultValue");
const isCheckboxGroupOptionPart = OptionPart.$is("CheckboxGroupOption");
const isRadioGroupOptionPart = OptionPart.$is("RadioGroupOption");

const appendFlattenedUiNodes = (nodes: ReadonlyArray<UiNode>, out: Array<UiNode>): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (node === undefined) {
      continue;
    }

    if (isFragmentNode(node)) {
      appendFlattenedUiNodes(node.children, out);
    } else {
      out.push(node);
    }
  }
};

const flattenUiNodes = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
  let hasFragment = false;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (node !== undefined && isFragmentNode(node)) {
      hasFragment = true;
      break;
    }
  }

  if (!hasFragment) {
    return nodes;
  }

  const out: Array<UiNode> = [];
  appendFlattenedUiNodes(nodes, out);

  return out;
};

const recordModalCustomIdSync = (
  customId: string,
  seen: Set<string>,
  path: string,
): UiValidationError | undefined => {
  if (seen.has(customId)) {
    return new UiValidationError({
      code: "DUPLICATE_CUSTOM_ID",
      path,
      limit: Option.none(),
      actual: Option.none(),
      message: `Duplicate customId "${customId}" detected in modal.`,
    });
  }

  seen.add(customId);

  return undefined;
};

const serializeModalEmojiSync = (
  emoji: UiEmoji,
  path: string,
): Result.Result<PartialComponentEmoji, UiValidationError> =>
  UiEmoji.$match(emoji, {
    Unicode: ({ name }) => Result.succeed({ name }),
    Custom: ({ id, name, animated }) => {
      const result: Types.Mutable<PartialComponentEmoji> = {};

      if (Option.isSome(id)) {
        const parsed = parseEmojiIdSync(id.value);

        if (parsed === undefined) {
          return Result.fail(
            new UiValidationError({
              code: "BUILDER_VALIDATION",
              path,
              limit: Option.none(),
              actual: Option.none(),
              message: `Invalid emoji snowflake id: ${id.value}`,
            }),
          );
        }

        result.id = parsed;
      }

      if (Option.isSome(name)) {
        result.name = name.value;
      }

      if (Option.isSome(animated)) {
        result.animated = animated.value;
      }

      return Result.succeed(result);
    },
  });

const resolveSelectOptionNodesSync = (
  propOptions: ReadonlyArray<SelectOptionNode>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Result.Result<ReadonlyArray<SelectOptionNode>, UiValidationError> => {
  const flat = flattenUiNodes(children);

  if (flat.length === 0) {
    return Result.succeed(propOptions);
  }

  const fromChildren: Array<SelectOptionNode> = [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    if (!isSubNode(child) || !isOptionPart(child.part) || !isSelectOptionPart(child.part.part)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: `${path}[${String(index)}]:${child._tag}`,
          limit: Option.none(),
          actual: Option.none(),
          message: `ModalStringSelect only accepts SelectOption children; received ${child._tag}.`,
        }),
      );
    }

    fromChildren.push(child.part.part.option);
  }

  return Result.succeed(fromChildren);
};

const serializeSelectOptionsSync = (
  options: ReadonlyArray<SelectOptionNode>,
  path: string,
): Result.Result<ReadonlyArray<SelectOption>, UiValidationError> => {
  const out: Array<SelectOption> = [];
  const seenValues = new Set<string>();

  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];

    if (option === undefined) {
      continue;
    }

    if (seenValues.has(option.value)) {
      return Result.fail(
        new UiValidationError({
          code: "DUPLICATE_OPTION_VALUE",
          path: `${path}.options[${String(index)}]`,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate option value "${option.value}" in ModalStringSelect.`,
        }),
      );
    }

    seenValues.add(option.value);

    const item: Types.Mutable<SelectOption> = {
      label: option.label,
      value: option.value,
    };

    if (Option.isSome(option.description)) {
      item.description = option.description.value;
    }

    if (Option.isSome(option.emoji)) {
      const emoji = serializeModalEmojiSync(
        option.emoji.value,
        `${path}.options[${String(index)}]`,
      );

      if (Result.isFailure(emoji)) {
        return Result.fail(emoji.failure);
      }

      item.emoji = emoji.success;
    }

    if (Option.isSome(option.default)) {
      item.default = option.default.value;
    }

    out.push(item);
  }

  return Result.succeed(out);
};

const resolveDefaultValuesSync = (
  propDefaults: Option.Option<ReadonlyArray<SelectDefaultValue>>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Result.Result<Option.Option<ReadonlyArray<SelectDefaultValue>>, UiValidationError> => {
  const flat = flattenUiNodes(children);

  if (flat.length === 0) {
    return Result.succeed(propDefaults);
  }

  const values: Array<SelectDefaultValue> = [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    if (!isSubNode(child) || !isOptionPart(child.part) || !isDefaultValuePart(child.part.part)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: `${path}[${String(index)}]:${child._tag}`,
          limit: Option.none(),
          actual: Option.none(),
          message: `Modal entity select only accepts DefaultValue children; received ${child._tag}.`,
        }),
      );
    }

    values.push(child.part.part.value);
  }

  return Result.succeed(Option.some(values));
};

const toChoiceOption = (
  opt: CheckboxGroupOptionNode | RadioGroupOptionNode,
): CheckboxGroupOption => {
  const item: Types.Mutable<CheckboxGroupOption> = {
    label: opt.label,
    value: opt.value,
  };

  if (Option.isSome(opt.description)) {
    item.description = opt.description.value;
  }

  if (Option.isSome(opt.default)) {
    item.default = opt.default.value;
  }

  return item;
};

const resolveCheckboxGroupOptionsSync = (
  propOptions: ReadonlyArray<CheckboxGroupOptionNode>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Result.Result<ReadonlyArray<CheckboxGroupOption>, UiValidationError> => {
  const flat = flattenUiNodes(children);
  const source: Array<CheckboxGroupOptionNode> = flat.length === 0 ? [...propOptions] : [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    if (
      !isSubNode(child) ||
      !isOptionPart(child.part) ||
      !isCheckboxGroupOptionPart(child.part.part)
    ) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: `${path}[${String(index)}]:${child._tag}`,
          limit: Option.none(),
          actual: Option.none(),
          message: `CheckboxGroup only accepts CheckboxGroupOption children; received ${child._tag}.`,
        }),
      );
    }

    source.push(child.part.part.option);
  }

  const seenValues = new Set<string>();
  const out: Array<CheckboxGroupOption> = [];

  for (let index = 0; index < source.length; index += 1) {
    const option = source[index];

    if (option === undefined) {
      continue;
    }

    if (seenValues.has(option.value)) {
      return Result.fail(
        new UiValidationError({
          code: "DUPLICATE_OPTION_VALUE",
          path: `${path}.options[${String(index)}]`,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate option value "${option.value}" in CheckboxGroup.`,
        }),
      );
    }

    seenValues.add(option.value);
    out.push(toChoiceOption(option));
  }

  if (out.length < 1 || out.length > 10) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(out.length < 1 ? 1 : 10),
        actual: Option.some(out.length),
        message: `CheckboxGroup must have between 1 and 10 options; received ${String(out.length)}.`,
      }),
    );
  }

  return Result.succeed(out);
};

const resolveRadioGroupOptionsSync = (
  propOptions: ReadonlyArray<RadioGroupOptionNode>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Result.Result<ReadonlyArray<RadioGroupOption>, UiValidationError> => {
  const flat = flattenUiNodes(children);
  const source: Array<RadioGroupOptionNode> = flat.length === 0 ? [...propOptions] : [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    if (
      !isSubNode(child) ||
      !isOptionPart(child.part) ||
      !isRadioGroupOptionPart(child.part.part)
    ) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: `${path}[${String(index)}]:${child._tag}`,
          limit: Option.none(),
          actual: Option.none(),
          message: `RadioGroup only accepts RadioGroupOption children; received ${child._tag}.`,
        }),
      );
    }

    source.push(child.part.part.option);
  }

  const seenValues = new Set<string>();
  const out: Array<RadioGroupOption> = [];
  let defaultCount = 0;

  for (let index = 0; index < source.length; index += 1) {
    const option = source[index];

    if (option === undefined) {
      continue;
    }

    if (seenValues.has(option.value)) {
      return Result.fail(
        new UiValidationError({
          code: "DUPLICATE_OPTION_VALUE",
          path: `${path}.options[${String(index)}]`,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate option value "${option.value}" in RadioGroup.`,
        }),
      );
    }

    seenValues.add(option.value);

    if (Option.isSome(option.default) && option.default.value) {
      defaultCount += 1;
    }

    out.push(toChoiceOption(option));
  }

  if (out.length < 2 || out.length > 10) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(out.length < 2 ? 2 : 10),
        actual: Option.some(out.length),
        message: `RadioGroup must have between 2 and 10 options; received ${String(out.length)}.`,
      }),
    );
  }

  if (defaultCount > 1) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(1),
        actual: Option.some(defaultCount),
        message: `RadioGroup can have at most 1 default option; received ${String(defaultCount)}.`,
      }),
    );
  }

  return Result.succeed(out);
};

const applyTextInputOptionalFields = (
  target: Types.Mutable<TextInputComponent>,
  source: {
    readonly placeholder: Option.Option<string>;
    readonly value: Option.Option<string>;
    readonly minLength: Option.Option<number>;
    readonly maxLength: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  },
): void => {
  if (Option.isSome(source.placeholder)) {
    target.placeholder = source.placeholder.value;
  }

  if (Option.isSome(source.value)) {
    target.value = source.value.value;
  }

  if (Option.isSome(source.minLength)) {
    target.minLength = source.minLength.value;
  }

  if (Option.isSome(source.maxLength)) {
    target.maxLength = source.maxLength.value;
  }

  if (Option.isSome(source.required)) {
    target.required = source.required.value;
  }
};

const applyModalSelectOptionalFields = (
  target: Types.Mutable<
    | StringSelectComponent
    | UserSelectComponent
    | RoleSelectComponent
    | ChannelSelectComponent
    | MentionableSelectComponent
  >,
  source: {
    readonly placeholder: Option.Option<string>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  },
): void => {
  if (Option.isSome(source.placeholder)) {
    target.placeholder = source.placeholder.value;
  }

  if (Option.isSome(source.minValues)) {
    target.minValues = source.minValues.value;
  }

  if (Option.isSome(source.maxValues)) {
    target.maxValues = source.maxValues.value;
  }

  if (Option.isSome(source.required)) {
    target.required = source.required.value;
  }
};

const serializeModalTextInputSync = (
  node: TextInputNode,
  seen: Set<string>,
  path: string,
): Result.Result<TextInputComponent, UiValidationError> => {
  const dupError = recordModalCustomIdSync(node.customId, seen, path);

  if (dupError !== undefined) {
    return Result.fail(dupError);
  }

  const component: Types.Mutable<TextInputComponent> & { label: string } = {
    type: ComponentType.enums.TextInput,
    customId: node.customId,
    style: TEXT_INPUT_STYLES[node.style],
    label: node.label,
  };

  applyTextInputOptionalFields(component, node);

  return Result.succeed(component);
};

const serializeModalControlSync = (
  control: ModalControlPart,
  seen: Set<string>,
  path: string,
): Result.Result<LabelChildComponent, UiValidationError> =>
  ModalControlPart.$match(control, {
    ShortInput: (input) => {
      const dupError = recordModalCustomIdSync(input.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const component: Types.Mutable<TextInputComponent> = {
        type: ComponentType.enums.TextInput,
        customId: input.field,
        style: TextInputStyle.enums.Short,
      };

      applyTextInputOptionalFields(component, input);

      return Result.succeed(component);
    },
    ParagraphInput: (input) => {
      const dupError = recordModalCustomIdSync(input.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const component: Types.Mutable<TextInputComponent> = {
        type: ComponentType.enums.TextInput,
        customId: input.field,
        style: TextInputStyle.enums.Paragraph,
      };

      applyTextInputOptionalFields(component, input);

      return Result.succeed(component);
    },
    StringSelect: (select) => {
      const dupError = recordModalCustomIdSync(select.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const optionNodes = resolveSelectOptionNodesSync(select.options, select.children, path);

      if (Result.isFailure(optionNodes)) {
        return Result.fail(optionNodes.failure);
      }

      const options = serializeSelectOptionsSync(optionNodes.success, path);

      if (Result.isFailure(options)) {
        return Result.fail(options.failure);
      }

      const component: Types.Mutable<StringSelectComponent> = {
        type: ComponentType.enums.StringSelect,
        customId: select.field,
        options: options.success,
      };

      applyModalSelectOptionalFields(component, select);

      return Result.succeed(component);
    },
    UserSelect: (select) => {
      const dupError = recordModalCustomIdSync(select.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const defaultValues = resolveDefaultValuesSync(select.defaultValues, select.children, path);

      if (Result.isFailure(defaultValues)) {
        return Result.fail(defaultValues.failure);
      }

      const component: Types.Mutable<UserSelectComponent> = {
        type: ComponentType.enums.UserSelect,
        customId: select.field,
      };

      if (Option.isSome(defaultValues.success)) {
        component.defaultValues = defaultValues.success.value;
      }

      applyModalSelectOptionalFields(component, select);

      return Result.succeed(component);
    },
    RoleSelect: (select) => {
      const dupError = recordModalCustomIdSync(select.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const defaultValues = resolveDefaultValuesSync(select.defaultValues, select.children, path);

      if (Result.isFailure(defaultValues)) {
        return Result.fail(defaultValues.failure);
      }

      const component: Types.Mutable<RoleSelectComponent> = {
        type: ComponentType.enums.RoleSelect,
        customId: select.field,
      };

      if (Option.isSome(defaultValues.success)) {
        component.defaultValues = defaultValues.success.value;
      }

      applyModalSelectOptionalFields(component, select);

      return Result.succeed(component);
    },
    ChannelSelect: (select) => {
      const dupError = recordModalCustomIdSync(select.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const defaultValues = resolveDefaultValuesSync(select.defaultValues, select.children, path);

      if (Result.isFailure(defaultValues)) {
        return Result.fail(defaultValues.failure);
      }

      const component: Types.Mutable<ChannelSelectComponent> = {
        type: ComponentType.enums.ChannelSelect,
        customId: select.field,
      };

      if (Option.isSome(select.channelTypes)) {
        component.channelTypes = select.channelTypes.value;
      }

      if (Option.isSome(defaultValues.success)) {
        component.defaultValues = defaultValues.success.value;
      }

      applyModalSelectOptionalFields(component, select);

      return Result.succeed(component);
    },
    MentionableSelect: (select) => {
      const dupError = recordModalCustomIdSync(select.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const defaultValues = resolveDefaultValuesSync(select.defaultValues, select.children, path);

      if (Result.isFailure(defaultValues)) {
        return Result.fail(defaultValues.failure);
      }

      const component: Types.Mutable<MentionableSelectComponent> = {
        type: ComponentType.enums.MentionableSelect,
        customId: select.field,
      };

      if (Option.isSome(defaultValues.success)) {
        component.defaultValues = defaultValues.success.value;
      }

      applyModalSelectOptionalFields(component, select);

      return Result.succeed(component);
    },
    FileUpload: (upload) => {
      const dupError = recordModalCustomIdSync(upload.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const component: Types.Mutable<FileUploadComponent> = {
        type: ComponentType.enums.FileUpload,
        customId: upload.field,
      };

      if (Option.isSome(upload.minValues)) {
        component.minValues = upload.minValues.value;
      }

      if (Option.isSome(upload.maxValues)) {
        component.maxValues = upload.maxValues.value;
      }

      if (Option.isSome(upload.required)) {
        component.required = upload.required.value;
      }

      if (Option.isSome(upload.fileTypes)) {
        if (upload.fileTypes.value.length > 10) {
          return Result.fail(
            new UiValidationError({
              code: "BUILDER_VALIDATION",
              path: `${path}.fileTypes`,
              limit: Option.some(10),
              actual: Option.some(upload.fileTypes.value.length),
              message: `FileUpload supports at most 10 fileTypes; received ${String(upload.fileTypes.value.length)}.`,
            }),
          );
        }

        component.fileTypes = upload.fileTypes.value;
      }

      return Result.succeed(component);
    },
    Checkbox: (checkbox) => {
      const dupError = recordModalCustomIdSync(checkbox.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const component: Types.Mutable<CheckboxComponent> = {
        type: ComponentType.enums.Checkbox,
        customId: checkbox.field,
      };

      if (Option.isSome(checkbox.default)) {
        component.default = checkbox.default.value;
      }

      return Result.succeed(component);
    },
    CheckboxGroup: (group) => {
      const dupError = recordModalCustomIdSync(group.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const options = resolveCheckboxGroupOptionsSync(group.options, group.children, path);

      if (Result.isFailure(options)) {
        return Result.fail(options.failure);
      }

      const component: Types.Mutable<CheckboxGroupComponent> = {
        type: ComponentType.enums.CheckboxGroup,
        customId: group.field,
        options: options.success,
      };

      if (Option.isSome(group.minValues)) {
        component.minValues = group.minValues.value;
      }

      if (Option.isSome(group.maxValues)) {
        component.maxValues = group.maxValues.value;
      }

      if (Option.isSome(group.required)) {
        component.required = group.required.value;
      }

      return Result.succeed(component);
    },
    RadioGroup: (group) => {
      const dupError = recordModalCustomIdSync(group.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const options = resolveRadioGroupOptionsSync(group.options, group.children, path);

      if (Result.isFailure(options)) {
        return Result.fail(options.failure);
      }

      const component: Types.Mutable<RadioGroupComponent> = {
        type: ComponentType.enums.RadioGroup,
        customId: group.field,
        options: options.success,
      };

      if (Option.isSome(group.required)) {
        component.required = group.required.value;
      }

      return Result.succeed(component);
    },
    ColorPicker: (picker) => {
      const dupError = recordModalCustomIdSync(picker.field, seen, path);

      if (dupError !== undefined) {
        return Result.fail(dupError);
      }

      const component: Types.Mutable<ColorPickerComponent> = {
        type: ComponentType.enums.ColorPicker,
        customId: picker.field,
      };

      if (Option.isSome(picker.required)) {
        component.required = picker.required.value;
      }

      if (Option.isSome(picker.default)) {
        const value = picker.default.value;

        if (!Number.isInteger(value) || value < 0 || value > 0xffffff) {
          return Result.fail(
            new UiValidationError({
              code: "BUILDER_VALIDATION",
              path: `${path}.default`,
              limit: Option.some(0xffffff),
              actual: Option.some(value),
              message: `ColorPicker default must be an integer between 0 and 0xffffff (16777215); received ${String(value)}.`,
            }),
          );
        }

        component.default = value;
      }

      return Result.succeed(component);
    },
  });

const serializeModalLabelSync = (
  labelNode: LabelNode,
  seen: Set<string>,
  path: string,
): Result.Result<LabelComponent, UiValidationError> => {
  const flat = flattenUiNodes(labelNode.children);

  if (flat.length !== 1) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path,
        limit: Option.some(1),
        actual: Option.some(flat.length),
        message: "Label must wrap exactly one modal control component.",
      }),
    );
  }

  const child = flat[0];

  if (child === undefined || !isSubNode(child) || !isModalControlPart(child.part)) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path: `${path}[0]`,
        limit: Option.none(),
        actual: Option.none(),
        message:
          "Label only accepts modal control children (ShortInput, ParagraphInput, Modal*Select, FileUpload, Checkbox, CheckboxGroup, RadioGroup, ColorPicker).",
      }),
    );
  }

  const controlComponent = serializeModalControlSync(child.part.part, seen, `${path}.component`);

  if (Result.isFailure(controlComponent)) {
    return Result.fail(controlComponent.failure);
  }

  const component: Types.Mutable<LabelComponent> = {
    type: ComponentType.enums.Label,
    label: labelNode.label,
    component: controlComponent.success,
  };

  if (Option.isSome(labelNode.description)) {
    component.description = labelNode.description.value;
  }

  return Result.succeed(component);
};

const serializeModalTextDisplaySync = (
  node: TextDisplayNode,
  path: string,
): Result.Result<TextDisplayComponent, UiValidationError> => {
  if (node.invalidChild) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_TEXT_CHILD",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: "TextDisplay only accepts strings, numbers, and <Format> children.",
      }),
    );
  }

  if (node.richChildren !== undefined) {
    const content = serializeTextChildrenSync(node.richChildren, path);

    if (Result.isFailure(content)) {
      return Result.fail(content.failure);
    }

    return Result.succeed({
      type: ComponentType.enums.TextDisplay,
      content: content.success,
    });
  }

  return Result.succeed({
    type: ComponentType.enums.TextDisplay,
    content: node.content,
  });
};

const serializeModalTopLevelChildSync = (
  child: UiNode,
  seen: Set<string>,
  path: string,
): Result.Result<ModalTopLevelComponent, UiValidationError> => {
  if (isLabelNode(child)) {
    return serializeModalLabelSync(child, seen, path);
  }

  if (isTextDisplayNode(child)) {
    return serializeModalTextDisplaySync(child, path);
  }

  if (isTextInputNode(child)) {
    const textInput = serializeModalTextInputSync(child, seen, path);

    if (Result.isFailure(textInput)) {
      return Result.fail(textInput.failure);
    }

    return Result.succeed({
      type: ComponentType.enums.ActionRow,
      components: [textInput.success],
    });
  }

  if (isActionRowNode(child)) {
    const rowChildren = flattenUiNodes(child.children);

    if (rowChildren.length !== 1) {
      return Result.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.some(1),
          actual: Option.some(rowChildren.length),
          message: "Modal ActionRow must contain exactly one TextInput.",
        }),
      );
    }

    const first = rowChildren[0];

    if (first === undefined || !isTextInputNode(first)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: `${path}[0]`,
          limit: Option.none(),
          actual: Option.none(),
          message: "Modal ActionRow only accepts a single TextInput child.",
        }),
      );
    }

    const textInput = serializeModalTextInputSync(first, seen, `${path}[0]`);

    if (Result.isFailure(textInput)) {
      return Result.fail(textInput.failure);
    }

    return Result.succeed({
      type: ComponentType.enums.ActionRow,
      components: [textInput.success],
    });
  }

  return Result.fail(
    new UiValidationError({
      code: "INVALID_NESTING",
      path,
      limit: Option.none(),
      actual: Option.none(),
      message: `Modal only accepts Label, TextDisplay, ActionRow, or TextInput children; received ${child._tag}.`,
    }),
  );
};

const buildModalCandidateSync = (
  modalNode: ModalNode,
): Result.Result<InteractionModalCallbackData, UiValidationError> => {
  const flat = flattenUiNodes(modalNode.children);

  if (flat.length === 0 || flat.length > 5) {
    return Result.fail(
      new UiValidationError({
        code: "MAX_ACTION_ROWS",
        path: "Modal",
        limit: Option.some(5),
        actual: Option.some(flat.length),
        message: `Modal must contain between 1 and 5 top-level components; received ${String(flat.length)}.`,
      }),
    );
  }

  const components: Array<ModalTopLevelComponent> = [];
  const seen = new Set<string>();

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const component = serializeModalTopLevelChildSync(
      child,
      seen,
      `Modal[${String(index)}]:${child._tag}`,
    );

    if (Result.isFailure(component)) {
      return Result.fail(component.failure);
    }

    components.push(component.success);
  }

  return Result.succeed({
    customId: modalNode.customId,
    title: modalNode.title,
    components,
  });
};

export const serializeModalNode = (
  modalNode: ModalNode,
  skipComponentValidation = false,
): Effect.Effect<InteractionModalCallbackData, UiValidationError> => {
  const candidate = buildModalCandidateSync(modalNode);

  if (Result.isFailure(candidate)) {
    return Effect.fail(candidate.failure);
  }

  if (skipComponentValidation) {
    return Effect.succeed(candidate.success);
  }

  return InteractionModalCallbackData.makeEffect(candidate.success).pipe(
    Effect.mapError(
      (issue) =>
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path: "modal",
          limit: Option.none(),
          actual: Option.none(),
          message: new Schema.SchemaError(issue).message,
        }),
    ),
  );
};
