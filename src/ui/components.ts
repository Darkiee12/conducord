import { Option, Predicate } from "effect";
import type {
  ButtonCustomId,
  MenuItemCustomId,
  ModalCustomId,
  SelectCustomId,
} from "#custom-id/codec";
import type { KnownChannelType } from "effecord/model/channel";
import type {
  AllowedMentions,
  Embed,
  MessageBitSet,
  SelectDefaultValue,
} from "effecord/model/message";
import type { PartialAttachment, UploadFile } from "effecord/rest";
import {
  ButtonKind,
  MenuActionItemKind,
  OptionPart,
  ThumbnailAccessory,
  UiNode,
  UiPart,
  normalizeChildren,
  normalizeEmoji,
  normalizeTextChildren,
  type ActionRowNode,
  type ButtonNode,
  type ChannelSelectNode,
  type CollapsibleItemNode,
  type CollapsibleNode,
  type ContainerNode,
  type FileNode,
  type InteractiveButtonStyle,
  type InteractiveMenuActionItemStyle,
  type LinkButtonStyle,
  type LinkMenuActionItemStyle,
  type MediaGalleryEntry,
  type MediaGalleryNode,
  type MentionableSelectNode,
  type MenuActionItemNode,
  type MessageNode,
  type ModalNode,
  type OverflowMenuGroupNode,
  type OverflowMenuNode,
  type PremiumButtonStyle,
  type RoleSelectNode,
  type SectionNode,
  type SelectOptionInput,
  type SelectOptionNode,
  type SeparatorNode,
  type SeparatorSize,
  type StringSelectNode,
  type SubNode,
  type TextChild,
  type TextContent,
  type TextDisplayNode,
  type TextInputNode,
  type TextInputVariant,
  type ThumbnailSize,
  type UiChild,
  type UiEmojiInput,
  type UserSelectNode,
} from "#ui/nodes";
import { attachUiSerializer } from "#ui/serialize";

export interface ActionRowProps {
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const ActionRow = (props: ActionRowProps): ActionRowNode =>
  attachUiSerializer(
    UiNode.ActionRow({
      children: normalizeChildren(props.children),
    }),
  );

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
    style: props.style ?? "primary",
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

export interface SelectOptionProps extends SelectOptionInput {}

const normalizeSelectOption = (option: SelectOptionInput): SelectOptionNode => ({
  label: option.label,
  value: option.value,
  description: Option.fromUndefinedOr(option.description),
  emoji: Option.map(Option.fromUndefinedOr(option.emoji), normalizeEmoji),
  default: Option.fromUndefinedOr(option.default),
});

export const SelectOption = (props: SelectOptionProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Option({
      part: OptionPart.SelectOption({
        option: normalizeSelectOption(props),
      }),
    }),
  });

export type DefaultValueProps = SelectDefaultValue;

export const DefaultValue = (props: DefaultValueProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Option({
      part: OptionPart.DefaultValue({
        value: props,
      }),
    }),
  });

interface StringSelectCommonProps {
  readonly customId: SelectCustomId<"string">;
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly disabled?: boolean;
}

export type StringSelectProps = StringSelectCommonProps &
  (
    | {
        readonly options: ReadonlyArray<SelectOptionInput>;
        readonly children?: never;
      }
    | {
        readonly options?: never;
        readonly children: UiChild | ReadonlyArray<UiChild>;
      }
  );

export const StringSelect = (props: StringSelectProps): StringSelectNode =>
  UiNode.StringSelect({
    customId: props.customId,
    options: props.options !== undefined ? props.options.map(normalizeSelectOption) : [],
    children: normalizeChildren(props.children),
    placeholder: Option.fromUndefinedOr(props.placeholder),
    minValues: Option.fromUndefinedOr(props.minValues),
    maxValues: Option.fromUndefinedOr(props.maxValues),
    required: Option.fromUndefinedOr(props.required),
    disabled: Option.fromUndefinedOr(props.disabled),
  });

export type EntitySelectDefaultsProps =
  | {
      readonly defaultValues: ReadonlyArray<SelectDefaultValue>;
      readonly children?: never;
    }
  | {
      readonly defaultValues?: never;
      readonly children?: UiChild | ReadonlyArray<UiChild>;
    };

export interface EntitySelectBaseProps {
  readonly placeholder?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly disabled?: boolean;
}

const normalizeEntitySelectFields = (props: EntitySelectBaseProps & EntitySelectDefaultsProps) => ({
  placeholder: Option.fromUndefinedOr(props.placeholder),
  defaultValues: Option.fromUndefinedOr(props.defaultValues),
  children: normalizeChildren(props.children),
  minValues: Option.fromUndefinedOr(props.minValues),
  maxValues: Option.fromUndefinedOr(props.maxValues),
  required: Option.fromUndefinedOr(props.required),
  disabled: Option.fromUndefinedOr(props.disabled),
});

