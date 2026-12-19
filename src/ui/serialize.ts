import { Effect, Option, Result, Schema, type Types } from "effect";
import type { InteractionResponseMessageOptions } from "effecord/interactions";
import {
  ButtonStyle,
  ComponentType,
  MenuActionItemStyle,
  MessageBitSet,
  MessageComponent,
  SeparatorSpacing,
  ThumbnailSize as EffecordThumbnailSize,
  type ActionRowComponent,
  type ButtonComponent,
  type ChannelSelectComponent,
  type CollapsibleComponent,
  type CollapsibleItem,
  type CollapsibleItemChildComponent,
  type ContainerChildComponent,
  type ContainerComponent,
  type Embed,
  type FileComponent,
  type InteractiveMenuActionItemComponent,
  type LinkMenuActionItemComponent,
  type MediaGalleryComponent,
  type MediaGalleryItem,
  type MentionableSelectComponent,
  type MenuActionItemComponent,
  type MessageFlag,
  type OverflowMenuComponent,
  type OverflowMenuGroup,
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
import type {
  EditMessageBody,
  EditWebhookMessageBody,
  InteractionModalCallbackData,
  PartialAttachment,
  UploadFile,
} from "effecord/rest";
import {
  registerDefaultUiSerializer,
  type UiSerializable,
  type UiSerializeRuntimeOptions,
} from "#bot/ui-protocol";
import { UiValidationError } from "#errors";
import { serializeTextChildrenSync, serializeTextContentSync } from "#ui/format";
import {
  ButtonKind,
  MenuActionItemKind,
  OptionPart,
  ThumbnailAccessory,
  UiEmoji,
  UiNode,
  UiPart,
  parseEmojiIdSync,
  parseSkuIdSync,
  type ActionRowNode,
  type ButtonNode,
  type ChannelSelectNode,
  type CollapsibleItemNode,
  type CollapsibleNode,
  type ContainerNode,
  type EmbedNode,
  type FileNode,
  type InteractiveButtonStyle,
  type InteractiveMenuActionItemStyle,
  type MediaGalleryEntry,
  type MediaGalleryNode,
  type MentionableSelectNode,
  type MenuActionItemNode,
  type MessageNode,
  type OverflowMenuGroupNode,
  type OverflowMenuNode,
  type PollNode,
  type RoleSelectNode,
  type SectionNode,
  type SelectOptionNode,
  type SeparatorNode,
  type SeparatorSize,
  type StringSelectNode,
  type TextDisplayNode,
  type ThumbnailSize,
  type UserSelectNode,
} from "#ui/nodes";
import { serializeEmbedNode, serializeEmbedNodesSync } from "#ui/serialize-embed";
import { serializeModalNode } from "#ui/serialize-modal";
import { serializePollNode } from "#ui/serialize-poll";

const MAX_CLASSIC_ACTION_ROWS = 5;
const MAX_BUTTONS_PER_ROW = 5;
const MAX_V2_COMPONENTS = 40;
const MAX_FILES_PER_MESSAGE = 10;
const INVALID_FILENAME_RE = /[/\\]/;
const EMPTY_UPLOAD_FILES: ReadonlyArray<UploadFile> = [];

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

const THUMBNAIL_SIZES: Readonly<Record<ThumbnailSize, EffecordThumbnailSize>> = {
  "large-responsive": EffecordThumbnailSize.enums.LargeResponsive,
  large: EffecordThumbnailSize.enums.Large,
  "medium-responsive": EffecordThumbnailSize.enums.MediumResponsive,
  medium: EffecordThumbnailSize.enums.Medium,
  small: EffecordThumbnailSize.enums.Small,
};

const INTERACTIVE_MENU_ACTION_ITEM_STYLES: Readonly<
  Record<
    InteractiveMenuActionItemStyle,
    typeof MenuActionItemStyle.enums.Default | typeof MenuActionItemStyle.enums.Danger
  >
> = {
  default: MenuActionItemStyle.enums.Default,
  danger: MenuActionItemStyle.enums.Danger,
};

export interface UiSerializeOptions {
  readonly skipComponentValidation?: boolean;
}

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
const isFileNode = UiNode.$is("File");
const isContainerNode = UiNode.$is("Container");
const isCollapsibleNode = UiNode.$is("Collapsible");
const isCollapsibleItemNode = UiNode.$is("CollapsibleItem");
const isOverflowMenuNode = UiNode.$is("OverflowMenu");
const isOverflowMenuGroupNode = UiNode.$is("OverflowMenuGroup");
const isMenuActionItemNode = UiNode.$is("MenuActionItem");
const isActionRowNode = UiNode.$is("ActionRow");
const isTextDisplayNode = UiNode.$is("TextDisplay");
const isSeparatorNode = UiNode.$is("Separator");
const isMediaGalleryNode = UiNode.$is("MediaGallery");
const isSectionNode = UiNode.$is("Section");
const isLabelNode = UiNode.$is("Label");
const isStringSelectNode = UiNode.$is("StringSelect");
const isUserSelectNode = UiNode.$is("UserSelect");
const isRoleSelectNode = UiNode.$is("RoleSelect");
const isChannelSelectNode = UiNode.$is("ChannelSelect");
const isMentionableSelectNode = UiNode.$is("MentionableSelect");
const isTextInputNode = UiNode.$is("TextInput");
const isSubNode = UiNode.$is("SubNode");
const isOptionPart = UiPart.$is("Option");
const isSelectOptionPart = OptionPart.$is("SelectOption");
const isDefaultValuePart = OptionPart.$is("DefaultValue");
const isMediaGalleryItemPart = OptionPart.$is("MediaGalleryItem");
const isThumbnailAccessory = ThumbnailAccessory.$is("Thumbnail");
const isInteractiveButton = ButtonKind.$is("Interactive");
const isLinkButton = ButtonKind.$is("Link");
const isInteractiveMenuActionItem = MenuActionItemKind.$is("Interactive");
const isUnicodeEmoji = UiEmoji.$is("Unicode");

const appendFlattenedFragments = (nodes: ReadonlyArray<UiNode>, out: Array<UiNode>): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (node === undefined) {
      continue;
    }

    if (isFragmentNode(node)) {
      appendFlattenedFragments(node.children, out);
    } else {
      out.push(node);
    }
  }
};

const flattenFragments = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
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

  const result: Array<UiNode> = [];
  appendFlattenedFragments(nodes, result);

  return result;
};

const isV2Node = (node: UiNode): boolean =>
  isContainerNode(node) ||
  isCollapsibleNode(node) ||
  isOverflowMenuNode(node) ||
  (isActionRowNode(node) && flattenFragments(node.children).some(isOverflowMenuNode)) ||
  isSectionNode(node) ||
  isTextDisplayNode(node) ||
  isSeparatorNode(node) ||
  isMediaGalleryNode(node) ||
  isFileNode(node);

