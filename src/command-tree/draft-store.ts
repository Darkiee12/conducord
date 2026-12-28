import {
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Record as Rec,
  Schema,
  Semaphore,
} from "effect";
import type { GuildId } from "effecord/model/guild";
import { AttachmentId, type Attachment } from "effecord/model/message";
import { UserId } from "effecord/model/user";
import { CacheStore } from "#cache/store";
import { encodeBase62 } from "#custom-id/codec";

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

export interface CommandTreeDraftRecord {
  readonly wizardId: string;
  readonly ownerId: UserId;
  readonly status: DraftStatus;
  readonly leafPath: string;
  readonly sharedValues: Readonly<Record<string, DraftFieldValue>>;
  readonly fields: Readonly<Record<string, DraftFieldValue>>;
  readonly attachments: Readonly<Record<string, ReadonlyArray<SavedDraftAttachment>>>;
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

export const buildDraftKey = (
  guildId: Option.Option<GuildId>,
  userId: UserId,
  wizardId: string,
): string => {
  const scope = Option.isSome(guildId) ? String(guildId.value) : "dm";

  return `ct:draft:v1:${scope}:${String(userId)}:${wizardId}`;
};

export const createWizardId = (): string => {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);

  let value = 0n;

  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }

  return encodeBase62(value).padStart(8, "0").slice(0, 8);
};

export const toSavedDraftAttachment = (attachment: Attachment): SavedDraftAttachment => {
  if (Predicate.isString(attachment.contentType)) {
    return {
      id: attachment.id,
      filename: attachment.filename,
      size: attachment.size,
      url: attachment.url,
      proxyUrl: attachment.proxyUrl,
      contentType: attachment.contentType,
    };
  }

  return {
    id: attachment.id,
    filename: attachment.filename,
    size: attachment.size,
    url: attachment.url,
    proxyUrl: attachment.proxyUrl,
  };
};

const SavedDraftAttachmentSchema = Schema.Struct({
  id: AttachmentId,
  filename: Schema.String,
  size: Schema.Finite,
  url: Schema.String,
  proxyUrl: Schema.String,
  contentType: Schema.optionalKey(Schema.String),
});

const DraftFieldPrimitiveSchema = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Struct({
    __ctTag: Schema.Literal("bigint"),
    value: Schema.BigIntFromString,
  }),
  Schema.Array(Schema.String),
  Schema.Array(SavedDraftAttachmentSchema),
]);

const DraftFieldValueSchema = Schema.Union([
  DraftFieldPrimitiveSchema,
  Schema.Struct({
    __ctTag: Schema.Literal("some"),
    value: DraftFieldPrimitiveSchema,
  }),
  Schema.Struct({
    __ctTag: Schema.Literal("none"),
  }),
]);

const WireDraftRecordSchema = Schema.fromJsonString(
  Schema.Struct({
    wizardId: Schema.String,
    ownerId: UserId,
    status: Schema.Literals(["editing", "submitting"]),
    leafPath: Schema.String,
    sharedValues: Schema.Record(Schema.String, DraftFieldValueSchema),
    fields: Schema.Record(Schema.String, DraftFieldValueSchema),
    attachments: Schema.Record(Schema.String, Schema.Array(SavedDraftAttachmentSchema)),
  }),
);

type WireDraftPrimitive = Schema.Schema.Type<typeof DraftFieldPrimitiveSchema>;

type WireDraftValue = Schema.Schema.Type<typeof DraftFieldValueSchema>;

const toWirePrimitive = (value: DraftFieldPrimitive): WireDraftPrimitive =>
  Predicate.isBigInt(value) ? { __ctTag: "bigint", value } : value;

const fromWirePrimitive = (value: WireDraftPrimitive): DraftFieldPrimitive => {
  if (Predicate.isObject(value) && "__ctTag" in value) {
    return value.value;
  }

  return value;
};

