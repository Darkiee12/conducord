import { Effect, HashSet, Option, Result, Schema, type Types } from "effect";
import { EmojiId } from "effecord/model/emoji";
import {
  ComponentType,
  TextInputStyle,
  type ChannelSelectComponent,
  type CheckboxComponent,
  type CheckboxGroupComponent,
  type CheckboxGroupOption,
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
import { serializeTextChildren } from "#ui/format";
import {
  ModalControlPart,
  OptionPart,
  UiEmoji,
  UiNode,
  UiPart,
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

const decodeEmojiId = Schema.decodeUnknownResult(EmojiId);
const encodeModalData = Schema.encodeEffect(InteractionModalCallbackData);
const decodeModalData = Schema.decodeEffect(InteractionModalCallbackData);

const flattenUiNodes = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
  const out: Array<UiNode> = [];

  for (const node of nodes) {
    if (UiNode.$is("Fragment")(node)) {
      out.push(...flattenUiNodes(node.children));
    } else {
      out.push(node);
    }
  }

  return out;
};

const recordModalCustomId = (
  customId: string,
  seen: HashSet.HashSet<string>,
  path: string,
): Effect.Effect<HashSet.HashSet<string>, UiValidationError> => {
  if (HashSet.has(seen, customId)) {
    return Effect.fail(
      new UiValidationError({
        code: "DUPLICATE_CUSTOM_ID",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: `Duplicate customId "${customId}" detected in modal.`,
      }),
    );
  }

  return Effect.succeed(HashSet.add(seen, customId));
};

const serializeModalEmoji = (
  emoji: UiEmoji,
  path: string,
): Effect.Effect<PartialComponentEmoji, UiValidationError> =>
  UiEmoji.$match(emoji, {
    Unicode: ({ name }) => Effect.succeed({ name }),
    Custom: ({ id, name, animated }) =>
      Effect.gen(function* () {
        const result: Types.Mutable<PartialComponentEmoji> = {};

        if (Option.isSome(id)) {
          const parsed = decodeEmojiId(id.value);

          if (Result.isFailure(parsed)) {
            return yield* new UiValidationError({
              code: "BUILDER_VALIDATION",
              path,
              limit: Option.none(),
              actual: Option.none(),
              message: `Invalid emoji snowflake id: ${id.value}`,
            });
          }

          result.id = parsed.success;
        }

        if (Option.isSome(name)) {
          result.name = name.value;
        }

        if (Option.isSome(animated)) {
          result.animated = animated.value;
        }

        return result;
      }),
  });

const resolveSelectOptionNodes = (
  propOptions: ReadonlyArray<SelectOptionNode>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Effect.Effect<ReadonlyArray<SelectOptionNode>, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenUiNodes(children);

    if (flat.length === 0) {
      return propOptions;
    }

    const fromChildren: Array<SelectOptionNode> = [];

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}[${String(index)}]:${child._tag}`;

      if (
        !UiNode.$is("SubNode")(child) ||
        !UiPart.$is("Option")(child.part) ||
        !OptionPart.$is("SelectOption")(child.part.part)
      ) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `ModalStringSelect only accepts SelectOption children; received ${child._tag}.`,
        });
      }

      fromChildren.push(child.part.part.option);
    }

    return fromChildren;
  });

const serializeSelectOptions = (
  options: ReadonlyArray<SelectOptionNode>,
  path: string,
): Effect.Effect<ReadonlyArray<SelectOption>, UiValidationError> =>
  Effect.gen(function* () {
    const out: Array<SelectOption> = [];
    const seenValues = new Set<string>();

    for (const [index, option] of options.entries()) {
      const optionPath = `${path}.options[${String(index)}]`;

      if (seenValues.has(option.value)) {
        return yield* new UiValidationError({
          code: "DUPLICATE_OPTION_VALUE",
          path: optionPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate option value "${option.value}" in ModalStringSelect.`,
        });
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
        item.emoji = yield* serializeModalEmoji(option.emoji.value, optionPath);
      }

      if (Option.isSome(option.default)) {
        item.default = option.default.value;
      }

      out.push(item);
    }

    return out;
  });

const resolveDefaultValues = (
  propDefaults: Option.Option<ReadonlyArray<SelectDefaultValue>>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Effect.Effect<Option.Option<ReadonlyArray<SelectDefaultValue>>, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenUiNodes(children);

    if (flat.length === 0) {
      return propDefaults;
    }

    const values: Array<SelectDefaultValue> = [];

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}[${String(index)}]:${child._tag}`;

      if (
        !UiNode.$is("SubNode")(child) ||
        !UiPart.$is("Option")(child.part) ||
        !OptionPart.$is("DefaultValue")(child.part.part)
      ) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Modal entity select only accepts DefaultValue children; received ${child._tag}.`,
        });
      }

      values.push(child.part.part.value);
    }

    return Option.some(values);
  });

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