const checkNodeNoNestedMessageSync = (
  node: UiNode,
  path: string,
  index: number,
): UiValidationError | undefined => {
  if (isMessageNode(node)) {
    return new UiValidationError({
      code: "INVALID_NESTING",
      path: `${path}[${String(index)}]:${node._tag}`,
      limit: Option.none(),
      actual: Option.none(),
      message: "Message must be the root component and cannot be nested or wrapped in a Fragment.",
    });
  }

  if (isSectionNode(node)) {
    if (isMessageNode(node.accessory)) {
      return new UiValidationError({
        code: "INVALID_NESTING",
        path: `${path}[${String(index)}]:${node._tag}.accessory`,
        limit: Option.none(),
        actual: Option.none(),
        message: "Message must be the root component and cannot be used as a Section accessory.",
      });
    }

    return checkNoNestedMessageSync(node.children, `${path}[${String(index)}]:${node._tag}`);
  }

  if (
    isActionRowNode(node) ||
    isContainerNode(node) ||
    isCollapsibleNode(node) ||
    isCollapsibleItemNode(node) ||
    isOverflowMenuNode(node) ||
    isOverflowMenuGroupNode(node) ||
    isModalNode(node) ||
    isEmbedNode(node) ||
    isPollNode(node) ||
    isLabelNode(node)
  ) {
    return checkNoNestedMessageSync(node.children, `${path}[${String(index)}]:${node._tag}`);
  }

  return undefined;
};

const checkNoNestedMessageSync = (
  nodes: ReadonlyArray<UiNode>,
  path: string,
): UiValidationError | undefined => {
  const flat = flattenFragments(nodes);

  for (let index = 0; index < flat.length; index += 1) {
    const node = flat[index];

    if (node === undefined) {
      continue;
    }

    const err = checkNodeNoNestedMessageSync(node, path, index);

    if (err !== undefined) {
      return err;
    }
  }

  return undefined;
};

const countComponentsRecursive = (nodes: ReadonlyArray<UiNode>): number => {
  const flat = flattenFragments(nodes);
  let total = 0;

  for (let i = 0; i < flat.length; i += 1) {
    const node = flat[i];

    if (node === undefined) {
      continue;
    }

    if (isCollapsibleItemNode(node) || isOverflowMenuGroupNode(node)) {
      total += countComponentsRecursive(node.children);
      continue;
    }

    total += 1;

    if (isSectionNode(node)) {
      const accessoryCount = isOverflowMenuNode(node.accessory)
        ? 1 + countComponentsRecursive(node.accessory.children)
        : 1;

      total += accessoryCount + countComponentsRecursive(node.children);
    } else if (
      isActionRowNode(node) ||
      isContainerNode(node) ||
      isCollapsibleNode(node) ||
      isOverflowMenuNode(node) ||
      isModalNode(node) ||
      isMessageNode(node)
    ) {
      total += countComponentsRecursive(node.children);
    }
  }

  return total;
};

const recordCustomIdSync = (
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
      message: `Duplicate custom_id "${customId}" in message.`,
    });
  }

  seen.add(customId);

  return undefined;
};

const recordInteractiveButtonCustomIdSync = (
  button: ButtonNode,
  seen: Set<string>,
  path: string,
): UiValidationError | undefined => {
  if (isInteractiveButton(button.variant)) {
    return recordCustomIdSync(button.variant.customId, seen, path);
  }

  return undefined;
};

const extractDirectCustomId = (node: UiNode): string | undefined => {
  if (isButtonNode(node)) {
    return isInteractiveButton(node.variant) ? node.variant.customId : undefined;
  }

  if (isMenuActionItemNode(node)) {
    return isInteractiveMenuActionItem(node.variant) ? node.variant.customId : undefined;
  }

  if (
    isStringSelectNode(node) ||
    isUserSelectNode(node) ||
    isRoleSelectNode(node) ||
    isChannelSelectNode(node) ||
    isMentionableSelectNode(node) ||
    isTextInputNode(node)
  ) {
    return node.customId;
  }

  return undefined;
};

const extractChildListForCustomIds = (node: UiNode): ReadonlyArray<UiNode> | undefined => {
  if (
    isActionRowNode(node) ||
    isContainerNode(node) ||
    isCollapsibleNode(node) ||
    isCollapsibleItemNode(node) ||
    isOverflowMenuNode(node) ||
    isOverflowMenuGroupNode(node) ||
    isModalNode(node) ||
    isMessageNode(node)
  ) {
    return node.children;
  }

  return undefined;
};

const checkSectionAccessoryDuplicateCustomIdsSync = (
  accessory: SectionNode["accessory"],
  seen: Set<string>,
  path: string,
): UiValidationError | undefined => {
  if (isButtonNode(accessory)) {
    return recordInteractiveButtonCustomIdSync(accessory, seen, path);
  }

  if (isOverflowMenuNode(accessory)) {
    return checkDuplicateCustomIdsSync(accessory.children, seen, path);
  }

  return undefined;
};

const checkNodeDuplicateCustomIdsSync = (
  node: UiNode,
  seen: Set<string>,
  path: string,
  index: number,
): UiValidationError | undefined => {
  const nodePath = `${path}[${String(index)}]:${node._tag}`;
  const directCustomId = extractDirectCustomId(node);

  if (directCustomId !== undefined) {
    return recordCustomIdSync(directCustomId, seen, nodePath);
  }

  const children = extractChildListForCustomIds(node);

  if (children !== undefined) {
    return checkDuplicateCustomIdsSync(children, seen, nodePath);
  }

  if (isSectionNode(node)) {
    const accErr = checkSectionAccessoryDuplicateCustomIdsSync(
      node.accessory,
      seen,
      `${nodePath}.accessory`,
    );

    if (accErr !== undefined) {
      return accErr;
    }

    return checkDuplicateCustomIdsSync(node.children, seen, nodePath);
  }

  return undefined;
};

const checkDuplicateCustomIdsSync = (
  nodes: ReadonlyArray<UiNode>,
  seen: Set<string>,
  path: string,
): UiValidationError | undefined => {
  const flat = flattenFragments(nodes);

  for (let index = 0; index < flat.length; index += 1) {
    const node = flat[index];

    if (node === undefined) {
      continue;
    }

    const err = checkNodeDuplicateCustomIdsSync(node, seen, path, index);

    if (err !== undefined) {
      return err;
    }
  }

  return undefined;
};

const collectUploadsFromNodes = (nodes: ReadonlyArray<UiNode>, out: Array<UploadFile>): void => {
  const flat = flattenFragments(nodes);

  for (let i = 0; i < flat.length; i += 1) {
    const node = flat[i];

    if (node === undefined) {
      continue;
    }

    if (isFileNode(node) && Option.isSome(node.upload)) {
      out.push(node.upload.value);
    } else if (isContainerNode(node) || isCollapsibleNode(node) || isCollapsibleItemNode(node)) {
      collectUploadsFromNodes(node.children, out);
    }
  }
};

const mergeUploadFilesSync = (
  explicitFiles: Option.Option<ReadonlyArray<UploadFile>>,
  collectedFiles: ReadonlyArray<UploadFile>,
  path: string,
): Result.Result<ReadonlyArray<UploadFile>, UiValidationError> => {
  const hasExplicit = Option.isSome(explicitFiles) && explicitFiles.value.length > 0;

  if (!hasExplicit && collectedFiles.length === 0) {
    return Result.succeed(EMPTY_UPLOAD_FILES);
  }

  const combined: ReadonlyArray<UploadFile> = hasExplicit
    ? collectedFiles.length > 0
      ? [...explicitFiles.value, ...collectedFiles]
      : explicitFiles.value
    : collectedFiles;

  const byName = new Map<string, UploadFile>();
  const deduped: Array<UploadFile> = [];

  for (let i = 0; i < combined.length; i += 1) {
    const file = combined[i];

    if (file === undefined) {
      continue;
    }

    if (file.filename.length === 0 || INVALID_FILENAME_RE.test(file.filename)) {
      return Result.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: `Invalid upload filename "${file.filename}".`,
        }),
      );
    }

    const existing = byName.get(file.filename);

    if (existing === undefined) {
      byName.set(file.filename, file);
      deduped.push(file);
    } else if (existing !== file) {
      return Result.fail(
        new UiValidationError({
          code: "DUPLICATE_FILE_NAME",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: `Duplicate upload filename "${file.filename}" with distinct payloads.`,
        }),
      );
    }
  }

  if (deduped.length > MAX_FILES_PER_MESSAGE) {
    return Result.fail(
      new UiValidationError({
        code: "MAX_FILES_EXCEEDED",
        path,
        limit: Option.some(MAX_FILES_PER_MESSAGE),
        actual: Option.some(deduped.length),
        message: `Message can upload at most ${String(MAX_FILES_PER_MESSAGE)} files.`,
      }),
    );
  }

  return Result.succeed(deduped);
};

