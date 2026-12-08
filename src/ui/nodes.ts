import { Data, Option, Predicate, Schema } from "effect";
import type {
  AllowedMentions,
  Embed,
  MessageBitSet,
  SelectDefaultValue,
} from "effecord/model/message";

export const InteractiveButtonStyle = Schema.Literals([
  "primary",
  "secondary",
  "success",
  "danger",
]);

export type InteractiveButtonStyle = typeof InteractiveButtonStyle.Type;

export const LinkButtonStyle = Schema.Literals(["link"]);

export type LinkButtonStyle = typeof LinkButtonStyle.Type;

export const PremiumButtonStyle = Schema.Literals(["premium"]);

export type PremiumButtonStyle = typeof PremiumButtonStyle.Type;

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

export type UiEmojiInput =
  | string
  | {
      readonly id?: string;
      readonly name?: string;
      readonly animated?: boolean;
    };

export type UiEmoji = Data.TaggedEnum<{
  readonly Unicode: { readonly name: string };
  readonly Custom: {
    readonly id: Option.Option<string>;
    readonly name: Option.Option<string>;
    readonly animated: Option.Option<boolean>;
  };
}>;

export const UiEmoji = Data.taggedEnum<UiEmoji>();

export const normalizeEmoji = (input: UiEmojiInput): UiEmoji =>
  Predicate.isString(input)
    ? UiEmoji.Unicode({ name: input })
    : UiEmoji.Custom({
        id: Option.fromUndefinedOr(input.id),
        name: Option.fromUndefinedOr(input.name),
        animated: Option.fromUndefinedOr(input.animated),
      });

export type ButtonKind = Data.TaggedEnum<{
  readonly Interactive: {
    readonly style: InteractiveButtonStyle;
    readonly customId: string;
    readonly label: Option.Option<string>;
    readonly emoji: Option.Option<UiEmoji>;
  };
  readonly Link: {
    readonly url: string;
    readonly label: Option.Option<string>;
    readonly emoji: Option.Option<UiEmoji>;
  };
  readonly Premium: {
    readonly skuId: string;
  };
}>;

export const ButtonKind = Data.taggedEnum<ButtonKind>();

export interface SelectOptionInput {
  readonly label: string;
  readonly value: string;
  readonly description?: string;
  readonly emoji?: UiEmojiInput;
  readonly default?: boolean;
}

export interface SelectOptionNode {
  readonly label: string;
  readonly value: string;
  readonly description: Option.Option<string>;
  readonly emoji: Option.Option<UiEmoji>;
  readonly default: Option.Option<boolean>;
}

export type TextDisplayChild =
  | string
  | number
  | false
  | null
  | undefined
  | ReadonlyArray<TextDisplayChild>;

export interface MediaGalleryEntry {
  readonly url: string;
  readonly description: Option.Option<string>;
  readonly spoiler: Option.Option<boolean>;
}

export type ThumbnailAccessory = Data.TaggedEnum<{
  readonly Thumbnail: {
    readonly url: string;
    readonly description: Option.Option<string>;
    readonly spoiler: Option.Option<boolean>;
  };
}>;

export const ThumbnailAccessory = Data.taggedEnum<ThumbnailAccessory>();

