export const CONDUCORD_UI_COMPONENT_NAMES = [
  "ActionRow",
  "Button",
  "ChannelSelect",
  "Checkbox",
  "CheckboxGroup",
  "CheckboxGroupOption",
  "CodeBlock",
  "Collapsible",
  "CollapsibleItem",
  "ColorPicker",
  "Container",
  "DefaultValue",
  "Embed",
  "EmbedAuthor",
  "EmbedDescription",
  "EmbedField",
  "EmbedFooter",
  "EmbedImage",
  "EmbedThumbnail",
  "EmbedTitle",
  "File",
  "FileUpload",
  "Format",
  "Fragment",
  "Label",
  "MediaGallery",
  "MediaGalleryItem",
  "Mention",
  "MentionableSelect",
  "MenuActionItem",
  "Message",
  "Modal",
  "ModalChannelSelect",
  "ModalMentionableSelect",
  "ModalRoleSelect",
  "ModalStringSelect",
  "ModalUserSelect",
  "OverflowMenu",
  "OverflowMenuGroup",
  "ParagraphInput",
  "Poll",
  "PollAnswer",
  "PollQuestion",
  "RadioGroup",
  "RadioGroupOption",
  "RoleSelect",
  "Section",
  "SelectOption",
  "Separator",
  "ShortInput",
  "StringSelect",
  "TextDisplay",
  "TextInput",
  "Thumbnail",
  "Timestamp",
  "UserSelect",
] as const;

export type ConducordUiComponentName = (typeof CONDUCORD_UI_COMPONENT_NAMES)[number];

export const CONDUCORD_UI_COMPONENTS: ReadonlyMap<string, ConducordUiComponentName> = new Map(
  CONDUCORD_UI_COMPONENT_NAMES.map((name) => [name, name]),
);

export const CONDUCORD_UI_SOURCES: ReadonlySet<string> = new Set([
  "conducord/ui",
  "conducord/ui/jsx-runtime",
]);

export const V2_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "Container",
  "Collapsible",
  "OverflowMenu",
  "Section",
  "TextDisplay",
  "Separator",
  "MediaGallery",
  "File",
]);

export const SELECT_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
]);

export const ENTITY_SELECT_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
  "ModalUserSelect",
  "ModalRoleSelect",
  "ModalChannelSelect",
  "ModalMentionableSelect",
]);

export const ACTION_ROW_MESSAGE_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "Button",
  "OverflowMenu",
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
]);

export const ACTION_ROW_MODAL_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "TextInput",
]);

export const SECTION_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set(["TextDisplay"]);

export const SECTION_ACCESSORIES: ReadonlySet<ConducordUiComponentName> = new Set([
  "Button",
  "Thumbnail",
  "OverflowMenu",
]);

export const CONTAINER_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "ActionRow",
  "Collapsible",
  "TextDisplay",
  "Section",
  "MediaGallery",
  "Separator",
  "File",
]);

export const MODAL_CONTROL_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "ShortInput",
  "ParagraphInput",
  "ModalStringSelect",
  "ModalUserSelect",
  "ModalRoleSelect",
  "ModalChannelSelect",
  "ModalMentionableSelect",
  "FileUpload",
  "Checkbox",
  "CheckboxGroup",
  "RadioGroup",
  "ColorPicker",
]);

export const MODAL_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "TextInput",
  "ActionRow",
  "Label",
  "TextDisplay",
]);

export const LABEL_CHILDREN: ReadonlySet<ConducordUiComponentName> = MODAL_CONTROL_COMPONENTS;

export const MESSAGE_TOP_LEVEL_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "ActionRow",
  "TextDisplay",
  "Separator",
  "MediaGallery",
  "File",
  "Section",
  "Collapsible",
  "Container",
  "Embed",
  "Poll",
]);

export const EMBED_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "EmbedAuthor",
  "EmbedDescription",
  "EmbedField",
  "EmbedFooter",
  "EmbedImage",
  "EmbedThumbnail",
  "EmbedTitle",
]);

export const POLL_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "PollQuestion",
  "PollAnswer",
]);

export const STRING_SELECT_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "SelectOption",
]);

export const MEDIA_GALLERY_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "MediaGalleryItem",
]);

export const ENTITY_SELECT_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "DefaultValue",
]);

export const CHECKBOX_GROUP_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "CheckboxGroupOption",
]);

export const RADIO_GROUP_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "RadioGroupOption",
]);

export const COLLAPSIBLE_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "CollapsibleItem",
]);

export const COLLAPSIBLE_ITEM_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "ActionRow",
  "Section",
  "TextDisplay",
  "MediaGallery",
  "File",
  "Separator",
]);

export const OVERFLOW_MENU_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "OverflowMenuGroup",
]);

export const OVERFLOW_MENU_GROUP_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "MenuActionItem",
]);

export const TEXT_SLOT_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "TextDisplay",
  "EmbedDescription",
  "EmbedField",
  "EmbedTitle",
  "Format",
]);

export const TEXT_SLOT_ALLOWED_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "CodeBlock",
  "Format",
  "Mention",
  "Timestamp",
]);

export const INLINE_TEXT_SLOT_ALLOWED_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "Format",
  "Timestamp",
]);

export const STATIC_CUSTOM_ID_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "Button",
  "MenuActionItem",
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
  "TextInput",
]);

export const RESPONDER_MESSAGE_METHODS: ReadonlySet<string> = new Set([
  "replyUi",
  "editReplyUi",
  "updateUi",
  "followupUi",
  "make",
  "serialize",
]);

export const RESPONDER_MODAL_METHODS: ReadonlySet<string> = new Set([
  "modalUi",
  "makeModal",
  "serializeModal",
]);

export const RESPONDER_NO_POLL_METHODS: ReadonlySet<string> = new Set(["editReplyUi", "updateUi"]);
