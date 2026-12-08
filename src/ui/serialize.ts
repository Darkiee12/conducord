import { Array as Arr, Effect, HashSet, Match, Option, Result, Schema } from "effect";
import { validateMessageComponents, validateModalComponent } from "effecord/builders";
import type { InteractionResponseMessageOptions } from "effecord/interactions";
import { EmojiId } from "effecord/model/emoji";
import {
  ButtonStyle,
  ComponentType,
  MessageBitSet,
  SeparatorSpacing,
  TextInputStyle,
  type ActionRowComponent,
  type AllowedMentions,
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
  type RoleSelectComponent,
  type SectionComponent,
  type SelectDefaultValue,
  type SelectOption,
  type SeparatorComponent,
  type StringSelectComponent,
  type TextDisplayComponent,
  type TextInputComponent,
  type UserSelectComponent,
} from "effecord/model/message";
import { SkuId } from "effecord/model/user";
import type { InteractionModalCallbackData } from "effecord/rest";
import { UiValidationError } from "#errors";
import {
  ButtonKind,
  ThumbnailAccessory,
  UiEmoji,
  UiNode,
  type ActionRowNode,
  type ButtonNode,
  type ChannelSelectNode,
  type ContainerNode,
  type FileNode,
  type MediaGalleryNode,
  type MentionableSelectNode,
  type MessageNode,
  type RoleSelectNode,
  type SectionNode,
  type SelectOptionNode,
  type SeparatorNode,
  type StringSelectNode,
  type TextDisplayNode,
  type TextInputNode,
  type UserSelectNode,
} from "#ui/nodes";

const MAX_CLASSIC_ACTION_ROWS = 5;
const MAX_BUTTONS_PER_ROW = 5;
const MAX_V2_COMPONENTS = 40;

export interface SerializedUiMessage extends InteractionResponseMessageOptions {
  readonly components: ReadonlyArray<MessageComponent>;
  readonly componentsV2: boolean;
  readonly flags?: MessageBitSet;
}

const isFragmentNode = UiNode.$is("Fragment");
const isButtonNode = UiNode.$is("Button");
const isMessageNode = UiNode.$is("Message");
const isModalNode = UiNode.$is("Modal");
const isTextDisplayNode = UiNode.$is("TextDisplay");
const isTextInputNode = UiNode.$is("TextInput");
const isActionRowNode = UiNode.$is("ActionRow");
const isThumbnailAccessory = ThumbnailAccessory.$is("Thumbnail");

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

interface MutablePartialComponentEmoji {
  id?: EmojiId;
  name?: string;
  animated?: boolean;
}

