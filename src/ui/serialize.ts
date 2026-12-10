import { Effect, HashSet, Match, Option, Predicate, Result, Schema, type Types } from "effect";
import { validateMessageComponents } from "effecord/builders";
import type { InteractionResponseMessageOptions } from "effecord/interactions";
import { EmojiId } from "effecord/model/emoji";
import {
  ButtonStyle,
  ComponentType,
  MessageBitSet,
  SeparatorSpacing,
  type ActionRowComponent,
  type ButtonComponent,
  type ChannelSelectComponent,
  type ContainerChildComponent,
  type ContainerComponent,
  type Embed,
  type FileComponent,
  type MediaGalleryComponent,
  type MediaGalleryItem,
  type MentionableSelectComponent,
  type MessageComponent,
  type MessageFlag,
  type PartialComponentEmoji,
  type PollCreateRequest,
  type RoleSelectComponent,
  type SectionComponent,
  type SelectDefaultValue,
  type SelectOption,
  type SeparatorComponent,
  type StringSelectComponent,
  type TextDisplayComponent,
  type UserSelectComponent,
} from "effecord/model/message";
import { SkuId } from "effecord/model/user";
import type {
  EditMessageBody,
  EditWebhookMessageBody,
  InteractionModalCallbackData,
  PartialAttachment,
  UploadFile,
} from "effecord/rest";
import { UiValidationError } from "#errors";
import { serializeTextChildren, serializeTextContent } from "#ui/format";
import {
  ButtonKind,
  OptionPart,
  UiEmoji,
  UiNode,
  UiPart,
  UiSerializeSymbol,
  type ActionRowNode,
  type ButtonNode,
  type ChannelSelectNode,
  type ContainerNode,
  type EmbedNode,
  type FileNode,
  type InteractiveButtonStyle,
  type MediaGalleryEntry,
  type MediaGalleryNode,
  type MentionableSelectNode,
  type MessageNode,
  type PollNode,
  type RoleSelectNode,
  type SectionNode,
  type SelectOptionNode,
  type SeparatorNode,
  type SeparatorSize,
  type SerializedUiPayload,
  type StringSelectNode,
  type TextDisplayNode,
  type UserSelectNode,
} from "#ui/nodes";
import { serializeEmbedNode, serializeEmbedNodes } from "#ui/serialize-embed";
import { serializeModalNode } from "#ui/serialize-modal";
import { serializePollNode } from "#ui/serialize-poll";

const MAX_CLASSIC_ACTION_ROWS = 5;
const MAX_BUTTONS_PER_ROW = 5;
const MAX_V2_COMPONENTS = 40;
const MAX_FILES_PER_MESSAGE = 10;

const INTERACTIVE_BUTTON_STYLES: Readonly<
  Record<
    InteractiveButtonStyle,
    | typeof ButtonStyle.enums.Primary
    | typeof ButtonStyle.enums.Secondary
    | typeof ButtonStyle.enums.Success
    | typeof ButtonStyle.enums.Danger
  >
> = {
  primary: ButtonStyle.enums.Primary,
  secondary: ButtonStyle.enums.Secondary,
  success: ButtonStyle.enums.Success,
  danger: ButtonStyle.enums.Danger,
};

const SEPARATOR_SPACINGS: Readonly<Record<SeparatorSize, SeparatorSpacing>> = {
  small: SeparatorSpacing.enums.Small,
  large: SeparatorSpacing.enums.Large,
};

export interface SerializedUiMessage extends Omit<InteractionResponseMessageOptions, "embeds"> {
  readonly embeds?: ReadonlyArray<Embed>;
  readonly components: ReadonlyArray<MessageComponent>;
  readonly componentsV2: boolean;
  readonly flags?: MessageBitSet;
  readonly files?: ReadonlyArray<UploadFile>;
  readonly poll?: PollCreateRequest;
  readonly attachments?: ReadonlyArray<PartialAttachment>;
}

export interface EditMessageResult {
  readonly body: EditMessageBody;
  readonly files: ReadonlyArray<UploadFile>;
}

export interface EditWebhookMessageResult {
  readonly body: EditWebhookMessageBody;
  readonly files: ReadonlyArray<UploadFile>;
}

const isFragmentNode = UiNode.$is("Fragment");
const isButtonNode = UiNode.$is("Button");
const isMessageNode = UiNode.$is("Message");
const isModalNode = UiNode.$is("Modal");
const isEmbedNode = UiNode.$is("Embed");
const isPollNode = UiNode.$is("Poll");

const appendFlattenedFragments = (nodes: ReadonlyArray<UiNode>, out: Array<UiNode>): void => {
  for (const node of nodes) {
    if (isFragmentNode(node)) {
      appendFlattenedFragments(node.children, out);
    } else {
      out.push(node);
    }
  }
};

const flattenFragments = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
  let hasFragment = false;

  for (const node of nodes) {
    if (isFragmentNode(node)) {
      hasFragment = true;
      break;
    }
  }

  if (!hasFragment) {
    return nodes;
  }

  const result: Array<UiNode> = [];
  appendFlattenedFragments(nodes, result);

  return result;
};

const isV2Node = UiNode.$match({
  Container: () => true,
  Section: () => true,
  TextDisplay: () => true,
  Separator: () => true,
  MediaGallery: () => true,
  File: () => true,
  ActionRow: () => false,
  Button: () => false,
  StringSelect: () => false,
  UserSelect: () => false,
  RoleSelect: () => false,
  ChannelSelect: () => false,
  MentionableSelect: () => false,
  TextInput: () => false,
  Modal: () => false,
  Message: () => false,
  Fragment: () => false,
  Embed: () => false,
  Poll: () => false,
  Label: () => false,
  SubNode: () => false,
});