const decodeEmojiSync = (
  emoji: UiEmoji,
  path: string,
): Result.Result<PartialComponentEmoji, UiValidationError> => {
  if (isUnicodeEmoji(emoji)) {
    return Result.succeed({ name: emoji.name });
  }

  const payload: Types.Mutable<PartialComponentEmoji> = {};

  if (Option.isSome(emoji.id)) {
    const parsedId = parseEmojiIdSync(emoji.id.value);

    if (parsedId === undefined) {
      return Result.fail(
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: `Invalid emoji id: ${emoji.id.value}`,
        }),
      );
    }

    payload.id = parsedId;
  }

  if (Option.isSome(emoji.name)) {
    payload.name = emoji.name.value;
  }

  if (Option.isSome(emoji.animated)) {
    payload.animated = emoji.animated.value;
  }

  return Result.succeed(payload);
};

const buildButtonComponentSync = (
  node: ButtonNode,
  path: string,
): Result.Result<ButtonComponent, UiValidationError> => {
  const variant = node.variant;

  if (isInteractiveButton(variant)) {
    const interactiveBtn: Types.Mutable<Extract<ButtonComponent, { readonly customId: string }>> = {
      type: ComponentType.enums.Button,
      style: INTERACTIVE_BUTTON_STYLES[variant.style],
      customId: variant.customId,
    };

    if (Option.isSome(variant.label)) {
      interactiveBtn.label = variant.label.value;
    }

    if (Option.isSome(variant.emoji)) {
      const emoji = decodeEmojiSync(variant.emoji.value, `${path}.emoji`);

      if (Result.isFailure(emoji)) {
        return Result.fail(emoji.failure);
      }

      interactiveBtn.emoji = emoji.success;
    }

    if (Option.isSome(node.disabled)) {
      interactiveBtn.disabled = node.disabled.value;
    }

    return Result.succeed(interactiveBtn);
  }

  if (isLinkButton(variant)) {
    const linkBtn: Types.Mutable<
      Extract<ButtonComponent, { readonly style: typeof ButtonStyle.enums.Link }>
    > = {
      type: ComponentType.enums.Button,
      style: ButtonStyle.enums.Link,
      url: variant.url,
    };

    if (Option.isSome(variant.label)) {
      linkBtn.label = variant.label.value;
    }

    if (Option.isSome(variant.emoji)) {
      const emoji = decodeEmojiSync(variant.emoji.value, `${path}.emoji`);

      if (Result.isFailure(emoji)) {
        return Result.fail(emoji.failure);
      }

      linkBtn.emoji = emoji.success;
    }

    if (Option.isSome(node.disabled)) {
      linkBtn.disabled = node.disabled.value;
    }

    return Result.succeed(linkBtn);
  }

  const skuId = parseSkuIdSync(variant.skuId);

  if (skuId === undefined) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: `Invalid skuId: ${variant.skuId}`,
      }),
    );
  }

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

  return Result.succeed(premiumBtn);
};

const buildSelectOptionSync = (
  option: SelectOptionNode,
  path: string,
): Result.Result<SelectOption, UiValidationError> => {
  const payload: Types.Mutable<SelectOption> = {
    label: option.label,
    value: option.value,
  };

  if (Option.isSome(option.description)) {
    payload.description = option.description.value;
  }

  if (Option.isSome(option.emoji)) {
    const emoji = decodeEmojiSync(option.emoji.value, `${path}.emoji`);

    if (Result.isFailure(emoji)) {
      return Result.fail(emoji.failure);
    }

    payload.emoji = emoji.success;
  }

  if (Option.isSome(option.default)) {
    payload.default = option.default.value;
  }

  return Result.succeed(payload);
};

const resolveSelectOptionNodesSync = (
  propOptions: ReadonlyArray<SelectOptionNode>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Result.Result<ReadonlyArray<SelectOptionNode>, UiValidationError> => {
  const flat = flattenFragments(children);

  if (flat.length === 0) {
    return Result.succeed(propOptions);
  }

  const resolved: Array<SelectOptionNode> = [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    if (!isSubNode(child) || !isOptionPart(child.part) || !isSelectOptionPart(child.part.part)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: `${path}.children[${String(index)}]:${child._tag}`,
          limit: Option.none(),
          actual: Option.none(),
          message: `StringSelect only accepts SelectOption children; received ${child._tag}.`,
        }),
      );
    }

    resolved.push(child.part.part.option);
  }

  return Result.succeed(resolved);
};

const resolveDefaultValuesSync = (
  propDefaults: Option.Option<ReadonlyArray<SelectDefaultValue>>,
  children: ReadonlyArray<UiNode>,
  path: string,
): Result.Result<Option.Option<ReadonlyArray<SelectDefaultValue>>, UiValidationError> => {
  const flat = flattenFragments(children);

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
          path: `${path}.children[${String(index)}]:${child._tag}`,
          limit: Option.none(),
          actual: Option.none(),
          message: `Entity select only accepts DefaultValue children; received ${child._tag}.`,
        }),
      );
    }

    values.push(child.part.part.value);
  }

  return Result.succeed(Option.some(values));
};

const buildStringSelectComponentSync = (
  node: StringSelectNode,
  path: string,
): Result.Result<StringSelectComponent, UiValidationError> => {
  const optionNodesRes = resolveSelectOptionNodesSync(node.options, node.children, path);

  if (Result.isFailure(optionNodesRes)) {
    return Result.fail(optionNodesRes.failure);
  }

  const optionNodes = optionNodesRes.success;

  if (optionNodes.length === 0 || optionNodes.length > 25) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(optionNodes.length === 0 ? 1 : 25),
        actual: Option.some(optionNodes.length),
        message: `StringSelect must contain between 1 and 25 options; received ${String(optionNodes.length)}.`,
      }),
    );
  }

  const options: Array<SelectOption> = [];
  const seenValues = new Set<string>();

  for (let index = 0; index < optionNodes.length; index += 1) {
    const option = optionNodes[index];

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
          message: `Duplicate option value "${option.value}" in StringSelect.`,
        }),
      );
    }

    seenValues.add(option.value);

    const built = buildSelectOptionSync(option, `${path}.options[${String(index)}]`);

    if (Result.isFailure(built)) {
      return Result.fail(built.failure);
    }

    options.push(built.success);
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

  return Result.succeed(payload);
};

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

