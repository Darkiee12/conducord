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
    matchToken: "MATCH",
    match: string,
    countToken: "COUNT",
    count: number,
  ) => Promise<unknown>;
  readonly unlink?: (...keys: ReadonlyArray<string>) => Promise<RedisRateLimitReply>;
}

export interface NodeRedisRateLimitLike {
  readonly incr: (key: string) => Promise<number>;
  readonly pExpire: (key: string, milliseconds: number) => Promise<RedisRateLimitReply>;
  readonly pTTL: (key: string) => Promise<number>;
  readonly get: (key: string) => Promise<string | number | null>;
  readonly del: (keys: string | Array<string>) => Promise<RedisRateLimitReply>;
  readonly eval?: (
    script: string,
    options: {
      readonly keys: Array<string>;
      readonly arguments: Array<string>;
    },
  ) => Promise<unknown>;
  readonly scan?: (
    cursor: string,
    options?: {
      readonly MATCH?: string;
      readonly COUNT?: number;
    },
  ) => Promise<{
    readonly cursor: string | number;
    readonly keys: ReadonlyArray<string>;
  }>;
  readonly unlink?: (keys: string | Array<string>) => Promise<RedisRateLimitReply>;
}

export interface BunRedisRateLimitLike {
  readonly incr: (key: string) => Promise<number>;
  readonly pexpire: (key: string, milliseconds: number) => Promise<RedisRateLimitReply>;
  readonly pttl: (key: string) => Promise<number>;
  readonly get: (key: string) => Promise<string | number | null>;
  readonly del: (...keys: Array<string>) => Promise<RedisRateLimitReply>;
  readonly eval?: (
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ) => Promise<unknown>;
  readonly send?: (command: string, args: Array<string>) => Promise<unknown>;
  readonly scan?: (cursor: string | number, ...options: Array<string | number>) => Promise<unknown>;
  readonly unlink?: (...keys: Array<string>) => Promise<RedisRateLimitReply>;
}

interface MutableRedisRateLimitClient {
  incr: RedisRateLimitClient["incr"];
  pexpire: RedisRateLimitClient["pexpire"];
  pttl: RedisRateLimitClient["pttl"];
  get: RedisRateLimitClient["get"];
  del: RedisRateLimitClient["del"];
  eval?: NonNullable<RedisRateLimitClient["eval"]>;
  scan?: NonNullable<RedisRateLimitClient["scan"]>;
  unlink?: NonNullable<RedisRateLimitClient["unlink"]>;
}

export const fromNodeRedisRateLimitClient = (
  client: NodeRedisRateLimitLike,
): RedisRateLimitClient => {
  const evalFn = client.eval;
  const scanFn = client.scan;
  const unlinkFn = client.unlink;

  const adapted: MutableRedisRateLimitClient = {
    incr: (key) => client.incr(key),
    pexpire: (key, milliseconds) => client.pExpire(key, milliseconds),
    pttl: (key) => client.pTTL(key),
    get: (key) => client.get(key),
    del: (key) => client.del(key),
  };

  if (evalFn !== undefined) {
    adapted.eval = (script, numKeys, ...args) =>
      evalFn.call(client, script, {
        keys: args.slice(0, numKeys),
        arguments: args.slice(numKeys),
      });
  }

  if (scanFn !== undefined) {
    adapted.scan = async (cursor, _matchToken, match, _countToken, count) => {
      const page = await scanFn.call(client, cursor, {
        MATCH: match,
        COUNT: count,
      });

      return [String(page.cursor), page.keys];
    };
  }

  if (unlinkFn !== undefined) {
    adapted.unlink = (...keys) =>
      keys.length === 0 ? Promise.resolve(0) : unlinkFn.call(client, [...keys]);
  }

  return adapted;
};

export const fromBunRedisRateLimitClient = (
  client: BunRedisRateLimitLike,
): RedisRateLimitClient => {
  const evalFn = client.eval;
  const sendFn = client.send;
  const scanFn = client.scan;
  const unlinkFn = client.unlink;

  const adapted: MutableRedisRateLimitClient = {
    incr: (key) => client.incr(key),
    pexpire: (key, milliseconds) => client.pexpire(key, milliseconds),
    pttl: (key) => client.pttl(key),
    get: (key) => client.get(key),
    del: (key) => client.del(key),
  };

  if (evalFn !== undefined) {
    adapted.eval = (script, numKeys, ...args) => evalFn.call(client, script, numKeys, ...args);
  } else if (sendFn !== undefined) {
    adapted.eval = (script, numKeys, ...args) =>
      sendFn.call(client, "EVAL", [script, String(numKeys), ...args]);
  }

  if (scanFn !== undefined) {
    adapted.scan = (cursor, matchToken, match, countToken, count) =>
      scanFn.call(client, cursor, matchToken, match, countToken, count);
  }

  if (unlinkFn !== undefined) {
    adapted.unlink = (...keys) =>
      keys.length === 0 ? Promise.resolve(0) : unlinkFn.call(client, ...keys);
  }

  return adapted;
};