const toWireValue = (value: DraftFieldValue): WireDraftValue => {
  if (Option.isOption(value)) {
    return Option.isSome(value)
      ? { __ctTag: "some", value: toWirePrimitive(value.value) }
      : { __ctTag: "none" };
  }

  return toWirePrimitive(value);
};

const fromWireValue = (value: WireDraftValue): DraftFieldValue => {
  if (Predicate.isObject(value) && "__ctTag" in value) {
    if (value.__ctTag === "none") {
      return Option.none();
    }

    if (value.__ctTag === "some") {
      return Option.some(fromWirePrimitive(value.value));
    }

    return value.value;
  }

  return value;
};

type WireDraftRecordMap = Record<string, WireDraftValue>;

type DraftFieldRecordMap = Record<string, DraftFieldValue>;

const toWireRecordMap = (map: Readonly<DraftFieldRecordMap>): WireDraftRecordMap =>
  Rec.map(map, toWireValue);

const fromWireRecordMap = (map: Readonly<WireDraftRecordMap>): DraftFieldRecordMap =>
  Rec.map(map, fromWireValue);

const encodeWireDraft = Schema.encodeSync(WireDraftRecordSchema);
const decodeWireDraft = Schema.decodeUnknownOption(WireDraftRecordSchema);

const serializeDraftRecord = (record: CommandTreeDraftRecord): string =>
  encodeWireDraft({
    wizardId: record.wizardId,
    ownerId: record.ownerId,
    status: record.status,
    leafPath: record.leafPath,
    sharedValues: toWireRecordMap(record.sharedValues),
    fields: toWireRecordMap(record.fields),
    attachments: record.attachments,
  });

const deserializeDraftRecord = (raw: string): Option.Option<CommandTreeDraftRecord> =>
  Option.map(decodeWireDraft(raw), (wire) => ({
    wizardId: wire.wizardId,
    ownerId: wire.ownerId,
    status: wire.status,
    leafPath: wire.leafPath,
    sharedValues: fromWireRecordMap(wire.sharedValues),
    fields: fromWireRecordMap(wire.fields),
    attachments: wire.attachments,
  }));

export const CommandTreeDraftStoreFromCacheLayer: Layer.Layer<
  CommandTreeDraftStore,
  never,
  CacheStore
> = Layer.effect(
  CommandTreeDraftStore,
  Effect.gen(function* () {
    const cache = yield* CacheStore;
    const claimLock = yield* Semaphore.make(1);

    const readDraft = (key: string): Effect.Effect<Option.Option<CommandTreeDraftRecord>> =>
      cache.get(key).pipe(
        Effect.map(Option.flatMap(deserializeDraftRecord)),
        Effect.tapError((error) =>
          Effect.logWarning(`CommandTreeDraftStore.get failed for key ${key}: ${String(error)}`),
        ),
        Effect.orElseSucceed(() => Option.none<CommandTreeDraftRecord>()),
      );

    const deleteDraft = (key: string): Effect.Effect<void> =>
      cache.delete(key).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(`CommandTreeDraftStore.delete failed for key ${key}: ${String(error)}`),
        ),
        Effect.ignore,
      );

    return {
      get: readDraft,
      set: (key: string, record: CommandTreeDraftRecord, ttlMs = COMMAND_TREE_DRAFT_TTL_MS) =>
        cache.set(key, serializeDraftRecord(record), { ttlMs: Option.some(ttlMs), tags: [] }).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(`CommandTreeDraftStore.set failed for key ${key}: ${String(error)}`),
          ),
          Effect.ignore,
        ),
      delete: deleteDraft,
      claim: (key: string) =>
        claimLock.withPermits(1)(
          Effect.gen(function* () {
            const existing = yield* readDraft(key);

            if (Option.isNone(existing) || existing.value.status !== "editing") {
              return Option.none<CommandTreeDraftRecord>();
            }

            yield* deleteDraft(key);

            return existing;
          }),
        ),
    };
  }),
);
