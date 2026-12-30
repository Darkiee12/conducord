export type RedisCommandReply = string | number | boolean | null | void;

export interface RedisCacheClient {
  readonly get: (key: string) => Promise<string | null>;
  readonly set: (
    key: string,
    value: string,
    pxOption?: "PX",
    ttlMs?: number,
  ) => Promise<RedisCommandReply>;
  readonly del: (...keys: ReadonlyArray<string>) => Promise<RedisCommandReply>;
  readonly mget?: (...keys: ReadonlyArray<string>) => Promise<ReadonlyArray<string | null>>;
  readonly incr?: (key: string) => Promise<number>;
  readonly eval?: (
    script: string,
    numKeys: number,
    ...args: ReadonlyArray<string | number>
  ) => Promise<unknown>;
}
