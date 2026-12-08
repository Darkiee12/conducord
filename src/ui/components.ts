import { Predicate } from "effect";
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
  type UiChild,
  type UserSelectNode,
} from "./nodes";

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

interface MutableButtonNode {
  kind: "Button";
  style: ButtonVariant;
  label?: string;
  customId?: string;
  url?: string;
  skuId?: string;
  disabled?: boolean;
}

export const Button = (props: ButtonProps): ButtonNode => {
  const node: MutableButtonNode = {
    kind: "Button",
    style: props.style ?? (props.url !== undefined ? "link" : "primary"),
  };

  if (props.label !== undefined) {
    node.label = props.label;
  }

  if (props.customId !== undefined) {
    node.customId = props.customId;
  }

  if (props.url !== undefined) {
    node.url = props.url;
  }

  if (props.skuId !== undefined) {
    node.skuId = props.skuId;
  }

  if (props.disabled !== undefined) {
    node.disabled = props.disabled;
  }

  return node;
};

export interface StringSelectProps {
  readonly customId: string;
  readonly options: ReadonlyArray<SelectOption>;
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly disabled?: boolean;
}

interface MutableStringSelectNode {
  kind: "StringSelect";
  customId: string;
  options: ReadonlyArray<SelectOption>;
  placeholder?: string;
  minValues?: number;
  maxValues?: number;
  disabled?: boolean;
}

export const StringSelect = (props: StringSelectProps): StringSelectNode => {
  const node: MutableStringSelectNode = {
    kind: "StringSelect",
    customId: props.customId,
    options: props.options,
  };

  if (props.placeholder !== undefined) {
    node.placeholder = props.placeholder;
  }

  if (props.minValues !== undefined) {
    node.minValues = props.minValues;
  }

  if (props.maxValues !== undefined) {
    node.maxValues = props.maxValues;
  }

  if (props.disabled !== undefined) {
    node.disabled = props.disabled;
  }

  return node;
};

export interface UserSelectProps {
  readonly customId: string;
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly disabled?: boolean;
}

interface MutableUserSelectNode {
  kind: "UserSelect";
  customId: string;
  placeholder?: string;
  minValues?: number;
  maxValues?: number;
  disabled?: boolean;
}

export const UserSelect = (props: UserSelectProps): UserSelectNode => {
  const node: MutableUserSelectNode = {
    kind: "UserSelect",
    customId: props.customId,
  };

  if (props.placeholder !== undefined) {
    node.placeholder = props.placeholder;
  }

  if (props.minValues !== undefined) {
    node.minValues = props.minValues;
  }

  if (props.maxValues !== undefined) {
    node.maxValues = props.maxValues;
  }

  if (props.disabled !== undefined) {
    node.disabled = props.disabled;
  }

  return node;
};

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

interface MutableTextInputNode {
  kind: "TextInput";
  customId: string;
  label: string;
  style: TextInputVariant;
  placeholder?: string;
  value?: string;
  minLength?: number;
  maxLength?: number;
  required?: boolean;
}

export const TextInput = (props: TextInputProps): TextInputNode => {
  const node: MutableTextInputNode = {
    kind: "TextInput",
    customId: props.customId,
    label: props.label,
    style: props.style ?? "short",
  };

  if (props.placeholder !== undefined) {
    node.placeholder = props.placeholder;
  }

  if (props.value !== undefined) {
    node.value = props.value;
  }

  if (props.minLength !== undefined) {
    node.minLength = props.minLength;
  }

  if (props.maxLength !== undefined) {
    node.maxLength = props.maxLength;
  }

  if (props.required !== undefined) {
    node.required = props.required;
  }

  return node;
};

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
  const content =
    props.content !== undefined
      ? props.content
      : props.children === undefined
        ? ""
        : Predicate.isString(props.children)
          ? props.children
          : props.children.join("");

  return {
    kind: "TextDisplay",
    content,
  };
};

export interface SeparatorProps {
  readonly divider?: boolean;
  readonly spacing?: SeparatorSize;
}

interface MutableSeparatorNode {
  kind: "Separator";
  divider?: boolean;
  spacing?: SeparatorSize;
}

export const Separator = (props: SeparatorProps = {}): SeparatorNode => {
  const node: MutableSeparatorNode = {
    kind: "Separator",
  };

  if (props.divider !== undefined) {
    node.divider = props.divider;
  }

  if (props.spacing !== undefined) {
    node.spacing = props.spacing;
  }

  return node;
};

export interface MediaGalleryProps {
  readonly items: ReadonlyArray<MediaGalleryEntry>;
}

export const MediaGallery = (props: MediaGalleryProps): MediaGalleryNode => ({
  kind: "MediaGallery",
  items: props.items,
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

interface MutableContainerNode {
  kind: "Container";
  accentColor?: number | null;
  spoiler?: boolean;
  children: ReadonlyArray<ContainerNode["children"][number]>;
}

export const Container = (props: ContainerProps): ContainerNode => {
  const node: MutableContainerNode = {
    kind: "Container",
    children: normalizeChildren(props.children),
  };

  if (props.accentColor !== undefined) {
    node.accentColor = props.accentColor;
  }

  if (props.spoiler !== undefined) {
    node.spoiler = props.spoiler;
  }

  return node;
};