export type UserSelectProps = EntitySelectBaseProps &
  EntitySelectDefaultsProps & {
    readonly customId: SelectCustomId<"user">;
  };

export const UserSelect = (props: UserSelectProps): UserSelectNode =>
  UiNode.UserSelect({
    customId: props.customId,
    ...normalizeEntitySelectFields(props),
  });

export type RoleSelectProps = EntitySelectBaseProps &
  EntitySelectDefaultsProps & {
    readonly customId: SelectCustomId<"role">;
  };

export const RoleSelect = (props: RoleSelectProps): RoleSelectNode =>
  UiNode.RoleSelect({
    customId: props.customId,
    ...normalizeEntitySelectFields(props),
  });

export type ChannelSelectProps = EntitySelectBaseProps &
  EntitySelectDefaultsProps & {
    readonly customId: SelectCustomId<"channel">;
    readonly channelTypes?: ReadonlyArray<KnownChannelType>;
  };

export const ChannelSelect = (props: ChannelSelectProps): ChannelSelectNode =>
  UiNode.ChannelSelect({
    customId: props.customId,
    channelTypes: Option.fromUndefinedOr(props.channelTypes),
    ...normalizeEntitySelectFields(props),
  });

export type MentionableSelectProps = EntitySelectBaseProps &
  EntitySelectDefaultsProps & {
    readonly customId: SelectCustomId<"mentionable">;
  };

export const MentionableSelect = (props: MentionableSelectProps): MentionableSelectNode =>
  UiNode.MentionableSelect({
    customId: props.customId,
    ...normalizeEntitySelectFields(props),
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
    style: props.style ?? "short",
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
  attachUiSerializer(
    UiNode.Modal({
      customId: props.customId,
      title: props.title,
      children: normalizeChildren(props.children),
    }),
  );

export type TextDisplayProps =
  | {
      readonly content: string;
      readonly children?: never;
    }
  | {
      readonly content?: never;
      readonly children?: TextChild;
    };

export const TextDisplay = (props: TextDisplayProps): TextDisplayNode => {
  if (Predicate.isString(props.content)) {
    return attachUiSerializer(
      UiNode.TextDisplay({
        content: props.content,
        invalidChild: false,
      }),
    );
  }

  return attachUiSerializer(
    UiNode.TextDisplay({
      content: "",
      richChildren: normalizeTextChildren(props.children),
      invalidChild: false,
    }),
  );
};

export interface SeparatorProps {
  readonly divider?: boolean;
  readonly spacing?: SeparatorSize;
}

export const Separator = (props: SeparatorProps = {}): SeparatorNode =>
  attachUiSerializer(
    UiNode.Separator({
      divider: Option.fromUndefinedOr(props.divider),
      spacing: Option.fromUndefinedOr(props.spacing),
    }),
  );

export interface MediaGalleryItemProps {
  readonly url: string;
  readonly description?: string;
  readonly spoiler?: boolean;
}

const normalizeMediaGalleryItem = (item: MediaGalleryItemProps): MediaGalleryEntry => ({
  url: item.url,
  description: Option.fromUndefinedOr(item.description),
  spoiler: Option.fromUndefinedOr(item.spoiler),
});

export const MediaGalleryItem = (props: MediaGalleryItemProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Option({
      part: OptionPart.MediaGalleryItem({
        entry: normalizeMediaGalleryItem(props),
      }),
    }),
  });

export type MediaGalleryProps =
  | {
      readonly items: ReadonlyArray<MediaGalleryItemProps>;
      readonly children?: never;
    }
  | {
      readonly items?: never;
      readonly children: UiChild | ReadonlyArray<UiChild>;
    };

export const MediaGallery = (props: MediaGalleryProps): MediaGalleryNode =>
  attachUiSerializer(
    UiNode.MediaGallery({
      items: props.items !== undefined ? props.items.map(normalizeMediaGalleryItem) : [],
      children: normalizeChildren(props.children),
    }),
  );

export type FileProps =
  | {
      readonly url: `attachment://${string}`;
      readonly file?: never;
      readonly spoiler?: boolean;
    }
  | {
      readonly url?: never;
      readonly file: UploadFile;
      readonly spoiler?: boolean;
    };

export const File = (props: FileProps): FileNode =>
  attachUiSerializer(
    props.file !== undefined
      ? UiNode.File({
          url: `attachment://${props.file.filename}`,
          upload: Option.some(props.file),
          spoiler: Option.fromUndefinedOr(props.spoiler),
        })
      : UiNode.File({
          url: props.url,
          upload: Option.none(),
          spoiler: Option.fromUndefinedOr(props.spoiler),
        }),
  );

export interface ThumbnailProps {
  readonly url: string;
  readonly description?: string;
  readonly spoiler?: boolean;
  readonly size?: ThumbnailSize;
}

export const Thumbnail = (props: ThumbnailProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Thumbnail({
      thumbnail: ThumbnailAccessory.Thumbnail({
        url: props.url,
        description: Option.fromUndefinedOr(props.description),
        spoiler: Option.fromUndefinedOr(props.spoiler),
        size: Option.fromUndefinedOr(props.size),
      }),
    }),
  });

