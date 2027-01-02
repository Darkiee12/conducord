import { withCircuitBreaker } from "./drivers/circuit-breaker.ts";
import { memoryCacheDriver } from "./drivers/memory.ts";
import { redisCacheDriver } from "./drivers/redis.ts";
import { fromBunRedisCacheClient, fromNodeRedisCacheClient } from "./drivers/redis-client.ts";

export {
  Cache,
  type CacheDecodeErrorPolicy,
  type CacheLookupResult,
  CacheLookupSource,
  CacheStaleStrategy,
  type CacheTtl,
  type ReadCache,
  type ReadCacheDefinition,
  type ReadWriteCache,
  type ReadWriteCacheDefinition,
} from "./cache.ts";

export type {
  CacheCircuitBreakerFastFailEvent,
  CacheCircuitBreakerOptions,
  CacheCircuitBreakerStateChangeEvent,
} from "./drivers/circuit-breaker.ts";

export type { MemoryCacheDriverOptions } from "./drivers/memory.ts";

export type {
  RedisCacheClient,
  RedisCacheDriverOptions,
  RedisCommandReply,
} from "./drivers/redis.ts";

export type { BunRedisCacheLike, NodeRedisCacheLike } from "./drivers/redis-client.ts";

export {
  CacheCodecDirection,
  CacheCodecError,
  CacheStoreError,
  CacheStoreOperation,
} from "./errors.ts";

export { CachePlugin, type CachePluginDefinition, type CachePluginOptions } from "./plugin.ts";

export {
  CacheCircuitState,
  CacheStore,
  type CacheCircuitOpenState,
  type CacheSetOptions,
  type CacheStoreService,
  type CacheTagFence,
} from "./store.ts";

export const CacheDriver = {
  memory: memoryCacheDriver,
  redis: redisCacheDriver,
  withCircuitBreaker,
  fromNodeRedis: fromNodeRedisCacheClient,
  fromBunRedis: fromBunRedisCacheClient,
} as const;
