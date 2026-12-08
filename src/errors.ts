import { Data } from "effect";

export type UiValidationErrorCode =
  | "MAX_ACTION_ROWS"
  | "MAX_BUTTONS_PER_ROW"
  | "MIXED_ROW_CHILDREN"
  | "MAX_V2_COMPONENTS"
  | "DUPLICATE_CUSTOM_ID"
  | "BUILDER_VALIDATION";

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

export class UiValidationError extends Data.TaggedError("UiValidationError")<{
  readonly code: UiValidationErrorCode;
  readonly path: string;
  readonly limit?: number;
  readonly actual?: number;
  readonly message: string;
}> {}

export class AckPolicyViolationError extends Data.TaggedError("AckPolicyViolationError")<{
  readonly trigger: string;
  readonly policy: string;
  readonly reason: string;
}> {}

export class ResponderError extends Data.TaggedError("ResponderError")<{
  readonly operation: "reply" | "modal" | "update" | "editReply" | "followup";
  readonly reason: string;
}> {}