const checkNodeNoNestedMessage = (
  node: UiNode,
  nodePath: string,
): Effect.Effect<void, UiValidationError> =>
  UiNode.$match(node, {
    Message: () =>
      Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: nodePath,
          limit: Option.none(),
          actual: Option.none(),
          message:
            "Message must be the root component and cannot be nested or wrapped in a Fragment.",
        }),
      ),
    ActionRow: ({ children }) => checkNoNestedMessage(children, nodePath),
    Container: ({ children }) => checkNoNestedMessage(children, nodePath),
    Modal: ({ children }) => checkNoNestedMessage(children, nodePath),
    Embed: ({ children }) => checkNoNestedMessage(children, nodePath),
    Poll: ({ children }) => checkNoNestedMessage(children, nodePath),
    Label: ({ children }) => checkNoNestedMessage(children, nodePath),
    Section: ({ accessory, children }) =>
      isMessageNode(accessory)
        ? Effect.fail(
            new UiValidationError({
              code: "INVALID_NESTING",
              path: `${nodePath}.accessory`,
              limit: Option.none(),
              actual: Option.none(),
              message:
                "Message must be the root component and cannot be used as a Section accessory.",
            }),
          )
        : checkNoNestedMessage(children, nodePath),
    Button: () => Effect.void,
    StringSelect: () => Effect.void,
    UserSelect: () => Effect.void,
    RoleSelect: () => Effect.void,
    ChannelSelect: () => Effect.void,
    MentionableSelect: () => Effect.void,
    TextInput: () => Effect.void,
    TextDisplay: () => Effect.void,
    Separator: () => Effect.void,
    MediaGallery: () => Effect.void,
    File: () => Effect.void,
    Fragment: () => Effect.void,
    SubNode: () => Effect.void,
  });

const checkNoNestedMessage = (
  nodes: ReadonlyArray<UiNode>,
  path: string,
): Effect.Effect<void, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenFragments(nodes);

    for (const [index, node] of flat.entries()) {
      const nodePath = `${path}[${String(index)}]:${node._tag}`;
      yield* checkNodeNoNestedMessage(node, nodePath);
    }
  });

const countNodeChildren = UiNode.$match({
  ActionRow: ({ children }) => countComponentsRecursive(children),
  Container: ({ children }) => countComponentsRecursive(children),
  Modal: ({ children }) => countComponentsRecursive(children),
  Message: ({ children }) => countComponentsRecursive(children),
  Section: ({ children }) => 1 + countComponentsRecursive(children),
  Button: () => 0,
  StringSelect: () => 0,
  UserSelect: () => 0,
  RoleSelect: () => 0,
  ChannelSelect: () => 0,
  MentionableSelect: () => 0,
  TextInput: () => 0,
  TextDisplay: () => 0,
  Separator: () => 0,
  MediaGallery: () => 0,
  File: () => 0,
  Fragment: () => 0,
  Embed: () => 0,
  Poll: () => 0,
  Label: () => 0,
  SubNode: () => 0,
});

const countComponentsRecursive = (nodes: ReadonlyArray<UiNode>): number => {
  let total = 0;

  for (const node of flattenFragments(nodes)) {
    total += 1 + countNodeChildren(node);
  }

  return total;
};

const recordCustomId = (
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
        message: `Duplicate custom_id "${customId}" in message.`,
      }),
    );
  }

  return Effect.succeed(HashSet.add(seen, customId));
};

const recordInteractiveButtonCustomId = (
  button: ButtonNode,
  seen: HashSet.HashSet<string>,
  path: string,
): Effect.Effect<HashSet.HashSet<string>, UiValidationError> =>
  ButtonKind.$match(button.variant, {
    Interactive: ({ customId }) => recordCustomId(customId, seen, path),
    Link: () => Effect.succeed(seen),
    Premium: () => Effect.succeed(seen),
  });

const checkNodeDuplicateCustomIds = (
  node: UiNode,
  seen: HashSet.HashSet<string>,
  nodePath: string,
): Effect.Effect<HashSet.HashSet<string>, UiValidationError> =>
  UiNode.$match(node, {
    Button: (button) => recordInteractiveButtonCustomId(button, seen, nodePath),
    StringSelect: ({ customId }) => recordCustomId(customId, seen, nodePath),
    UserSelect: ({ customId }) => recordCustomId(customId, seen, nodePath),
    RoleSelect: ({ customId }) => recordCustomId(customId, seen, nodePath),
    ChannelSelect: ({ customId }) => recordCustomId(customId, seen, nodePath),
    MentionableSelect: ({ customId }) => recordCustomId(customId, seen, nodePath),
    TextInput: ({ customId }) => recordCustomId(customId, seen, nodePath),
    ActionRow: ({ children }) => checkDuplicateCustomIds(children, seen, nodePath),
    Container: ({ children }) => checkDuplicateCustomIds(children, seen, nodePath),
    Modal: ({ children }) => checkDuplicateCustomIds(children, seen, nodePath),
    Message: ({ children }) => checkDuplicateCustomIds(children, seen, nodePath),
    Section: ({ accessory, children }) =>
      Effect.gen(function* () {
        const afterAccessory = isButtonNode(accessory)
          ? yield* recordInteractiveButtonCustomId(accessory, seen, `${nodePath}.accessory`)
          : seen;

        return yield* checkDuplicateCustomIds(children, afterAccessory, nodePath);
      }),
    TextDisplay: () => Effect.succeed(seen),
    Separator: () => Effect.succeed(seen),
    MediaGallery: () => Effect.succeed(seen),
    File: () => Effect.succeed(seen),
    Fragment: () => Effect.succeed(seen),
    Embed: () => Effect.succeed(seen),
    Poll: () => Effect.succeed(seen),
    Label: () => Effect.succeed(seen),
    SubNode: () => Effect.succeed(seen),
  });

const checkDuplicateCustomIds = (
  nodes: ReadonlyArray<UiNode>,
  seen: HashSet.HashSet<string>,
  path: string,
): Effect.Effect<HashSet.HashSet<string>, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenFragments(nodes);
    let currentSeen = seen;

    for (const [index, node] of flat.entries()) {
      const nodePath = `${path}[${String(index)}]:${node._tag}`;
      currentSeen = yield* checkNodeDuplicateCustomIds(node, currentSeen, nodePath);
    }

    return currentSeen;
  });