const buildUserSelectComponentSync = (
  node: UserSelectNode,
  path: string,
): Result.Result<UserSelectComponent, UiValidationError> => {
  const defaultValues = resolveDefaultValuesSync(node.defaultValues, node.children, path);

  if (Result.isFailure(defaultValues)) {
    return Result.fail(defaultValues.failure);
  }

  const payload: Types.Mutable<UserSelectComponent> = {
    type: ComponentType.enums.UserSelect,
    customId: node.customId,
  };

  applyEntitySelectFields(payload, node, defaultValues.success);

  return Result.succeed(payload);
};

const buildRoleSelectComponentSync = (
  node: RoleSelectNode,
  path: string,
): Result.Result<RoleSelectComponent, UiValidationError> => {
  const defaultValues = resolveDefaultValuesSync(node.defaultValues, node.children, path);

  if (Result.isFailure(defaultValues)) {
    return Result.fail(defaultValues.failure);
  }

  const payload: Types.Mutable<RoleSelectComponent> = {
    type: ComponentType.enums.RoleSelect,
    customId: node.customId,
  };

  applyEntitySelectFields(payload, node, defaultValues.success);

  return Result.succeed(payload);
};

const buildChannelSelectComponentSync = (
  node: ChannelSelectNode,
  path: string,
): Result.Result<ChannelSelectComponent, UiValidationError> => {
  const defaultValues = resolveDefaultValuesSync(node.defaultValues, node.children, path);

  if (Result.isFailure(defaultValues)) {
    return Result.fail(defaultValues.failure);
  }

  const payload: Types.Mutable<ChannelSelectComponent> = {
    type: ComponentType.enums.ChannelSelect,
    customId: node.customId,
  };

  if (Option.isSome(node.channelTypes)) {
    payload.channelTypes = node.channelTypes.value;
  }

  applyEntitySelectFields(payload, node, defaultValues.success);

  return Result.succeed(payload);
};

const buildMentionableSelectComponentSync = (
  node: MentionableSelectNode,
  path: string,
): Result.Result<MentionableSelectComponent, UiValidationError> => {
  const defaultValues = resolveDefaultValuesSync(node.defaultValues, node.children, path);

  if (Result.isFailure(defaultValues)) {
    return Result.fail(defaultValues.failure);
  }

  const payload: Types.Mutable<MentionableSelectComponent> = {
    type: ComponentType.enums.MentionableSelect,
    customId: node.customId,
  };

  applyEntitySelectFields(payload, node, defaultValues.success);

  return Result.succeed(payload);
};

type ActionRowSelectComponent =
  | StringSelectComponent
  | UserSelectComponent
  | RoleSelectComponent
  | ChannelSelectComponent
  | MentionableSelectComponent;

const buildActionRowSelectChildSync = (
  child: UiNode,
  childPath: string,
): Result.Result<ActionRowSelectComponent, UiValidationError> => {
  if (isStringSelectNode(child)) {
    return buildStringSelectComponentSync(child, childPath);
  }

  if (isUserSelectNode(child)) {
    return buildUserSelectComponentSync(child, childPath);
  }

  if (isRoleSelectNode(child)) {
    return buildRoleSelectComponentSync(child, childPath);
  }

  if (isChannelSelectNode(child)) {
    return buildChannelSelectComponentSync(child, childPath);
  }

  if (isMentionableSelectNode(child)) {
    return buildMentionableSelectComponentSync(child, childPath);
  }

  if (isMessageNode(child)) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path: childPath,
        limit: Option.none(),
        actual: Option.none(),
        message: "Message must be the root component and cannot be nested inside ActionRow.",
      }),
    );
  }

  return Result.fail(
    new UiValidationError({
      code: "MIXED_ROW_CHILDREN",
      path: childPath,
      limit: Option.none(),
      actual: Option.none(),
      message: `ActionRow does not accept child component kind "${child._tag}".`,
    }),
  );
};

const MAX_OVERFLOW_MENU_GROUPS = 8;
const MAX_OVERFLOW_MENU_ITEMS = 8;
const MAX_COLLAPSIBLE_ITEMS = 10;

const buildMenuActionItemComponentSync = (
  node: MenuActionItemNode,
  path: string,
): Result.Result<MenuActionItemComponent, UiValidationError> => {
  const variant = node.variant;

  if (isInteractiveMenuActionItem(variant)) {
    const item: Types.Mutable<InteractiveMenuActionItemComponent> = {
      type: ComponentType.enums.MenuActionItem,
      style: INTERACTIVE_MENU_ACTION_ITEM_STYLES[variant.style],
      customId: variant.customId,
      label: variant.label,
    };

    if (Option.isSome(variant.description)) {
      item.description = variant.description.value;
    }

    if (Option.isSome(variant.emoji)) {
      const emoji = decodeEmojiSync(variant.emoji.value, `${path}.emoji`);

      if (Result.isFailure(emoji)) {
        return Result.fail(emoji.failure);
      }

      item.emoji = emoji.success;
    }

    if (Option.isSome(node.disabled)) {
      item.disabled = node.disabled.value;
    }

    return Result.succeed(item);
  }

  const linkItem: Types.Mutable<LinkMenuActionItemComponent> = {
    type: ComponentType.enums.MenuActionItem,
    style: MenuActionItemStyle.enums.Link,
    url: variant.url,
    label: variant.label,
  };

  if (Option.isSome(variant.description)) {
    linkItem.description = variant.description.value;
  }

  if (Option.isSome(variant.emoji)) {
    const emoji = decodeEmojiSync(variant.emoji.value, `${path}.emoji`);

    if (Result.isFailure(emoji)) {
      return Result.fail(emoji.failure);
    }

    linkItem.emoji = emoji.success;
  }

  if (Option.isSome(node.disabled)) {
    linkItem.disabled = node.disabled.value;
  }

  return Result.succeed(linkItem);
};

const buildOverflowMenuGroupSync = (
  node: OverflowMenuGroupNode,
  path: string,
): Result.Result<OverflowMenuGroup, UiValidationError> => {
  const flat = flattenFragments(node.children);

  if (flat.length === 0 || flat.length > MAX_OVERFLOW_MENU_ITEMS) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(flat.length === 0 ? 1 : MAX_OVERFLOW_MENU_ITEMS),
        actual: Option.some(flat.length),
        message: `OverflowMenuGroup must contain between 1 and ${String(MAX_OVERFLOW_MENU_ITEMS)} MenuActionItem children; received ${String(flat.length)}.`,
      }),
    );
  }

  const items: Array<MenuActionItemComponent> = [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const childPath = `${path}.children[${String(index)}]`;

    if (isMessageNode(child)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message:
            "Message must be the root component and cannot be nested inside OverflowMenuGroup.",
        }),
      );
    }

    if (!isMenuActionItemNode(child)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `OverflowMenuGroup only accepts MenuActionItem children; received "${child._tag}".`,
        }),
      );
    }

    const built = buildMenuActionItemComponentSync(child, childPath);

    if (Result.isFailure(built)) {
      return Result.fail(built.failure);
    }

    items.push(built.success);
  }

  const group: Types.Mutable<OverflowMenuGroup> = {
    components: items,
  };

  if (Option.isSome(node.label)) {
    group.label = node.label.value;
  }

  return Result.succeed(group);
};

