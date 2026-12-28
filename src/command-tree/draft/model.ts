import { Context, type Effect, type Option } from "effect";
import type { AttachmentId } from "effecord/model/message";
import type { UserId } from "effecord/model/user";

export const COMMAND_TREE_DRAFT_TTL_MS = 900_000;

export interface SavedDraftAttachment {
  readonly id: AttachmentId;
  readonly filename: string;
  readonly size: number;
  readonly url: string;
  readonly proxyUrl: string;
  readonly contentType?: string;
}

export type DraftStatus = "editing" | "submitting";

export type DraftFieldPrimitive =
  | string
  | number
  | boolean
  | bigint
  | ReadonlyArray<string>
  | ReadonlyArray<SavedDraftAttachment>;

export type DraftFieldValue = DraftFieldPrimitive | Option.Option<DraftFieldPrimitive>;

export type DraftFieldRecord = Readonly<Record<string, DraftFieldValue>>;

export type DraftAttachmentRecord = Readonly<Record<string, ReadonlyArray<SavedDraftAttachment>>>;

export interface DraftDescriptorMeta {
  readonly defaultValue?: unknown;
  readonly required: boolean;
  readonly hasDefault: boolean;
}

export interface DraftParamMeta extends DraftDescriptorMeta {
  readonly name: string;
  readonly kind: string;
}

export interface CommandTreeDraftRecord {
  readonly wizardId: string;
  readonly ownerId: UserId;
  readonly status: DraftStatus;
  readonly leafPath: string;
  readonly sharedValues: DraftFieldRecord;
  readonly fields: DraftFieldRecord;
  readonly attachments: DraftAttachmentRecord;
}

export interface CommandTreeDraftStoreService {
  readonly get: (key: string) => Effect.Effect<Option.Option<CommandTreeDraftRecord>>;
  readonly set: (
    key: string,
    record: CommandTreeDraftRecord,
    ttlMs?: number,
  ) => Effect.Effect<void>;
  readonly delete: (key: string) => Effect.Effect<void>;
  readonly claim?: (key: string) => Effect.Effect<Option.Option<CommandTreeDraftRecord>>;
}

export class CommandTreeDraftStore extends Context.Service<
  CommandTreeDraftStore,
  CommandTreeDraftStoreService
>()("conducord/CommandTreeDraftStore") {}