const collectUploadsFromNodes = (nodes: ReadonlyArray<UiNode>, out: Array<UploadFile>): void => {
  for (const node of flattenFragments(nodes)) {
    if (UiNode.$is("File")(node) && Option.isSome(node.upload)) {
      out.push(node.upload.value);
    } else if (UiNode.$is("Container")(node)) {
      collectUploadsFromNodes(node.children, out);
    }
  }
};

const mergeUploadFiles = (
  explicitFiles: Option.Option<ReadonlyArray<UploadFile>>,
  collectedFiles: ReadonlyArray<UploadFile>,
  path: string,
): Effect.Effect<ReadonlyArray<UploadFile>, UiValidationError> =>
  Effect.gen(function* () {
    const combined: Array<UploadFile> = Option.isSome(explicitFiles)
      ? [...explicitFiles.value, ...collectedFiles]
      : [...collectedFiles];

    const byName = new Map<string, UploadFile>();
    const deduped: Array<UploadFile> = [];

    for (const file of combined) {
      if (file.filename.length === 0 || /[/\\]/.test(file.filename)) {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: `Invalid upload filename "${file.filename}".`,
        });
      }

      const existing = byName.get(file.filename);

      if (existing === undefined) {
        byName.set(file.filename, file);
        deduped.push(file);
      } else if (existing !== file) {
        return yield* new UiValidationError({
          code: "DUPLICATE_FILE_NAME",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate upload filename "${file.filename}" with distinct payloads.`,
        });
      }
    }

    if (deduped.length > MAX_FILES_PER_MESSAGE) {
      return yield* new UiValidationError({
        code: "MAX_FILES_EXCEEDED",
        path,
        limit: Option.some(MAX_FILES_PER_MESSAGE),
        actual: Option.some(deduped.length),
        message: `Message can upload at most ${String(MAX_FILES_PER_MESSAGE)} files.`,
      });
    }

    return deduped;
  });

const decodeEmoji = (
  emoji: UiEmoji,
  path: string,
): Effect.Effect<PartialComponentEmoji, UiValidationError> =>
  UiEmoji.$match(emoji, {
    Unicode: ({ name }) => Effect.succeed({ name }),
    Custom: ({ id, name, animated }) =>
      Effect.gen(function* () {
        const payload: Types.Mutable<PartialComponentEmoji> = {};

        if (Option.isSome(id)) {
          payload.id = yield* Schema.decodeEffect(EmojiId)(id.value).pipe(
            Effect.mapError(
              (err) =>
                new UiValidationError({
                  code: "BUILDER_VALIDATION",
                  path,
                  limit: Option.none(),
                  actual: Option.none(),
                  message: `Invalid emoji id: ${String(err)}`,
                }),
            ),
          );
        }

        if (Option.isSome(name)) {
          payload.name = name.value;
        }

        if (Option.isSome(animated)) {
          payload.animated = animated.value;
        }

        return payload;
      }),
  });

const buildButtonComponent = (
  node: ButtonNode,
  path: string,
): Effect.Effect<ButtonComponent, UiValidationError> =>
  ButtonKind.$match(node.variant, {
    Link: ({ url, label, emoji }) =>
      Effect.gen(function* () {
        const linkBtn: Types.Mutable<
          Extract<ButtonComponent, { readonly style: typeof ButtonStyle.enums.Link }>
        > = {
          type: ComponentType.enums.Button,
          style: ButtonStyle.enums.Link,
          url,
        };

        if (Option.isSome(label)) {
          linkBtn.label = label.value;
        }

        if (Option.isSome(emoji)) {
          linkBtn.emoji = yield* decodeEmoji(emoji.value, `${path}.emoji`);
        }

        if (Option.isSome(node.disabled)) {
          linkBtn.disabled = node.disabled.value;
        }

        return linkBtn;
      }),
    Premium: ({ skuId: rawSkuId }) =>
      Effect.gen(function* () {
        const skuId = yield* Schema.decodeEffect(SkuId)(rawSkuId).pipe(
          Effect.mapError(
            (err) =>
              new UiValidationError({
                code: "BUILDER_VALIDATION",
                path,
                limit: Option.none(),
                actual: Option.none(),
                message: `Invalid skuId: ${String(err)}`,
              }),
          ),
        );

        const premiumBtn: Types.Mutable<
          Extract<ButtonComponent, { readonly style: typeof ButtonStyle.enums.Premium }>
        > = {
          type: ComponentType.enums.Button,
          style: ButtonStyle.enums.Premium,
          skuId,
        };

        if (Option.isSome(node.disabled)) {
          premiumBtn.disabled = node.disabled.value;
        }

        return premiumBtn;
      }),
    Interactive: ({ style, customId, label, emoji }) =>
      Effect.gen(function* () {
        const interactiveBtn: Types.Mutable<
          Extract<ButtonComponent, { readonly customId: string }>
        > = {
          type: ComponentType.enums.Button,
          style: INTERACTIVE_BUTTON_STYLES[style],
          customId,
        };

        if (Option.isSome(label)) {
          interactiveBtn.label = label.value;
        }

        if (Option.isSome(emoji)) {
          interactiveBtn.emoji = yield* decodeEmoji(emoji.value, `${path}.emoji`);
        }

        if (Option.isSome(node.disabled)) {
          interactiveBtn.disabled = node.disabled.value;
        }

        return interactiveBtn;
      }),
  });

const buildSelectOption = (
  option: SelectOptionNode,
  path: string,
): Effect.Effect<SelectOption, UiValidationError> =>
  Effect.gen(function* () {
    const payload: Types.Mutable<SelectOption> = {
      label: option.label,
      value: option.value,
    };

    if (Option.isSome(option.description)) {
      payload.description = option.description.value;
    }

    if (Option.isSome(option.emoji)) {
      payload.emoji = yield* decodeEmoji(option.emoji.value, `${path}.emoji`);
    }

    if (Option.isSome(option.default)) {
      payload.default = option.default.value;
    }

    return payload;
  });

const resolveSelectOptionNodes = (
  propOptions: ReadonlyArray<SelectOptionNode>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Effect.Effect<ReadonlyArray<SelectOptionNode>, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenFragments(children);

    if (flat.length === 0) {
      return propOptions;
    }

    const resolved: Array<SelectOptionNode> = [];

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}.children[${String(index)}]:${child._tag}`;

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
          message: `StringSelect only accepts SelectOption children; received ${child._tag}.`,
        });
      }

      resolved.push(child.part.part.option);
    }

    return resolved;
  });

