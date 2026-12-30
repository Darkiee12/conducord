# `conducord/ui` JSX, Modal V2 & `conducord/lint` Reference

Configure `tsconfig.json` with `"jsx": "react-jsx"` and `"jsxImportSource": "conducord/ui"`.

## Responder UI Helpers & Serializers

Prefer static responder helpers inside handlers:
- `InitialResponder.replyUi(<Message>...</Message>)`
- `InitialResponder.modalUi(<Modal customId={...} title="...">...</Modal>)`
- `UpdateResponder.updateUi(<Message>...</Message>)`
- `DeferredResponder.editReplyUi(<Message>...</Message>)` (returns `Message`)
- `FollowupResponder.followupUi(<Message>...</Message>)` (returns `Message`)
- `FollowupResponder.editFollowupUi(messageId, <Message>...</Message>)` (returns `Message`)

Manual serialization: `Ui.make(<Message>...</Message>)`, `Ui.makeModal(<Modal>...</Modal>)`, `Ui.makeComponent(...)`, `Ui.makeEmbed(...)`, `Ui.makePoll(...)`, `Ui.toEditMessageBody(...)`, `Ui.toEditWebhookMessageBody(...)`.

## Message Root & Classic vs Components V2

- `<Message content? embeds? ephemeral? tts? allowedMentions? flags?>{children}</Message>`
- Never wrap `<Message>` inside a `Fragment` (`<>...</>`) or another component.
- **Classic mode**: `content` and/or `<Embed>` / `embeds` and/or up to **5** top-level `<ActionRow>`s.
- **Components V2 mode** (sets `IsComponentsV2` flag automatically): `<Container accentColor? spoiler?>`, `<Collapsible>` (1–10 `<CollapsibleItem label description? expanded?>` children; valid at top-level or inside `<Container>`, never nested inside `<Collapsible>`), `<OverflowMenu>` (1–8 `<OverflowMenuGroup label?>` wrapping 1–8 total `<MenuActionItem>`s; interactive items take branded `MenuItemCustomId` from `Action.menuItem` / `ActionLinks`; valid in `<ActionRow>` or `Section.accessory`), `<Section accessory={Button | Thumbnail | OverflowMenu}>` (1–3 `<TextDisplay>` children), `<TextDisplay>` (`TextChild` children — strings, numbers, nested arrays, `<Format>`, `<CodeBlock>`, `<Mention>`, `<Timestamp>`, or userland JSX components returning them — OR `content` prop, mutually exclusive), `<Separator divider? spacing?: "small" | "large" />`, `<MediaGallery>` (`<MediaGalleryItem url description? spoiler? />` or `items`), `<Thumbnail url description? spoiler? size?: "large-responsive" | "large" | "medium-responsive" | "medium" | "small" />`, `<File url="attachment://..." spoiler? />`.
- **Reusable text lists & safe truncation**: Compose multiline/list helpers as plain userland JSX components returning `<Format>` or `TextChild` arrays inside `<TextDisplay>`. Truncate dynamic lists at the **item level** before rendering rather than slicing raw serialized markdown (which can split mentions, timestamps, code blocks, or spoilers):

```tsx
import { Format, TextDisplay } from "conducord/ui";

const ItemList = ({ items, limit = 10 }: { readonly items: ReadonlyArray<string>; readonly limit?: number }) => {
  const shown = items.slice(0, limit);
  const overflow = items.length - shown.length;
  return (
    <TextDisplay>
      {shown.map((item, i) => (
        <Format key={item}>
          {i > 0 ? "\n" : ""}• <Format code>{item}</Format>
        </Format>
      ))}
      {overflow > 0 ? `\n…and ${String(overflow)} more` : ""}
    </TextDisplay>
  );
};
```
- **Never** combine `content` or `embeds` on `<Message>` with any Components V2 element.

## Interactive Components (ActionRow)

- `<ActionRow>`: max **5** `<Button>`/`<OverflowMenu>` components combined OR **1** select menu; never mix buttons/overflow menus with selects.
- `<Button>` (discriminated union):
  - Interactive: `customId` (`ButtonCustomId` (imported from `"conducord"`)) + (`label` and/or `emoji`), optional `style?: "primary" | "secondary" | "success" | "danger"`, `disabled?`.
  - Link: `url` + (`label` and/or `emoji`), optional `style?: "link"`, `disabled?`.
  - Premium: `style="premium"` + `skuId` (forbids `customId`, `url`, `label`, `emoji`).
- Selects (require matching branded `SelectCustomId<Kind>`):
  - `<StringSelect customId placeholder? minValues? maxValues? required? disabled?>` with `<SelectOption label value description? emoji? default? />` children (or `options` prop).
  - `<UserSelect />`, `<RoleSelect />`, `<ChannelSelect channelTypes? />`, `<MentionableSelect />` with optional `<DefaultValue id type />` children.

## Modal V2 (`<Modal>` & `<Label>`)

Every control inside `<Modal>` must be wrapped in `<Label label="..." description?>` and passed `field={modalAction.fields.<name>}` (a `ModalFieldHandle` or string field ID) — **never** `customId`:

```tsx
import {
  Label,
  Modal,
  ModalStringSelect,
  ParagraphInput,
  SelectOption,
  ShortInput,
} from "conducord/ui";

yield* InitialResponder.modalUi(
  <Modal customId={modalId} title="Submit Feedback">
    <Label label="Summary">
      <ShortInput field={feedbackAction.fields.summary} required maxLength={100} />
    </Label>
    <Label label="Category">
      <ModalStringSelect field={feedbackAction.fields.category}>
        <SelectOption label="Bug Report" value="bug" />
        <SelectOption label="Feature Request" value="feature" />
      </ModalStringSelect>
    </Label>
    <Label label="Details">
      <ParagraphInput field={feedbackAction.fields.details} required />
    </Label>
  </Modal>,
);
```

All 12 Modal V2 controls (all take `field`):
`ShortInput`, `ParagraphInput`, `ModalStringSelect`, `ModalUserSelect`, `ModalRoleSelect`, `ModalChannelSelect`, `ModalMentionableSelect`, `FileUpload`, `Checkbox`, `CheckboxGroup` (`<CheckboxGroupOption>`), `RadioGroup` (`<RadioGroupOption>`), `ColorPicker` (`default?: number`, `required?: boolean`, paired with `ModalField.colorPicker()` returning `number` / `Option<number>`).

### Schema-Validated `ModalField.text`
- `ModalField.text({ schema, required? })` decodes modal text submissions through any Effect v4 `Schema` (e.g. `ModalField.text({ schema: Schema.FiniteFromString.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThan(0))) })` or `ModalField.text({ required: false, schema: Schema.Trim.pipe(Schema.check(Schema.isMinLength(3))) })`; see `website/src/content/docs/core/actions.mdx`).
  - Required fields fail with `ModalFieldDecodeError` on empty or invalid input (routed through `onError`).
  - Optional fields (`required: false`) bypass the schema on empty/missing input to `Option.none()`, and fail with `ModalFieldDecodeError` on non-empty invalid input.

## Rich Text, Embeds & Polls

- Inline formatting (inside `<Message content={...} />` or `<TextDisplay>`): `<Format bold? italic? underline? strikethrough? code? spoiler? link? heading? quote? />`, `<CodeBlock language?>`, `<Mention target={{ user }} | {{ role }} | {{ channel }} | "everyone" | "here" />`, `<Timestamp value={Date | DateTime | number} style?: "t" | "T" | "d" | "D" | "f" | "F" | "R" />`. (`user`, `role`, and `channel` IDs are branded `bigint` Snowflakes from `effecord/model`, e.g. `RoleId.from(raw)` or `RoleId.fromOption(raw)`).
- Prefer these JSX primitives over raw Discord markdown (`<@...>`, `<t:...>`, template-literal backticks, or fenced code blocks); `conducord/prefer-jsx-format` warns on raw markup in text slots.

```tsx
import { CodeBlock, Format, Mention, Message, TextDisplay, Timestamp } from "conducord/ui";

<Message ephemeral>
  <TextDisplay>
    <Format heading={3}>Guild Status</Format>
    {"\n"}
    Guild: <Format code>{String(guildId)}</Format>
    {"\n"}
    Staff: <Mention target={{ role: staffRoleId }} />
    {"\n"}
    Updated: <Timestamp value={updatedAt} style="R" />
  </TextDisplay>
  <TextDisplay>
    <CodeBlock language="json">{JSON.stringify(summary, null, 2)}</CodeBlock>
  </TextDisplay>
</Message>
```
- `<Embed color? title? description? url? timestamp?>` with `<EmbedTitle>`, `<EmbedAuthor>`, `<EmbedDescription>`, `<EmbedField name value inline? />`, `<EmbedFooter>`, `<EmbedImage>`, `<EmbedThumbnail>`.
- `<Poll duration? allowMultiselect?>` with `<PollQuestion>` and 1–10 `<PollAnswer>` children (cannot be used on edit/update responders).

## Hard Discord Bounds (Checked by `conducord/lint` & Runtime)

- `ActionRow`: 1–5 buttons/overflow menus combined OR 1 select. Classic message: 1–5 top-level `ActionRow`s.
- V2 message: <= 40 total components (`CollapsibleItem` and `OverflowMenuGroup` wrappers do not count); `Section`: 1–3 `TextDisplay`; `Container`: 1–10 children; `Collapsible`: 1–10 `CollapsibleItem`s (each >= 1 child, no nested `Collapsible`/`Container`); `OverflowMenu`: 1–8 `OverflowMenuGroup`s and 1–8 total `MenuActionItem`s across all groups; `MediaGallery`: 1–10 items.
- `StringSelect` / `ModalStringSelect`: 1–25 options (unique `value`s).
- `CheckboxGroup`: 1–10 options; `RadioGroup`: 2–10 options (at most 1 `default`).
- `Modal`: 1–5 `<Label>`s; each `<Label>` wraps exactly 1 modal control.
- `Embed`: <= 25 fields, <= 10 embeds per message; `customId` <= 100 chars, no duplicates in a tree.