export type UiNode = Data.TaggedEnum<{
  readonly ActionRow: {
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly Button: {
    readonly variant: ButtonKind;
    readonly disabled: Option.Option<boolean>;
  };
  readonly StringSelect: {
    readonly customId: string;
    readonly options: ReadonlyArray<SelectOptionNode>;
    readonly placeholder: Option.Option<string>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
    readonly disabled: Option.Option<boolean>;
  };
  readonly UserSelect: {
    readonly customId: string;
    readonly placeholder: Option.Option<string>;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
    readonly disabled: Option.Option<boolean>;
  };
  readonly RoleSelect: {
    readonly customId: string;
    readonly placeholder: Option.Option<string>;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
    readonly disabled: Option.Option<boolean>;
  };
  readonly ChannelSelect: {
    readonly customId: string;
    readonly channelTypes: Option.Option<ReadonlyArray<number>>;
    readonly placeholder: Option.Option<string>;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
    readonly disabled: Option.Option<boolean>;
  };
  readonly MentionableSelect: {
    readonly customId: string;
    readonly placeholder: Option.Option<string>;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
    readonly disabled: Option.Option<boolean>;
  };
  readonly TextInput: {
    readonly customId: string;
    readonly label: string;
    readonly style: TextInputVariant;
    readonly placeholder: Option.Option<string>;
    readonly value: Option.Option<string>;
    readonly minLength: Option.Option<number>;
    readonly maxLength: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly Modal: {
    readonly customId: string;
    readonly title: string;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly TextDisplay: {
    readonly content: string;
    readonly invalidChild: boolean;
  };
  readonly Separator: {
    readonly divider: Option.Option<boolean>;
    readonly spacing: Option.Option<SeparatorSize>;
  };
  readonly MediaGallery: {
    readonly items: ReadonlyArray<MediaGalleryEntry>;
  };
  readonly File: {
    readonly url: `attachment://${string}`;
    readonly spoiler: Option.Option<boolean>;
  };
  readonly Section: {
    readonly accessory: UiNode | ThumbnailAccessory;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly Container: {
    readonly accentColor: Option.Option<number>;
    readonly spoiler: Option.Option<boolean>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly Message: {
    readonly content: Option.Option<string>;
    readonly embeds: Option.Option<ReadonlyArray<Embed>>;
    readonly ephemeral: Option.Option<boolean>;
    readonly tts: Option.Option<boolean>;
    readonly allowedMentions: Option.Option<AllowedMentions>;
    readonly flags: Option.Option<MessageBitSet>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly Fragment: {
    readonly children: ReadonlyArray<UiNode>;
  };
}>;

export const UiNode = Data.taggedEnum<UiNode>();

export type ActionRowNode = Extract<UiNode, { readonly _tag: "ActionRow" }>;

export type ButtonNode = Extract<UiNode, { readonly _tag: "Button" }>;

export type StringSelectNode = Extract<UiNode, { readonly _tag: "StringSelect" }>;

export type UserSelectNode = Extract<UiNode, { readonly _tag: "UserSelect" }>;

export type RoleSelectNode = Extract<UiNode, { readonly _tag: "RoleSelect" }>;

export type ChannelSelectNode = Extract<UiNode, { readonly _tag: "ChannelSelect" }>;

export type MentionableSelectNode = Extract<UiNode, { readonly _tag: "MentionableSelect" }>;

export type TextInputNode = Extract<UiNode, { readonly _tag: "TextInput" }>;

export type ModalNode = Extract<UiNode, { readonly _tag: "Modal" }>;

export type TextDisplayNode = Extract<UiNode, { readonly _tag: "TextDisplay" }>;

export type SeparatorNode = Extract<UiNode, { readonly _tag: "Separator" }>;

export type MediaGalleryNode = Extract<UiNode, { readonly _tag: "MediaGallery" }>;

export type FileNode = Extract<UiNode, { readonly _tag: "File" }>;

export type SectionNode = Extract<UiNode, { readonly _tag: "Section" }>;

export type ContainerNode = Extract<UiNode, { readonly _tag: "Container" }>;

export type MessageNode = Extract<UiNode, { readonly _tag: "Message" }>;

export type FragmentNode = Extract<UiNode, { readonly _tag: "Fragment" }>;

export type UiChild = UiNode | ReadonlyArray<UiNode> | false | null | undefined;

const EMPTY_UI_NODES: ReadonlyArray<UiNode> = [];

const isUiNode = (
  value: Exclude<UiChild | ReadonlyArray<UiChild>, null | undefined>,
): value is UiNode => value !== false && !Array.isArray(value);

const appendNormalizedChildren = (
  children: UiChild | ReadonlyArray<UiChild>,
  out: Array<UiNode>,
): void => {
  const present = Option.fromNullishOr(children);

  if (Option.isNone(present) || present.value === false) {
    return;
  }

  if (isUiNode(present.value)) {
    out.push(present.value);

    return;
  }

  for (const item of present.value) {
    appendNormalizedChildren(item, out);
  }
};

export const normalizeChildren = (
  children: UiChild | ReadonlyArray<UiChild>,
): ReadonlyArray<UiNode> => {
  const present = Option.fromNullishOr(children);

  if (Option.isNone(present) || present.value === false) {
    return EMPTY_UI_NODES;
  }

  if (isUiNode(present.value)) {
    return [present.value];
  }

  if (present.value.length === 0) {
    return EMPTY_UI_NODES;
  }

  const flattened: Array<UiNode> = [];
  appendNormalizedChildren(present.value, flattened);

  return flattened;
};