const resolveDefaultValues = (
  propDefaults: Option.Option<ReadonlyArray<SelectDefaultValue>>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Effect.Effect<Option.Option<ReadonlyArray<SelectDefaultValue>>, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenFragments(children);

    if (flat.length === 0) {
      return propDefaults;
    }

    const values: Array<SelectDefaultValue> = [];

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}.children[${String(index)}]:${child._tag}`;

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
          message: `Entity select only accepts DefaultValue children; received ${child._tag}.`,
        });
      }

      values.push(child.part.part.value);
    }

    return Option.some(values);
  });

const buildStringSelectComponent = (
  node: StringSelectNode,
  path: string,
): Effect.Effect<StringSelectComponent, UiValidationError> =>
  Effect.gen(function* () {
    const optionNodes = yield* resolveSelectOptionNodes(node.options, node.children, path);

    if (optionNodes.length === 0 || optionNodes.length > 25) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(optionNodes.length === 0 ? 1 : 25),
        actual: Option.some(optionNodes.length),
        message: `StringSelect must contain between 1 and 25 options; received ${String(optionNodes.length)}.`,
      });
    }

    const options: Array<SelectOption> = [];
    const seenValues = new Set<string>();

    for (const [index, option] of optionNodes.entries()) {
      const optionPath = `${path}.options[${String(index)}]`;

      if (seenValues.has(option.value)) {
        return yield* new UiValidationError({
          code: "DUPLICATE_OPTION_VALUE",
          path: optionPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate option value "${option.value}" in StringSelect.`,
        });
      }

      seenValues.add(option.value);
      options.push(yield* buildSelectOption(option, optionPath));
    }

    const payload: Types.Mutable<StringSelectComponent> = {
      type: ComponentType.enums.StringSelect,
      customId: node.customId,
      options,
    };

    if (Option.isSome(node.placeholder)) {
      payload.placeholder = node.placeholder.value;
    }

    if (Option.isSome(node.minValues)) {
      payload.minValues = node.minValues.value;
    }

    if (Option.isSome(node.maxValues)) {
      payload.maxValues = node.maxValues.value;
    }

    if (Option.isSome(node.required)) {
      payload.required = node.required.value;
    }

    if (Option.isSome(node.disabled)) {
      payload.disabled = node.disabled.value;
    }

    return payload;
  });

const applyEntitySelectFields = (
  payload:
    | Types.Mutable<UserSelectComponent>
    | Types.Mutable<RoleSelectComponent>
    | Types.Mutable<ChannelSelectComponent>
    | Types.Mutable<MentionableSelectComponent>,
  node: UserSelectNode | RoleSelectNode | ChannelSelectNode | MentionableSelectNode,
  defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>,
): void => {
  if (Option.isSome(node.placeholder)) {
    payload.placeholder = node.placeholder.value;
  }

  if (Option.isSome(defaultValues)) {
    payload.defaultValues = defaultValues.value;
  }

  if (Option.isSome(node.minValues)) {
    payload.minValues = node.minValues.value;
  }

  if (Option.isSome(node.maxValues)) {
    payload.maxValues = node.maxValues.value;
  }

  if (Option.isSome(node.required)) {
    payload.required = node.required.value;
  }

  if (Option.isSome(node.disabled)) {
    payload.disabled = node.disabled.value;
  }
};

const buildUserSelectComponent = (
  node: UserSelectNode,
  path: string,
): Effect.Effect<UserSelectComponent, UiValidationError> =>
  Effect.gen(function* () {
    const defaultValues = yield* resolveDefaultValues(node.defaultValues, node.children, path);

    const payload: Types.Mutable<UserSelectComponent> = {
      type: ComponentType.enums.UserSelect,
      customId: node.customId,
    };

    applyEntitySelectFields(payload, node, defaultValues);

    return payload;
  });

const buildRoleSelectComponent = (
  node: RoleSelectNode,
  path: string,
): Effect.Effect<RoleSelectComponent, UiValidationError> =>
  Effect.gen(function* () {
    const defaultValues = yield* resolveDefaultValues(node.defaultValues, node.children, path);

    const payload: Types.Mutable<RoleSelectComponent> = {
      type: ComponentType.enums.RoleSelect,
      customId: node.customId,
    };

    applyEntitySelectFields(payload, node, defaultValues);

    return payload;
  });

const buildChannelSelectComponent = (
  node: ChannelSelectNode,
  path: string,
): Effect.Effect<ChannelSelectComponent, UiValidationError> =>
  Effect.gen(function* () {
    const defaultValues = yield* resolveDefaultValues(node.defaultValues, node.children, path);

    const payload: Types.Mutable<ChannelSelectComponent> = {
      type: ComponentType.enums.ChannelSelect,
      customId: node.customId,
    };

    if (Option.isSome(node.channelTypes)) {
      payload.channelTypes = node.channelTypes.value;
    }

    applyEntitySelectFields(payload, node, defaultValues);

    return payload;
  });