const buildOverflowMenuComponentSync = (
  node: OverflowMenuNode,
  path: string,
): Result.Result<OverflowMenuComponent, UiValidationError> => {
  const flat = flattenFragments(node.children);

  if (flat.length === 0 || flat.length > MAX_OVERFLOW_MENU_GROUPS) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(flat.length === 0 ? 1 : MAX_OVERFLOW_MENU_GROUPS),
        actual: Option.some(flat.length),
        message: `OverflowMenu must contain between 1 and ${String(MAX_OVERFLOW_MENU_GROUPS)} OverflowMenuGroup children; received ${String(flat.length)}.`,
      }),
    );
  }

  const groups: Array<OverflowMenuGroup> = [];
  let totalItems = 0;

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const childPath = `${path}.children[${String(index)}]`;

    if (isMessageNode(child)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside OverflowMenu.",
        }),
      );
    }

    if (!isOverflowMenuGroupNode(child)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `OverflowMenu only accepts OverflowMenuGroup children; received "${child._tag}".`,
        }),
      );
    }

    const built = buildOverflowMenuGroupSync(child, childPath);

    if (Result.isFailure(built)) {
      return Result.fail(built.failure);
    }

    totalItems += built.success.components.length;
    groups.push(built.success);
  }

  if (totalItems > MAX_OVERFLOW_MENU_ITEMS) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(MAX_OVERFLOW_MENU_ITEMS),
        actual: Option.some(totalItems),
        message: `OverflowMenu can contain at most ${String(MAX_OVERFLOW_MENU_ITEMS)} total MenuActionItem children across all groups; received ${String(totalItems)}.`,
      }),
    );
  }

  return Result.succeed({
    type: ComponentType.enums.OverflowMenu,
    groups,
  });
};

const buildActionRowComponentSync = (
  node: ActionRowNode,
  path: string,
): Result.Result<ActionRowComponent, UiValidationError> => {
  const children = flattenFragments(node.children);

  if (children.length === 0) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(1),
        actual: Option.some(0),
        message: "ActionRow must contain at least 1 component.",
      }),
    );
  }

  const buttonLikes: Array<ButtonComponent | OverflowMenuComponent> = [];
  const selects: Array<ActionRowSelectComponent> = [];

  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];

    if (child === undefined) {
      continue;
    }

    const childPath = `${path}.children[${String(index)}]`;

    if (isButtonNode(child)) {
      const btn = buildButtonComponentSync(child, childPath);

      if (Result.isFailure(btn)) {
        return Result.fail(btn.failure);
      }

      buttonLikes.push(btn.success);
    } else if (isOverflowMenuNode(child)) {
      const menu = buildOverflowMenuComponentSync(child, childPath);

      if (Result.isFailure(menu)) {
        return Result.fail(menu.failure);
      }

      buttonLikes.push(menu.success);
    } else {
      const sel = buildActionRowSelectChildSync(child, childPath);

      if (Result.isFailure(sel)) {
        return Result.fail(sel.failure);
      }

      selects.push(sel.success);
    }
  }

  if (buttonLikes.length > 0 && selects.length > 0) {
    return Result.fail(
      new UiValidationError({
        code: "MIXED_ROW_CHILDREN",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: "ActionRow cannot mix buttons/overflow menus and select menus.",
      }),
    );
  }

  if (selects.length > 1) {
    return Result.fail(
      new UiValidationError({
        code: "MIXED_ROW_CHILDREN",
        path,
        limit: Option.some(1),
        actual: Option.some(selects.length),
        message: "ActionRow can contain at most 1 select menu.",
      }),
    );
  }

  if (buttonLikes.length > MAX_BUTTONS_PER_ROW) {
    return Result.fail(
      new UiValidationError({
        code: "MAX_BUTTONS_PER_ROW",
        path,
        limit: Option.some(MAX_BUTTONS_PER_ROW),
        actual: Option.some(buttonLikes.length),
        message: `ActionRow can contain at most ${String(MAX_BUTTONS_PER_ROW)} buttons or overflow menus.`,
      }),
    );
  }

  return Result.succeed({
    type: ComponentType.enums.ActionRow,
    components: buttonLikes.length > 0 ? buttonLikes : selects,
  });
};

const buildTextDisplayComponentSync = (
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
        message:
          "TextDisplay only accepts strings, numbers, booleans, null, undefined, and <Format>.",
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

const buildMediaGalleryComponentSync = (
  node: MediaGalleryNode,
  path: string,
): Result.Result<MediaGalleryComponent, UiValidationError> => {
  const flat = flattenFragments(node.children);
  const entries: Array<MediaGalleryEntry> = flat.length === 0 ? [...node.items] : [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    if (
      !isSubNode(child) ||
      !isOptionPart(child.part) ||
      !isMediaGalleryItemPart(child.part.part)
    ) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: `${path}.children[${String(index)}]:${child._tag}`,
          limit: Option.none(),
          actual: Option.none(),
          message: `MediaGallery only accepts MediaGalleryItem children; received ${child._tag}.`,
        }),
      );
    }

    entries.push(child.part.part.entry);
  }

  if (entries.length === 0 || entries.length > 10) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(entries.length === 0 ? 1 : 10),
        actual: Option.some(entries.length),
        message: `MediaGallery must contain between 1 and 10 items; received ${String(entries.length)}.`,
      }),
    );
  }

  const items: Array<MediaGalleryItem> = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];

    if (entry === undefined) {
      continue;
    }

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

  return Result.succeed({
    type: ComponentType.enums.MediaGallery,
    items,
  });
};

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

const extractThumbnailAccessory = (
  accessory: SectionNode["accessory"],
): Option.Option<ThumbnailAccessory> => {
  if (isThumbnailAccessory(accessory)) {
    return Option.some(accessory);
  }

  if (isSubNode(accessory) && UiPart.$is("Thumbnail")(accessory.part)) {
    return Option.some(accessory.part.thumbnail);
  }

  return Option.none();
};

const buildSectionAccessorySync = (
  accessory: SectionNode["accessory"],
  path: string,
): Result.Result<SectionComponent["accessory"], UiValidationError> => {
  const thumbnailOption = extractThumbnailAccessory(accessory);

  if (Option.isSome(thumbnailOption)) {
    const thumbnail = thumbnailOption.value;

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

    if (Option.isSome(thumbnail.size)) {
      thumb.size = THUMBNAIL_SIZES[thumbnail.size.value];
    }

    return Result.succeed(thumb);
  }

  if (isButtonNode(accessory)) {
    return buildButtonComponentSync(accessory, path);
  }

  if (isOverflowMenuNode(accessory)) {
    return buildOverflowMenuComponentSync(accessory, path);
  }

  if (isMessageNode(accessory)) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: "Message must be the root component and cannot be used as a Section accessory.",
      }),
    );
  }

  return Result.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path,
      limit: Option.none(),
      actual: Option.none(),
      message: `Unsupported Section accessory kind: ${accessory._tag}`,
    }),
  );
};

const buildSectionChildSync = (
  child: UiNode,
  childPath: string,
): Result.Result<TextDisplayComponent, UiValidationError> => {
  if (isTextDisplayNode(child)) {
    return buildTextDisplayComponentSync(child, childPath);
  }

  if (isMessageNode(child)) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path: childPath,
        limit: Option.none(),
        actual: Option.none(),
        message: "Message must be the root component and cannot be nested inside Section.",
      }),
    );
  }

  return Result.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path: childPath,
      limit: Option.none(),
      actual: Option.none(),
      message: `Section only accepts TextDisplay children, received "${child._tag}".`,
    }),
  );
};