const decodeEmoji = (
  emoji: UiEmoji,
  path: string,
): Effect.Effect<PartialComponentEmoji, UiValidationError> =>
  UiEmoji.$match(emoji, {
    Unicode: ({ name }) => Effect.succeed({ name }),
    Custom: ({ id, name, animated }) =>
      Effect.gen(function* () {
        const payload: MutablePartialComponentEmoji = {};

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

interface MutableLinkButtonPayload {
  type: typeof ComponentType.enums.Button;
  style: typeof ButtonStyle.enums.Link;
  url: string;
  label?: string;
  emoji?: PartialComponentEmoji;
  disabled?: boolean;
}

interface MutablePremiumButtonPayload {
  type: typeof ComponentType.enums.Button;
  style: typeof ButtonStyle.enums.Premium;
  skuId: SkuId;
  disabled?: boolean;
}

interface MutableInteractiveButtonPayload {
  type: typeof ComponentType.enums.Button;
  style:
    | typeof ButtonStyle.enums.Primary
    | typeof ButtonStyle.enums.Secondary
    | typeof ButtonStyle.enums.Success
    | typeof ButtonStyle.enums.Danger;
  customId: string;
  label?: string;
  emoji?: PartialComponentEmoji;
  disabled?: boolean;
}

const buildButtonComponent = (
  node: ButtonNode,
  path: string,
): Effect.Effect<ButtonComponent, UiValidationError> =>
  ButtonKind.$match(node.variant, {
    Link: ({ url, label, emoji }) =>
      Effect.gen(function* () {
        const linkBtn: MutableLinkButtonPayload = {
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

        const premiumBtn: MutablePremiumButtonPayload = {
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
        const styleCode = Match.value(style).pipe(
          Match.when("primary", () => ButtonStyle.enums.Primary),
          Match.when("secondary", () => ButtonStyle.enums.Secondary),
          Match.when("success", () => ButtonStyle.enums.Success),
          Match.when("danger", () => ButtonStyle.enums.Danger),
          Match.exhaustive,
        );

        const interactiveBtn: MutableInteractiveButtonPayload = {
          type: ComponentType.enums.Button,
          style: styleCode,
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

interface MutableSelectOption {
  label: string;
  value: string;
  description?: string;
  emoji?: PartialComponentEmoji;
  default?: boolean;
}

const buildSelectOption = (
  option: SelectOptionNode,
  path: string,
): Effect.Effect<SelectOption, UiValidationError> =>
  Effect.gen(function* () {
    const payload: MutableSelectOption = {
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

interface MutableStringSelectPayload {
  type: typeof ComponentType.enums.StringSelect;
  customId: string;
  options: ReadonlyArray<SelectOption>;
  placeholder?: string;
  minValues?: number;
  maxValues?: number;
  required?: boolean;
  disabled?: boolean;
}

const buildStringSelectComponent = (
  node: StringSelectNode,
  path: string,
): Effect.Effect<StringSelectComponent, UiValidationError> =>
  Effect.gen(function* () {
    const options: Array<SelectOption> = [];

    for (const [index, option] of node.options.entries()) {
      options.push(yield* buildSelectOption(option, `${path}.options[${String(index)}]`));
    }

    const payload: MutableStringSelectPayload = {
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

interface MutableEntitySelectBase {
  customId: string;
  placeholder?: string;
  defaultValues?: ReadonlyArray<SelectDefaultValue>;
  minValues?: number;
  maxValues?: number;
  required?: boolean;
  disabled?: boolean;
}

const applyEntitySelectFields = (
  payload: MutableEntitySelectBase,
  node: UserSelectNode | RoleSelectNode | ChannelSelectNode | MentionableSelectNode,
): void => {
  if (Option.isSome(node.placeholder)) {
    payload.placeholder = node.placeholder.value;
  }

  if (Option.isSome(node.defaultValues)) {
    payload.defaultValues = node.defaultValues.value;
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

interface MutableUserSelectPayload extends MutableEntitySelectBase {
  type: typeof ComponentType.enums.UserSelect;
}

const buildUserSelectComponent = (node: UserSelectNode): UserSelectComponent => {
  const payload: MutableUserSelectPayload = {
    type: ComponentType.enums.UserSelect,
    customId: node.customId,
  };

  applyEntitySelectFields(payload, node);

  return payload;
};

interface MutableRoleSelectPayload extends MutableEntitySelectBase {
  type: typeof ComponentType.enums.RoleSelect;
}

const buildRoleSelectComponent = (node: RoleSelectNode): RoleSelectComponent => {
  const payload: MutableRoleSelectPayload = {
    type: ComponentType.enums.RoleSelect,
    customId: node.customId,
  };

  applyEntitySelectFields(payload, node);

  return payload;
};

interface MutableChannelSelectPayload extends MutableEntitySelectBase {
  type: typeof ComponentType.enums.ChannelSelect;
  channelTypes?: ReadonlyArray<number>;
}

const buildChannelSelectComponent = (node: ChannelSelectNode): ChannelSelectComponent => {
  const payload: MutableChannelSelectPayload = {
    type: ComponentType.enums.ChannelSelect,
    customId: node.customId,
  };

  if (Option.isSome(node.channelTypes)) {
    payload.channelTypes = node.channelTypes.value;
  }

  applyEntitySelectFields(payload, node);

  return payload;
};

interface MutableMentionableSelectPayload extends MutableEntitySelectBase {
  type: typeof ComponentType.enums.MentionableSelect;
}

const buildMentionableSelectComponent = (
  node: MentionableSelectNode,
): MentionableSelectComponent => {
  const payload: MutableMentionableSelectPayload = {
    type: ComponentType.enums.MentionableSelect,
    customId: node.customId,
  };

  applyEntitySelectFields(payload, node);

  return payload;
};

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
    UserSelect: (node) => Effect.succeed(buildUserSelectComponent(node)),
    RoleSelect: (node) => Effect.succeed(buildRoleSelectComponent(node)),
    ChannelSelect: (node) => Effect.succeed(buildChannelSelectComponent(node)),
    MentionableSelect: (node) => Effect.succeed(buildMentionableSelectComponent(node)),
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
  });

const buildActionRowComponent = (
  node: ActionRowNode,
  path: string,
): Effect.Effect<ActionRowComponent, UiValidationError> =>
  Effect.gen(function* () {
    const children = flattenFragments(node.children);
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
): Effect.Effect<TextDisplayComponent, UiValidationError> => {
  if (node.invalidChild) {
    return Effect.fail(
      new UiValidationError({
        code: "INVALID_TEXT_CHILD",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: "TextDisplay only accepts string, number, false, null, or undefined children.",
      }),
    );
  }

  return Effect.succeed({
    type: ComponentType.enums.TextDisplay,
    content: node.content,
  });
};

interface MutableSeparatorPayload {
  type: typeof ComponentType.enums.Separator;
  divider?: boolean;
  spacing?: SeparatorSpacing;
}

const buildSeparatorComponent = (node: SeparatorNode): SeparatorComponent => {
  const payload: MutableSeparatorPayload = {
    type: ComponentType.enums.Separator,
  };

  if (Option.isSome(node.divider)) {
    payload.divider = node.divider.value;
  }

  if (Option.isSome(node.spacing)) {
    payload.spacing =
      node.spacing.value === "large" ? SeparatorSpacing.enums.Large : SeparatorSpacing.enums.Small;
  }

  return payload;
};

interface MutableMediaGalleryItem {
  media: { readonly url: string };
  description?: string;
  spoiler?: boolean;
}

const buildMediaGalleryComponent = (node: MediaGalleryNode): MediaGalleryComponent => {
  const items: Array<MediaGalleryItem> = [];

  for (const entry of node.items) {
    const item: MutableMediaGalleryItem = {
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
};

interface MutableFilePayload {
  type: typeof ComponentType.enums.File;
  file: { readonly url: string };
  spoiler?: boolean;
}

const buildFileComponent = (node: FileNode): FileComponent => {
  const payload: MutableFilePayload = {
    type: ComponentType.enums.File,
    file: { url: node.url },
  };

  if (Option.isSome(node.spoiler)) {
    payload.spoiler = node.spoiler.value;
  }

  return payload;
};

interface MutableThumbnailPayload {
  type: typeof ComponentType.enums.Thumbnail;
  media: { readonly url: string };
  description?: string;
  spoiler?: boolean;
}

const buildSectionAccessory = (
  accessory: SectionNode["accessory"],
  path: string,
): Effect.Effect<SectionComponent["accessory"], UiValidationError> => {
  if (isButtonNode(accessory)) {
    return buildButtonComponent(accessory, path);
  }

  if (isMessageNode(accessory)) {
    return Effect.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: "Message must be the root component and cannot be used as a Section accessory.",
      }),
    );
  }

  if (!isThumbnailAccessory(accessory)) {
    return Effect.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: `Unsupported Section accessory kind: ${accessory._tag}`,
      }),
    );
  }

  const thumb: MutableThumbnailPayload = {
    type: ComponentType.enums.Thumbnail,
    media: { url: accessory.url },
  };

  if (Option.isSome(accessory.description)) {
    thumb.description = accessory.description.value;
  }

  if (Option.isSome(accessory.spoiler)) {
    thumb.spoiler = accessory.spoiler.value;
  }

  return Effect.succeed(thumb);
};

const buildSectionComponent = (
  node: SectionNode,
  path: string,
): Effect.Effect<SectionComponent, UiValidationError> =>
  Effect.gen(function* () {
    const texts: Array<TextDisplayComponent> = [];
    const flat = flattenFragments(node.children);

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}.children[${String(index)}]`;

      if (isMessageNode(child)) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside Section.",
        });
      }

      if (!isTextDisplayNode(child)) {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Section only accepts TextDisplay children, received "${child._tag}".`,
        });
      }

      texts.push(yield* buildTextDisplayComponent(child, childPath));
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
    MediaGallery: (node) => Effect.succeed(buildMediaGalleryComponent(node)),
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
  });

interface MutableContainerPayload {
  type: typeof ComponentType.enums.Container;
  components: ReadonlyArray<ContainerChildComponent>;
  accentColor?: number | null;
  spoiler?: boolean;
}

const buildContainerComponent = (
  node: ContainerNode,
  path: string,
): Effect.Effect<ContainerComponent, UiValidationError> =>
  Effect.gen(function* () {
    const children: Array<ContainerChildComponent> = [];
    const flat = flattenFragments(node.children);

    for (const [index, child] of flat.entries()) {
      children.push(yield* buildContainerChild(child, `${path}.children[${String(index)}]`));
    }

    const payload: MutableContainerPayload = {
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
    MediaGallery: (mediaGallery) => Effect.succeed(buildMediaGalleryComponent(mediaGallery)),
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

interface MutableSerializedUiMessage {
  components: ReadonlyArray<MessageComponent>;
  componentsV2: boolean;
  content?: string;
  embeds?: ReadonlyArray<Embed>;
  ephemeral?: boolean;
  tts?: boolean;
  allowedMentions?: AllowedMentions;
  flags?: MessageBitSet;
}

const finalizeSerializedMessage = (
  rootMessage: Option.Option<MessageNode>,
  components: ReadonlyArray<MessageComponent>,
  hasV2: boolean,
): SerializedUiMessage => {
  let flags = Option.flatMap(rootMessage, (message) => message.flags);

  const isEphemeral = Option.exists(
    Option.flatMap(rootMessage, (message) => message.ephemeral),
    (value) => value,
  );

  if (isEphemeral) {
    flags = addMessageFlag(flags, "Ephemeral");
  }

  if (hasV2) {
    flags = addMessageFlag(flags, "IsComponentsV2");
  }

  const result: MutableSerializedUiMessage = {
    components,
    componentsV2: hasV2,
  };

  if (Option.isSome(rootMessage)) {
    const message = rootMessage.value;

    if (Option.isSome(message.content)) {
      result.content = message.content.value;
    }

    if (Option.isSome(message.embeds)) {
      result.embeds = message.embeds.value;
    }

    if (Option.isSome(message.ephemeral)) {
      result.ephemeral = message.ephemeral.value;
    }

    if (Option.isSome(message.tts)) {
      result.tts = message.tts.value;
    }

    if (Option.isSome(message.allowedMentions)) {
      result.allowedMentions = message.allowedMentions.value;
    }
  }

  if (Option.isSome(flags)) {
    result.flags = flags.value;
  }

  return result;
};

export const serializeUi = (node: UiNode): Effect.Effect<SerializedUiMessage, UiValidationError> =>
  Effect.gen(function* () {
    const rootMessage: Option.Option<MessageNode> = isMessageNode(node)
      ? Option.some(node)
      : Option.none();

    const rawChildren = Option.match(rootMessage, {
      onNone: () => [node],
      onSome: (message) => message.children,
    });

    yield* checkNoNestedMessage(rawChildren, "root");

    const topLevel = flattenFragments(rawChildren);
    const hasV2 = topLevel.some(isV2Node);

    if (
      Option.isSome(rootMessage) &&
      hasV2 &&
      (Option.isSome(rootMessage.value.content) || Option.isSome(rootMessage.value.embeds))
    ) {
      return yield* new UiValidationError({
        code: "V2_INCOMPATIBLE_FIELDS",
        path: "root",
        limit: Option.none(),
        actual: Option.none(),
        message: "Components v2 messages cannot combine content or embeds with v2 components.",
      });
    }

    if (!hasV2 && topLevel.length > MAX_CLASSIC_ACTION_ROWS) {
      return yield* new UiValidationError({
        code: "MAX_ACTION_ROWS",
        path: "root",
        limit: Option.some(MAX_CLASSIC_ACTION_ROWS),
        actual: Option.some(topLevel.length),
        message: `Message can contain at most ${String(MAX_CLASSIC_ACTION_ROWS)} classic ActionRows.`,
      });
    }

    if (hasV2) {
      const totalCount = countComponentsRecursive(topLevel);

      if (totalCount > MAX_V2_COMPONENTS) {
        return yield* new UiValidationError({
          code: "MAX_V2_COMPONENTS",
          path: "root",
          limit: Option.some(MAX_V2_COMPONENTS),
          actual: Option.some(totalCount),
          message: `Components v2 message exceeds ${String(MAX_V2_COMPONENTS)} total components (${String(totalCount)}).`,
        });
      }
    }

    yield* checkDuplicateCustomIds(topLevel, HashSet.empty(), "root");

    const components: Array<MessageComponent> = [];

    for (const [index, item] of topLevel.entries()) {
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

    return finalizeSerializedMessage(rootMessage, components, hasV2);
  });

interface MutableTextInputPayload {
  type: typeof ComponentType.enums.TextInput;
  customId: string;
  label: string;
  style: TextInputStyle;
  placeholder?: string;
  value?: string;
  minLength?: number;
  maxLength?: number;
  required?: boolean;
}

const buildTextInputComponent = (node: TextInputNode): TextInputComponent => {
  const payload: MutableTextInputPayload = {
    type: ComponentType.enums.TextInput,
    customId: node.customId,
    label: node.label,
    style: node.style === "paragraph" ? TextInputStyle.enums.Paragraph : TextInputStyle.enums.Short,
  };

  if (Option.isSome(node.placeholder)) {
    payload.placeholder = node.placeholder.value;
  }

  if (Option.isSome(node.value)) {
    payload.value = node.value.value;
  }

  if (Option.isSome(node.minLength)) {
    payload.minLength = node.minLength.value;
  }

  if (Option.isSome(node.maxLength)) {
    payload.maxLength = node.maxLength.value;
  }

  if (Option.isSome(node.required)) {
    payload.required = node.required.value;
  }

  return payload;
};

export const serializeModal = (
  node: UiNode,
): Effect.Effect<InteractionModalCallbackData, UiValidationError> =>
  Effect.gen(function* () {
    if (!isModalNode(node)) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "root",
        limit: Option.none(),
        actual: Option.none(),
        message: `serializeModal expects a Modal root node, received "${node._tag}".`,
      });
    }

    const flatChildren = flattenFragments(node.children);

    if (flatChildren.length === 0) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "modal",
        limit: Option.some(1),
        actual: Option.some(0),
        message: "Modal must contain at least 1 row.",
      });
    }

    if (flatChildren.length > MAX_CLASSIC_ACTION_ROWS) {
      return yield* new UiValidationError({
        code: "MAX_ACTION_ROWS",
        path: "modal",
        limit: Option.some(MAX_CLASSIC_ACTION_ROWS),
        actual: Option.some(flatChildren.length),
        message: `Modal can contain at most ${String(MAX_CLASSIC_ACTION_ROWS)} rows.`,
      });
    }

    yield* checkDuplicateCustomIds(flatChildren, HashSet.empty(), "modal");

    const modalComponents: Array<InteractionModalCallbackData["components"][number]> = [];

    for (const [index, child] of flatChildren.entries()) {
      const rowPath = `modal[${String(index)}]`;

      if (isTextInputNode(child)) {
        const input = buildTextInputComponent(child);
        const validation = validateModalComponent(input);

        if (Result.isFailure(validation)) {
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: rowPath,
            limit: Option.none(),
            actual: Option.none(),
            message: validation.failure.reason,
          });
        }

        const row: InteractionModalCallbackData["components"][number] = {
          type: ComponentType.enums.ActionRow,
          components: [input],
        };

        modalComponents.push(row);
      } else if (isActionRowNode(child)) {
        const inputs = flattenFragments(child.children);
        const first = Arr.get(inputs, 0);

        if (inputs.length !== 1 || Option.isNone(first) || !isTextInputNode(first.value)) {
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: rowPath,
            limit: Option.none(),
            actual: Option.none(),
            message: "Modal ActionRow must contain exactly one TextInput.",
          });
        }

        const input = buildTextInputComponent(first.value);
        const validation = validateModalComponent(input);

        if (Result.isFailure(validation)) {
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: rowPath,
            limit: Option.none(),
            actual: Option.none(),
            message: validation.failure.reason,
          });
        }

        const row: InteractionModalCallbackData["components"][number] = {
          type: ComponentType.enums.ActionRow,
          components: [input],
        };

        modalComponents.push(row);
      } else {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path: rowPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Modal does not accept child component kind "${child._tag}".`,
        });
      }
    }

    return {
      customId: node.customId,
      title: node.title,
      components: modalComponents,
    };
  });

export const Ui = {
  serialize: serializeUi,
  serializeModal,
} as const;
