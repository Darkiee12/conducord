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

export interface NodeRedisCacheLike {
  readonly get: (key: string) => Promise<string | null>;
  readonly set: (
    key: string,
    value: string,
    options?: { readonly PX?: number },
  ) => Promise<RedisCommandReply>;
  readonly del: (keys: string | Array<string>) => Promise<RedisCommandReply>;
  readonly mGet?: (keys: Array<string>) => Promise<ReadonlyArray<string | null>>;
  readonly incr?: (key: string) => Promise<number>;
  readonly eval?: (
    script: string,
    options: {
      readonly keys: Array<string>;
      readonly arguments: Array<string>;
    },
  ) => Promise<unknown>;
}

export interface BunRedisCacheLike {
  readonly get: (key: string) => Promise<string | null>;
  readonly set: {
    (key: string, value: string): Promise<RedisCommandReply>;
    (key: string, value: string, px: "PX", milliseconds: number): Promise<RedisCommandReply>;
  };
  readonly del: (...keys: Array<string>) => Promise<RedisCommandReply>;
  readonly mget?: (...keys: Array<string>) => Promise<ReadonlyArray<string | null>>;
  readonly incr?: (key: string) => Promise<number>;
  readonly eval?: (
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ) => Promise<unknown>;
  readonly send?: (command: string, args: Array<string>) => Promise<unknown>;
}

interface MutableRedisCacheClient {
  get: RedisCacheClient["get"];
  set: RedisCacheClient["set"];
  del: RedisCacheClient["del"];
  mget?: NonNullable<RedisCacheClient["mget"]>;
  incr?: NonNullable<RedisCacheClient["incr"]>;
  eval?: NonNullable<RedisCacheClient["eval"]>;
}

export const fromNodeRedisCacheClient = (client: NodeRedisCacheLike): RedisCacheClient => {
  const mgetFn = client.mGet;
  const incrFn = client.incr;
  const evalFn = client.eval;

  const adapted: MutableRedisCacheClient = {
    get: (key) => client.get(key),
    set: (key, value, pxOption, ttlMs) =>
      pxOption === "PX" && ttlMs !== undefined
        ? client.set(key, value, { PX: ttlMs })
        : client.set(key, value),
    del: (...keys) => (keys.length === 0 ? Promise.resolve(0) : client.del([...keys])),
  };

  if (mgetFn !== undefined) {
    adapted.mget = (...keys) =>
      keys.length === 0 ? Promise.resolve([]) : mgetFn.call(client, [...keys]);
  }

  if (incrFn !== undefined) {
    adapted.incr = (key) => incrFn.call(client, key);
  }

  if (evalFn !== undefined) {
    adapted.eval = (script, numKeys, ...args) => {
      const stringArgs = args.map((arg) => String(arg));

      return evalFn.call(client, script, {
        keys: stringArgs.slice(0, numKeys),
        arguments: stringArgs.slice(numKeys),
      });
    };
  }

  return adapted;
};

export const fromBunRedisCacheClient = (client: BunRedisCacheLike): RedisCacheClient => {
  const mgetFn = client.mget;
  const incrFn = client.incr;
  const evalFn = client.eval;
  const sendFn = client.send;

  const adapted: MutableRedisCacheClient = {
    get: (key) => client.get(key),
    set: (key, value, pxOption, ttlMs) =>
      pxOption === "PX" && ttlMs !== undefined
        ? client.set(key, value, "PX", ttlMs)
        : client.set(key, value),
    del: (...keys) => (keys.length === 0 ? Promise.resolve(0) : client.del(...keys)),
  };

  if (mgetFn !== undefined) {
    adapted.mget = (...keys) =>
      keys.length === 0 ? Promise.resolve([]) : mgetFn.call(client, ...keys);
  }

  if (incrFn !== undefined) {
    adapted.incr = (key) => incrFn.call(client, key);
  }

  if (evalFn !== undefined) {
    adapted.eval = (script, numKeys, ...args) => evalFn.call(client, script, numKeys, ...args);
  } else if (sendFn !== undefined) {
    adapted.eval = (script, numKeys, ...args) =>
      sendFn.call(client, "EVAL", [script, String(numKeys), ...args.map((arg) => String(arg))]);
  }

  return adapted;
};
