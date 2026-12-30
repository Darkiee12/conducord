import {
  Context,
  Data,
  Effect,
  Option,
  Predicate,
  Record as EffectRecord,
  type Types,
} from "effect";
import { isMessageBuilder, type MessageBuilder } from "effecord/builders";
import type {
  FollowupEditInput,
  FollowupEditOptions,
  FollowupSendInput,
  FollowupSendOptions,
  FollowupThreadOptions,
  InteractionResponseInput,
  InteractionResponseMessageOptions,
  InteractionResponseUpdateInput,
  InteractionResponseUpdateOptions,
  ModalInput,
} from "effecord/interactions";
import type { AllowedMentions, Message, MessageId } from "effecord/model/message";
import type { InteractionModalCallbackData, UploadFile } from "effecord/rest";
import { UiValidationError, type AckPolicyViolationError, type ResponderError } from "#errors";
import {
  getDefaultUiSerializer,
  UiSerializeSymbol,
  type DefaultUiSerializer,
  type SerializedUiPayload,
  type UiSerializable,
  type UiSerializerHandle,
} from "#bot/ui-protocol";

export const DEFAULT_ALLOWED_MENTIONS: AllowedMentions = { parse: [] };

export const ValidateUi = Context.Reference<boolean>("conducord/ValidateUi", {
  defaultValue: () => true,
});

export type AllowedMentionsPolicy = Data.TaggedEnum<{
  readonly None: {};
  readonly Unrestricted: {};
  readonly Custom: { readonly allowedMentions: AllowedMentions };
}>;

export const AllowedMentionsPolicy = Data.taggedEnum<AllowedMentionsPolicy>();

export type RenderableMessageOptions = InteractionResponseMessageOptions;

export type RenderableMessagePayload = InteractionResponseInput;

const NONE_ALLOWED_MENTIONS_OPTION: Option.Option<AllowedMentions> =
  Option.some(DEFAULT_ALLOWED_MENTIONS);

const resolveAllowedMentions = AllowedMentionsPolicy.$match({
  None: () => NONE_ALLOWED_MENTIONS_OPTION,
  Unrestricted: () => Option.none<AllowedMentions>(),
  Custom: ({ allowedMentions }) => Option.some(allowedMentions),
});

const withFallbackMentions = <T extends { readonly allowedMentions?: AllowedMentions | null }>(
  payload: T,
  fallback: AllowedMentions,
): T =>
  Predicate.isUndefined(payload.allowedMentions)
    ? { ...payload, allowedMentions: fallback }
    : payload;

const normalizeBuilder = (builder: MessageBuilder, fallback: AllowedMentions): MessageBuilder =>
  Predicate.isUndefined(builder.build().allowedMentions)
    ? builder.allowedMentions(fallback)
    : builder;

const normalizePayload = <T extends { readonly allowedMentions?: AllowedMentions | null }>(
  payload: string | MessageBuilder | T,
  policy: AllowedMentionsPolicy,
  skipEmpty = false,
):
  | string
  | MessageBuilder
  | T
  | { readonly content: string; readonly allowedMentions: AllowedMentions } => {
  const resolved = resolveAllowedMentions(policy);

  if (Option.isNone(resolved)) {
    return payload;
  }

  const fallback = resolved.value;

  if (Predicate.isString(payload)) {
    return { content: payload, allowedMentions: fallback };
  }

  if (isMessageBuilder(payload)) {
    return normalizeBuilder(payload, fallback);
  }

  if (
    skipEmpty &&
    Predicate.isObject(payload) &&
    EffectRecord.isEmptyRecord<string, unknown>(payload)
  ) {
    return payload;
  }

  return withFallbackMentions(payload, fallback);
};

export const normalizeResponsePayload = (
  payload: InteractionResponseInput,
  policy: AllowedMentionsPolicy,
  skipEmpty = false,
): InteractionResponseInput => normalizePayload(payload, policy, skipEmpty);

const stripPollForUpdate = (
  options: InteractionResponseMessageOptions,
): InteractionResponseUpdateOptions => {
  const { poll: _poll, ...rest } = options;

  return rest;
};

export const normalizeUpdatePayload = (
  payload: InteractionResponseInput,
  policy: AllowedMentionsPolicy,
  skipEmpty = false,
): InteractionResponseUpdateInput => {
  if (Predicate.isString(payload) || isMessageBuilder(payload)) {
    return normalizePayload<InteractionResponseUpdateOptions>(payload, policy, skipEmpty);
  }

  return normalizePayload<InteractionResponseUpdateOptions>(
    stripPollForUpdate(payload),
    policy,
    skipEmpty,
  );
};

