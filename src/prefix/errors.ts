import { Data, Option, Schema } from "effect";

export const PrefixResponderOperation = Schema.Literals(["reply", "replyUi", "send", "react"]);

export type PrefixResponderOperation = typeof PrefixResponderOperation.Type;

export class PrefixArgumentError extends Data.TaggedError("PrefixArgumentError")<{
  readonly commandName: string;
  readonly argName: string;
  readonly expected: string;
  readonly raw: Option.Option<string>;
  readonly reason: string;
}> {}

export class PrefixResponderError extends Data.TaggedError("PrefixResponderError")<{
  readonly operation: PrefixResponderOperation;
  readonly reason: string;
}> {}
