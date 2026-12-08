import { Context, type Effect } from "effect";
import type {
  FollowupEditInput,
  FollowupSendInput,
  InteractionResponseInput,
  ModalInput,
} from "effecord/interactions";
import type { AckPolicyViolationError, ResponderError } from "../errors";

export type RenderableMessagePayload = InteractionResponseInput;

export interface InitialResponderService {
  readonly reply: (
    payload: RenderableMessagePayload,
  ) => Effect.Effect<void, AckPolicyViolationError>;
  readonly modal: (payload: ModalInput) => Effect.Effect<void, AckPolicyViolationError>;
}

export interface DeferredResponderService {
  readonly editReply: (payload: FollowupEditInput) => Effect.Effect<void, ResponderError>;
}

export interface UpdateResponderService {
  readonly update: (
    payload: RenderableMessagePayload,
  ) => Effect.Effect<void, AckPolicyViolationError>;
}

export interface FollowupResponderService {
  readonly followup: (payload: FollowupSendInput) => Effect.Effect<void, ResponderError>;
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
