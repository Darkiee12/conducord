import { Data, Option, Predicate, Schema } from "effect";

export const UiValidationErrorCode = Schema.Literals([
  "MAX_ACTION_ROWS",
  "MAX_BUTTONS_PER_ROW",
  "MIXED_ROW_CHILDREN",
  "MAX_V2_COMPONENTS",
  "DUPLICATE_CUSTOM_ID",
  "BUILDER_VALIDATION",
  "V2_INCOMPATIBLE_FIELDS",
  "INVALID_NESTING",
  "INVALID_TEXT_CHILD",
  "POLL_NOT_ALLOWED_ON_EDIT",
  "DUPLICATE_OPTION_VALUE",
  "DUPLICATE_FILE_NAME",
  "MAX_FILES_EXCEEDED",
]);

export type UiValidationErrorCode = typeof UiValidationErrorCode.Type;

export const ResponderOperation = Schema.Literals([
  "reply",
  "modal",
  "update",
  "editReply",
  "deleteReply",
  "getOriginal",
  "followup",
  "editFollowup",
  "deleteFollowup",
  "getFollowup",
]);

export type ResponderOperation = typeof ResponderOperation.Type;

export class CustomIdOverflowError extends Data.TaggedError("CustomIdOverflowError")<{
  readonly routeKey: string;
  readonly actualLength: number;
  readonly maxLength: 100;
}> {}

export class CustomIdDecodeError extends Data.TaggedError("CustomIdDecodeError")<{
  readonly raw: string;
  readonly reason: string;
}> {}

export class RouteNotFoundError extends Data.TaggedError("RouteNotFoundError")<{
  readonly routeKey: string;
}> {}

export class RouteCollisionError extends Data.TaggedError("RouteCollisionError")<{
  readonly routeKey: string;
  readonly paths: ReadonlyArray<string>;
}> {}

export class PluginCollisionError extends Data.TaggedError("PluginCollisionError")<{
  readonly pluginName: string;
  readonly message: string;
}> {}

export class CommandHierarchyError extends Data.TaggedError("CommandHierarchyError")<{
  readonly path: string;
  readonly reason: string;
}> {}

export type GuardErrorCode =
  | "GUILD_ONLY"
  | "GUILD_NOT_ALLOWED"
  | "DM_ONLY"
  | "MISSING_PERMISSIONS"
  | "MISSING_ROLES"
  | "OWNERS_ONLY"
  | "RATE_LIMITED"
  | (string & {});

export class GuardError extends Data.TaggedError("GuardError")<{
  readonly code: GuardErrorCode;
  readonly message: string;
  readonly retryAfterMs: Option.Option<number>;
}> {
  static readonly is = (value: unknown): value is GuardError =>
    value instanceof GuardError || Predicate.isTagged(value, "GuardError");
}

export class StaleInteractionError extends Data.TaggedError("StaleInteractionError")<{
  readonly routeKey: string;
  readonly expected: string;
  readonly actual: string;
  readonly reason: string;
}> {}

export class ModalFieldDecodeError extends Data.TaggedError("ModalFieldDecodeError")<{
  readonly field: string;
  readonly reason: string;
  readonly routeKey: string;
}> {
  static readonly is = (value: unknown): value is ModalFieldDecodeError =>
    value instanceof ModalFieldDecodeError || Predicate.isTagged(value, "ModalFieldDecodeError");
}

export class UiValidationError extends Data.TaggedError("UiValidationError")<{
  readonly code: UiValidationErrorCode;
  readonly path: string;
  readonly limit: Option.Option<number>;
  readonly actual: Option.Option<number>;
  readonly message: string;
}> {}

export class AckPolicyViolationError extends Data.TaggedError("AckPolicyViolationError")<{
  readonly trigger: string;
  readonly policy: string;
  readonly reason: string;
}> {}

export class ResponderError extends Data.TaggedError("ResponderError")<{
  readonly operation: ResponderOperation;
  readonly reason: string;
}> {}

export class CommandSyncEmptyError extends Data.TaggedError("CommandSyncEmptyError")<{
  readonly scope: string;
  readonly reason: string;
}> {}
