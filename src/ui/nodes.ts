import { Brand, Data, Option, Predicate, Schema, type DateTime } from "effect";
import type { ResolvedMentionableOption } from "effecord/interactions";
import type { ChannelId, KnownChannelType } from "effecord/model/channel";
import type {
  AllowedMentions,
  Embed,
  MessageBitSet,
  SelectDefaultValue,
} from "effecord/model/message";
import type { RoleId } from "effecord/model/role";
import type { EmojiId } from "effecord/model/emoji";
import type { SkuId, UserId } from "effecord/model/user";
import type { PartialAttachment, UploadFile } from "effecord/rest";
import type { TimestampStyle } from "effecord/util";

export {
  UiSerializeSymbol,
  type ModalFieldHandle,
  type ModalFieldKind,
  type ModalFieldKindBrand,
  type SerializedUiPayload,
  type UiSerializable,
  type UiSerializerHandle,
} from "#bot/ui-protocol";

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

export const ThumbnailSize = Schema.Literals([
  "large-responsive",
  "large",
  "medium-responsive",
  "medium",
  "small",
]);

export type ThumbnailSize = typeof ThumbnailSize.Type;

export const InteractiveMenuActionItemStyle = Schema.Literals(["default", "danger"]);

export type InteractiveMenuActionItemStyle = typeof InteractiveMenuActionItemStyle.Type;

export const LinkMenuActionItemStyle = Schema.Literals(["link"]);

export type LinkMenuActionItemStyle = typeof LinkMenuActionItemStyle.Type;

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

export type MenuActionItemKind = Data.TaggedEnum<{
  readonly Interactive: {
    readonly style: InteractiveMenuActionItemStyle;
    readonly customId: string;
    readonly label: string;
    readonly description: Option.Option<string>;
    readonly emoji: Option.Option<UiEmoji>;
  };
  readonly Link: {
    readonly url: string;
    readonly label: string;
    readonly description: Option.Option<string>;
    readonly emoji: Option.Option<UiEmoji>;
  };
}>;

export const MenuActionItemKind = Data.taggedEnum<MenuActionItemKind>();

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

export interface CheckboxGroupOptionNode {
  readonly label: string;
  readonly value: string;
  readonly description: Option.Option<string>;
  readonly default: Option.Option<boolean>;
}

export interface RadioGroupOptionNode {
  readonly label: string;
  readonly value: string;
  readonly description: Option.Option<string>;
  readonly default: Option.Option<boolean>;
}

export type TextChild =
  | string
  | number
  | UiNode
  | boolean
  | null
  | undefined
  | ReadonlyArray<TextChild>;

export type TextContent = string | UiNode;

export type TextDisplayChild = TextChild;

export type MentionTarget =
  | { readonly user: UserId | { readonly id: UserId } }
  | { readonly role: RoleId | { readonly id: RoleId } }
  | { readonly channel: ChannelId | { readonly id: ChannelId } }
  | { readonly mentionable: ResolvedMentionableOption }
  | "everyone"
  | "here";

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
    readonly size: Option.Option<ThumbnailSize>;
  };
}>;

export const ThumbnailAccessory = Data.taggedEnum<ThumbnailAccessory>();

export type EmbedPart = Data.TaggedEnum<{
  readonly Title: {
    readonly children: ReadonlyArray<TextChild>;
  };
  readonly Author: {
    readonly name: string;
    readonly url: Option.Option<string>;
    readonly iconUrl: Option.Option<string>;
  };
  readonly Description: {
    readonly children: ReadonlyArray<TextChild>;
  };
  readonly Footer: {
    readonly text: string;
    readonly iconUrl: Option.Option<string>;
  };
  readonly Field: {
    readonly name: TextContent;
    readonly value: ReadonlyArray<TextChild>;
    readonly inline: Option.Option<boolean>;
  };
  readonly Image: {
    readonly url: string;
  };
  readonly Thumbnail: {
    readonly url: string;
  };
}>;

export const EmbedPart = Data.taggedEnum<EmbedPart>();

export type PollPart = Data.TaggedEnum<{
  readonly Question: {
    readonly text: string;
  };
  readonly Answer: {
    readonly text: string;
    readonly emoji: Option.Option<UiEmoji>;
  };
}>;

export const PollPart = Data.taggedEnum<PollPart>();

export type OptionPart = Data.TaggedEnum<{
  readonly SelectOption: {
    readonly option: SelectOptionNode;
  };
  readonly MediaGalleryItem: {
    readonly entry: MediaGalleryEntry;
  };
  readonly DefaultValue: {
    readonly value: SelectDefaultValue;
  };
  readonly CheckboxGroupOption: {
    readonly option: CheckboxGroupOptionNode;
  };
  readonly RadioGroupOption: {
    readonly option: RadioGroupOptionNode;
  };
}>;

export const OptionPart = Data.taggedEnum<OptionPart>();

