import { Option, Schema } from "effect";
import type { SelectOption } from "effecord/model/message";

export const ButtonVariant = Schema.Literals([
  "primary",
  "secondary",
  "success",
  "danger",
  "link",
  "premium",
]);

export type ButtonVariant = typeof ButtonVariant.Type;

export const TextInputVariant = Schema.Literals(["short", "paragraph"]);

export type TextInputVariant = typeof TextInputVariant.Type;

export const SeparatorSize = Schema.Literals(["small", "large"]);

export type SeparatorSize = typeof SeparatorSize.Type;

export interface MediaGalleryEntry {
  readonly url: string;
  readonly description: Option.Option<string>;
  readonly spoiler: Option.Option<boolean>;
}

export interface ActionRowNode {
  readonly kind: "ActionRow";
  readonly children: ReadonlyArray<UiNode>;
}

export interface ButtonNode {
  readonly kind: "Button";
  readonly style: ButtonVariant;
  readonly label: Option.Option<string>;
  readonly customId: Option.Option<string>;
  readonly url: Option.Option<string>;
  readonly skuId: Option.Option<string>;
  readonly disabled: Option.Option<boolean>;
}

export interface StringSelectNode {
  readonly kind: "StringSelect";
  readonly customId: string;
  readonly options: ReadonlyArray<SelectOption>;
  readonly placeholder: Option.Option<string>;
  readonly minValues: Option.Option<number>;
  readonly maxValues: Option.Option<number>;
  readonly disabled: Option.Option<boolean>;
}

export interface UserSelectNode {
  readonly kind: "UserSelect";
  readonly customId: string;
  readonly placeholder: Option.Option<string>;
  readonly minValues: Option.Option<number>;
  readonly maxValues: Option.Option<number>;
  readonly disabled: Option.Option<boolean>;
}

export interface TextInputNode {
  readonly kind: "TextInput";
  readonly customId: string;
  readonly label: string;
  readonly style: TextInputVariant;
  readonly placeholder: Option.Option<string>;
  readonly value: Option.Option<string>;
  readonly minLength: Option.Option<number>;
  readonly maxLength: Option.Option<number>;
  readonly required: Option.Option<boolean>;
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
  readonly divider: Option.Option<boolean>;
  readonly spacing: Option.Option<SeparatorSize>;
}

export interface MediaGalleryNode {
  readonly kind: "MediaGallery";
  readonly items: ReadonlyArray<MediaGalleryEntry>;
}

export interface ThumbnailAccessory {
  readonly kind: "Thumbnail";
  readonly url: string;
  readonly description: Option.Option<string>;
  readonly spoiler: Option.Option<boolean>;
}

export interface SectionNode {
  readonly kind: "Section";
  readonly accessory: UiNode | ThumbnailAccessory;
  readonly children: ReadonlyArray<UiNode>;
}

export interface ContainerNode {
  readonly kind: "Container";
  readonly accentColor: Option.Option<number>;
  readonly spoiler: Option.Option<boolean>;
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

const isUiNode = (
  value: Exclude<UiChild | ReadonlyArray<UiChild>, null | undefined>,
): value is UiNode => value !== false && !Array.isArray(value);

export const normalizeChildren = (
  children: UiChild | ReadonlyArray<UiChild>,
): ReadonlyArray<UiNode> =>
  Option.match(Option.fromNullishOr(children), {
    onNone: () => [],
    onSome: (present) => {
      if (present === false) {
        return [];
      }

      if (isUiNode(present)) {
        return [present];
      }

      const flattened: Array<UiNode> = [];

      for (const item of present) {
        flattened.push(...normalizeChildren(item));
      }

      return flattened;
    },
  });
