import { Context, Effect, Layer, Option, Predicate } from "effect";
import type { GuildId } from "effecord/model/guild";
import type { Attachment, AttachmentId } from "effecord/model/message";
import type { UserId } from "effecord/model/user";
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

export interface CommandTreeDraftRecord {
  readonly wizardId: string;
  readonly ownerId: UserId;
  readonly status: DraftStatus;
  readonly leafPath: string;
  readonly sharedValues: Readonly<Record<string, unknown>>;
  readonly fields: Readonly<Record<string, unknown>>;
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

export const makeDraftKey = (
  guildId: Option.Option<GuildId>,
  userId: UserId,
  wizardId: string,
): string => {
  const scope = Option.isSome(guildId) ? String(guildId.value) : "dm";

  return `ct:draft:v1:${scope}:${String(userId)}:${wizardId}`;
};

export const makeWizardId = (): string => {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);

  let value = 0n;

  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }

  return encodeBase62(value).padStart(8, "0").slice(0, 8);
};

export const toSavedDraftAttachment = (attachment: Attachment): SavedDraftAttachment => ({
  id: attachment.id,
  filename: attachment.filename,
  size: attachment.size,
  url: attachment.url,
  proxyUrl: attachment.proxyUrl,
  ...(Predicate.isString(attachment.contentType) ? { contentType: attachment.contentType } : {}),
});

const serializeDraftRecord = (record: CommandTreeDraftRecord): string =>
  JSON.stringify(record, (_key, value: unknown) => {
    if (typeof value === "bigint") {
      return { __ctTag: "bigint", value: value.toString(10) };
    }

    if (Option.isOption(value)) {
      return Option.isSome(value) ? { __ctTag: "some", value: value.value } : { __ctTag: "none" };
    }

    return value;
  });

const deserializeDraftRecord = (raw: string): Option.Option<CommandTreeDraftRecord> => {
  try {
    const parsed = JSON.parse(raw, (_key, value: unknown) => {
      if (Predicate.isObject(value) && "__ctTag" in value) {
        const tagged = value as { readonly __ctTag: string; readonly value?: unknown };

        if (tagged.__ctTag === "bigint" && Predicate.isString(tagged.value)) {
          return BigInt(tagged.value);
        }

        if (tagged.__ctTag === "some") {
          return Option.some(tagged.value);
        }

        if (tagged.__ctTag === "none") {
          return Option.none();
        }
      }

      return value;
    }) as CommandTreeDraftRecord;

    return Option.some(parsed);
  } catch {
    return Option.none();
  }
};

export const CommandTreeDraftStoreFromCacheLayer: Layer.Layer<
  CommandTreeDraftStore,
  never,
  CacheStore
> = Layer.effect(
  CommandTreeDraftStore,
  Effect.gen(function* () {
    const cache = yield* CacheStore;

    return {
      get: (key: string) =>
        cache.get(key).pipe(
          Effect.map(Option.flatMap(deserializeDraftRecord)),
          Effect.catch(() => Effect.succeed(Option.none<CommandTreeDraftRecord>())),
        ),
      set: (key: string, record: CommandTreeDraftRecord, ttlMs = COMMAND_TREE_DRAFT_TTL_MS) =>
        cache
          .set(key, serializeDraftRecord(record), { ttlMs: Option.some(ttlMs), tags: [] })
          .pipe(Effect.catch(() => Effect.void)),
      delete: (key: string) => cache.delete(key).pipe(Effect.catch(() => Effect.void)),
    };
  }),
);