const buildMentionableSelectComponent = (
  node: MentionableSelectNode,
  path: string,
): Effect.Effect<MentionableSelectComponent, UiValidationError> =>
  Effect.gen(function* () {
    const defaultValues = yield* resolveDefaultValues(node.defaultValues, node.children, path);

    const payload: Types.Mutable<MentionableSelectComponent> = {
      type: ComponentType.enums.MentionableSelect,
      customId: node.customId,
    };

    applyEntitySelectFields(payload, node, defaultValues);

    return payload;
  });

type ActionRowSelectComponent =
  | StringSelectComponent
  | UserSelectComponent
  | RoleSelectComponent
  | ChannelSelectComponent
  | MentionableSelectComponent;

const failInvalidActionRowChild = (
  tag: string,
  childPath: string,
): Effect.Effect<never, UiValidationError> =>
  Effect.fail(
    new UiValidationError({
      code: "MIXED_ROW_CHILDREN",
      path: childPath,
      limit: Option.none(),
      actual: Option.none(),
      message: `ActionRow does not accept child component kind "${tag}".`,
    }),
  );

const buildActionRowSelectChild = (
  child: UiNode,
  childPath: string,
): Effect.Effect<ActionRowSelectComponent, UiValidationError> =>
  UiNode.$match(child, {
    StringSelect: (node) => buildStringSelectComponent(node, childPath),
    UserSelect: (node) => buildUserSelectComponent(node, childPath),
    RoleSelect: (node) => buildRoleSelectComponent(node, childPath),
    ChannelSelect: (node) => buildChannelSelectComponent(node, childPath),
    MentionableSelect: (node) => buildMentionableSelectComponent(node, childPath),
    Message: () =>
      Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside ActionRow.",
        }),
      ),
    ActionRow: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Button: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Container: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    File: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Fragment: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    MediaGallery: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Modal: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Section: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Separator: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    TextDisplay: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    TextInput: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Embed: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Poll: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    Label: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
    SubNode: ({ _tag }) => failInvalidActionRowChild(_tag, childPath),
  });

const buildActionRowComponent = (
  node: ActionRowNode,
  path: string,
): Effect.Effect<ActionRowComponent, UiValidationError> =>
  Effect.gen(function* () {
    const children = flattenFragments(node.children);

    if (children.length === 0) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(1),
        actual: Option.some(0),
        message: "ActionRow must contain at least 1 component.",
      });
    }

    const buttons: Array<ButtonComponent> = [];
    const selects: Array<ActionRowSelectComponent> = [];

    for (const [index, child] of children.entries()) {
      const childPath = `${path}.children[${String(index)}]`;

      if (isButtonNode(child)) {
        buttons.push(yield* buildButtonComponent(child, childPath));
      } else {
        selects.push(yield* buildActionRowSelectChild(child, childPath));
      }
    }

    if (buttons.length > 0 && selects.length > 0) {
      return yield* new UiValidationError({
        code: "MIXED_ROW_CHILDREN",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: "ActionRow cannot mix buttons and select menus.",
      });
    }

    if (selects.length > 1) {
      return yield* new UiValidationError({
        code: "MIXED_ROW_CHILDREN",
        path,
        limit: Option.some(1),
        actual: Option.some(selects.length),
        message: "ActionRow can contain at most 1 select menu.",
      });
    }

    if (buttons.length > MAX_BUTTONS_PER_ROW) {
      return yield* new UiValidationError({
        code: "MAX_BUTTONS_PER_ROW",
        path,
        limit: Option.some(MAX_BUTTONS_PER_ROW),
        actual: Option.some(buttons.length),
        message: `ActionRow can contain at most ${String(MAX_BUTTONS_PER_ROW)} buttons.`,
      });
    }

    return {
      type: ComponentType.enums.ActionRow,
      components: buttons.length > 0 ? buttons : selects,
    };
  });

const buildTextDisplayComponent = (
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
        message:
          "TextDisplay only accepts strings, numbers, booleans, null, undefined, and <Format>.",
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

const buildSeparatorComponent = (node: SeparatorNode): SeparatorComponent => {
  const payload: Types.Mutable<SeparatorComponent> = {
    type: ComponentType.enums.Separator,
  };

  if (Option.isSome(node.divider)) {
    payload.divider = node.divider.value;
  }

  if (Option.isSome(node.spacing)) {
    payload.spacing = SEPARATOR_SPACINGS[node.spacing.value];
  }

  return payload;
};

const buildMediaGalleryComponent = (
  node: MediaGalleryNode,
  path: string,
): Effect.Effect<MediaGalleryComponent, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenFragments(node.children);
    const entries: Array<MediaGalleryEntry> = flat.length === 0 ? [...node.items] : [];

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}.children[${String(index)}]:${child._tag}`;

      if (
        !UiNode.$is("SubNode")(child) ||
        !UiPart.$is("Option")(child.part) ||
        !OptionPart.$is("MediaGalleryItem")(child.part.part)
      ) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `MediaGallery only accepts MediaGalleryItem children; received ${child._tag}.`,
        });
      }

      entries.push(child.part.part.entry);
    }

    if (entries.length === 0 || entries.length > 10) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(entries.length === 0 ? 1 : 10),
        actual: Option.some(entries.length),
        message: `MediaGallery must contain between 1 and 10 items; received ${String(entries.length)}.`,
      });
    }

    const items: Array<MediaGalleryItem> = [];

    for (const entry of entries) {
      const item: Types.Mutable<MediaGalleryItem> = {
        media: { url: entry.url },
      };

      if (Option.isSome(entry.description)) {
        item.description = entry.description.value;
      }

      if (Option.isSome(entry.spoiler)) {
        item.spoiler = entry.spoiler.value;
      }

      items.push(item);
    }

    return {
      type: ComponentType.enums.MediaGallery,
      items,
    };
  });

const buildFileComponent = (node: FileNode): FileComponent => {
  const payload: Types.Mutable<FileComponent> = {
    type: ComponentType.enums.File,
    file: { url: node.url },
  };

  if (Option.isSome(node.spoiler)) {
    payload.spoiler = node.spoiler.value;
  }

  return payload;
};

const buildSectionAccessory = (
  accessory: SectionNode["accessory"],
  path: string,
): Effect.Effect<SectionComponent["accessory"], UiValidationError> =>
  Match.value(accessory).pipe(
    Match.tag("Button", (button) => buildButtonComponent(button, path)),
    Match.tag("Message", () =>
      Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be used as a Section accessory.",
        }),
      ),
    ),
    Match.tag("Thumbnail", (thumbnail) => {
      const thumb: Types.Mutable<
        Extract<
          SectionComponent["accessory"],
          { readonly type: typeof ComponentType.enums.Thumbnail }
        >
      > = {
        type: ComponentType.enums.Thumbnail,
        media: { url: thumbnail.url },
      };

      if (Option.isSome(thumbnail.description)) {
        thumb.description = thumbnail.description.value;
      }

      if (Option.isSome(thumbnail.spoiler)) {
        thumb.spoiler = thumbnail.spoiler.value;
      }

      return Effect.succeed(thumb);
    }),
    Match.orElse(({ _tag }) =>
      Effect.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: `Unsupported Section accessory kind: ${_tag}`,
        }),
      ),
    ),
  );

const buildSectionChild = (
  child: UiNode,
  childPath: string,
): Effect.Effect<TextDisplayComponent, UiValidationError> =>
  Match.value(child).pipe(
    Match.tag("TextDisplay", (textDisplay) => buildTextDisplayComponent(textDisplay, childPath)),
    Match.tag("Message", () =>
      Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside Section.",
        }),
      ),
    ),
    Match.orElse(({ _tag }) =>
      Effect.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Section only accepts TextDisplay children, received "${_tag}".`,
        }),
      ),
    ),
  );

