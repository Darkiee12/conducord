import { withCircuitBreaker } from "./drivers/circuit-breaker.ts";
import { memoryCacheDriver } from "./drivers/memory.ts";
import { redisCacheDriver } from "./drivers/redis.ts";

export {
  Cache,
  type CacheDecodeErrorPolicy,
  type CacheStaleStrategy,
  type ReadCache,
  type ReadCacheDefinition,
  type ReadWriteCache,
  type ReadWriteCacheDefinition,
} from "./cache.ts";

export type { CacheCircuitBreakerOptions } from "./drivers/circuit-breaker.ts";

export type { MemoryCacheDriverOptions } from "./drivers/memory.ts";

export type {
  RedisCacheClient,
  RedisCacheDriverOptions,
  RedisCommandReply,
} from "./drivers/redis.ts";

export {
  CacheCodecDirection,
  CacheCodecError,
  CacheStoreError,
  CacheStoreOperation,
} from "./errors.ts";

export { CachePlugin, type CachePluginDefinition, type CachePluginOptions } from "./plugin.ts";

export { CacheStore, type CacheSetOptions, type CacheStoreService } from "./store.ts";

export const CacheDriver = {
  memory: memoryCacheDriver,
  redis: redisCacheDriver,
  withCircuitBreaker,
} as const;
