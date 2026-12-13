import { Array as Arr, Context, Effect, Match, Option, Predicate, type Types } from "effect";
import type { AllowedMentions, Message, MessageReference } from "effecord/model/message";
import {
  type BuildableMessagePayload,
  type CreateMessageBody,
  type DiscordRest,
  type MessageSendInput,
  type ReactionEmoji,
  type UploadFile,
} from "effecord/rest";
import { DEFAULT_ALLOWED_MENTIONS, type AllowedMentionsPolicy } from "#bot/responders";
import {
  getDefaultUiSerializer,
  UiSerializeSymbol,
  type SerializedUiPayload,
  type UiSerializable,
} from "#bot/ui-protocol";
import { UiValidationError } from "#errors";
import { PrefixResponderError, type PrefixResponderOperation } from "./errors.js";
import type { PrefixMessage } from "./types.js";

export type PrefixMessagePayload = MessageSendInput;

export interface PrefixSendOptions {
  readonly files?: ReadonlyArray<UploadFile>;
}

export interface PrefixReplyOptions {
  readonly failIfNotExists?: boolean;
  readonly files?: ReadonlyArray<UploadFile>;
}

export interface PrefixResponderService {
  readonly reply: (
    payload: PrefixMessagePayload,
    options?: PrefixReplyOptions,
  ) => Effect.Effect<Message, PrefixResponderError>;
  readonly replyUi: (
    node: UiSerializable,
    options?: PrefixReplyOptions,
  ) => Effect.Effect<Message, PrefixResponderError | UiValidationError>;
  readonly send: (
    payload: PrefixMessagePayload,
    options?: PrefixSendOptions,
  ) => Effect.Effect<Message, PrefixResponderError>;
  readonly react: (emoji: ReactionEmoji) => Effect.Effect<void, PrefixResponderError>;
}

const resolveAllowedMentions = (policy: AllowedMentionsPolicy): Option.Option<AllowedMentions> =>
  Match.valueTags(policy, {
    None: () => Option.some(DEFAULT_ALLOWED_MENTIONS),
    Unrestricted: () => Option.none(),
    Custom: ({ allowedMentions }) => Option.some(allowedMentions),
  });

const isBuildablePayload = (value: PrefixMessagePayload): value is BuildableMessagePayload =>
  Predicate.isObject(value) &&
  Predicate.hasProperty(value, "toCreateMessageBody") &&
  Predicate.isFunction(value.toCreateMessageBody) &&
  Predicate.hasProperty(value, "build") &&
  Predicate.isFunction(value.build);

interface NormalizedMessagePayload {
  readonly body: CreateMessageBody;
  readonly files: Option.Option<ReadonlyArray<UploadFile>>;
}

const applyAllowedMentions = (
  body: CreateMessageBody,
  policy: AllowedMentionsPolicy,
): CreateMessageBody =>
  Option.match(resolveAllowedMentions(policy), {
    onNone: () => body,
    onSome: (fallback) =>
      body.allowedMentions === undefined ? { ...body, allowedMentions: fallback } : body,
  });

const normalizeMessagePayload = (
  payload: PrefixMessagePayload,
  policy: AllowedMentionsPolicy,
  explicitFiles?: ReadonlyArray<UploadFile>,
): NormalizedMessagePayload => {
  if (Predicate.isString(payload)) {
    return {
      body: applyAllowedMentions({ content: payload }, policy),
      files: Option.fromUndefinedOr(explicitFiles).pipe(Option.filter(Arr.isReadonlyArrayNonEmpty)),
    };
  }

  if (isBuildablePayload(payload)) {
    const builderFiles = payload.build().files;

    const files = Option.fromUndefinedOr(explicitFiles).pipe(
      Option.filter(Arr.isReadonlyArrayNonEmpty),
      Option.orElse(() =>
        Option.some(builderFiles).pipe(Option.filter(Arr.isReadonlyArrayNonEmpty)),
      ),
    );

    return {
      body: applyAllowedMentions(payload.toCreateMessageBody(), policy),
      files,
    };
  }

  return {
    body: applyAllowedMentions(payload, policy),
    files: Option.fromUndefinedOr(explicitFiles).pipe(Option.filter(Arr.isReadonlyArrayNonEmpty)),
  };
};

const mergeUploadFiles = (
  autoFiles: ReadonlyArray<UploadFile> | undefined,
  callerFiles: ReadonlyArray<UploadFile> | undefined,
): ReadonlyArray<UploadFile> | undefined => {
  const combined = [...(autoFiles ?? []), ...(callerFiles ?? [])];

  return combined.length > 0 ? combined : undefined;
};

const serializeUiForPrefix = (
  node: UiSerializable,
): Effect.Effect<SerializedUiPayload, UiValidationError> => {
  const serializer = node[UiSerializeSymbol];

  const serializeEffect =
    serializer !== undefined
      ? serializer.toMessage
      : (() => {
          const fallback = getDefaultUiSerializer();

          return fallback !== undefined && fallback.isSupported(node)
            ? fallback.toMessage(node)
            : Effect.fail(
                new UiValidationError({
                  code: "BUILDER_VALIDATION",
                  path: "root",
                  limit: Option.none(),
                  actual: Option.none(),
                  message: "Expected a Conducord UI element created with conducord/ui.",
                }),
              );
        })();

  return serializeEffect.pipe(
    Effect.withSpan("conducord.ui.serialize", {
      attributes: {
        "conducord.ui.operation": "prefix.replyUi",
      },
    }),
  );
};

