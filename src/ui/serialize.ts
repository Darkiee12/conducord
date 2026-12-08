import { Array as Arr, Effect, HashSet, Match, Option, Predicate, Result, Schema } from "effect";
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
import type {
  ActionRowNode,
  ButtonNode,
  ChannelSelectNode,
  ContainerNode,
  FileNode,
  MediaGalleryNode,
  MentionableSelectNode,
  MessageNode,
  RoleSelectNode,
  SectionNode,
  SelectOptionInput,
  SeparatorNode,
  StringSelectNode,
  TextDisplayNode,
  TextInputNode,
  UiEmojiInput,
  UiNode,
  UserSelectNode,
} from "#ui/nodes";

const MAX_CLASSIC_ACTION_ROWS = 5;
const MAX_BUTTONS_PER_ROW = 5;
const MAX_V2_COMPONENTS = 40;

export interface SerializedUiMessage extends InteractionResponseMessageOptions {
  readonly components: ReadonlyArray<MessageComponent>;
  readonly componentsV2: boolean;
  readonly flags?: MessageBitSet;
}

const flattenFragments = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
  const result: Array<UiNode> = [];

  for (const node of nodes) {
    if (node.kind === "Fragment") {
      result.push(...flattenFragments(node.children));
    } else {
      result.push(node);
    }
  }

  return result;
};

const isV2Node = (node: UiNode): boolean =>
  node.kind === "Container" ||
  node.kind === "Section" ||
  node.kind === "TextDisplay" ||
  node.kind === "Separator" ||
  node.kind === "MediaGallery" ||
  node.kind === "File";

const checkNoNestedMessage = (
  nodes: ReadonlyArray<UiNode>,
  path: string,
): Effect.Effect<void, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenFragments(nodes);

    for (const [index, node] of flat.entries()) {
      const nodePath = `${path}[${String(index)}]:${node.kind}`;

      switch (node.kind) {
        case "Message":
          return yield* new UiValidationError({
            code: "INVALID_NESTING",
            path: nodePath,
            limit: Option.none(),
            actual: Option.none(),
            message:
              "Message must be the root component and cannot be nested or wrapped in a Fragment.",
          });
        case "ActionRow":
        case "Container":
        case "Modal":
          yield* checkNoNestedMessage(node.children, nodePath);
          break;
        case "Section":
          if (node.accessory.kind === "Message") {
            return yield* new UiValidationError({
              code: "INVALID_NESTING",
              path: `${nodePath}.accessory`,
              limit: Option.none(),
              actual: Option.none(),
              message:
                "Message must be the root component and cannot be used as a Section accessory.",
            });
          }

          yield* checkNoNestedMessage(node.children, nodePath);
          break;
        case "Button":
        case "StringSelect":
        case "UserSelect":
        case "RoleSelect":
        case "ChannelSelect":
        case "MentionableSelect":
        case "TextInput":
        case "TextDisplay":
        case "Separator":
        case "MediaGallery":
        case "File":
        case "Fragment":
          break;
      }
    }
  });

const countComponentsRecursive = (nodes: ReadonlyArray<UiNode>): number => {
  let total = 0;

  for (const node of flattenFragments(nodes)) {
    total += 1;

    switch (node.kind) {
      case "ActionRow":
      case "Container":
      case "Modal":
      case "Message":
        total += countComponentsRecursive(node.children);
        break;
      case "Section":
        total += 1 + countComponentsRecursive(node.children);
        break;
      case "Button":
      case "StringSelect":
      case "UserSelect":
      case "RoleSelect":
      case "ChannelSelect":
      case "MentionableSelect":
      case "TextInput":
      case "TextDisplay":
      case "Separator":
      case "MediaGallery":
      case "File":
      case "Fragment":
        break;
    }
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
  button.style !== "link" && button.style !== "premium" && Option.isSome(button.customId)
    ? recordCustomId(button.customId.value, seen, path)
    : Effect.succeed(seen);

const checkDuplicateCustomIds = (
  nodes: ReadonlyArray<UiNode>,
  seen: HashSet.HashSet<string>,
  path: string,
): Effect.Effect<HashSet.HashSet<string>, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenFragments(nodes);
    let currentSeen = seen;

    for (const [index, node] of flat.entries()) {
      const nodePath = `${path}[${String(index)}]:${node.kind}`;

      switch (node.kind) {
        case "Button":
          currentSeen = yield* recordInteractiveButtonCustomId(node, currentSeen, nodePath);
          break;
        case "StringSelect":
        case "UserSelect":
        case "RoleSelect":
        case "ChannelSelect":
        case "MentionableSelect":
        case "TextInput":
          currentSeen = yield* recordCustomId(node.customId, currentSeen, nodePath);
          break;
        case "ActionRow":
        case "Container":
        case "Modal":
        case "Message":
          currentSeen = yield* checkDuplicateCustomIds(node.children, currentSeen, nodePath);
          break;
        case "Section":
          if (node.accessory.kind === "Button") {
            currentSeen = yield* recordInteractiveButtonCustomId(
              node.accessory,
              currentSeen,
              `${nodePath}.accessory`,
            );
          }

          currentSeen = yield* checkDuplicateCustomIds(node.children, currentSeen, nodePath);
          break;
        case "TextDisplay":
        case "Separator":
        case "MediaGallery":
        case "File":
        case "Fragment":
          break;
      }
    }

    return currentSeen;
  });

