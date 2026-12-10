import { memoryCacheDriver } from "./drivers/memory.js";
import { redisCacheDriver } from "./drivers/redis.js";

export {
  Cache,
  invalidateTag,
  invalidateTags,
  type ReadCache,
  type ReadCacheDefinition,
  type ReadWriteCache,
  type ReadWriteCacheDefinition,
} from "./cache.js";

export {
  makeMemoryCacheStore,
  memoryCacheDriver,
  type MemoryCacheDriverOptions,
} from "./drivers/memory.js";

export {
  makeRedisCacheStore,
  redisCacheDriver,
  type RedisCacheClient,
  type RedisCacheDriverOptions,
  type RedisCommandReply,
} from "./drivers/redis.js";

export {
  CacheCodecDirection,
  CacheCodecError,
  CacheStoreError,
  CacheStoreOperation,
} from "./errors.js";

export { CachePlugin, type CachePluginDefinition, type CachePluginOptions } from "./plugin.js";

export { CacheStore, type CacheSetOptions, type CacheStoreService } from "./store.js";

export const CacheDriver = {
  memory: memoryCacheDriver,
  redis: redisCacheDriver,
} as const;
