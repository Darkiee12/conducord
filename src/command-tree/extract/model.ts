import { type Brand, Data, type Option, Schema } from "effect";
import type { ModalFields } from "effecord/interactions";
import type { ModalSubmitInteraction } from "effecord/model/interaction";
import type { Attachment } from "effecord/model/message";
import type {
  DraftAttachmentRecord,
  DraftFieldPrimitive,
  DraftFieldRecord,
  DraftFieldValue,
  SavedDraftAttachment,
} from "#command-tree/draft/index";
import type { EntityParamKind, TreeParamError } from "#command-tree/params/index";

export const ActionPathSchema = Schema.NonEmptyString.pipe(Schema.brand("CommandTreeActionPath"));

export type ActionPath = Brand.Branded<string, "CommandTreeActionPath">;

export interface ModalExtractInput {
  readonly action: ActionPath;
  readonly interaction: ModalSubmitInteraction;
  readonly modalFields: ModalFields;
  readonly existingAttachments?: DraftAttachmentRecord;
}

export type RawModalField = Data.TaggedEnum<{
  readonly Text: { readonly value: Option.Option<string> };
  readonly Choice: { readonly selected: Option.Option<string> };
  readonly Checkbox: { readonly checked: boolean };
  readonly RadioBoolean: { readonly selected: Option.Option<boolean> };
  readonly Entity: {
    readonly kind: EntityParamKind;
    readonly value: Option.Option<DraftFieldPrimitive>;
  };
  readonly Attachments: {
    readonly uploaded: ReadonlyArray<Attachment>;
    readonly existing: Option.Option<ReadonlyArray<SavedDraftAttachment>>;
  };
  readonly Color: { readonly value: Option.Option<number> };
  readonly MultiChoice: { readonly values: ReadonlyArray<string> };
}>;

export const RawModalField = Data.taggedEnum<RawModalField>();

export type ParsedModalField = Data.TaggedEnum<{
  readonly Value: { readonly value: DraftFieldValue };
  readonly Attachments: {
    readonly value: DraftFieldValue;
    readonly saved: ReadonlyArray<SavedDraftAttachment>;
  };
}>;

export const ParsedModalField = Data.taggedEnum<ParsedModalField>();

export interface ModalBatchOutcome {
  readonly values: DraftFieldRecord;
  readonly attachments: DraftAttachmentRecord;
  readonly firstError: Option.Option<TreeParamError>;
}