const serializedUiToCreateBody = (serialized: SerializedUiPayload): CreateMessageBody => {
  const body: Types.Mutable<CreateMessageBody> = {};

  if (serialized.content !== undefined) {
    body.content = serialized.content;
  }

  if (serialized.embeds !== undefined) {
    body.embeds = serialized.embeds;
  }

  if (serialized.components.length > 0) {
    body.components = serialized.components;
  }

  if (serialized.tts !== undefined) {
    body.tts = serialized.tts;
  }

  if (serialized.allowedMentions !== undefined) {
    body.allowedMentions = serialized.allowedMentions;
  }

  if (serialized.poll !== undefined) {
    body.poll = serialized.poll;
  }

  if (serialized.flags !== undefined) {
    const nonEphemeralFlags = serialized.flags.remove("Ephemeral");

    if (nonEphemeralFlags.bits > 0n) {
      body.flags = nonEphemeralFlags;
    }
  }

  return body;
};

const toResponderError =
  (operation: PrefixResponderOperation) =>
  (error: { readonly message: string }): PrefixResponderError =>
    new PrefixResponderError({
      operation,
      reason: error.message,
    });

const buildPrefixResponder = (
  message: PrefixMessage,
  rest: Effect.Success<typeof DiscordRest>,
  policy: AllowedMentionsPolicy,
): PrefixResponderService => {
  const sendMessage = (
    operation: PrefixResponderOperation,
    normalized: NormalizedMessagePayload,
  ): Effect.Effect<Message, PrefixResponderError> =>
    Option.match(normalized.files, {
      onNone: () =>
        rest.messages.create({
          channelId: message.channelId,
          body: normalized.body,
        }),
      onSome: (files) =>
        rest.messages.create({
          channelId: message.channelId,
          body: normalized.body,
          files,
        }),
    }).pipe(Effect.mapError(toResponderError(operation)));

  const buildReplyReference = (options?: PrefixReplyOptions): MessageReference => {
    const reference: Types.Mutable<MessageReference> = {
      messageId: message.id,
      channelId: message.channelId,
    };

    if (options?.failIfNotExists !== undefined) {
      reference.failIfNotExists = options.failIfNotExists;
    }

    return reference;
  };

  const replyWithOperation = (
    operation: PrefixResponderOperation,
    payload: PrefixMessagePayload,
    options?: PrefixReplyOptions,
  ): Effect.Effect<Message, PrefixResponderError> => {
    const normalized = normalizeMessagePayload(payload, policy, options?.files);

    const body: CreateMessageBody = {
      ...normalized.body,
      messageReference: normalized.body.messageReference ?? buildReplyReference(options),
    };

    return sendMessage(operation, { body, files: normalized.files });
  };

  return {
    reply: (payload, options) => replyWithOperation("reply", payload, options),

    replyUi: (node, options) =>
      Effect.gen(function* () {
        const serialized = yield* serializeUiForPrefix(node);
        const body = serializedUiToCreateBody(serialized);
        const files = mergeUploadFiles(serialized.files, options?.files);
        const replyOptions: Types.Mutable<PrefixReplyOptions> = {};

        if (options?.failIfNotExists !== undefined) {
          replyOptions.failIfNotExists = options.failIfNotExists;
        }

        if (files !== undefined) {
          replyOptions.files = files;
        }

        return yield* replyWithOperation("replyUi", body, replyOptions);
      }),

    send: (payload, options) => {
      const normalized = normalizeMessagePayload(payload, policy, options?.files);

      return sendMessage("send", normalized);
    },

    react: (emoji) =>
      rest.messages
        .addReaction({
          channelId: message.channelId,
          messageId: message.id,
          emoji,
        })
        .pipe(Effect.mapError(toResponderError("react"))),
  };
};

export class PrefixResponder extends Context.Service<PrefixResponder, PrefixResponderService>()(
  "conducord/PrefixResponder",
) {
  static readonly make = buildPrefixResponder;

  static readonly reply = (
    payload: PrefixMessagePayload,
    options?: PrefixReplyOptions,
  ): Effect.Effect<Message, PrefixResponderError, PrefixResponder> =>
    Effect.flatMap(PrefixResponder, (responder) => responder.reply(payload, options));

  static readonly replyUi = (
    node: UiSerializable,
    options?: PrefixReplyOptions,
  ): Effect.Effect<Message, PrefixResponderError | UiValidationError, PrefixResponder> =>
    Effect.flatMap(PrefixResponder, (responder) => responder.replyUi(node, options));

  static readonly send = (
    payload: PrefixMessagePayload,
    options?: PrefixSendOptions,
  ): Effect.Effect<Message, PrefixResponderError, PrefixResponder> =>
    Effect.flatMap(PrefixResponder, (responder) => responder.send(payload, options));

  static readonly react = (
    emoji: ReactionEmoji,
  ): Effect.Effect<void, PrefixResponderError, PrefixResponder> =>
    Effect.flatMap(PrefixResponder, (responder) => responder.react(emoji));
}
