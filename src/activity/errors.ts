import { Data } from "effect";

export class ActivityNotEmbeddedError extends Data.TaggedError("ActivityNotEmbeddedError")<{
  readonly reason: string;
}> {}

export class ActivityTimeoutError extends Data.TaggedError("ActivityTimeoutError")<{
  readonly operation: string;
  readonly timeoutMs: number;
}> {}

export class ActivityRpcError extends Data.TaggedError("ActivityRpcError")<{
  readonly command: string;
  readonly code: number;
  readonly message: string;
}> {}

export class ActivityCloseError extends Data.TaggedError("ActivityCloseError")<{
  readonly code: number;
  readonly message: string;
}> {}

export class ActivityDecodeError extends Data.TaggedError("ActivityDecodeError")<{
  readonly command: string;
  readonly message: string;
  readonly cause: unknown;
}> {}

export type ActivityError =
  | ActivityNotEmbeddedError
  | ActivityTimeoutError
  | ActivityRpcError
  | ActivityCloseError
  | ActivityDecodeError;