const resolveCheckboxGroupOptions = (
  propOptions: ReadonlyArray<CheckboxGroupOptionNode>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Effect.Effect<ReadonlyArray<CheckboxGroupOption>, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenUiNodes(children);
    const source: Array<CheckboxGroupOptionNode> = flat.length === 0 ? [...propOptions] : [];

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}[${String(index)}]:${child._tag}`;

      if (
        !UiNode.$is("SubNode")(child) ||
        !UiPart.$is("Option")(child.part) ||
        !OptionPart.$is("CheckboxGroupOption")(child.part.part)
      ) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `CheckboxGroup only accepts CheckboxGroupOption children; received ${child._tag}.`,
        });
      }

      source.push(child.part.part.option);
    }

    const seenValues = new Set<string>();

    for (const [index, option] of source.entries()) {
      if (seenValues.has(option.value)) {
        return yield* new UiValidationError({
          code: "DUPLICATE_OPTION_VALUE",
          path: `${path}.options[${String(index)}]`,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate option value "${option.value}" in CheckboxGroup.`,
        });
      }

      seenValues.add(option.value);
    }

    return source.map(toChoiceOption);
  });

const resolveRadioGroupOptions = (
  propOptions: ReadonlyArray<RadioGroupOptionNode>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Effect.Effect<ReadonlyArray<RadioGroupOption>, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenUiNodes(children);
    const source: Array<RadioGroupOptionNode> = flat.length === 0 ? [...propOptions] : [];

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}[${String(index)}]:${child._tag}`;

      if (
        !UiNode.$is("SubNode")(child) ||
        !UiPart.$is("Option")(child.part) ||
        !OptionPart.$is("RadioGroupOption")(child.part.part)
      ) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `RadioGroup only accepts RadioGroupOption children; received ${child._tag}.`,
        });
      }

      source.push(child.part.part.option);
    }

    const seenValues = new Set<string>();
    let defaultCount = 0;

    for (const [index, option] of source.entries()) {
      if (seenValues.has(option.value)) {
        return yield* new UiValidationError({
          code: "DUPLICATE_OPTION_VALUE",
          path: `${path}.options[${String(index)}]`,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate option value "${option.value}" in RadioGroup.`,
        });
      }

      seenValues.add(option.value);

      if (Option.isSome(option.default) && option.default.value) {
        defaultCount += 1;
      }
    }

    if (defaultCount > 1) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(1),
        actual: Option.some(defaultCount),
        message: `RadioGroup can have at most 1 default option; received ${String(defaultCount)}.`,
      });
    }

    return source.map(toChoiceOption);
  });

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

const serializeModalTextInput = (
  node: TextInputNode,
  seen: HashSet.HashSet<string>,
  path: string,
): Effect.Effect<readonly [TextInputComponent, HashSet.HashSet<string>], UiValidationError> =>
  Effect.gen(function* () {
    const nextSeen = yield* recordModalCustomId(node.customId, seen, path);

    const component: Types.Mutable<TextInputComponent> & { label: string } = {
      type: ComponentType.enums.TextInput,
      customId: node.customId,
      style: TEXT_INPUT_STYLES[node.style],
      label: node.label,
    };

    applyTextInputOptionalFields(component, node);

    return [component, nextSeen] as const;
  });

