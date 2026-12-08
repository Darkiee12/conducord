import { Option, Predicate } from "effect";
import type { SelectOption } from "effecord/model/message";
import {
  normalizeChildren,
  type ActionRowNode,
  type ButtonNode,
  type ButtonVariant,
  type ContainerNode,
  type MediaGalleryEntry,
  type MediaGalleryNode,
  type ModalNode,
  type SectionNode,
  type SeparatorNode,
  type SeparatorSize,
  type StringSelectNode,
  type TextDisplayNode,
  type TextInputNode,
  type TextInputVariant,
  type ThumbnailAccessory,
  type UiChild,
  type UserSelectNode,
} from "#ui/nodes";

export interface ActionRowProps {
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const ActionRow = (props: ActionRowProps): ActionRowNode => ({
  kind: "ActionRow",
  children: normalizeChildren(props.children),
});

export interface ButtonProps {
  readonly style?: ButtonVariant;
  readonly label?: string;
  readonly customId?: string;
  readonly url?: string;
  readonly skuId?: string;
  readonly disabled?: boolean;
}

export const Button = (props: ButtonProps): ButtonNode => {
  const url = Option.fromUndefinedOr(props.url);

  return {
    kind: "Button",
    style: Option.getOrElse(Option.fromUndefinedOr(props.style), () =>
      Option.isSome(url) ? "link" : "primary",
    ),
    label: Option.fromUndefinedOr(props.label),
    customId: Option.fromUndefinedOr(props.customId),
    url,
    skuId: Option.fromUndefinedOr(props.skuId),
    disabled: Option.fromUndefinedOr(props.disabled),
  };
};

export interface StringSelectProps {
  readonly customId: string;
  readonly options: ReadonlyArray<SelectOption>;
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly disabled?: boolean;
}

export const StringSelect = (props: StringSelectProps): StringSelectNode => ({
  kind: "StringSelect",
  customId: props.customId,
  options: props.options,
  placeholder: Option.fromUndefinedOr(props.placeholder),
  minValues: Option.fromUndefinedOr(props.minValues),
  maxValues: Option.fromUndefinedOr(props.maxValues),
  disabled: Option.fromUndefinedOr(props.disabled),
});

export interface UserSelectProps {
  readonly customId: string;
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly disabled?: boolean;
}

export const UserSelect = (props: UserSelectProps): UserSelectNode => ({
  kind: "UserSelect",
  customId: props.customId,
  placeholder: Option.fromUndefinedOr(props.placeholder),
  minValues: Option.fromUndefinedOr(props.minValues),
  maxValues: Option.fromUndefinedOr(props.maxValues),
  disabled: Option.fromUndefinedOr(props.disabled),
});

export interface TextInputProps {
  readonly customId: string;
  readonly label: string;
  readonly style?: TextInputVariant;
  readonly placeholder?: string;
  readonly value?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly required?: boolean;
}

export const TextInput = (props: TextInputProps): TextInputNode => ({
  kind: "TextInput",
  customId: props.customId,
  label: props.label,
  style: Option.getOrElse(Option.fromUndefinedOr(props.style), () => "short"),
  placeholder: Option.fromUndefinedOr(props.placeholder),
  value: Option.fromUndefinedOr(props.value),
  minLength: Option.fromUndefinedOr(props.minLength),
  maxLength: Option.fromUndefinedOr(props.maxLength),
  required: Option.fromUndefinedOr(props.required),
});

export interface ModalProps {
  readonly customId: string;
  readonly title: string;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Modal = (props: ModalProps): ModalNode => ({
  kind: "Modal",
  customId: props.customId,
  title: props.title,
  children: normalizeChildren(props.children),
});

export interface TextDisplayProps {
  readonly content?: string;
  readonly children?: string | ReadonlyArray<string>;
}

export const TextDisplay = (props: TextDisplayProps): TextDisplayNode => {
  const content = Option.getOrElse(Option.fromUndefinedOr(props.content), () =>
    Option.match(Option.fromUndefinedOr(props.children), {
      onNone: () => "",
      onSome: (children) => (Predicate.isString(children) ? children : children.join("")),
    }),
  );

  return {
    kind: "TextDisplay",
    content,
  };
};

export interface SeparatorProps {
  readonly divider?: boolean;
  readonly spacing?: SeparatorSize;
}

export const Separator = (props: SeparatorProps = {}): SeparatorNode => ({
  kind: "Separator",
  divider: Option.fromUndefinedOr(props.divider),
  spacing: Option.fromUndefinedOr(props.spacing),
});

export interface MediaGalleryItemProps {
  readonly url: string;
  readonly description?: string;
  readonly spoiler?: boolean;
}

export interface MediaGalleryProps {
  readonly items: ReadonlyArray<MediaGalleryItemProps>;
}

const normalizeMediaGalleryItem = (item: MediaGalleryItemProps): MediaGalleryEntry => ({
  url: item.url,
  description: Option.fromUndefinedOr(item.description),
  spoiler: Option.fromUndefinedOr(item.spoiler),
});

export const MediaGallery = (props: MediaGalleryProps): MediaGalleryNode => ({
  kind: "MediaGallery",
  items: props.items.map(normalizeMediaGalleryItem),
});

export interface ThumbnailProps {
  readonly url: string;
  readonly description?: string;
  readonly spoiler?: boolean;
}

export const Thumbnail = (props: ThumbnailProps): ThumbnailAccessory => ({
  kind: "Thumbnail",
  url: props.url,
  description: Option.fromUndefinedOr(props.description),
  spoiler: Option.fromUndefinedOr(props.spoiler),
});

export interface SectionProps {
  readonly accessory: SectionNode["accessory"];
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Section = (props: SectionProps): SectionNode => ({
  kind: "Section",
  accessory: props.accessory,
  children: normalizeChildren(props.children),
});

export interface ContainerProps {
  readonly accentColor?: number | null;
  readonly spoiler?: boolean;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Container = (props: ContainerProps): ContainerNode => ({
  kind: "Container",
  accentColor: Option.fromNullishOr(props.accentColor),
  spoiler: Option.fromUndefinedOr(props.spoiler),
  children: normalizeChildren(props.children),
});