export const normalizeFollowupEditPayload = (
  payload: FollowupEditInput,
  policy: AllowedMentionsPolicy,
): FollowupEditInput => normalizePayload(payload, policy);

export const normalizeFollowupSendPayload = (
  payload: FollowupSendInput,
  policy: AllowedMentionsPolicy,
): FollowupSendInput => normalizePayload(payload, policy);

const SKIP_VALIDATION_OPTIONS = { skipComponentValidation: true } as const;

type ResolvedUiSerializer = Data.TaggedEnum<{
  readonly Handle: { readonly handle: UiSerializerHandle };
  readonly Default: {
    readonly serializer: DefaultUiSerializer;
    readonly node: UiSerializable;
  };
  readonly Missing: {};
}>;

const ResolvedUiSerializer = Data.taggedEnum<ResolvedUiSerializer>();

const resolveUiSerializer = (node: UiSerializable): ResolvedUiSerializer => {
  const handle = node[UiSerializeSymbol];

  if (handle !== undefined) {
    return ResolvedUiSerializer.Handle({ handle });
  }

  const fallback = getDefaultUiSerializer();

  if (fallback !== undefined && fallback.isSupported(node)) {
    return ResolvedUiSerializer.Default({ serializer: fallback, node });
  }

  return ResolvedUiSerializer.Missing();
};

const withValidateUi = <A>(
  validated: () => Effect.Effect<A, UiValidationError>,
  unvalidated: () => Effect.Effect<A, UiValidationError>,
): Effect.Effect<A, UiValidationError> =>
  Effect.flatMap(ValidateUi, (validateUi) => (validateUi ? validated() : unvalidated()));

const makeMissingUiElementError = (expectedLabel: string): UiValidationError =>
  new UiValidationError({
    code: "BUILDER_VALIDATION",
    path: "root",
    limit: Option.none(),
    actual: Option.none(),
    message: `Expected a Conducord ${expectedLabel} element created with conducord/ui.`,
  });

const isTaggedObject = (value: unknown): value is { readonly _tag: string } =>
  Predicate.isObject(value) &&
  Predicate.hasProperty(value, "_tag") &&
  Predicate.isString(value._tag);

export const isUiSerializable = (value: unknown): value is UiSerializable =>
  isTaggedObject(value) && !ResolvedUiSerializer.$is("Missing")(resolveUiSerializer(value));

export const serializeUiMessageForResponder = (
  node: UiSerializable,
  operation: string,
): Effect.Effect<SerializedUiPayload, UiValidationError> =>
  ResolvedUiSerializer.$match(resolveUiSerializer(node), {
    Handle: ({ handle }) => {
      const toMessageWith = handle.toMessageWith;

      return toMessageWith !== undefined
        ? withValidateUi(
            () => handle.toMessage,
            () => toMessageWith(SKIP_VALIDATION_OPTIONS),
          )
        : handle.toMessage;
    },
    Default: ({ serializer, node: target }) =>
      withValidateUi(
        () => serializer.toMessage(target),
        () => serializer.toMessage(target, SKIP_VALIDATION_OPTIONS),
      ),
    Missing: () => Effect.fail(makeMissingUiElementError("UI")),
  }).pipe(
    Effect.withSpan("conducord.ui.serialize", {
      attributes: {
        "conducord.ui.operation": operation,
      },
    }),
  );

const serializeUiModalForResponder = (
  node: UiSerializable,
): Effect.Effect<InteractionModalCallbackData, UiValidationError> =>
  ResolvedUiSerializer.$match(resolveUiSerializer(node), {
    Handle: ({ handle }) => {
      const toModalWith = handle.toModalWith;

      return toModalWith !== undefined
        ? withValidateUi(
            () => handle.toModal,
            () => toModalWith(SKIP_VALIDATION_OPTIONS),
          )
        : handle.toModal;
    },
    Default: ({ serializer, node: target }) =>
      withValidateUi(
        () => serializer.toModal(target),
        () => serializer.toModal(target, SKIP_VALIDATION_OPTIONS),
      ),
    Missing: () => Effect.fail(makeMissingUiElementError("Modal")),
  }).pipe(
    Effect.withSpan("conducord.ui.serialize", {
      attributes: {
        "conducord.ui.operation": "modal",
      },
    }),
  );

const rejectPollOnEdit = (
  serialized: SerializedUiPayload,
): Effect.Effect<SerializedUiPayload, UiValidationError> =>
  Predicate.isNotUndefined(serialized.poll)
    ? Effect.fail(
        new UiValidationError({
          code: "POLL_NOT_ALLOWED_ON_EDIT",
          path: "root.Poll",
          limit: Option.none(),
          actual: Option.none(),
          message:
            "Discord does not allow adding or modifying polls when editing or updating a message.",
        }),
      )
    : Effect.succeed(serialized);

