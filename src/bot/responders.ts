import { Context, Option, Predicate, type Effect } from "effect";
import { isMessageBuilder } from "effecord/builders";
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

export type RenderableMessageOptions = InteractionResponseMessageOptions;

export type RenderableMessagePayload = InteractionResponseInput;

const isEmptyObject = (value: InteractionResponseMessageOptions): boolean =>
  Object.keys(value).length === 0;

export const normalizeResponsePayload = (
  payload: InteractionResponseInput,
  defaultAllowedMentions: Option.Option<AllowedMentions>,
  skipEmpty = false,
): InteractionResponseInput => {
  if (Option.isNone(defaultAllowedMentions)) {
    return payload;
  }

  const fallback = defaultAllowedMentions.value;

  if (Predicate.isString(payload)) {
    return {
      content: payload,
      allowedMentions: fallback,
    };
  }

  if (isMessageBuilder(payload)) {
    const built = payload.build();

    return built.allowedMentions === undefined ? payload.allowedMentions(fallback) : payload;
  }

  if (skipEmpty && isEmptyObject(payload)) {
    return payload;
  }

  return payload.allowedMentions === undefined
    ? { ...payload, allowedMentions: fallback }
    : payload;
};

export const normalizeFollowupEditPayload = (
  payload: FollowupEditInput,
  defaultAllowedMentions: Option.Option<AllowedMentions>,
): FollowupEditInput => {
  if (Option.isNone(defaultAllowedMentions)) {
    return payload;
  }

  const fallback = defaultAllowedMentions.value;

  if (Predicate.isString(payload)) {
    return {
      content: payload,
      allowedMentions: fallback,
    };
  }

  if (isMessageBuilder(payload)) {
    const built = payload.build();

    return built.allowedMentions === undefined ? payload.allowedMentions(fallback) : payload;
  }

  return payload.allowedMentions === undefined
    ? { ...payload, allowedMentions: fallback }
    : payload;
};

export const normalizeFollowupSendPayload = (
  payload: FollowupSendInput,
  defaultAllowedMentions: Option.Option<AllowedMentions>,
): FollowupSendInput => {
  if (Option.isNone(defaultAllowedMentions)) {
    return payload;
  }

  const fallback = defaultAllowedMentions.value;

  if (Predicate.isString(payload)) {
    return {
      content: payload,
      allowedMentions: fallback,
    };
  }

  if (isMessageBuilder(payload)) {
    const built = payload.build();

    return built.allowedMentions === undefined ? payload.allowedMentions(fallback) : payload;
  }

  return payload.allowedMentions === undefined
    ? { ...payload, allowedMentions: fallback }
    : payload;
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