interface MutablePartialComponentEmoji {
  id?: EmojiId;
  name?: string;
  animated?: boolean;
}

const decodeEmoji = (
  emoji: UiEmojiInput,
  path: string,
): Effect.Effect<PartialComponentEmoji, UiValidationError> =>
  Effect.gen(function* () {
    if (Predicate.isString(emoji)) {
      return { name: emoji };
    }

    const payload: MutablePartialComponentEmoji = {};
    const idOpt = Option.fromUndefinedOr(emoji.id);

    if (Option.isSome(idOpt)) {
      payload.id = yield* Schema.decodeEffect(EmojiId)(idOpt.value).pipe(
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

    const nameOpt = Option.fromUndefinedOr(emoji.name);

    if (Option.isSome(nameOpt)) {
      payload.name = nameOpt.value;
    }

    const animatedOpt = Option.fromUndefinedOr(emoji.animated);

    if (Option.isSome(animatedOpt)) {
      payload.animated = animatedOpt.value;
    }

    return payload;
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
  Effect.gen(function* () {
    if (node.style === "link") {
      if (Option.isNone(node.url)) {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: "Link button requires a url.",
        });
      }

      const linkBtn: MutableLinkButtonPayload = {
        type: ComponentType.enums.Button,
        style: ButtonStyle.enums.Link,
        url: node.url.value,
      };

      if (Option.isSome(node.label)) {
        linkBtn.label = node.label.value;
      }

      if (Option.isSome(node.emoji)) {
        linkBtn.emoji = yield* decodeEmoji(node.emoji.value, `${path}.emoji`);
      }

      if (Option.isSome(node.disabled)) {
        linkBtn.disabled = node.disabled.value;
      }

      return linkBtn;
    }

    if (node.style === "premium") {
      if (Option.isNone(node.skuId)) {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: "Premium button requires a skuId.",
        });
      }

      const skuId = yield* Schema.decodeEffect(SkuId)(node.skuId.value).pipe(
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
    }

    if (Option.isNone(node.customId)) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: "Interactive button requires a customId.",
      });
    }

    const styleCode = Match.value(node.style).pipe(
      Match.when("primary", () => ButtonStyle.enums.Primary),
      Match.when("secondary", () => ButtonStyle.enums.Secondary),
      Match.when("success", () => ButtonStyle.enums.Success),
      Match.when("danger", () => ButtonStyle.enums.Danger),
      Match.exhaustive,
    );

    const interactiveBtn: MutableInteractiveButtonPayload = {
      type: ComponentType.enums.Button,
      style: styleCode,
      customId: node.customId.value,
    };

    if (Option.isSome(node.label)) {
      interactiveBtn.label = node.label.value;
    }

    if (Option.isSome(node.emoji)) {
      interactiveBtn.emoji = yield* decodeEmoji(node.emoji.value, `${path}.emoji`);
    }

    if (Option.isSome(node.disabled)) {
      interactiveBtn.disabled = node.disabled.value;
    }

    return interactiveBtn;
  });

interface MutableSelectOption {
  label: string;
  value: string;
  description?: string;
  emoji?: PartialComponentEmoji;
  default?: boolean;
}

