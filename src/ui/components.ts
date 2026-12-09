import { Option, Predicate } from "effect";
import type { ButtonCustomId, ModalCustomId, SelectCustomId } from "#custom-id/codec";
import type { KnownChannelType } from "effecord/model/channel";
import type {
  AllowedMentions,
  Embed,
  MessageBitSet,
  SelectDefaultValue,
} from "effecord/model/message";
import {
  ButtonKind,
  ThumbnailAccessory,
  UiNode,
  normalizeChildren,
  normalizeEmoji,
  type ActionRowNode,
  type ButtonNode,
  type ChannelSelectNode,
  type ContainerNode,
  type FileNode,
  type InteractiveButtonStyle,
  type LinkButtonStyle,
  type MediaGalleryEntry,
  type MediaGalleryNode,
  type MentionableSelectNode,
  type MessageNode,
  type ModalNode,
  type PremiumButtonStyle,
  type RoleSelectNode,
  type SectionNode,
  type SelectOptionInput,
  type SelectOptionNode,
  type SeparatorNode,
  type SeparatorSize,
  type StringSelectNode,
  type TextDisplayChild,
  type TextDisplayNode,
  type TextInputNode,
  type TextInputVariant,
  type UiChild,
  type UiEmojiInput,
  type UserSelectNode,
} from "#ui/nodes";

