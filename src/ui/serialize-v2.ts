import { Option, Result, type Types } from "effect";
import {
  ComponentType,
  MenuActionItemStyle,
  type CollapsibleComponent,
  type CollapsibleItem,
  type CollapsibleItemChildComponent,
  type InteractiveMenuActionItemComponent,
  type LinkMenuActionItemComponent,
  type MenuActionItemComponent,
  type OverflowMenuComponent,
  type OverflowMenuGroup,
  type PartialComponentEmoji,
} from "effecord/model/message";
import { UiValidationError } from "#errors";
import {
  MenuActionItemKind,
  UiNode,
  type CollapsibleItemNode,
  type CollapsibleNode,
  type InteractiveMenuActionItemStyle,
  type MenuActionItemNode,
  type OverflowMenuGroupNode,
  type OverflowMenuNode,
  type UiEmoji,
} from "#ui/nodes";

const MAX_OVERFLOW_MENU_GROUPS = 8;
const MAX_OVERFLOW_MENU_ITEMS = 8;
const MAX_COLLAPSIBLE_ITEMS = 10;

const INTERACTIVE_MENU_ACTION_ITEM_STYLES: Readonly<
  Record<
    InteractiveMenuActionItemStyle,
    typeof MenuActionItemStyle.enums.Default | typeof MenuActionItemStyle.enums.Danger
  >
> = {
  default: MenuActionItemStyle.enums.Default,
  danger: MenuActionItemStyle.enums.Danger,
};

const isFragmentNode = UiNode.$is("Fragment");
const isMessageNode = UiNode.$is("Message");
const isCollapsibleItemNode = UiNode.$is("CollapsibleItem");
const isOverflowMenuGroupNode = UiNode.$is("OverflowMenuGroup");
const isMenuActionItemNode = UiNode.$is("MenuActionItem");
const isInteractiveMenuActionItem = MenuActionItemKind.$is("Interactive");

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

export const flattenFragments = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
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

export type DecodeEmojiSync = (
  emoji: UiEmoji,
  path: string,
) => Result.Result<PartialComponentEmoji, UiValidationError>;

export type BuildCollapsibleItemChildSync = (
  child: UiNode,
  childPath: string,
) => Result.Result<CollapsibleItemChildComponent, UiValidationError>;

const applyMenuActionItemOptionalFieldsSync = (
  target:
    | Types.Mutable<InteractiveMenuActionItemComponent>
    | Types.Mutable<LinkMenuActionItemComponent>,
  variant: MenuActionItemKind,
  disabled: Option.Option<boolean>,
  path: string,
  decodeEmojiSync: DecodeEmojiSync,
): Result.Result<void, UiValidationError> => {
  if (Option.isSome(variant.description)) {
    target.description = variant.description.value;
  }

  if (Option.isSome(variant.emoji)) {
    const emoji = decodeEmojiSync(variant.emoji.value, `${path}.emoji`);

    if (Result.isFailure(emoji)) {
      return Result.fail(emoji.failure);
    }

    target.emoji = emoji.success;
  }

  if (Option.isSome(disabled)) {
    target.disabled = disabled.value;
  }

  return Result.succeed(undefined);
};

const buildMenuActionItemComponentSync = (
  node: MenuActionItemNode,
  path: string,
  decodeEmojiSync: DecodeEmojiSync,
): Result.Result<MenuActionItemComponent, UiValidationError> => {
  const variant = node.variant;

  if (isInteractiveMenuActionItem(variant)) {
    const item: Types.Mutable<InteractiveMenuActionItemComponent> = {
      type: ComponentType.enums.MenuActionItem,
      style: INTERACTIVE_MENU_ACTION_ITEM_STYLES[variant.style],
      customId: variant.customId,
      label: variant.label,
    };

    const applied = applyMenuActionItemOptionalFieldsSync(
      item,
      variant,
      node.disabled,
      path,
      decodeEmojiSync,
    );

    if (Result.isFailure(applied)) {
      return Result.fail(applied.failure);
    }

    return Result.succeed(item);
  }

  const linkItem: Types.Mutable<LinkMenuActionItemComponent> = {
    type: ComponentType.enums.MenuActionItem,
    style: MenuActionItemStyle.enums.Link,
    url: variant.url,
    label: variant.label,
  };

  const applied = applyMenuActionItemOptionalFieldsSync(
    linkItem,
    variant,
    node.disabled,
    path,
    decodeEmojiSync,
  );

  if (Result.isFailure(applied)) {
    return Result.fail(applied.failure);
  }

  return Result.succeed(linkItem);
};

const buildOverflowMenuGroupSync = (
  node: OverflowMenuGroupNode,
  path: string,
  decodeEmojiSync: DecodeEmojiSync,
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

    const built = buildMenuActionItemComponentSync(child, childPath, decodeEmojiSync);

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

export const buildOverflowMenuComponentSync = (
  node: OverflowMenuNode,
  path: string,
  decodeEmojiSync: DecodeEmojiSync,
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

    const built = buildOverflowMenuGroupSync(child, childPath, decodeEmojiSync);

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

const buildCollapsibleItemSync = (
  node: CollapsibleItemNode,
  path: string,
  buildChild: BuildCollapsibleItemChildSync,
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

    const built = buildChild(child, `${path}.children[${String(index)}]`);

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

export const buildCollapsibleComponentSync = (
  node: CollapsibleNode,
  path: string,
  buildChild: BuildCollapsibleItemChildSync,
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

    const built = buildCollapsibleItemSync(child, childPath, buildChild);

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
