import { Effect, Match, Result, Schema } from "effect";
import { validateMessageComponents, validateModalComponent } from "effecord/builders";
import type { InteractionResponseMessageOptions } from "effecord/interactions";
import {
  ButtonStyle,
  ComponentType,
  MessageBitSet,
  SeparatorSpacing,
  TextInputStyle,
  type ActionRowComponent,
  type ButtonComponent,
  type ContainerChildComponent,
  type ContainerComponent,
  type MediaGalleryComponent,
  type MediaGalleryItem,
  type MessageComponent,
  type SectionComponent,
  type SeparatorComponent,
  type StringSelectComponent,
  type TextDisplayComponent,
  type TextInputComponent,
  type UserSelectComponent,
} from "effecord/model/message";
import { SkuId } from "effecord/model/user";
import type { InteractionModalCallbackData } from "effecord/rest";
import { UiValidationError } from "../errors";
import type {
  ActionRowNode,
  ButtonNode,
  ContainerNode,
  MediaGalleryNode,
  SectionNode,
  SeparatorNode,
  StringSelectNode,
  TextDisplayNode,
  TextInputNode,
  UiNode,
  UserSelectNode,
} from "./nodes";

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
  node.kind === "MediaGallery";

const countComponentsRecursive = (nodes: ReadonlyArray<UiNode>): number => {
  let total = 0;

  for (const node of flattenFragments(nodes)) {
    total += 1;

    switch (node.kind) {
      case "ActionRow":
      case "Container":
      case "Modal":
        total += countComponentsRecursive(node.children);
        break;
      case "Section":
        total += 1 + countComponentsRecursive(node.children);
        break;
      case "Button":
      case "StringSelect":
      case "UserSelect":
      case "TextInput":
      case "TextDisplay":
      case "Separator":
      case "MediaGallery":
      case "Fragment":
        break;
    }
  }

  return total;
};

const recordCustomId = (
  customId: string,
  seen: Set<string>,
  path: string,
): Effect.Effect<void, UiValidationError> => {
  if (seen.has(customId)) {
    return Effect.fail(
      new UiValidationError({
        code: "DUPLICATE_CUSTOM_ID",
        path,
        message: `Duplicate custom_id "${customId}" in message.`,
      }),
    );
  }

  seen.add(customId);

  return Effect.void;
};

const checkDuplicateCustomIds = (
  nodes: ReadonlyArray<UiNode>,
  seen: Set<string>,
  path: string,
): Effect.Effect<void, UiValidationError> =>
  Effect.gen(function* () {
    const flat = flattenFragments(nodes);

    for (let index = 0; index < flat.length; index += 1) {
      const node = flat[index];

      if (node === undefined) {
        continue;
      }

      const nodePath = `${path}[${String(index)}]:${node.kind}`;

      switch (node.kind) {
        case "Button":
          if (node.customId !== undefined) {
            yield* recordCustomId(node.customId, seen, nodePath);
          }

          break;
        case "StringSelect":
        case "UserSelect":
        case "TextInput":
          yield* recordCustomId(node.customId, seen, nodePath);
          break;
        case "ActionRow":
        case "Container":
        case "Modal":
          yield* checkDuplicateCustomIds(node.children, seen, nodePath);
          break;
        case "Section":
          if (node.accessory.kind === "Button" && node.accessory.customId !== undefined) {
            yield* recordCustomId(node.accessory.customId, seen, `${nodePath}.accessory`);
          }

          yield* checkDuplicateCustomIds(node.children, seen, nodePath);
          break;
        case "TextDisplay":
        case "Separator":
        case "MediaGallery":
        case "Fragment":
          break;
      }
    }
  });

interface MutableLinkButtonPayload {
  type: typeof ComponentType.enums.Button;
  style: typeof ButtonStyle.enums.Link;
  url: string;
  label?: string;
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
  disabled?: boolean;
}