const buildSectionComponent = (
  node: SectionNode,
  path: string,
): Effect.Effect<SectionComponent, UiValidationError> =>
  Effect.gen(function* () {
    const texts: Array<TextDisplayComponent> = [];
    const flat = flattenFragments(node.children);

    if (flat.length === 0 || flat.length > 3) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(flat.length === 0 ? 1 : 3),
        actual: Option.some(flat.length),
        message: `Section must contain between 1 and 3 TextDisplay children; received ${String(flat.length)}.`,
      });
    }

    for (const [index, child] of flat.entries()) {
      texts.push(yield* buildSectionChild(child, `${path}.children[${String(index)}]`));
    }

    const accessory = yield* buildSectionAccessory(node.accessory, `${path}.accessory`);

    return {
      type: ComponentType.enums.Section,
      components: texts,
      accessory,
    };
  });

const failInvalidContainerChild = (
  tag: string,
  childPath: string,
): Effect.Effect<never, UiValidationError> =>
  Effect.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path: childPath,
      limit: Option.none(),
      actual: Option.none(),
      message: `Container does not accept child component kind "${tag}".`,
    }),
  );

const buildContainerChild = (
  child: UiNode,
  childPath: string,
): Effect.Effect<ContainerChildComponent, UiValidationError> =>
  UiNode.$match(child, {
    ActionRow: (node) => buildActionRowComponent(node, childPath),
    TextDisplay: (node) => buildTextDisplayComponent(node, childPath),
    Section: (node) => buildSectionComponent(node, childPath),
    MediaGallery: (node) => buildMediaGalleryComponent(node, childPath),
    Separator: (node) => Effect.succeed(buildSeparatorComponent(node)),
    File: (node) => Effect.succeed(buildFileComponent(node)),
    Message: () =>
      Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside Container.",
        }),
      ),
    Button: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    ChannelSelect: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    Container: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    Fragment: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    MentionableSelect: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    Modal: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    RoleSelect: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    StringSelect: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    TextInput: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    UserSelect: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    Embed: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    Poll: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    Label: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
    SubNode: ({ _tag }) => failInvalidContainerChild(_tag, childPath),
  });

const buildContainerComponent = (
  node: ContainerNode,
  path: string,
): Effect.Effect<ContainerComponent, UiValidationError> =>
  Effect.gen(function* () {
    const children: Array<ContainerChildComponent> = [];
    const flat = flattenFragments(node.children);

    if (flat.length === 0 || flat.length > 10) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(flat.length === 0 ? 1 : 10),
        actual: Option.some(flat.length),
        message: `Container must contain between 1 and 10 children; received ${String(flat.length)}.`,
      });
    }

    for (const [index, child] of flat.entries()) {
      children.push(yield* buildContainerChild(child, `${path}.children[${String(index)}]`));
    }

    const payload: Types.Mutable<ContainerComponent> = {
      type: ComponentType.enums.Container,
      components: children,
    };

    if (Option.isSome(node.accentColor)) {
      payload.accentColor = node.accentColor.value;
    }

    if (Option.isSome(node.spoiler)) {
      payload.spoiler = node.spoiler.value;
    }

    return payload;
  });

const failInvalidTopLevelComponent = (
  tag: string,
  path: string,
): Effect.Effect<never, UiValidationError> =>
  Effect.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path,
      limit: Option.none(),
      actual: Option.none(),
      message: `Component kind "${tag}" cannot be used at the message top level.`,
    }),
  );

const buildTopLevelComponent = (
  node: UiNode,
  path: string,
): Effect.Effect<MessageComponent, UiValidationError> =>
  UiNode.$match(node, {
    ActionRow: (actionRow) => buildActionRowComponent(actionRow, path),
    TextDisplay: (textDisplay) => buildTextDisplayComponent(textDisplay, path),
    Separator: (separator) => Effect.succeed(buildSeparatorComponent(separator)),
    MediaGallery: (mediaGallery) => buildMediaGalleryComponent(mediaGallery, path),
    File: (file) => Effect.succeed(buildFileComponent(file)),
    Section: (section) => buildSectionComponent(section, path),
    Container: (container) => buildContainerComponent(container, path),
    Message: () =>
      Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message:
            "Message must be the root component and cannot be nested or wrapped in a Fragment.",
        }),
      ),
    Button: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    ChannelSelect: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    Fragment: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    MentionableSelect: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    Modal: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    RoleSelect: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    StringSelect: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    TextInput: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    UserSelect: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    Embed: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    Poll: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    Label: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
    SubNode: ({ _tag }) => failInvalidTopLevelComponent(_tag, path),
  });

