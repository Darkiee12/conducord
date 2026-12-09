import { Context, Data, Match, Option, Predicate, type Effect } from "effect";
import { isMessageBuilder, type MessageBuilder } from "effecord/builders";
import type {
  FollowupEditInput,
  FollowupEditOptions,
  FollowupSendInput,
  FollowupSendOptions,
  InteractionResponseInput,
  InteractionResponseMessageOptions,
  ModalInput,
} from "effecord/interactions";
import type { AllowedMentions } from "effecord/model/message";
import type { UploadFile } from "effecord/rest";
import type { AckPolicyViolationError, ResponderError } from "#errors";

export const DEFAULT_ALLOWED_MENTIONS: AllowedMentions = { parse: [] };

export type AllowedMentionsPolicy = Data.TaggedEnum<{
  readonly None: {};
  readonly Unrestricted: {};
  readonly Custom: { readonly allowedMentions: AllowedMentions };
}>;

export const AllowedMentionsPolicy = Data.taggedEnum<AllowedMentionsPolicy>();

export type RenderableMessageOptions = InteractionResponseMessageOptions;

export type RenderableMessagePayload = InteractionResponseInput;

const resolveAllowedMentions = (policy: AllowedMentionsPolicy): Option.Option<AllowedMentions> =>
  Match.valueTags(policy, {
    None: () => Option.some(DEFAULT_ALLOWED_MENTIONS),
    Unrestricted: () => Option.none(),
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

export const normalizeResponsePayload = (
  payload: InteractionResponseInput,
  policy: AllowedMentionsPolicy,
  skipEmpty = false,
): InteractionResponseInput =>
  Option.match(resolveAllowedMentions(policy), {
    onNone: () => payload,
    onSome: (fallback) => {
      if (Predicate.isString(payload)) {
        return { content: payload, allowedMentions: fallback };
      }

      if (isMessageBuilder(payload)) {
        return normalizeBuilder(payload, fallback);
      }

      if (skipEmpty && Object.keys(payload).length === 0) {
        return payload;
      }

      return withFallbackMentions(payload, fallback);
    },
  });

export const normalizeFollowupEditPayload = (
  payload: FollowupEditInput,
  policy: AllowedMentionsPolicy,
): FollowupEditInput =>
  Option.match(resolveAllowedMentions(policy), {
    onNone: () => payload,
    onSome: (fallback) => {
      if (Predicate.isString(payload)) {
        return { content: payload, allowedMentions: fallback };
      }

      if (isMessageBuilder(payload)) {
        return normalizeBuilder(payload, fallback);
      }

      return withFallbackMentions(payload, fallback);
    },
  });

export const normalizeFollowupSendPayload = (
  payload: FollowupSendInput,
  policy: AllowedMentionsPolicy,
): FollowupSendInput =>
  Option.match(resolveAllowedMentions(policy), {
    onNone: () => payload,
    onSome: (fallback) => {
      if (Predicate.isString(payload)) {
        return { content: payload, allowedMentions: fallback };
      }

      if (isMessageBuilder(payload)) {
        return normalizeBuilder(payload, fallback);
      }

      return withFallbackMentions(payload, fallback);
    },
  });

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
  ) => Effect.Effect<void, ResponderError>;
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
  ) => Effect.Effect<void, ResponderError>;
}

export class InitialResponder extends Context.Service<InitialResponder, InitialResponderService>()(
  "conducord/InitialResponder",
) {}

export class DeferredResponder extends Context.Service<
  DeferredResponder,
  DeferredResponderService
>()("conducord/DeferredResponder") {}

export class UpdateResponder extends Context.Service<UpdateResponder, UpdateResponderService>()(
  "conducord/UpdateResponder",
) {}

export class FollowupResponder extends Context.Service<
  FollowupResponder,
  FollowupResponderService
>()("conducord/FollowupResponder") {}