export interface SectionProps {
  readonly accessory: SectionNode["accessory"];
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Section = (props: SectionProps): SectionNode =>
  attachUiSerializer(
    UiNode.Section({
      accessory: props.accessory,
      children: normalizeChildren(props.children),
    }),
  );

export interface ContainerProps {
  readonly accentColor?: number | null;
  readonly spoiler?: boolean;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Container = (props: ContainerProps): ContainerNode =>
  attachUiSerializer(
    UiNode.Container({
      accentColor: Option.fromNullishOr(props.accentColor),
      spoiler: Option.fromUndefinedOr(props.spoiler),
      children: normalizeChildren(props.children),
    }),
  );

export interface CollapsibleProps {
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Collapsible = (props: CollapsibleProps): CollapsibleNode =>
  attachUiSerializer(
    UiNode.Collapsible({
      children: normalizeChildren(props.children),
    }),
  );

export interface CollapsibleItemProps {
  readonly label: string;
  readonly description?: string;
  readonly expanded?: boolean;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const CollapsibleItem = (props: CollapsibleItemProps): CollapsibleItemNode =>
  UiNode.CollapsibleItem({
    label: props.label,
    description: Option.fromUndefinedOr(props.description),
    expanded: Option.fromUndefinedOr(props.expanded),
    children: normalizeChildren(props.children),
  });

export interface OverflowMenuProps {
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const OverflowMenu = (props: OverflowMenuProps): OverflowMenuNode =>
  UiNode.OverflowMenu({
    children: normalizeChildren(props.children),
  });

export interface OverflowMenuGroupProps {
  readonly label?: string;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const OverflowMenuGroup = (props: OverflowMenuGroupProps): OverflowMenuGroupNode =>
  UiNode.OverflowMenuGroup({
    label: Option.fromUndefinedOr(props.label),
    children: normalizeChildren(props.children),
  });

export interface InteractiveMenuActionItemProps {
  readonly style?: InteractiveMenuActionItemStyle;
  readonly customId: MenuItemCustomId;
  readonly label: string;
  readonly description?: string;
  readonly emoji?: UiEmojiInput;
  readonly url?: never;
  readonly disabled?: boolean;
}

export interface LinkMenuActionItemProps {
  readonly style?: LinkMenuActionItemStyle;
  readonly url: string;
  readonly label: string;
  readonly description?: string;
  readonly emoji?: UiEmojiInput;
  readonly customId?: never;
  readonly disabled?: boolean;
}

export type MenuActionItemProps = InteractiveMenuActionItemProps | LinkMenuActionItemProps;

const isLinkMenuActionItemProps = (props: MenuActionItemProps): props is LinkMenuActionItemProps =>
  Predicate.isString(props.url);

const toMenuActionItemKind = (props: MenuActionItemProps): MenuActionItemKind => {
  if (isLinkMenuActionItemProps(props)) {
    return MenuActionItemKind.Link({
      url: props.url,
      label: props.label,
      description: Option.fromUndefinedOr(props.description),
      emoji: Option.map(Option.fromUndefinedOr(props.emoji), normalizeEmoji),
    });
  }

  return MenuActionItemKind.Interactive({
    style: props.style ?? "default",
    customId: props.customId,
    label: props.label,
    description: Option.fromUndefinedOr(props.description),
    emoji: Option.map(Option.fromUndefinedOr(props.emoji), normalizeEmoji),
  });
};

export const MenuActionItem = (props: MenuActionItemProps): MenuActionItemNode =>
  UiNode.MenuActionItem({
    variant: toMenuActionItemKind(props),
    disabled: Option.fromUndefinedOr(props.disabled),
  });

export interface MessageProps {
  readonly content?: TextContent;
  readonly embeds?: ReadonlyArray<Embed>;
  readonly ephemeral?: boolean;
  readonly tts?: boolean;
  readonly allowedMentions?: AllowedMentions;
  readonly flags?: MessageBitSet;
  readonly files?: ReadonlyArray<UploadFile>;
  readonly attachments?: ReadonlyArray<PartialAttachment>;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Message = (props: MessageProps): MessageNode =>
  attachUiSerializer(
    UiNode.Message({
      content: Option.fromUndefinedOr(props.content),
      embeds: Option.fromUndefinedOr(props.embeds),
      ephemeral: Option.fromUndefinedOr(props.ephemeral),
      tts: Option.fromUndefinedOr(props.tts),
      allowedMentions: Option.fromUndefinedOr(props.allowedMentions),
      flags: Option.fromUndefinedOr(props.flags),
      files: Option.fromUndefinedOr(props.files),
      attachments: Option.fromUndefinedOr(props.attachments),
      children: normalizeChildren(props.children),
    }),
  );