const buildSectionComponentSync = (
  node: SectionNode,
  path: string,
): Result.Result<SectionComponent, UiValidationError> => {
  const flat = flattenFragments(node.children);

  if (flat.length === 0 || flat.length > 3) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(flat.length === 0 ? 1 : 3),
        actual: Option.some(flat.length),
        message: `Section must contain between 1 and 3 TextDisplay children; received ${String(flat.length)}.`,
      }),
    );
  }

  const texts: Array<TextDisplayComponent> = [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const built = buildSectionChildSync(child, `${path}.children[${String(index)}]`);

    if (Result.isFailure(built)) {
      return Result.fail(built.failure);
    }

    texts.push(built.success);
  }

  const accessory = buildSectionAccessorySync(node.accessory, `${path}.accessory`);

  if (Result.isFailure(accessory)) {
    return Result.fail(accessory.failure);
  }

  return Result.succeed({
    type: ComponentType.enums.Section,
    components: texts,
    accessory: accessory.success,
  });
};

const buildCollapsibleItemChildSync = (
  child: UiNode,
  childPath: string,
): Result.Result<CollapsibleItemChildComponent, UiValidationError> => {
  if (isActionRowNode(child)) {
    return buildActionRowComponentSync(child, childPath);
  }

  if (isTextDisplayNode(child)) {
    return buildTextDisplayComponentSync(child, childPath);
  }

  if (isSeparatorNode(child)) {
    return Result.succeed(buildSeparatorComponent(child));
  }

  if (isSectionNode(child)) {
    return buildSectionComponentSync(child, childPath);
  }

  if (isMediaGalleryNode(child)) {
    return buildMediaGalleryComponentSync(child, childPath);
  }

  if (isFileNode(child)) {
    return Result.succeed(buildFileComponent(child));
  }

  if (isMessageNode(child)) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path: childPath,
        limit: Option.none(),
        actual: Option.none(),
        message: "Message must be the root component and cannot be nested inside CollapsibleItem.",
      }),
    );
  }

  return Result.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path: childPath,
      limit: Option.none(),
      actual: Option.none(),
      message: `CollapsibleItem does not accept child component kind "${child._tag}".`,
    }),
  );
};

const buildCollapsibleItemSync = (
  node: CollapsibleItemNode,
  path: string,
): Result.Result<CollapsibleItem, UiValidationError> => {
  const flat = flattenFragments(node.children);

  if (flat.length === 0) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(1),
        actual: Option.some(0),
        message: "CollapsibleItem must contain at least 1 child component.",
      }),
    );
  }

  const children: Array<CollapsibleItemChildComponent> = [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const built = buildCollapsibleItemChildSync(child, `${path}.children[${String(index)}]`);

    if (Result.isFailure(built)) {
      return Result.fail(built.failure);
    }

    children.push(built.success);
  }

  const item: Types.Mutable<CollapsibleItem> = {
    label: node.label,
    components: children,
  };

  if (Option.isSome(node.description)) {
    item.description = node.description.value;
  }

  if (Option.isSome(node.expanded)) {
    item.expanded = node.expanded.value;
  }

  return Result.succeed(item);
};