const isUploadFileArray = (
  value: ReadonlyArray<UploadFile> | FollowupEditOptions,
): value is ReadonlyArray<UploadFile> => Array.isArray(value);

const mergeFollowupFiles = (
  autoFiles: ReadonlyArray<UploadFile> | undefined,
  callerFiles: ReadonlyArray<UploadFile> | undefined,
): ReadonlyArray<UploadFile> | undefined => {
  if (Predicate.isUndefined(autoFiles) || autoFiles.length === 0) {
    return Predicate.isNotUndefined(callerFiles) && callerFiles.length > 0
      ? callerFiles
      : undefined;
  }

  if (Predicate.isUndefined(callerFiles) || callerFiles.length === 0) {
    return autoFiles;
  }

  return [...autoFiles, ...callerFiles];
};

const mergeFollowupEditOptions = (
  autoFiles: ReadonlyArray<UploadFile> | undefined,
  options: ReadonlyArray<UploadFile> | FollowupEditOptions | undefined,
): ReadonlyArray<UploadFile> | FollowupEditOptions | undefined => {
  if (Predicate.isUndefined(options)) {
    return Predicate.isNotUndefined(autoFiles) && autoFiles.length > 0 ? autoFiles : undefined;
  }

  if (isUploadFileArray(options)) {
    return mergeFollowupFiles(autoFiles, options);
  }

  const merged = mergeFollowupFiles(autoFiles, options.files);

  return Predicate.isNotUndefined(merged) ? { ...options, files: merged } : options;
};

const toFollowupEditPayload = (serialized: SerializedUiPayload): FollowupEditInput => {
  const body: Types.Mutable<Exclude<FollowupEditInput, string | MessageBuilder>> = {
    components: serialized.components,
  };

  if (Predicate.isNotUndefined(serialized.content)) {
    body.content = serialized.content;
  }

  if (Predicate.isNotUndefined(serialized.embeds)) {
    body.embeds = serialized.embeds;
  }

  if (Predicate.isNotUndefined(serialized.allowedMentions)) {
    body.allowedMentions = serialized.allowedMentions;
  }

  if (Predicate.isNotUndefined(serialized.flags)) {
    body.flags = serialized.flags;
  }

  if (Predicate.isNotUndefined(serialized.attachments)) {
    body.attachments = serialized.attachments;
  }

  return body;
};

const toFollowupSendPayload = (serialized: SerializedUiPayload): FollowupSendInput => {
  const body: Types.Mutable<Exclude<FollowupSendInput, string | MessageBuilder>> = {
    components: serialized.components,
  };

  if (Predicate.isNotUndefined(serialized.content)) {
    body.content = serialized.content;
  }

  if (Predicate.isNotUndefined(serialized.embeds)) {
    body.embeds = serialized.embeds;
  }

  if (Predicate.isNotUndefined(serialized.tts)) {
    body.tts = serialized.tts;
  }

  if (Predicate.isNotUndefined(serialized.allowedMentions)) {
    body.allowedMentions = serialized.allowedMentions;
  }

  if (Predicate.isNotUndefined(serialized.flags)) {
    body.flags = serialized.flags;
  }

  if (Predicate.isNotUndefined(serialized.poll)) {
    body.poll = serialized.poll;
  }

  return body;
};

export interface InitialResponderService {
  readonly reply: (
    payload: RenderableMessagePayload,
  ) => Effect.Effect<void, AckPolicyViolationError>;
  readonly modal: (payload: ModalInput) => Effect.Effect<void, AckPolicyViolationError>;
}

export interface DeferredResponderService {
  readonly editReply: (
    payload: FollowupEditInput,
    options?: ReadonlyArray<UploadFile> | FollowupEditOptions,
  ) => Effect.Effect<Message, ResponderError>;
  readonly deleteReply: Effect.Effect<void, ResponderError>;
  readonly getOriginal: (options?: FollowupThreadOptions) => Effect.Effect<Message, ResponderError>;
}

export interface UpdateResponderService {
  readonly update: (
    payload: RenderableMessagePayload,
  ) => Effect.Effect<void, AckPolicyViolationError>;
}