const buildButtonComponent = (
  node: ButtonNode,
  path: string,
): Effect.Effect<ButtonComponent, UiValidationError> => {
  if (node.style === "link") {
    if (node.url === undefined) {
      return Effect.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          message: "Link button requires a url.",
        }),
      );
    }

    const linkBtn: MutableLinkButtonPayload = {
      type: ComponentType.enums.Button,
      style: ButtonStyle.enums.Link,
      url: node.url,
    };

    if (node.label !== undefined) {
      linkBtn.label = node.label;
    }

    if (node.disabled !== undefined) {
      linkBtn.disabled = node.disabled;
    }

    return Effect.succeed(linkBtn);
  }

  if (node.style === "premium") {
    if (node.skuId === undefined) {
      return Effect.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          message: "Premium button requires a skuId.",
        }),
      );
    }

    return Schema.decodeEffect(SkuId)(node.skuId).pipe(
      Effect.mapError(
        (err) =>
          new UiValidationError({
            code: "BUILDER_VALIDATION",
            path,
            message: `Invalid skuId: ${String(err)}`,
          }),
      ),
      Effect.map((skuId): ButtonComponent => {
        const premiumBtn: MutablePremiumButtonPayload = {
          type: ComponentType.enums.Button,
          style: ButtonStyle.enums.Premium,
          skuId,
        };

        if (node.disabled !== undefined) {
          premiumBtn.disabled = node.disabled;
        }

        return premiumBtn;
      }),
    );
  }

  if (node.customId === undefined) {
    return Effect.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        message: "Interactive button requires a customId.",
      }),
    );
  }

  const styleCode = Match.value(node.style).pipe(
    Match.when("primary", () => ButtonStyle.enums.Primary),
    Match.when("secondary", () => ButtonStyle.enums.Secondary),
    Match.when("success", () => ButtonStyle.enums.Success),
    Match.orElse(() => ButtonStyle.enums.Danger),
  );

  const interactiveBtn: MutableInteractiveButtonPayload = {
    type: ComponentType.enums.Button,
    style: styleCode,
    customId: node.customId,
  };

  if (node.label !== undefined) {
    interactiveBtn.label = node.label;
  }

  if (node.disabled !== undefined) {
    interactiveBtn.disabled = node.disabled;
  }

  return Effect.succeed(interactiveBtn);
};

interface MutableStringSelectPayload {
  type: typeof ComponentType.enums.StringSelect;
  customId: string;
  options: StringSelectNode["options"];
  placeholder?: string;
  minValues?: number;
  maxValues?: number;
  disabled?: boolean;
}

const buildStringSelectComponent = (node: StringSelectNode): StringSelectComponent => {
  const payload: MutableStringSelectPayload = {
    type: ComponentType.enums.StringSelect,
    customId: node.customId,
    options: node.options,
  };

  if (node.placeholder !== undefined) {
    payload.placeholder = node.placeholder;
  }

  if (node.minValues !== undefined) {
    payload.minValues = node.minValues;
  }

  if (node.maxValues !== undefined) {
    payload.maxValues = node.maxValues;
  }

  if (node.disabled !== undefined) {
    payload.disabled = node.disabled;
  }

  return payload;
};

interface MutableUserSelectPayload {
  type: typeof ComponentType.enums.UserSelect;
  customId: string;
  placeholder?: string;
  minValues?: number;
  maxValues?: number;
  disabled?: boolean;
}

const buildUserSelectComponent = (node: UserSelectNode): UserSelectComponent => {
  const payload: MutableUserSelectPayload = {
    type: ComponentType.enums.UserSelect,
    customId: node.customId,
  };

  if (node.placeholder !== undefined) {
    payload.placeholder = node.placeholder;
  }

  if (node.minValues !== undefined) {
    payload.minValues = node.minValues;
  }

  if (node.maxValues !== undefined) {
    payload.maxValues = node.maxValues;
  }

  if (node.disabled !== undefined) {
    payload.disabled = node.disabled;
  }

  return payload;
};