const buildSelectOption = (
  option: SelectOptionInput,
  path: string,
): Effect.Effect<SelectOption, UiValidationError> =>
  Effect.gen(function* () {
    const payload: MutableSelectOption = {
      label: option.label,
      value: option.value,
    };

    const descriptionOpt = Option.fromUndefinedOr(option.description);

    if (Option.isSome(descriptionOpt)) {
      payload.description = descriptionOpt.value;
    }

    const emojiOpt = Option.fromUndefinedOr(option.emoji);

    if (Option.isSome(emojiOpt)) {
      payload.emoji = yield* decodeEmoji(emojiOpt.value, `${path}.emoji`);
    }

    const defaultOpt = Option.fromUndefinedOr(option.default);

    if (Option.isSome(defaultOpt)) {
      payload.default = defaultOpt.value;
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

const buildActionRowSelectChild = (
  child: UiNode,
  childPath: string,
): Effect.Effect<ActionRowSelectComponent, UiValidationError> => {
  switch (child.kind) {
    case "StringSelect":
      return buildStringSelectComponent(child, childPath);
    case "UserSelect":
      return Effect.succeed(buildUserSelectComponent(child));
    case "RoleSelect":
      return Effect.succeed(buildRoleSelectComponent(child));
    case "ChannelSelect":
      return Effect.succeed(buildChannelSelectComponent(child));
    case "MentionableSelect":
      return Effect.succeed(buildMentionableSelectComponent(child));
    case "Message":
      return Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside ActionRow.",
        }),
      );
    case "ActionRow":
    case "Button":
    case "Container":
    case "File":
    case "Fragment":
    case "MediaGallery":
    case "Modal":
    case "Section":
    case "Separator":
    case "TextDisplay":
    case "TextInput":
      return Effect.fail(
        new UiValidationError({
          code: "MIXED_ROW_CHILDREN",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `ActionRow does not accept child component kind "${child.kind}".`,
        }),
      );
  }
};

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

      if (child.kind === "Button") {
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
  if (accessory.kind === "Button") {
    return buildButtonComponent(accessory, path);
  }

  if (accessory.kind === "Message") {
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

  if (accessory.kind !== "Thumbnail") {
    return Effect.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: `Unsupported Section accessory kind: ${accessory.kind}`,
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

      if (child.kind === "Message") {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside Section.",
        });
      }

      if (child.kind !== "TextDisplay") {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Section only accepts TextDisplay children, received "${child.kind}".`,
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

const buildContainerChild = (
  child: UiNode,
  childPath: string,
): Effect.Effect<ContainerChildComponent, UiValidationError> => {
  switch (child.kind) {
    case "ActionRow":
      return buildActionRowComponent(child, childPath);
    case "TextDisplay":
      return buildTextDisplayComponent(child, childPath);
    case "Section":
      return buildSectionComponent(child, childPath);
    case "MediaGallery":
      return Effect.succeed(buildMediaGalleryComponent(child));
    case "Separator":
      return Effect.succeed(buildSeparatorComponent(child));
    case "File":
      return Effect.succeed(buildFileComponent(child));
    case "Message":
      return Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside Container.",
        }),
      );
    case "Button":
    case "ChannelSelect":
    case "Container":
    case "Fragment":
    case "MentionableSelect":
    case "Modal":
    case "RoleSelect":
    case "StringSelect":
    case "TextInput":
    case "UserSelect":
      return Effect.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Container does not accept child component kind "${child.kind}".`,
        }),
      );
  }
};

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

const buildTopLevelComponent = (
  node: UiNode,
  path: string,
): Effect.Effect<MessageComponent, UiValidationError> => {
  switch (node.kind) {
    case "ActionRow":
      return buildActionRowComponent(node, path);
    case "TextDisplay":
      return buildTextDisplayComponent(node, path);
    case "Separator":
      return Effect.succeed(buildSeparatorComponent(node));
    case "MediaGallery":
      return Effect.succeed(buildMediaGalleryComponent(node));
    case "File":
      return Effect.succeed(buildFileComponent(node));
    case "Section":
      return buildSectionComponent(node, path);
    case "Container":
      return buildContainerComponent(node, path);
    case "Message":
      return Effect.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message:
            "Message must be the root component and cannot be nested or wrapped in a Fragment.",
        }),
      );
    case "Button":
    case "ChannelSelect":
    case "Fragment":
    case "MentionableSelect":
    case "Modal":
    case "RoleSelect":
    case "StringSelect":
    case "TextInput":
    case "UserSelect":
      return Effect.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: `Component kind "${node.kind}" cannot be used at the message top level.`,
        }),
      );
  }
};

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
    const rootMessage: Option.Option<MessageNode> =
      node.kind === "Message" ? Option.some(node) : Option.none();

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
    if (node.kind !== "Modal") {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "root",
        limit: Option.none(),
        actual: Option.none(),
        message: `serializeModal expects a Modal root node, received "${node.kind}".`,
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

      if (child.kind === "TextInput") {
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
      } else if (child.kind === "ActionRow") {
        const inputs = flattenFragments(child.children);
        const first = Arr.get(inputs, 0);

        if (inputs.length !== 1 || Option.isNone(first) || first.value.kind !== "TextInput") {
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
          message: `Modal does not accept child component kind "${child.kind}".`,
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