export interface ActionRowProps {
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const ActionRow = (props: ActionRowProps): ActionRowNode =>
  UiNode.ActionRow({
    children: normalizeChildren(props.children),
  });

type LabelOrEmoji =
  | {
      readonly label: string;
      readonly emoji?: UiEmojiInput;
    }
  | {
      readonly label?: string;
      readonly emoji: UiEmojiInput;
    };

export type InteractiveButtonProps = LabelOrEmoji & {
  readonly style?: InteractiveButtonStyle;
  readonly customId: ButtonCustomId;
  readonly url?: never;
  readonly skuId?: never;
  readonly disabled?: boolean;
};

export type LinkButtonProps = LabelOrEmoji & {
  readonly style?: LinkButtonStyle;
  readonly url: string;
  readonly customId?: never;
  readonly skuId?: never;
  readonly disabled?: boolean;
};

export interface PremiumButtonProps {
  readonly style: PremiumButtonStyle;
  readonly skuId: string;
  readonly customId?: never;
  readonly url?: never;
  readonly label?: never;
  readonly emoji?: never;
  readonly disabled?: boolean;
}

export type ButtonProps = InteractiveButtonProps | LinkButtonProps | PremiumButtonProps;

const isLinkButtonProps = (
  props: InteractiveButtonProps | LinkButtonProps,
): props is LinkButtonProps => Predicate.isString(props.url);

const toButtonKind = (props: ButtonProps): ButtonKind => {
  if (props.style === "premium") {
    return ButtonKind.Premium({ skuId: props.skuId });
  }

  if (isLinkButtonProps(props)) {
    return ButtonKind.Link({
      url: props.url,
      label: Option.fromUndefinedOr(props.label),
      emoji: Option.map(Option.fromUndefinedOr(props.emoji), normalizeEmoji),
    });
  }

  return ButtonKind.Interactive({
    style: Option.getOrElse(Option.fromUndefinedOr(props.style), () => "primary"),
    customId: props.customId,
    label: Option.fromUndefinedOr(props.label),
    emoji: Option.map(Option.fromUndefinedOr(props.emoji), normalizeEmoji),
  });
};

export const Button = (props: ButtonProps): ButtonNode =>
  UiNode.Button({
    variant: toButtonKind(props),
    disabled: Option.fromUndefinedOr(props.disabled),
  });

export interface StringSelectProps {
  readonly customId: SelectCustomId<"string">;
  readonly options: ReadonlyArray<SelectOptionInput>;
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly disabled?: boolean;
}

const normalizeSelectOption = (option: SelectOptionInput): SelectOptionNode => ({
  label: option.label,
  value: option.value,
  description: Option.fromUndefinedOr(option.description),
  emoji: Option.map(Option.fromUndefinedOr(option.emoji), normalizeEmoji),
  default: Option.fromUndefinedOr(option.default),
});

export const StringSelect = (props: StringSelectProps): StringSelectNode =>
  UiNode.StringSelect({
    customId: props.customId,
    options: props.options.map(normalizeSelectOption),
    placeholder: Option.fromUndefinedOr(props.placeholder),
    minValues: Option.fromUndefinedOr(props.minValues),
    maxValues: Option.fromUndefinedOr(props.maxValues),
    required: Option.fromUndefinedOr(props.required),
    disabled: Option.fromUndefinedOr(props.disabled),
  });

export interface UserSelectProps {
  readonly customId: SelectCustomId<"user">;
  readonly placeholder?: string;
  readonly defaultValues?: ReadonlyArray<SelectDefaultValue>;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly disabled?: boolean;
}

export const UserSelect = (props: UserSelectProps): UserSelectNode =>
  UiNode.UserSelect({
    customId: props.customId,
    placeholder: Option.fromUndefinedOr(props.placeholder),
    defaultValues: Option.fromUndefinedOr(props.defaultValues),
    minValues: Option.fromUndefinedOr(props.minValues),
    maxValues: Option.fromUndefinedOr(props.maxValues),
    required: Option.fromUndefinedOr(props.required),
    disabled: Option.fromUndefinedOr(props.disabled),
  });

export interface RoleSelectProps {
  readonly customId: SelectCustomId<"role">;
  readonly placeholder?: string;
  readonly defaultValues?: ReadonlyArray<SelectDefaultValue>;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly disabled?: boolean;
}

export const RoleSelect = (props: RoleSelectProps): RoleSelectNode =>
  UiNode.RoleSelect({
    customId: props.customId,
    placeholder: Option.fromUndefinedOr(props.placeholder),
    defaultValues: Option.fromUndefinedOr(props.defaultValues),
    minValues: Option.fromUndefinedOr(props.minValues),
    maxValues: Option.fromUndefinedOr(props.maxValues),
    required: Option.fromUndefinedOr(props.required),
    disabled: Option.fromUndefinedOr(props.disabled),
  });

export interface ChannelSelectProps {
  readonly customId: SelectCustomId<"channel">;
  readonly channelTypes?: ReadonlyArray<KnownChannelType>;
  readonly placeholder?: string;
  readonly defaultValues?: ReadonlyArray<SelectDefaultValue>;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly disabled?: boolean;
}

export const ChannelSelect = (props: ChannelSelectProps): ChannelSelectNode =>
  UiNode.ChannelSelect({
    customId: props.customId,
    channelTypes: Option.fromUndefinedOr(props.channelTypes),
    placeholder: Option.fromUndefinedOr(props.placeholder),
    defaultValues: Option.fromUndefinedOr(props.defaultValues),
    minValues: Option.fromUndefinedOr(props.minValues),
    maxValues: Option.fromUndefinedOr(props.maxValues),
    required: Option.fromUndefinedOr(props.required),
    disabled: Option.fromUndefinedOr(props.disabled),
  });

export interface MentionableSelectProps {
  readonly customId: SelectCustomId<"mentionable">;
  readonly placeholder?: string;
  readonly defaultValues?: ReadonlyArray<SelectDefaultValue>;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly disabled?: boolean;
}

export const MentionableSelect = (props: MentionableSelectProps): MentionableSelectNode =>
  UiNode.MentionableSelect({
    customId: props.customId,
    placeholder: Option.fromUndefinedOr(props.placeholder),
    defaultValues: Option.fromUndefinedOr(props.defaultValues),
    minValues: Option.fromUndefinedOr(props.minValues),
    maxValues: Option.fromUndefinedOr(props.maxValues),
    required: Option.fromUndefinedOr(props.required),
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

export const TextInput = (props: TextInputProps): TextInputNode =>
  UiNode.TextInput({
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
  readonly customId: ModalCustomId;
  readonly title: string;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Modal = (props: ModalProps): ModalNode =>
  UiNode.Modal({
    customId: props.customId,
    title: props.title,
    children: normalizeChildren(props.children),
  });

export type TextDisplayProps =
  | {
      readonly content: string;
      readonly children?: never;
    }
  | {
      readonly content?: never;
      readonly children?: TextDisplayChild;
    };

interface FlattenedText {
  readonly text: string;
  readonly invalidChild: boolean;
}

const isTextDisplayChildArray = (
  value: Exclude<TextDisplayChild, null | undefined>,
): value is ReadonlyArray<TextDisplayChild> => Array.isArray(value);

const flattenTextDisplayChild = (child: TextDisplayChild): FlattenedText =>
  Option.match(Option.fromNullishOr(child), {
    onNone: () => ({ text: "", invalidChild: false }),
    onSome: (present) => {
      if (present === false) {
        return { text: "", invalidChild: false };
      }

      if (Predicate.isString(present)) {
        return { text: present, invalidChild: false };
      }

      if (Predicate.isNumber(present)) {
        return { text: String(present), invalidChild: false };
      }

      if (isTextDisplayChildArray(present)) {
        let text = "";
        let invalidChild = false;

        for (const item of present) {
          const part = flattenTextDisplayChild(item);
          text += part.text;
          invalidChild = invalidChild || part.invalidChild;
        }

        return { text, invalidChild };
      }

      return { text: "", invalidChild: true };
    },
  });

export const TextDisplay = (props: TextDisplayProps): TextDisplayNode =>
  Option.match(Option.fromUndefinedOr(props.content), {
    onSome: (content) =>
      UiNode.TextDisplay({
        content,
        invalidChild: false,
      }),
    onNone: () => {
      const flattened = flattenTextDisplayChild(props.children);

      return UiNode.TextDisplay({
        content: flattened.text,
        invalidChild: flattened.invalidChild,
      });
    },
  });

export interface SeparatorProps {
  readonly divider?: boolean;
  readonly spacing?: SeparatorSize;
}

export const Separator = (props: SeparatorProps = {}): SeparatorNode =>
  UiNode.Separator({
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

export const MediaGallery = (props: MediaGalleryProps): MediaGalleryNode =>
  UiNode.MediaGallery({
    items: props.items.map(normalizeMediaGalleryItem),
  });

export interface FileProps {
  readonly url: `attachment://${string}`;
  readonly spoiler?: boolean;
}

export const File = (props: FileProps): FileNode =>
  UiNode.File({
    url: props.url,
    spoiler: Option.fromUndefinedOr(props.spoiler),
  });

export interface ThumbnailProps {
  readonly url: string;
  readonly description?: string;
  readonly spoiler?: boolean;
}

export const Thumbnail = (props: ThumbnailProps): ThumbnailAccessory =>
  ThumbnailAccessory.Thumbnail({
    url: props.url,
    description: Option.fromUndefinedOr(props.description),
    spoiler: Option.fromUndefinedOr(props.spoiler),
  });

export interface SectionProps {
  readonly accessory: SectionNode["accessory"];
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Section = (props: SectionProps): SectionNode =>
  UiNode.Section({
    accessory: props.accessory,
    children: normalizeChildren(props.children),
  });

export interface ContainerProps {
  readonly accentColor?: number | null;
  readonly spoiler?: boolean;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Container = (props: ContainerProps): ContainerNode =>
  UiNode.Container({
    accentColor: Option.fromNullishOr(props.accentColor),
    spoiler: Option.fromUndefinedOr(props.spoiler),
    children: normalizeChildren(props.children),
  });

export interface MessageProps {
  readonly content?: string;
  readonly embeds?: ReadonlyArray<Embed>;
  readonly ephemeral?: boolean;
  readonly tts?: boolean;
  readonly allowedMentions?: AllowedMentions;
  readonly flags?: MessageBitSet;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Message = (props: MessageProps): MessageNode =>
  UiNode.Message({
    content: Option.fromUndefinedOr(props.content),
    embeds: Option.fromUndefinedOr(props.embeds),
    ephemeral: Option.fromUndefinedOr(props.ephemeral),
    tts: Option.fromUndefinedOr(props.tts),
    allowedMentions: Option.fromUndefinedOr(props.allowedMentions),
    flags: Option.fromUndefinedOr(props.flags),
    children: normalizeChildren(props.children),
  });