const buildActionRowComponent = (
  node: ActionRowNode,
  path: string,
): Effect.Effect<ActionRowComponent, UiValidationError> =>
  Effect.gen(function* () {
    const children = flattenFragments(node.children);
    const buttons: Array<ButtonComponent> = [];
    const selects: Array<StringSelectComponent | UserSelectComponent> = [];

    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];

      if (child === undefined) {
        continue;
      }

      const childPath = `${path}.children[${String(index)}]`;

      if (child.kind === "Button") {
        buttons.push(yield* buildButtonComponent(child, childPath));
      } else if (child.kind === "StringSelect") {
        selects.push(buildStringSelectComponent(child));
      } else if (child.kind === "UserSelect") {
        selects.push(buildUserSelectComponent(child));
      } else {
        return yield* new UiValidationError({
          code: "MIXED_ROW_CHILDREN",
          path: childPath,
          message: `ActionRow does not accept child component kind "${child.kind}".`,
        });
      }
    }

    if (buttons.length > 0 && selects.length > 0) {
      return yield* new UiValidationError({
        code: "MIXED_ROW_CHILDREN",
        path,
        message: "ActionRow cannot mix buttons and select menus.",
      });
    }

    if (selects.length > 1) {
      return yield* new UiValidationError({
        code: "MIXED_ROW_CHILDREN",
        path,
        limit: 1,
        actual: selects.length,
        message: "ActionRow can contain at most 1 select menu.",
      });
    }

    if (buttons.length > MAX_BUTTONS_PER_ROW) {
      return yield* new UiValidationError({
        code: "MAX_BUTTONS_PER_ROW",
        path,
        limit: MAX_BUTTONS_PER_ROW,
        actual: buttons.length,
        message: `ActionRow can contain at most ${String(MAX_BUTTONS_PER_ROW)} buttons.`,
      });
    }

    return {
      type: ComponentType.enums.ActionRow,
      components: buttons.length > 0 ? buttons : selects,
    };
  });

const buildTextDisplayComponent = (node: TextDisplayNode): TextDisplayComponent => ({
  type: ComponentType.enums.TextDisplay,
  content: node.content,
});

interface MutableSeparatorPayload {
  type: typeof ComponentType.enums.Separator;
  divider?: boolean;
  spacing?: SeparatorSpacing;
}

const buildSeparatorComponent = (node: SeparatorNode): SeparatorComponent => {
  const payload: MutableSeparatorPayload = {
    type: ComponentType.enums.Separator,
  };

  if (node.divider !== undefined) {
    payload.divider = node.divider;
  }

  if (node.spacing !== undefined) {
    payload.spacing =
      node.spacing === "large" ? SeparatorSpacing.enums.Large : SeparatorSpacing.enums.Small;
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

    if (entry.description !== undefined) {
      item.description = entry.description;
    }

    if (entry.spoiler !== undefined) {
      item.spoiler = entry.spoiler;
    }

    items.push(item);
  }

  return {
    type: ComponentType.enums.MediaGallery,
    items,
  };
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

  if (accessory.kind === "Thumbnail") {
    const thumb: MutableThumbnailPayload = {
      type: ComponentType.enums.Thumbnail,
      media: { url: accessory.url },
    };

    if (accessory.description !== undefined) {
      thumb.description = accessory.description;
    }

    if (accessory.spoiler !== undefined) {
      thumb.spoiler = accessory.spoiler;
    }

    return Effect.succeed(thumb);
  }

  return Effect.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path,
      message: `Section accessory must be a Button or Thumbnail, received "${accessory.kind}".`,
    }),
  );
};

const buildSectionComponent = (
  node: SectionNode,
  path: string,
): Effect.Effect<SectionComponent, UiValidationError> =>
  Effect.gen(function* () {
    const texts: Array<TextDisplayComponent> = [];

    for (const child of flattenFragments(node.children)) {
      if (child.kind !== "TextDisplay") {
        return yield* new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          message: `Section only accepts TextDisplay children, received "${child.kind}".`,
        });
      }

      texts.push(buildTextDisplayComponent(child));
    }

    const accessory = yield* buildSectionAccessory(node.accessory, `${path}.accessory`);

    return {
      type: ComponentType.enums.Section,
      components: texts,
      accessory,
    };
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

    for (let index = 0; index < flat.length; index += 1) {
      const child = flat[index];

      if (child === undefined) {
        continue;
      }

      const childPath = `${path}.children[${String(index)}]`;

      switch (child.kind) {
        case "ActionRow":
          children.push(yield* buildActionRowComponent(child, childPath));
          break;
        case "TextDisplay":
          children.push(buildTextDisplayComponent(child));
          break;
        case "Section":
          children.push(yield* buildSectionComponent(child, childPath));
          break;
        case "MediaGallery":
          children.push(buildMediaGalleryComponent(child));
          break;
        case "Separator":
          children.push(buildSeparatorComponent(child));
          break;
        case "Button":
        case "Container":
        case "Fragment":
        case "Modal":
        case "StringSelect":
        case "TextInput":
        case "UserSelect":
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: childPath,
            message: `Container does not accept child component kind "${child.kind}".`,
          });
      }
    }

    const payload: MutableContainerPayload = {
      type: ComponentType.enums.Container,
      components: children,
    };

    if (node.accentColor !== undefined) {
      payload.accentColor = node.accentColor;
    }

    if (node.spoiler !== undefined) {
      payload.spoiler = node.spoiler;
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
      return Effect.succeed(buildTextDisplayComponent(node));
    case "Separator":
      return Effect.succeed(buildSeparatorComponent(node));
    case "MediaGallery":
      return Effect.succeed(buildMediaGalleryComponent(node));
    case "Section":
      return buildSectionComponent(node, path);
    case "Container":
      return buildContainerComponent(node, path);
    case "Button":
    case "Fragment":
    case "Modal":
    case "StringSelect":
    case "TextInput":
    case "UserSelect":
      return Effect.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          message: `Component kind "${node.kind}" cannot be used at the message top level.`,
        }),
      );
  }
};