const serializeModalControl = (
  control: ModalControlPart,
  seen: HashSet.HashSet<string>,
  path: string,
): Effect.Effect<readonly [LabelChildComponent, HashSet.HashSet<string>], UiValidationError> =>
  ModalControlPart.$match(control, {
    ShortInput: (input) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(input.field, seen, path);

        const component: Types.Mutable<TextInputComponent> = {
          type: ComponentType.enums.TextInput,
          customId: input.field,
          style: TextInputStyle.enums.Short,
        };

        applyTextInputOptionalFields(component, input);

        return [component, nextSeen] as const;
      }),
    ParagraphInput: (input) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(input.field, seen, path);

        const component: Types.Mutable<TextInputComponent> = {
          type: ComponentType.enums.TextInput,
          customId: input.field,
          style: TextInputStyle.enums.Paragraph,
        };

        applyTextInputOptionalFields(component, input);

        return [component, nextSeen] as const;
      }),
    StringSelect: (select) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(select.field, seen, path);
        const optionNodes = yield* resolveSelectOptionNodes(select.options, select.children, path);
        const options = yield* serializeSelectOptions(optionNodes, path);

        const component: Types.Mutable<StringSelectComponent> = {
          type: ComponentType.enums.StringSelect,
          customId: select.field,
          options,
        };

        applyModalSelectOptionalFields(component, select);

        return [component, nextSeen] as const;
      }),
    UserSelect: (select) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(select.field, seen, path);

        const defaultValues = yield* resolveDefaultValues(
          select.defaultValues,
          select.children,
          path,
        );

        const component: Types.Mutable<UserSelectComponent> = {
          type: ComponentType.enums.UserSelect,
          customId: select.field,
        };

        if (Option.isSome(defaultValues)) {
          component.defaultValues = defaultValues.value;
        }

        applyModalSelectOptionalFields(component, select);

        return [component, nextSeen] as const;
      }),
    RoleSelect: (select) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(select.field, seen, path);

        const defaultValues = yield* resolveDefaultValues(
          select.defaultValues,
          select.children,
          path,
        );

        const component: Types.Mutable<RoleSelectComponent> = {
          type: ComponentType.enums.RoleSelect,
          customId: select.field,
        };

        if (Option.isSome(defaultValues)) {
          component.defaultValues = defaultValues.value;
        }

        applyModalSelectOptionalFields(component, select);

        return [component, nextSeen] as const;
      }),
    ChannelSelect: (select) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(select.field, seen, path);

        const defaultValues = yield* resolveDefaultValues(
          select.defaultValues,
          select.children,
          path,
        );

        const component: Types.Mutable<ChannelSelectComponent> = {
          type: ComponentType.enums.ChannelSelect,
          customId: select.field,
        };

        if (Option.isSome(select.channelTypes)) {
          component.channelTypes = select.channelTypes.value;
        }

        if (Option.isSome(defaultValues)) {
          component.defaultValues = defaultValues.value;
        }

        applyModalSelectOptionalFields(component, select);

        return [component, nextSeen] as const;
      }),
    MentionableSelect: (select) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(select.field, seen, path);

        const defaultValues = yield* resolveDefaultValues(
          select.defaultValues,
          select.children,
          path,
        );

        const component: Types.Mutable<MentionableSelectComponent> = {
          type: ComponentType.enums.MentionableSelect,
          customId: select.field,
        };

        if (Option.isSome(defaultValues)) {
          component.defaultValues = defaultValues.value;
        }

        applyModalSelectOptionalFields(component, select);

        return [component, nextSeen] as const;
      }),
    FileUpload: (upload) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(upload.field, seen, path);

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

        return [component, nextSeen] as const;
      }),
    Checkbox: (checkbox) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(checkbox.field, seen, path);

        const component: Types.Mutable<CheckboxComponent> = {
          type: ComponentType.enums.Checkbox,
          customId: checkbox.field,
        };

        if (Option.isSome(checkbox.default)) {
          component.default = checkbox.default.value;
        }

        return [component, nextSeen] as const;
      }),
    CheckboxGroup: (group) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(group.field, seen, path);
        const options = yield* resolveCheckboxGroupOptions(group.options, group.children, path);

        const component: Types.Mutable<CheckboxGroupComponent> = {
          type: ComponentType.enums.CheckboxGroup,
          customId: group.field,
          options,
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

        return [component, nextSeen] as const;
      }),
    RadioGroup: (group) =>
      Effect.gen(function* () {
        const nextSeen = yield* recordModalCustomId(group.field, seen, path);
        const options = yield* resolveRadioGroupOptions(group.options, group.children, path);

        const component: Types.Mutable<RadioGroupComponent> = {
          type: ComponentType.enums.RadioGroup,
          customId: group.field,
          options,
        };

        if (Option.isSome(group.required)) {
          component.required = group.required.value;
        }

        return [component, nextSeen] as const;
      }),
  });

const serializeModalLabel = (
  labelNode: LabelNode,
  seen: HashSet.HashSet<string>,
  path: string,
): Effect.Effect<readonly [LabelComponent, HashSet.HashSet<string>], UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenUiNodes(labelNode.children);

    if (flat.length !== 1) {
      return yield* new UiValidationError({
        code: "INVALID_NESTING",
        path,
        limit: Option.some(1),
        actual: Option.some(flat.length),
        message: "Label must wrap exactly one modal control component.",
      });
    }

    const child = flat[0];

    if (
      child === undefined ||
      !UiNode.$is("SubNode")(child) ||
      !UiPart.$is("ModalControl")(child.part)
    ) {
      return yield* new UiValidationError({
        code: "INVALID_NESTING",
        path: `${path}[0]`,
        limit: Option.none(),
        actual: Option.none(),
        message:
          "Label only accepts modal control children (ShortInput, ParagraphInput, Modal*Select, FileUpload, Checkbox, CheckboxGroup, RadioGroup).",
      });
    }

    const [controlComponent, nextSeen] = yield* serializeModalControl(
      child.part.part,
      seen,
      `${path}.component`,
    );

    const component: Types.Mutable<LabelComponent> = {
      type: ComponentType.enums.Label,
      label: labelNode.label,
      component: controlComponent,
    };

    if (Option.isSome(labelNode.description)) {
      component.description = labelNode.description.value;
    }

    return [component, nextSeen] as const;
  });

