import { Data, type Option, Schema } from "effect";

export const CacheStoreOperation = Schema.Literals([
  "get",
  "set",
  "setIfNewer",
  "delete",
  "invalidateTag",
  "captureFence",
]);

export type CacheStoreOperation = typeof CacheStoreOperation.Type;

export const CacheCodecDirection = Schema.Literals(["encode", "decode"]);

export type CacheCodecDirection = typeof CacheCodecDirection.Type;

export class CacheStoreError extends Data.TaggedError("CacheStoreError")<{
  readonly operation: CacheStoreOperation;
  readonly key: Option.Option<string>;
  readonly reason: string;
}> {}

export class CacheCodecError extends Data.TaggedError("CacheCodecError")<{
  readonly cacheName: string;
  readonly key: string;
  readonly direction: CacheCodecDirection;
  readonly reason: string;
}> {}