export const serializeUi = (node: UiNode): Effect.Effect<SerializedUiMessage, UiValidationError> =>
  Effect.gen(function* () {
    const topLevel = flattenFragments([node]);
    const hasV2 = topLevel.some(isV2Node);

    if (!hasV2 && topLevel.length > MAX_CLASSIC_ACTION_ROWS) {
      return yield* new UiValidationError({
        code: "MAX_ACTION_ROWS",
        path: "root",
        limit: MAX_CLASSIC_ACTION_ROWS,
        actual: topLevel.length,
        message: `Message can contain at most ${String(MAX_CLASSIC_ACTION_ROWS)} classic ActionRows.`,
      });
    }

    if (hasV2) {
      const totalCount = countComponentsRecursive(topLevel);

      if (totalCount > MAX_V2_COMPONENTS) {
        return yield* new UiValidationError({
          code: "MAX_V2_COMPONENTS",
          path: "root",
          limit: MAX_V2_COMPONENTS,
          actual: totalCount,
          message: `Components v2 message exceeds ${String(MAX_V2_COMPONENTS)} total components (${String(totalCount)}).`,
        });
      }
    }

    yield* checkDuplicateCustomIds(topLevel, new Set<string>(), "root");

    const components: Array<MessageComponent> = [];

    for (let index = 0; index < topLevel.length; index += 1) {
      const item = topLevel[index];

      if (item !== undefined) {
        components.push(yield* buildTopLevelComponent(item, `root[${String(index)}]`));
      }
    }

    const validation = validateMessageComponents(components);

    if (Result.isFailure(validation)) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path: "components",
        message: validation.failure.reason,
      });
    }

    if (hasV2) {
      return {
        components,
        componentsV2: true,
        flags: MessageBitSet.of("IsComponentsV2"),
      };
    }

    return {
      components,
      componentsV2: false,
    };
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

  if (node.placeholder !== undefined) {
    payload.placeholder = node.placeholder;
  }

  if (node.value !== undefined) {
    payload.value = node.value;
  }

  if (node.minLength !== undefined) {
    payload.minLength = node.minLength;
  }

  if (node.maxLength !== undefined) {
    payload.maxLength = node.maxLength;
  }

  if (node.required !== undefined) {
    payload.required = node.required;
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
        message: `serializeModal expects a Modal root node, received "${node.kind}".`,
      });
    }

    const flatChildren = flattenFragments(node.children);

    if (flatChildren.length > MAX_CLASSIC_ACTION_ROWS) {
      return yield* new UiValidationError({
        code: "MAX_ACTION_ROWS",
        path: "modal",
        limit: MAX_CLASSIC_ACTION_ROWS,
        actual: flatChildren.length,
        message: `Modal can contain at most ${String(MAX_CLASSIC_ACTION_ROWS)} rows.`,
      });
    }

    yield* checkDuplicateCustomIds(flatChildren, new Set<string>(), "modal");

    const modalComponents: Array<InteractionModalCallbackData["components"][number]> = [];

    for (let index = 0; index < flatChildren.length; index += 1) {
      const child = flatChildren[index];

      if (child === undefined) {
        continue;
      }

      const rowPath = `modal[${String(index)}]`;

      if (child.kind === "TextInput") {
        const input = buildTextInputComponent(child);
        const validation = validateModalComponent(input);

        if (Result.isFailure(validation)) {
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: rowPath,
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
        const first = inputs[0];

        if (inputs.length !== 1 || first === undefined || first.kind !== "TextInput") {
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: rowPath,
            message: "Modal ActionRow must contain exactly one TextInput.",
          });
        }

        const input = buildTextInputComponent(first);
        const validation = validateModalComponent(input);

        if (Result.isFailure(validation)) {
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: rowPath,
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
