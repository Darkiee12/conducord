import type { SelectOption } from "effecord/model/message";

export type ButtonVariant = "primary" | "secondary" | "success" | "danger" | "link" | "premium";

export type TextInputVariant = "short" | "paragraph";

export type SeparatorSize = "small" | "large";

export interface MediaGalleryEntry {
  readonly url: string;
  readonly description?: string;
  readonly spoiler?: boolean;
}

export interface ActionRowNode {
  readonly kind: "ActionRow";
  readonly children: ReadonlyArray<UiNode>;
}

export interface ButtonNode {
  readonly kind: "Button";
  readonly style: ButtonVariant;
  readonly label?: string;
  readonly customId?: string;
  readonly url?: string;
  readonly skuId?: string;
  readonly disabled?: boolean;
}

export interface StringSelectNode {
  readonly kind: "StringSelect";
  readonly customId: string;
  readonly options: ReadonlyArray<SelectOption>;
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly disabled?: boolean;
}

export interface UserSelectNode {
  readonly kind: "UserSelect";
  readonly customId: string;
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly disabled?: boolean;
}

export interface TextInputNode {
  readonly kind: "TextInput";
  readonly customId: string;
  readonly label: string;
  readonly style: TextInputVariant;
  readonly placeholder?: string;
  readonly value?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly required?: boolean;
}

export interface ModalNode {
  readonly kind: "Modal";
  readonly customId: string;
  readonly title: string;
  readonly children: ReadonlyArray<UiNode>;
}

export interface TextDisplayNode {
  readonly kind: "TextDisplay";
  readonly content: string;
}

export interface SeparatorNode {
  readonly kind: "Separator";
  readonly divider?: boolean;
  readonly spacing?: SeparatorSize;
}

export interface MediaGalleryNode {
  readonly kind: "MediaGallery";
  readonly items: ReadonlyArray<MediaGalleryEntry>;
}

export interface ThumbnailAccessory {
  readonly kind: "Thumbnail";
  readonly url: string;
  readonly description?: string;
  readonly spoiler?: boolean;
}

export interface SectionNode {
  readonly kind: "Section";
  readonly accessory: UiNode | ThumbnailAccessory;
  readonly children: ReadonlyArray<UiNode>;
}

export interface ContainerNode {
  readonly kind: "Container";
  readonly accentColor?: number | null;
  readonly spoiler?: boolean;
  readonly children: ReadonlyArray<UiNode>;
}

export interface FragmentNode {
  readonly kind: "Fragment";
  readonly children: ReadonlyArray<UiNode>;
}

export type UiNode =
  | ActionRowNode
  | ButtonNode
  | StringSelectNode
  | UserSelectNode
  | TextInputNode
  | ModalNode
  | TextDisplayNode
  | SeparatorNode
  | MediaGalleryNode
  | SectionNode
  | ContainerNode
  | FragmentNode;

export type UiChild = UiNode | ReadonlyArray<UiNode> | false | null | undefined;

const isUiNode = (value: UiChild | ReadonlyArray<UiChild>): value is UiNode =>
  value !== undefined && value !== null && value !== false && !Array.isArray(value);

export const normalizeChildren = (
  children: UiChild | ReadonlyArray<UiChild>,
): ReadonlyArray<UiNode> => {
  if (children === undefined || children === null || children === false) {
    return [];
  }

  if (isUiNode(children)) {
    return [children];
  }

  const flattened: Array<UiNode> = [];

  for (const item of children) {
    flattened.push(...normalizeChildren(item));
  }

  return flattened;
};