export interface FollowupResponderService {
  readonly followup: (
    payload: FollowupSendInput,
    options?: FollowupSendOptions,
  ) => Effect.Effect<Message, ResponderError>;
  readonly editFollowup: (
    messageId: MessageId,
    payload: FollowupEditInput,
    options?: ReadonlyArray<UploadFile> | FollowupEditOptions,
  ) => Effect.Effect<Message, ResponderError>;
  readonly deleteFollowup: (
    messageId: MessageId,
    options?: FollowupThreadOptions,
  ) => Effect.Effect<void, ResponderError>;
  readonly getFollowup: (
    messageId: MessageId,
    options?: FollowupThreadOptions,
  ) => Effect.Effect<Message, ResponderError>;
}

export class InitialResponder extends Context.Service<InitialResponder, InitialResponderService>()(
  "conducord/InitialResponder",
) {
  static readonly replyUi = (
    node: UiSerializable,
  ): Effect.Effect<void, AckPolicyViolationError | UiValidationError, InitialResponder> =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      const serialized = yield* serializeUiMessageForResponder(node, "reply");

      return yield* responder.reply(serialized);
    });

  static readonly modalUi = (
    node: UiSerializable,
  ): Effect.Effect<void, AckPolicyViolationError | UiValidationError, InitialResponder> =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      const modal = yield* serializeUiModalForResponder(node);

      return yield* responder.modal(modal);
    });
}

export class DeferredResponder extends Context.Service<
  DeferredResponder,
  DeferredResponderService
>()("conducord/DeferredResponder") {
  static readonly editReplyUi = (
    node: UiSerializable,
    options?: ReadonlyArray<UploadFile> | FollowupEditOptions,
  ): Effect.Effect<Message, ResponderError | UiValidationError, DeferredResponder> =>
    Effect.gen(function* () {
      const responder = yield* DeferredResponder;

      const serialized = yield* serializeUiMessageForResponder(node, "editReply").pipe(
        Effect.flatMap(rejectPollOnEdit),
      );

      const body = toFollowupEditPayload(serialized);
      const mergedOptions = mergeFollowupEditOptions(serialized.files, options);

      return yield* Predicate.isNotUndefined(mergedOptions)
        ? responder.editReply(body, mergedOptions)
        : responder.editReply(body);
    });
}

export class UpdateResponder extends Context.Service<UpdateResponder, UpdateResponderService>()(
  "conducord/UpdateResponder",
) {
  static readonly updateUi = (
    node: UiSerializable,
  ): Effect.Effect<void, AckPolicyViolationError | UiValidationError, UpdateResponder> =>
    Effect.gen(function* () {
      const responder = yield* UpdateResponder;

      const serialized = yield* serializeUiMessageForResponder(node, "update").pipe(
        Effect.flatMap(rejectPollOnEdit),
      );

      return yield* responder.update(serialized);
    });
}

export class FollowupResponder extends Context.Service<
  FollowupResponder,
  FollowupResponderService
>()("conducord/FollowupResponder") {
  static readonly followupUi = (
    node: UiSerializable,
    options?: FollowupSendOptions,
  ): Effect.Effect<Message, ResponderError | UiValidationError, FollowupResponder> =>
    Effect.gen(function* () {
      const responder = yield* FollowupResponder;
      const serialized = yield* serializeUiMessageForResponder(node, "followup");
      const body = toFollowupSendPayload(serialized);
      const mergedFiles = mergeFollowupFiles(serialized.files, options?.files);
      const mergedEphemeral = options?.ephemeral ?? serialized.ephemeral;

      const mergedOptions: Types.Mutable<FollowupSendOptions> = Predicate.isNotUndefined(options)
        ? { ...options }
        : {};

      if (Predicate.isNotUndefined(mergedFiles)) {
        mergedOptions.files = mergedFiles;
      }

      if (Predicate.isNotUndefined(mergedEphemeral)) {
        mergedOptions.ephemeral = mergedEphemeral;
      }

      const hasOptions = !EffectRecord.isEmptyRecord<string, unknown>(mergedOptions);

      return yield* hasOptions ? responder.followup(body, mergedOptions) : responder.followup(body);
    });

  static readonly editFollowupUi = (
    messageId: MessageId,
    node: UiSerializable,
    options?: ReadonlyArray<UploadFile> | FollowupEditOptions,
  ): Effect.Effect<Message, ResponderError | UiValidationError, FollowupResponder> =>
    Effect.gen(function* () {
      const responder = yield* FollowupResponder;

      const serialized = yield* serializeUiMessageForResponder(node, "editFollowup").pipe(
        Effect.flatMap(rejectPollOnEdit),
      );

      const body = toFollowupEditPayload(serialized);
      const mergedOptions = mergeFollowupEditOptions(serialized.files, options);

      return yield* Predicate.isNotUndefined(mergedOptions)
        ? responder.editFollowup(messageId, body, mergedOptions)
        : responder.editFollowup(messageId, body);
    });
}