export type ModalControlPart = Data.TaggedEnum<{
  readonly ShortInput: {
    readonly field: string;
    readonly placeholder: Option.Option<string>;
    readonly value: Option.Option<string>;
    readonly minLength: Option.Option<number>;
    readonly maxLength: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly ParagraphInput: {
    readonly field: string;
    readonly placeholder: Option.Option<string>;
    readonly value: Option.Option<string>;
    readonly minLength: Option.Option<number>;
    readonly maxLength: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly StringSelect: {
    readonly field: string;
    readonly options: ReadonlyArray<SelectOptionNode>;
    readonly children: ReadonlyArray<UiNode>;
    readonly placeholder: Option.Option<string>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly UserSelect: {
    readonly field: string;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly children: ReadonlyArray<UiNode>;
    readonly placeholder: Option.Option<string>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly RoleSelect: {
    readonly field: string;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly children: ReadonlyArray<UiNode>;
    readonly placeholder: Option.Option<string>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly ChannelSelect: {
    readonly field: string;
    readonly channelTypes: Option.Option<ReadonlyArray<KnownChannelType>>;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly children: ReadonlyArray<UiNode>;
    readonly placeholder: Option.Option<string>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly MentionableSelect: {
    readonly field: string;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly children: ReadonlyArray<UiNode>;
    readonly placeholder: Option.Option<string>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly FileUpload: {
    readonly field: string;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
    readonly fileTypes: Option.Option<ReadonlyArray<string>>;
  };
  readonly Checkbox: {
    readonly field: string;
    readonly default: Option.Option<boolean>;
  };
  readonly CheckboxGroup: {
    readonly field: string;
    readonly options: ReadonlyArray<CheckboxGroupOptionNode>;
    readonly children: ReadonlyArray<UiNode>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
  };
  readonly RadioGroup: {
    readonly field: string;
    readonly options: ReadonlyArray<RadioGroupOptionNode>;
    readonly children: ReadonlyArray<UiNode>;
    readonly required: Option.Option<boolean>;
  };
  readonly ColorPicker: {
    readonly field: string;
    readonly required: Option.Option<boolean>;
    readonly default: Option.Option<number>;
  };
}>;

export const ModalControlPart = Data.taggedEnum<ModalControlPart>();

export type TextPart = Data.TaggedEnum<{
  readonly Format: {
    readonly bold: boolean;
    readonly italic: boolean;
    readonly underline: boolean;
    readonly strikethrough: boolean;
    readonly spoiler: boolean;
    readonly code: boolean;
    readonly subtext: boolean;
    readonly quote: boolean;
    readonly blockQuote: boolean;
    readonly heading: Option.Option<1 | 2 | 3>;
    readonly link: Option.Option<string>;
    readonly children: ReadonlyArray<TextChild>;
  };
  readonly CodeBlock: {
    readonly language: Option.Option<string>;
    readonly content: string;
  };
  readonly Mention: {
    readonly target: MentionTarget;
  };
  readonly Timestamp: {
    readonly value: DateTime.DateTime | Date | number;
    readonly style: Option.Option<TimestampStyle>;
  };
}>;

export const TextPart = Data.taggedEnum<TextPart>();

export type UiPart = Data.TaggedEnum<{
  readonly Embed: { readonly part: EmbedPart };
  readonly Poll: { readonly part: PollPart };
  readonly Option: { readonly part: OptionPart };
  readonly ModalControl: { readonly part: ModalControlPart };
  readonly Text: { readonly part: TextPart };
  readonly Thumbnail: { readonly thumbnail: ThumbnailAccessory };
}>;

export const UiPart = Data.taggedEnum<UiPart>();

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
    readonly children: ReadonlyArray<UiNode>;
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
    readonly children: ReadonlyArray<UiNode>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
    readonly disabled: Option.Option<boolean>;
  };
  readonly RoleSelect: {
    readonly customId: string;
    readonly placeholder: Option.Option<string>;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly children: ReadonlyArray<UiNode>;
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
    readonly children: ReadonlyArray<UiNode>;
    readonly minValues: Option.Option<number>;
    readonly maxValues: Option.Option<number>;
    readonly required: Option.Option<boolean>;
    readonly disabled: Option.Option<boolean>;
  };
  readonly MentionableSelect: {
    readonly customId: string;
    readonly placeholder: Option.Option<string>;
    readonly defaultValues: Option.Option<ReadonlyArray<SelectDefaultValue>>;
    readonly children: ReadonlyArray<UiNode>;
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
    readonly richChildren?: ReadonlyArray<TextChild>;
    readonly invalidChild: boolean;
  };
  readonly Separator: {
    readonly divider: Option.Option<boolean>;
    readonly spacing: Option.Option<SeparatorSize>;
  };
  readonly MediaGallery: {
    readonly items: ReadonlyArray<MediaGalleryEntry>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly File: {
    readonly url: `attachment://${string}`;
    readonly upload: Option.Option<UploadFile>;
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
  readonly Collapsible: {
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly CollapsibleItem: {
    readonly label: string;
    readonly description: Option.Option<string>;
    readonly expanded: Option.Option<boolean>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly OverflowMenu: {
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly OverflowMenuGroup: {
    readonly label: Option.Option<string>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly MenuActionItem: {
    readonly variant: MenuActionItemKind;
    readonly disabled: Option.Option<boolean>;
  };
  readonly Message: {
    readonly content: Option.Option<TextContent>;
    readonly embeds: Option.Option<ReadonlyArray<Embed>>;
    readonly ephemeral: Option.Option<boolean>;
    readonly tts: Option.Option<boolean>;
    readonly allowedMentions: Option.Option<AllowedMentions>;
    readonly flags: Option.Option<MessageBitSet>;
    readonly files: Option.Option<ReadonlyArray<UploadFile>>;
    readonly attachments: Option.Option<ReadonlyArray<PartialAttachment>>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly Fragment: {
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly Embed: {
    readonly title: Option.Option<TextContent>;
    readonly url: Option.Option<string>;
    readonly color: Option.Option<number>;
    readonly timestamp: Option.Option<Date | string | number>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly Poll: {
    readonly duration: Option.Option<number>;
    readonly allowMultiselect: Option.Option<boolean>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly Label: {
    readonly label: string;
    readonly description: Option.Option<string>;
    readonly children: ReadonlyArray<UiNode>;
  };
  readonly SubNode: {
    readonly part: UiPart;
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

export type CollapsibleNode = Extract<UiNode, { readonly _tag: "Collapsible" }>;

export type CollapsibleItemNode = Extract<UiNode, { readonly _tag: "CollapsibleItem" }>;

export type OverflowMenuNode = Extract<UiNode, { readonly _tag: "OverflowMenu" }>;

export type OverflowMenuGroupNode = Extract<UiNode, { readonly _tag: "OverflowMenuGroup" }>;

export type MenuActionItemNode = Extract<UiNode, { readonly _tag: "MenuActionItem" }>;

export type MessageNode = Extract<UiNode, { readonly _tag: "Message" }>;

export type FragmentNode = Extract<UiNode, { readonly _tag: "Fragment" }>;

export type EmbedNode = Extract<UiNode, { readonly _tag: "Embed" }>;

export type PollNode = Extract<UiNode, { readonly _tag: "Poll" }>;

export type LabelNode = Extract<UiNode, { readonly _tag: "Label" }>;

export type SubNode = Extract<UiNode, { readonly _tag: "SubNode" }>;

export type UiChild = UiNode | ReadonlyArray<UiChild> | boolean | null | undefined;

const EMPTY_UI_NODES: ReadonlyArray<UiNode> = [];

const isUiNode = (value: UiNode | ReadonlyArray<UiChild>): value is UiNode => !Array.isArray(value);

const appendNormalizedChildren = (
  children: UiChild | ReadonlyArray<UiChild>,
  out: Array<UiNode>,
): void => {
  if (Predicate.isNullish(children) || Predicate.isBoolean(children)) {
    return;
  }

  if (isUiNode(children)) {
    out.push(children);

    return;
  }

  for (const item of children) {
    appendNormalizedChildren(item, out);
  }
};

export const normalizeChildren = (
  children: UiChild | ReadonlyArray<UiChild>,
): ReadonlyArray<UiNode> => {
  if (Predicate.isNullish(children) || Predicate.isBoolean(children)) {
    return EMPTY_UI_NODES;
  }

  if (isUiNode(children)) {
    return [children];
  }

  if (children.length === 0) {
    return EMPTY_UI_NODES;
  }

  const flattened: Array<UiNode> = [];
  appendNormalizedChildren(children, flattened);

  return flattened;
};

const isTextChildArray = (
  value: TextChild | ReadonlyArray<TextChild>,
): value is ReadonlyArray<TextChild> => Array.isArray(value);

export const normalizeTextChildren = (
  children: TextChild | ReadonlyArray<TextChild>,
): ReadonlyArray<TextChild> => {
  if (Predicate.isNullish(children) || Predicate.isBoolean(children)) {
    return [];
  }

  return isTextChildArray(children) ? children : [children];
};

const SNOWFLAKE_RE = /^\d{1,20}$/;
const MAX_SNOWFLAKE = (1n << 64n) - 1n;

const brandEmojiId = Brand.nominal<EmojiId>();
const brandSkuId = Brand.nominal<SkuId>();

const parseSnowflakeBigInt = (raw: string): bigint | undefined => {
  if (!SNOWFLAKE_RE.test(raw)) {
    return undefined;
  }

  const parsed = BigInt(raw);

  if (parsed < 1n || parsed > MAX_SNOWFLAKE) {
    return undefined;
  }

  return parsed;
};

export const parseEmojiIdSync = (raw: string): EmojiId | undefined => {
  const parsed = parseSnowflakeBigInt(raw);

  return parsed !== undefined ? brandEmojiId(parsed) : undefined;
};

export const parseSkuIdSync = (raw: string): SkuId | undefined => {
  const parsed = parseSnowflakeBigInt(raw);

  return parsed !== undefined ? brandSkuId(parsed) : undefined;
};