const addMessageFlag = (
  current: Option.Option<MessageBitSet>,
  flag: MessageFlag,
): Option.Option<MessageBitSet> =>
  Option.some(
    Option.match(current, {
      onNone: () => MessageBitSet.of(flag),
      onSome: (existing) => existing.add(flag),
    }),
  );

const finalizeSerializedMessage = (
  rootMessage: MessageNode | undefined,
  content: Option.Option<string>,
  embeds: Option.Option<ReadonlyArray<Embed>>,
  poll: Option.Option<PollCreateRequest>,
  files: ReadonlyArray<UploadFile>,
  components: ReadonlyArray<MessageComponent>,
  hasV2: boolean,
): SerializedUiMessage => {
  let flags = rootMessage !== undefined ? rootMessage.flags : Option.none<MessageBitSet>();

  const isEphemeral =
    rootMessage !== undefined && Option.exists(rootMessage.ephemeral, (value) => value);

  if (isEphemeral) {
    flags = addMessageFlag(flags, "Ephemeral");
  }

  if (hasV2) {
    flags = addMessageFlag(flags, "IsComponentsV2");
  }

  const result: Types.Mutable<SerializedUiMessage> = {
    components,
    componentsV2: hasV2,
  };

  if (Option.isSome(content)) {
    result.content = content.value;
  }

  if (Option.isSome(embeds)) {
    result.embeds = embeds.value;
  }

  if (Option.isSome(poll)) {
    result.poll = poll.value;
  }

  if (files.length > 0) {
    result.files = files;
  }

  if (rootMessage !== undefined) {
    if (Option.isSome(rootMessage.ephemeral)) {
      result.ephemeral = rootMessage.ephemeral.value;
    }

    if (Option.isSome(rootMessage.tts)) {
      result.tts = rootMessage.tts.value;
    }

    if (Option.isSome(rootMessage.allowedMentions)) {
      result.allowedMentions = rootMessage.allowedMentions.value;
    }

    if (Option.isSome(rootMessage.attachments)) {
      result.attachments = rootMessage.attachments.value;
    }
  }

  if (Option.isSome(flags)) {
    result.flags = flags.value;
  }

  return result;
};

const partitionTopLevelNodes = (topLevel: ReadonlyArray<UiNode>) => {
  const embedNodes: Array<EmbedNode> = [];
  const pollNodes: Array<PollNode> = [];
  const componentNodes: Array<UiNode> = [];

  for (const item of topLevel) {
    if (isEmbedNode(item)) {
      embedNodes.push(item);
    } else if (isPollNode(item)) {
      pollNodes.push(item);
    } else {
      componentNodes.push(item);
    }
  }

  return { embedNodes, pollNodes, componentNodes };
};

const validateMessageEnvelope = (
  rootMessage: MessageNode | undefined,
  embedNodes: ReadonlyArray<EmbedNode>,
  pollNodes: ReadonlyArray<PollNode>,
  componentNodes: ReadonlyArray<UiNode>,
  hasV2: boolean,
): Effect.Effect<void, UiValidationError> => {
  const hasLegacyRootFields =
    rootMessage !== undefined &&
    (Option.isSome(rootMessage.content) || Option.isSome(rootMessage.embeds));

  if (hasV2 && (embedNodes.length > 0 || pollNodes.length > 0 || hasLegacyRootFields)) {
    return Effect.fail(
      new UiValidationError({
        code: "V2_INCOMPATIBLE_FIELDS",
        path: "root",
        limit: Option.none(),
        actual: Option.none(),
        message:
          "Components v2 messages cannot combine content, embeds, or polls with v2 components.",
      }),
    );
  }

  if (rootMessage !== undefined && Option.isSome(rootMessage.embeds) && embedNodes.length > 0) {
    return Effect.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "root",
        limit: Option.none(),
        actual: Option.none(),
        message: "Message cannot specify both the embeds prop and <Embed> children.",
      }),
    );
  }

  if (pollNodes.length > 1) {
    return Effect.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "root",
        limit: Option.some(1),
        actual: Option.some(pollNodes.length),
        message: "Message can contain at most 1 <Poll>.",
      }),
    );
  }

  if (!hasV2 && componentNodes.length > MAX_CLASSIC_ACTION_ROWS) {
    return Effect.fail(
      new UiValidationError({
        code: "MAX_ACTION_ROWS",
        path: "root",
        limit: Option.some(MAX_CLASSIC_ACTION_ROWS),
        actual: Option.some(componentNodes.length),
        message: `Message can contain at most ${String(MAX_CLASSIC_ACTION_ROWS)} classic ActionRows.`,
      }),
    );
  }

  if (hasV2) {
    const totalCount = countComponentsRecursive(componentNodes);

    if (totalCount > MAX_V2_COMPONENTS) {
      return Effect.fail(
        new UiValidationError({
          code: "MAX_V2_COMPONENTS",
          path: "root",
          limit: Option.some(MAX_V2_COMPONENTS),
          actual: Option.some(totalCount),
          message: `Components v2 message exceeds ${String(MAX_V2_COMPONENTS)} total components (${String(totalCount)}).`,
        }),
      );
    }
  }

  return Effect.void;
};