const buildCollapsibleComponentSync = (
  node: CollapsibleNode,
  path: string,
): Result.Result<CollapsibleComponent, UiValidationError> => {
  const flat = flattenFragments(node.children);

  if (flat.length === 0 || flat.length > MAX_COLLAPSIBLE_ITEMS) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(flat.length === 0 ? 1 : MAX_COLLAPSIBLE_ITEMS),
        actual: Option.some(flat.length),
        message: `Collapsible must contain between 1 and ${String(MAX_COLLAPSIBLE_ITEMS)} CollapsibleItem children; received ${String(flat.length)}.`,
      }),
    );
  }

  const items: Array<CollapsibleItem> = [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const childPath = `${path}.children[${String(index)}]`;

    if (isMessageNode(child)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: "Message must be the root component and cannot be nested inside Collapsible.",
        }),
      );
    }

    if (!isCollapsibleItemNode(child)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Collapsible only accepts CollapsibleItem children; received "${child._tag}".`,
        }),
      );
    }

    const built = buildCollapsibleItemSync(child, childPath);

    if (Result.isFailure(built)) {
      return Result.fail(built.failure);
    }

    items.push(built.success);
  }

  return Result.succeed({
    type: ComponentType.enums.Collapsible,
    items,
  });
};

const buildContainerChildSync = (
  child: UiNode,
  childPath: string,
): Result.Result<ContainerChildComponent, UiValidationError> => {
  if (isActionRowNode(child)) {
    return buildActionRowComponentSync(child, childPath);
  }

  if (isTextDisplayNode(child)) {
    return buildTextDisplayComponentSync(child, childPath);
  }

  if (isSeparatorNode(child)) {
    return Result.succeed(buildSeparatorComponent(child));
  }

  if (isSectionNode(child)) {
    return buildSectionComponentSync(child, childPath);
  }

  if (isMediaGalleryNode(child)) {
    return buildMediaGalleryComponentSync(child, childPath);
  }

  if (isFileNode(child)) {
    return Result.succeed(buildFileComponent(child));
  }

  if (isMessageNode(child)) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path: childPath,
        limit: Option.none(),
        actual: Option.none(),
        message: "Message must be the root component and cannot be nested inside Container.",
      }),
    );
  }

  if (isCollapsibleNode(child)) {
    return buildCollapsibleComponentSync(child, childPath);
  }

  return Result.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path: childPath,
      limit: Option.none(),
      actual: Option.none(),
      message: `Container does not accept child component kind "${child._tag}".`,
    }),
  );
};

const buildContainerComponentSync = (
  node: ContainerNode,
  path: string,
): Result.Result<ContainerComponent, UiValidationError> => {
  const flat = flattenFragments(node.children);

  if (flat.length === 0 || flat.length > 10) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(flat.length === 0 ? 1 : 10),
        actual: Option.some(flat.length),
        message: `Container must contain between 1 and 10 children; received ${String(flat.length)}.`,
      }),
    );
  }

  const children: Array<ContainerChildComponent> = [];

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const built = buildContainerChildSync(child, `${path}.children[${String(index)}]`);

    if (Result.isFailure(built)) {
      return Result.fail(built.failure);
    }

    children.push(built.success);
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

  return Result.succeed(payload);
};

const buildTopLevelComponentSync = (
  node: UiNode,
  path: string,
): Result.Result<MessageComponent, UiValidationError> => {
  if (isContainerNode(node)) {
    return buildContainerComponentSync(node, path);
  }

  if (isActionRowNode(node)) {
    return buildActionRowComponentSync(node, path);
  }

  if (isTextDisplayNode(node)) {
    return buildTextDisplayComponentSync(node, path);
  }

  if (isSeparatorNode(node)) {
    return Result.succeed(buildSeparatorComponent(node));
  }

  if (isSectionNode(node)) {
    return buildSectionComponentSync(node, path);
  }

  if (isMediaGalleryNode(node)) {
    return buildMediaGalleryComponentSync(node, path);
  }

  if (isFileNode(node)) {
    return Result.succeed(buildFileComponent(node));
  }

  if (isCollapsibleNode(node)) {
    return buildCollapsibleComponentSync(node, path);
  }

  if (isMessageNode(node)) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_NESTING",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message:
          "Message must be the root component and cannot be nested or wrapped in a Fragment.",
      }),
    );
  }

  return Result.fail(
    new UiValidationError({
      code: "BUILDER_VALIDATION",
      path,
      limit: Option.none(),
      actual: Option.none(),
      message: `Component kind "${node._tag}" cannot be used at the message top level.`,
    }),
  );
};

const addMessageFlag = (current: MessageBitSet | undefined, flag: MessageFlag): MessageBitSet =>
  current === undefined ? MessageBitSet.of(flag) : current.add(flag);

const finalizeSerializedMessage = (
  rootMessage: MessageNode | undefined,
  content: string | undefined,
  embeds: ReadonlyArray<Embed> | undefined,
  poll: PollCreateRequest | undefined,
  files: ReadonlyArray<UploadFile>,
  components: ReadonlyArray<MessageComponent>,
  hasV2: boolean,
): SerializedUiMessage => {
  let flags: MessageBitSet | undefined =
    rootMessage !== undefined && Option.isSome(rootMessage.flags)
      ? rootMessage.flags.value
      : undefined;

  const isEphemeral =
    rootMessage !== undefined &&
    Option.isSome(rootMessage.ephemeral) &&
    rootMessage.ephemeral.value;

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

  if (content !== undefined) {
    result.content = content;
  }

  if (embeds !== undefined) {
    result.embeds = embeds;
  }

  if (poll !== undefined) {
    result.poll = poll;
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

  if (flags !== undefined) {
    result.flags = flags;
  }

  return result;
};

const partitionTopLevelNodes = (topLevel: ReadonlyArray<UiNode>) => {
  const embedNodes: Array<EmbedNode> = [];
  const pollNodes: Array<PollNode> = [];
  const componentNodes: Array<UiNode> = [];

  for (let i = 0; i < topLevel.length; i += 1) {
    const item = topLevel[i];

    if (item === undefined) {
      continue;
    }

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

const validateMessageEnvelopeSync = (
  rootMessage: MessageNode | undefined,
  embedNodes: ReadonlyArray<EmbedNode>,
  pollNodes: ReadonlyArray<PollNode>,
  componentNodes: ReadonlyArray<UiNode>,
  hasV2: boolean,
): UiValidationError | undefined => {
  const hasLegacyRootFields =
    rootMessage !== undefined &&
    (Option.isSome(rootMessage.content) || Option.isSome(rootMessage.embeds));

  if (hasV2 && (embedNodes.length > 0 || pollNodes.length > 0 || hasLegacyRootFields)) {
    return new UiValidationError({
      code: "V2_INCOMPATIBLE_FIELDS",
      path: "root",
      limit: Option.none(),
      actual: Option.none(),
      message:
        "Components v2 messages cannot combine content, embeds, or polls with v2 components.",
    });
  }

  if (rootMessage !== undefined && Option.isSome(rootMessage.embeds) && embedNodes.length > 0) {
    return new UiValidationError({
      code: "BUILDER_VALIDATION",
      path: "root",
      limit: Option.none(),
      actual: Option.none(),
      message: "Message cannot specify both the embeds prop and <Embed> children.",
    });
  }

  if (pollNodes.length > 1) {
    return new UiValidationError({
      code: "BUILDER_VALIDATION",
      path: "root",
      limit: Option.some(1),
      actual: Option.some(pollNodes.length),
      message: "Message can contain at most 1 <Poll>.",
    });
  }

  if (!hasV2 && componentNodes.length > MAX_CLASSIC_ACTION_ROWS) {
    return new UiValidationError({
      code: "MAX_ACTION_ROWS",
      path: "root",
      limit: Option.some(MAX_CLASSIC_ACTION_ROWS),
      actual: Option.some(componentNodes.length),
      message: `Message can contain at most ${String(MAX_CLASSIC_ACTION_ROWS)} classic ActionRows.`,
    });
  }

  if (hasV2) {
    const totalCount = countComponentsRecursive(componentNodes);

    if (totalCount > MAX_V2_COMPONENTS) {
      return new UiValidationError({
        code: "MAX_V2_COMPONENTS",
        path: "root",
        limit: Option.some(MAX_V2_COMPONENTS),
        actual: Option.some(totalCount),
        message: `Components v2 message exceeds ${String(MAX_V2_COMPONENTS)} total components (${String(totalCount)}).`,
      });
    }
  }

  return undefined;
};

interface PreparedUiMessage {
  readonly rootMessage: MessageNode | undefined;
  readonly content: string | undefined;
  readonly embeds: ReadonlyArray<Embed> | undefined;
  readonly firstPoll: PollNode | undefined;
  readonly files: ReadonlyArray<UploadFile>;
  readonly components: ReadonlyArray<MessageComponent>;
  readonly hasV2: boolean;
}

const validateMessageComponentsEffect = (
  components: ReadonlyArray<MessageComponent>,
): Effect.Effect<void, UiValidationError> =>
  Effect.forEach(
    components,
    (component, index) =>
      MessageComponent.makeEffect(component).pipe(
        Effect.mapError(
          (issue) =>
            new UiValidationError({
              code: "BUILDER_VALIDATION",
              path: `components[${String(index)}]`,
              limit: Option.none(),
              actual: Option.none(),
              message: new Schema.SchemaError(issue).message,
            }),
        ),
      ),
    { discard: true },
  );

const buildTopLevelComponentsSync = (
  componentNodes: ReadonlyArray<UiNode>,
): Result.Result<ReadonlyArray<MessageComponent>, UiValidationError> => {
  const components: Array<MessageComponent> = [];

  for (let index = 0; index < componentNodes.length; index += 1) {
    const item = componentNodes[index];

    if (item === undefined) {
      continue;
    }

    const built = buildTopLevelComponentSync(item, `root[${String(index)}]`);

    if (Result.isFailure(built)) {
      return Result.fail(built.failure);
    }

    components.push(built.success);
  }

  return Result.succeed(components);
};

const prepareUiMessageSync = (
  node: UiNode,
): Result.Result<PreparedUiMessage, UiValidationError> => {
  const rootMessage = isMessageNode(node) ? node : undefined;
  const rawChildren = rootMessage !== undefined ? rootMessage.children : [node];

  const nestedErr = checkNoNestedMessageSync(rawChildren, "root");

  if (nestedErr !== undefined) {
    return Result.fail(nestedErr);
  }

  const topLevel = flattenFragments(rawChildren);
  const { embedNodes, pollNodes, componentNodes } = partitionTopLevelNodes(topLevel);

  let hasV2 = false;

  for (let i = 0; i < componentNodes.length; i += 1) {
    const item = componentNodes[i];

    if (item !== undefined && isV2Node(item)) {
      hasV2 = true;
      break;
    }
  }

  const envelopeErr = validateMessageEnvelopeSync(
    rootMessage,
    embedNodes,
    pollNodes,
    componentNodes,
    hasV2,
  );

  if (envelopeErr !== undefined) {
    return Result.fail(envelopeErr);
  }

  const dupErr = checkDuplicateCustomIdsSync(componentNodes, new Set<string>(), "root");

  if (dupErr !== undefined) {
    return Result.fail(dupErr);
  }

  const componentsRes = buildTopLevelComponentsSync(componentNodes);

  if (Result.isFailure(componentsRes)) {
    return Result.fail(componentsRes.failure);
  }

  const components = componentsRes.success;

  let content: string | undefined = undefined;

  if (rootMessage !== undefined && Option.isSome(rootMessage.content)) {
    const renderedContent = serializeTextContentSync(rootMessage.content.value, "Message.content");

    if (Result.isFailure(renderedContent)) {
      return Result.fail(renderedContent.failure);
    }

    content = renderedContent.success;
  }

  let embeds: ReadonlyArray<Embed> | undefined =
    rootMessage !== undefined && Option.isSome(rootMessage.embeds)
      ? rootMessage.embeds.value
      : undefined;

  if (embedNodes.length > 0) {
    const builtEmbeds = serializeEmbedNodesSync(embedNodes, "root");

    if (Result.isFailure(builtEmbeds)) {
      return Result.fail(builtEmbeds.failure);
    }

    embeds = builtEmbeds.success;
  }

  const collectedUploads: Array<UploadFile> = [];
  collectUploadsFromNodes(componentNodes, collectedUploads);

  const files = mergeUploadFilesSync(
    rootMessage !== undefined ? rootMessage.files : Option.none(),
    collectedUploads,
    "root.files",
  );

  if (Result.isFailure(files)) {
    return Result.fail(files.failure);
  }

  return Result.succeed({
    rootMessage,
    content,
    embeds,
    firstPoll: pollNodes[0],
    files: files.success,
    components,
    hasV2,
  });
};

export const serializeUi = (
  node: UiNode,
  options?: UiSerializeOptions,
): Effect.Effect<SerializedUiMessage, UiValidationError> => {
  const prepared = prepareUiMessageSync(node);

  if (Result.isFailure(prepared)) {
    return Effect.fail(prepared.failure);
  }

  const data = prepared.success;
  const shouldValidate = options?.skipComponentValidation !== true && data.components.length > 0;

  if (data.firstPoll === undefined) {
    const finalized = finalizeSerializedMessage(
      data.rootMessage,
      data.content,
      data.embeds,
      undefined,
      data.files,
      data.components,
      data.hasV2,
    );

    return shouldValidate
      ? validateMessageComponentsEffect(data.components).pipe(Effect.as(finalized))
      : Effect.succeed(finalized);
  }

  const pollEffect = serializePollNode(data.firstPoll, "root.Poll").pipe(
    Effect.map((poll) =>
      finalizeSerializedMessage(
        data.rootMessage,
        data.content,
        data.embeds,
        poll,
        data.files,
        data.components,
        data.hasV2,
      ),
    ),
  );

  return shouldValidate
    ? validateMessageComponentsEffect(data.components).pipe(Effect.andThen(pollEffect))
    : pollEffect;
};

export const serializeModal = (
  node: UiNode,
  options?: UiSerializeOptions,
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

  return serializeModalNode(node, options?.skipComponentValidation === true);
};

export const makeComponent = (
  node: UiNode,
  options?: UiSerializeOptions,
): Effect.Effect<MessageComponent, UiValidationError> => {
  const nestedErr = checkNoNestedMessageSync([node], "root");

  if (nestedErr !== undefined) {
    return Effect.fail(nestedErr);
  }

  const dupErr = checkDuplicateCustomIdsSync([node], new Set<string>(), "root");

  if (dupErr !== undefined) {
    return Effect.fail(dupErr);
  }

  const component = buildTopLevelComponentSync(node, "root");

  if (Result.isFailure(component)) {
    return Effect.fail(component.failure);
  }

  if (options?.skipComponentValidation === true) {
    return Effect.succeed(component.success);
  }

  return MessageComponent.makeEffect(component.success).pipe(
    Effect.mapError(
      (issue) =>
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path: "root",
          limit: Option.none(),
          actual: Option.none(),
          message: new Schema.SchemaError(issue).message,
        }),
    ),
  );
};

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

const buildEditBodySync = (
  serialized: SerializedUiMessage,
): Result.Result<
  {
    readonly body: EditMessageBody & EditWebhookMessageBody;
    readonly files: ReadonlyArray<UploadFile>;
  },
  UiValidationError
> => {
  if (serialized.poll !== undefined) {
    return Result.fail(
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

  return Result.succeed({
    body,
    files: serialized.files ?? EMPTY_UPLOAD_FILES,
  });
};

const serializeToEditResult = (
  node: UiNode,
  options?: UiSerializeOptions,
): Effect.Effect<
  {
    readonly body: EditMessageBody & EditWebhookMessageBody;
    readonly files: ReadonlyArray<UploadFile>;
  },
  UiValidationError
> => {
  const prepared = prepareUiMessageSync(node);

  if (Result.isFailure(prepared)) {
    return Effect.fail(prepared.failure);
  }

  const data = prepared.success;

  if (data.firstPoll !== undefined) {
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

  const serialized = finalizeSerializedMessage(
    data.rootMessage,
    data.content,
    data.embeds,
    undefined,
    data.files,
    data.components,
    data.hasV2,
  );

  const editResult = Effect.fromResult(buildEditBodySync(serialized));

  return options?.skipComponentValidation !== true && data.components.length > 0
    ? validateMessageComponentsEffect(data.components).pipe(Effect.andThen(editResult))
    : editResult;
};

export const toEditMessageBody = (
  node: UiNode,
  options?: UiSerializeOptions,
): Effect.Effect<EditMessageResult, UiValidationError> => serializeToEditResult(node, options);

export const toEditWebhookMessageBody = (
  node: UiNode,
  options?: UiSerializeOptions,
): Effect.Effect<EditWebhookMessageResult, UiValidationError> =>
  serializeToEditResult(node, options);

const UI_NODE_TAGS = new Set<string>([
  "ActionRow",
  "Button",
  "StringSelect",
  "StringSelectOption",
  "UserSelect",
  "RoleSelect",
  "MentionableSelect",
  "ChannelSelect",
  "SelectDefault",
  "TextInput",
  "Section",
  "TextDisplay",
  "Thumbnail",
  "MediaGallery",
  "MediaGalleryItem",
  "File",
  "Separator",
  "Container",
  "Collapsible",
  "CollapsibleItem",
  "OverflowMenu",
  "OverflowMenuGroup",
  "MenuActionItem",
  "ColorPicker",
  "Modal",
  "Label",
  "FileUpload",
  "RadioGroup",
  "RadioGroupOption",
  "CheckboxGroup",
  "CheckboxGroupOption",
  "Checkbox",
  "Message",
  "Fragment",
  "Embed",
  "EmbedTitle",
  "EmbedAuthor",
  "EmbedField",
  "EmbedFooter",
  "EmbedImage",
  "EmbedThumbnail",
  "Poll",
  "PollAnswer",
  "Format",
  "CodeBlock",
  "Mention",
  "Timestamp",
]);

const isSupportedUiNode = (node: UiSerializable): node is UiNode => UI_NODE_TAGS.has(node._tag);

registerDefaultUiSerializer({
  isSupported: isSupportedUiNode,
  toMessage: (node: UiSerializable, options?: UiSerializeRuntimeOptions) =>
    isSupportedUiNode(node)
      ? serializeUi(node, options)
      : Effect.fail(
          new UiValidationError({
            code: "INVALID_NESTING",
            path: "ui",
            limit: Option.none(),
            actual: Option.none(),
            message: `Unsupported UI node tag: ${node._tag}`,
          }),
        ),
  toModal: (node: UiSerializable, options?: UiSerializeRuntimeOptions) =>
    isSupportedUiNode(node)
      ? serializeModal(node, options)
      : Effect.fail(
          new UiValidationError({
            code: "INVALID_NESTING",
            path: "modal",
            limit: Option.none(),
            actual: Option.none(),
            message: `Unsupported UI node tag: ${node._tag}`,
          }),
        ),
});

export const attachUiSerializer = <N extends UiNode>(node: N): N => node;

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
