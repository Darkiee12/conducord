import { Effect, Layer, Option, Predicate, Record as Rec, Schema, Semaphore } from "effect";
import type { GuildId } from "effecord/model/guild";
import { AttachmentId, type Attachment } from "effecord/model/message";
import { UserId } from "effecord/model/user";
import { CacheStore } from "#cache/store";
import { encodeBase62 } from "#custom-id/codec";
import {
  COMMAND_TREE_DRAFT_TTL_MS,
  CommandTreeDraftStore,
  type CommandTreeDraftRecord,
  type CommandTreeDraftStoreService,
  type DraftDescriptorMeta,
  type DraftFieldPrimitive,
  type DraftFieldRecord,
  type DraftFieldValue,
  type DraftParamMeta,
  type SavedDraftAttachment,
} from "./model.ts";

export * from "./model.ts";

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

interface WireBigInt {
  readonly __ctTag: "bigint";
  readonly value: bigint;
}

type WireDraftPrimitive =
  | string
  | number
  | boolean
  | WireBigInt
  | ReadonlyArray<string>
  | ReadonlyArray<SavedDraftAttachment>;

interface WireSomeValue {
  readonly __ctTag: "some";
  readonly value: WireDraftPrimitive;
}

interface WireNoneValue {
  readonly __ctTag: "none";
}

type WireDraftValue = WireDraftPrimitive | WireSomeValue | WireNoneValue;

type WireDraftRecordMap = Readonly<Record<string, WireDraftValue>>;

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

const toWirePrimitive = (value: DraftFieldPrimitive): WireDraftPrimitive =>
  Predicate.isBigInt(value) ? { __ctTag: "bigint", value } : value;

const isTaggedWirePrimitive = (value: WireDraftPrimitive): value is WireBigInt =>
  Predicate.hasProperty(value, "__ctTag");

const isTaggedWireValue = (
  value: WireDraftValue,
): value is WireBigInt | WireSomeValue | WireNoneValue => Predicate.hasProperty(value, "__ctTag");

const fromWirePrimitive = (value: WireDraftPrimitive): DraftFieldPrimitive =>
  isTaggedWirePrimitive(value) ? value.value : value;

const toWireValue = (value: DraftFieldValue): WireDraftValue => {
  if (Option.isOption(value)) {
    return Option.isSome(value)
      ? { __ctTag: "some", value: toWirePrimitive(value.value) }
      : { __ctTag: "none" };
  }

  return toWirePrimitive(value);
};

const fromWireValue = (value: WireDraftValue): DraftFieldValue => {
  if (isTaggedWireValue(value)) {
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

const toWireRecordMap = (map: DraftFieldRecord): WireDraftRecordMap => Rec.map(map, toWireValue);

const fromWireRecordMap = (map: WireDraftRecordMap): DraftFieldRecord =>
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

export const toDefaultDraftValue = (desc: DraftDescriptorMeta): DraftFieldValue => {
  const val = desc.defaultValue;

  if (
    Predicate.isString(val) ||
    Predicate.isNumber(val) ||
    Predicate.isBoolean(val) ||
    Predicate.isBigInt(val)
  ) {
    return val;
  }

  if (Array.isArray(val) && val.every(Predicate.isString)) {
    return val;
  }

  return Option.none();
};

export const wrapDraftValueForDescriptor = (
  desc: DraftDescriptorMeta,
  value: DraftFieldValue,
): DraftFieldValue => {
  if (desc.required || desc.hasDefault) {
    return value;
  }

  if (Option.isOption(value)) {
    return value;
  }

  return Option.some(value);
};

export const toDraftPrimitiveOption = (
  value: DraftFieldValue,
): Option.Option<DraftFieldPrimitive> => (Option.isOption(value) ? value : Option.some(value));

export const readDraftPrimitive = (
  fields: DraftFieldRecord,
  name: string,
): Option.Option<DraftFieldPrimitive> =>
  Option.flatMap(Rec.get(fields, name), toDraftPrimitiveOption);

export const isParamSatisfied = (param: DraftParamMeta, draft: CommandTreeDraftRecord): boolean => {
  if (!param.required) {
    return true;
  }

  if (param.kind === "attachment") {
    return Option.match(Rec.get(draft.attachments, param.name), {
      onNone: () => false,
      onSome: (items) => items.length > 0,
    });
  }

  return Option.match(Rec.get(draft.fields, param.name), {
    onNone: () => false,
    onSome: (val) => (Option.isOption(val) ? Option.isSome(val) : true),
  });
};

export const claimWizardDraft = (
  store: Pick<CommandTreeDraftStoreService, "get" | "delete" | "claim">,
  key: string,
): Effect.Effect<Option.Option<CommandTreeDraftRecord>> => {
  if (store.claim !== undefined) {
    return store.claim(key);
  }

  return Effect.gen(function* () {
    const existing = yield* store.get(key);

    if (Option.isNone(existing) || existing.value.status !== "editing") {
      return Option.none<CommandTreeDraftRecord>();
    }

    yield* store.delete(key);

    return existing;
  });
};

export const buildFinalWizardParams = (
  fields: DraftFieldRecord,
  params: ReadonlyArray<DraftParamMeta>,
): DraftFieldRecord =>
  params.reduce<DraftFieldRecord>(
    (acc, param) =>
      Option.isSome(Rec.get(acc, param.name))
        ? acc
        : Rec.set(acc, param.name, param.hasDefault ? toDefaultDraftValue(param) : Option.none()),
    fields,
  );

export const clearDraftField = (
  draft: CommandTreeDraftRecord,
  fieldName: string,
): CommandTreeDraftRecord => ({
  ...draft,
  fields: Rec.remove(draft.fields, fieldName),
  attachments: Rec.remove(draft.attachments, fieldName),
});
