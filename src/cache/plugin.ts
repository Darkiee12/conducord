import type { Layer } from "effect";
import { Plugin, type PluginDefinition } from "#bot/plugin";
import { memoryCacheDriver } from "./drivers/memory.ts";
import type { CacheStore } from "./store.ts";

export interface CachePluginOptions<E = never, R = never> {
  readonly driver?: Layer.Layer<CacheStore, E, R>;
}

export type CachePluginDefinition<E = never, R = never> = PluginDefinition<
  "cache",
  {
    readonly routeE: never;
    readonly routeR: never;
    readonly routeAckR: never;
    readonly routeAutoR: never;
    readonly provides: CacheStore;
    readonly layerE: E;
    readonly layerR: R;
    readonly mwE: never;
    readonly mwR: never;
    readonly mwProvides: never;
    readonly preMwProvides: never;
    readonly autoMwProvides: never;
    readonly httpE: never;
    readonly httpR: never;
    readonly daemonE: never;
    readonly daemonR: never;
    readonly ingressR: never;
  }
>;

const makeCachePlugin = <E = never, R = never>(
  options?: CachePluginOptions<E, R>,
): CachePluginDefinition<E, R> => {
  const layer: Layer.Layer<CacheStore, E, R> = options?.driver ?? memoryCacheDriver();

  return Plugin.make({
    name: "cache",
    layer,
  });
};

export const CachePlugin = {
  make: makeCachePlugin,
} as const;