const serializeModalTextDisplay = (
  node: TextDisplayNode,
  path: string,
): Effect.Effect<TextDisplayComponent, UiValidationError> =>
  Effect.gen(function* () {
    if (node.invalidChild) {
      return yield* new UiValidationError({
        code: "INVALID_TEXT_CHILD",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: "TextDisplay only accepts strings, numbers, and <Format> children.",
      });
    }

    const content =
      node.richChildren !== undefined
        ? yield* serializeTextChildren(node.richChildren, path)
        : node.content;

    return {
      type: ComponentType.enums.TextDisplay,
      content,
    };
  });

const serializeModalTopLevelChild = (
  child: UiNode,
  seen: HashSet.HashSet<string>,
  path: string,
): Effect.Effect<readonly [ModalTopLevelComponent, HashSet.HashSet<string>], UiValidationError> => {
  if (UiNode.$is("Label")(child)) {
    return serializeModalLabel(child, seen, path);
  }

  if (UiNode.$is("TextDisplay")(child)) {
    return serializeModalTextDisplay(child, path).pipe(
      Effect.map((component) => [component, seen] as const),
    );
  }

  if (UiNode.$is("TextInput")(child)) {
    return serializeModalTextInput(child, seen, path).pipe(
      Effect.map(
        ([textInput, nextSeen]) =>
          [
            {
              type: ComponentType.enums.ActionRow,
              components: [textInput],
            },
            nextSeen,
          ] as const,
      ),
    );
  }

  if (UiNode.$is("ActionRow")(child)) {
    return Effect.gen(function* () {
      const rowChildren = flattenUiNodes(child.children);

      if (rowChildren.length !== 1) {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.some(1),
          actual: Option.some(rowChildren.length),
          message: "Modal ActionRow must contain exactly one TextInput.",
        });
      }

      const first = rowChildren[0];

      if (first === undefined || !UiNode.$is("TextInput")(first)) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: `${path}[0]`,
          limit: Option.none(),
          actual: Option.none(),
          message: "Modal ActionRow only accepts a single TextInput child.",
        });
      }

      const [textInput, nextSeen] = yield* serializeModalTextInput(first, seen, `${path}[0]`);

      return [
        {
          type: ComponentType.enums.ActionRow,
          components: [textInput],
        },
        nextSeen,
      ] as const;
    });
  }

  return Effect.fail(
    new UiValidationError({
      code: "INVALID_NESTING",
      path,
      limit: Option.none(),
      actual: Option.none(),
      message: `Modal only accepts Label, TextDisplay, ActionRow, or TextInput children; received ${child._tag}.`,
    }),
  );
};

export const serializeModalNode = (
  modalNode: ModalNode,
): Effect.Effect<InteractionModalCallbackData, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenUiNodes(modalNode.children);

    if (flat.length === 0 || flat.length > 5) {
      return yield* new UiValidationError({
        code: "MAX_ACTION_ROWS",
        path: "Modal",
        limit: Option.some(5),
        actual: Option.some(flat.length),
        message: `Modal must contain between 1 and 5 top-level components; received ${String(flat.length)}.`,
      });
    }

    const components: Array<ModalTopLevelComponent> = [];
    let seen = HashSet.empty<string>();

    for (const [index, child] of flat.entries()) {
      const [component, nextSeen] = yield* serializeModalTopLevelChild(
        child,
        seen,
        `Modal[${String(index)}]:${child._tag}`,
      );

      seen = nextSeen;
      components.push(component);
    }

    const candidate: InteractionModalCallbackData = {
      customId: modalNode.customId,
      title: modalNode.title,
      components,
    };

    return yield* encodeModalData(candidate).pipe(
      Effect.flatMap(decodeModalData),
      Effect.mapError(
        (error) =>
          new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: "Modal",
            limit: Option.none(),
            actual: Option.none(),
            message: error.message,
          }),
      ),
    );
  });