export const serializeUi = (node: UiNode): Effect.Effect<SerializedUiMessage, UiValidationError> =>
  Effect.gen(function* () {
    const rootMessage = isMessageNode(node) ? node : undefined;
    const rawChildren = rootMessage !== undefined ? rootMessage.children : [node];

    yield* checkNoNestedMessage(rawChildren, "root");

    const topLevel = flattenFragments(rawChildren);
    const { embedNodes, pollNodes, componentNodes } = partitionTopLevelNodes(topLevel);
    const hasV2 = componentNodes.some(isV2Node);

    yield* validateMessageEnvelope(rootMessage, embedNodes, pollNodes, componentNodes, hasV2);

    yield* checkDuplicateCustomIds(componentNodes, HashSet.empty(), "root");

    const components: Array<MessageComponent> = [];

    for (const [index, item] of componentNodes.entries()) {
      components.push(yield* buildTopLevelComponent(item, `root[${String(index)}]`));
    }

    if (components.length > 0) {
      const validation = validateMessageComponents(components);

      if (Result.isFailure(validation)) {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path: "components",
          limit: Option.none(),
          actual: Option.none(),
          message: validation.failure.reason,
        });
      }
    }

    const content =
      rootMessage !== undefined && Option.isSome(rootMessage.content)
        ? Option.some(yield* serializeTextContent(rootMessage.content.value, "Message.content"))
        : Option.none<string>();

    const embeds =
      embedNodes.length > 0
        ? Option.some(yield* serializeEmbedNodes(embedNodes, "root"))
        : rootMessage !== undefined
          ? rootMessage.embeds
          : Option.none<ReadonlyArray<Embed>>();

    const firstPoll = pollNodes[0];

    const poll =
      firstPoll !== undefined
        ? Option.some(yield* serializePollNode(firstPoll, "root.Poll"))
        : Option.none<PollCreateRequest>();

    const collectedUploads: Array<UploadFile> = [];
    collectUploadsFromNodes(componentNodes, collectedUploads);

    const files = yield* mergeUploadFiles(
      rootMessage !== undefined ? rootMessage.files : Option.none(),
      collectedUploads,
      "root.files",
    );

    return finalizeSerializedMessage(rootMessage, content, embeds, poll, files, components, hasV2);
  });

export const serializeModal = (
  node: UiNode,
): Effect.Effect<InteractionModalCallbackData, UiValidationError> => {
  if (!isModalNode(node)) {
    return Effect.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "root",
        limit: Option.none(),
        actual: Option.none(),
        message: `makeModal expects a Modal root node, received "${node._tag}".`,
      }),
    );
  }

  return serializeModalNode(node);
};

export const makeComponent = (node: UiNode): Effect.Effect<MessageComponent, UiValidationError> =>
  Effect.gen(function* () {
    yield* checkNoNestedMessage([node], "root");
    yield* checkDuplicateCustomIds([node], HashSet.empty(), "root");
    const component = yield* buildTopLevelComponent(node, "root");
    const validation = validateMessageComponents([component]);

    if (Result.isFailure(validation)) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "component",
        limit: Option.none(),
        actual: Option.none(),
        message: validation.failure.reason,
      });
    }

    return component;
  });

export const makeEmbed = (node: UiNode): Effect.Effect<Embed, UiValidationError> => {
  if (!isEmbedNode(node)) {
    return Effect.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "root",
        limit: Option.none(),
        actual: Option.none(),
        message: `makeEmbed expects an Embed root node, received "${node._tag}".`,
      }),
    );
  }

  return serializeEmbedNode(node, "Embed");
};

export const makePoll = (node: UiNode): Effect.Effect<PollCreateRequest, UiValidationError> => {
  if (!isPollNode(node)) {
    return Effect.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "root",
        limit: Option.none(),
        actual: Option.none(),
        message: `makePoll expects a Poll root node, received "${node._tag}".`,
      }),
    );
  }

  return serializePollNode(node, "Poll");
};

const buildEditBody = (
  serialized: SerializedUiMessage,
): Effect.Effect<
  {
    readonly body: EditMessageBody & EditWebhookMessageBody;
    readonly files: ReadonlyArray<UploadFile>;
  },
  UiValidationError
> => {
  if (serialized.poll !== undefined) {
    return Effect.fail(
      new UiValidationError({
        code: "POLL_NOT_ALLOWED_ON_EDIT",
        path: "root.Poll",
        limit: Option.none(),
        actual: Option.none(),
        message: "Discord does not allow adding or modifying polls when editing a message.",
      }),
    );
  }

  const body: Types.Mutable<EditMessageBody & EditWebhookMessageBody> = {
    components: serialized.components,
  };

  if (serialized.content !== undefined) {
    body.content = serialized.content;
  }

  if (serialized.embeds !== undefined) {
    body.embeds = serialized.embeds;
  }

  if (serialized.allowedMentions !== undefined) {
    body.allowedMentions = serialized.allowedMentions;
  }

  if (serialized.flags !== undefined) {
    body.flags = serialized.flags;
  }

  if (serialized.attachments !== undefined) {
    body.attachments = serialized.attachments;
  }

  return Effect.succeed({
    body,
    files: serialized.files ?? [],
  });
};

export const toEditMessageBody = (
  node: UiNode,
): Effect.Effect<EditMessageResult, UiValidationError> =>
  serializeUi(node).pipe(Effect.flatMap(buildEditBody));

export const toEditWebhookMessageBody = (
  node: UiNode,
): Effect.Effect<EditWebhookMessageResult, UiValidationError> =>
  serializeUi(node).pipe(Effect.flatMap(buildEditBody));

export const attachUiSerializer = <N extends UiNode>(node: N): N => {
  if (Predicate.isObject(node)) {
    Object.defineProperty(node, UiSerializeSymbol, {
      enumerable: false,
      configurable: false,
      value: {
        toMessage: Effect.suspend((): Effect.Effect<SerializedUiPayload, UiValidationError> =>
          serializeUi(node),
        ),
        toModal: Effect.suspend(
          (): Effect.Effect<InteractionModalCallbackData, UiValidationError> =>
            serializeModal(node),
        ),
      },
    });
  }

  return node;
};

export const Ui = {
  make: serializeUi,
  makeModal: serializeModal,
  makeComponent,
  makeEmbed,
  makePoll,
  toEditMessageBody,
  toEditWebhookMessageBody,
  serialize: serializeUi,
  serializeModal,
} as const;
