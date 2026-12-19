import type { Effect } from "effect";
import type { InteractionResponseMessageOptions } from "effecord/interactions";
import type {
  Embed,
  MessageBitSet,
  MessageComponent,
  PollCreateRequest,
} from "effecord/model/message";
import type { InteractionModalCallbackData, PartialAttachment, UploadFile } from "effecord/rest";
import type { UiValidationError } from "#errors";

export const UiSerializeSymbol: unique symbol = Symbol("conducord/UiSerialize");

export interface UiSerializeRuntimeOptions {
  readonly skipComponentValidation?: boolean;
}

export interface SerializedUiPayload extends Omit<InteractionResponseMessageOptions, "embeds"> {
  readonly embeds?: ReadonlyArray<Embed>;
  readonly components: ReadonlyArray<MessageComponent>;
  readonly componentsV2: boolean;
  readonly flags?: MessageBitSet;
  readonly files?: ReadonlyArray<UploadFile>;
  readonly poll?: PollCreateRequest;
  readonly attachments?: ReadonlyArray<PartialAttachment>;
}

export interface UiSerializerHandle {
  readonly toMessage: Effect.Effect<SerializedUiPayload, UiValidationError>;
  readonly toMessageWith?: (
    options?: UiSerializeRuntimeOptions,
  ) => Effect.Effect<SerializedUiPayload, UiValidationError>;
  readonly toModal: Effect.Effect<InteractionModalCallbackData, UiValidationError>;
  readonly toModalWith?: (
    options?: UiSerializeRuntimeOptions,
  ) => Effect.Effect<InteractionModalCallbackData, UiValidationError>;
}

export interface UiSerializable {
  readonly _tag: string;
  readonly [UiSerializeSymbol]?: UiSerializerHandle;
}

export interface DefaultUiSerializer {
  readonly isSupported: (node: UiSerializable) => boolean;
  readonly toMessage: (
    node: UiSerializable,
    options?: UiSerializeRuntimeOptions,
  ) => Effect.Effect<SerializedUiPayload, UiValidationError>;
  readonly toModal: (
    node: UiSerializable,
    options?: UiSerializeRuntimeOptions,
  ) => Effect.Effect<InteractionModalCallbackData, UiValidationError>;
}

let registeredDefaultUiSerializer: DefaultUiSerializer | undefined = undefined;

export const registerDefaultUiSerializer = (serializer: DefaultUiSerializer): void => {
  registeredDefaultUiSerializer = serializer;
};

export const getDefaultUiSerializer = (): DefaultUiSerializer | undefined =>
  registeredDefaultUiSerializer;

export declare const ModalFieldKindBrand: unique symbol;

export type ModalFieldKind =
  | "text"
  | "stringSelect"
  | "userSelect"
  | "roleSelect"
  | "channelSelect"
  | "mentionableSelect"
  | "fileUpload"
  | "radio"
  | "checkboxGroup"
  | "checkbox"
  | "colorPicker";

export type ModalFieldHandle<
  Key extends string = string,
  Kind extends ModalFieldKind = ModalFieldKind,
> = Key & {
  readonly [ModalFieldKindBrand]: Kind;
};
