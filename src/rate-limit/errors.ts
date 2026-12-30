import { Data, Schema } from "effect";

export const RateLimitStoreOperation = Schema.Literals([
  "consume",
  "peek",
  "reset",
  "refund",
  "purgePrefix",
]);

export type RateLimitStoreOperation = typeof RateLimitStoreOperation.Type;

export class RateLimitStoreError extends Data.TaggedError("RateLimitStoreError")<{
  readonly operation: RateLimitStoreOperation;
  readonly key: string;
  readonly reason: string;
}> {}
