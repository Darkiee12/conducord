export type RedisRateLimitReply = string | number | boolean | null | void;

export type RedisRateLimitEvalReply = RedisRateLimitReply | ReadonlyArray<RedisRateLimitReply>;

export interface RedisRateLimitClient {
  readonly incr: (key: string) => Promise<number>;
  readonly pexpire: (key: string, milliseconds: number) => Promise<RedisRateLimitReply>;
  readonly pttl: (key: string) => Promise<number>;
  readonly get: (key: string) => Promise<string | number | null>;
  readonly del: (key: string) => Promise<RedisRateLimitReply>;
  readonly eval?: (
    script: string,
    numKeys: number,
    ...args: ReadonlyArray<string>
  ) => Promise<unknown>;
  readonly scan?: (
    cursor: string,
    match: string,
    count?: number,
  ) => Promise<readonly [nextCursor: string, keys: ReadonlyArray<string>]>;
  readonly unlink?: (...keys: ReadonlyArray<string>) => Promise<RedisRateLimitReply>;
}
