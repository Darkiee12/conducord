import type { Layer } from "effect";
import { Plugin, type PluginDefinition } from "#bot/plugin";
import type { GuardError } from "#errors";
import { buildRateLimitPluginMiddlewares, type RateLimitMiddlewareOptions } from "./middleware.ts";
import { RateLimitStore } from "./store.ts";

export const DEFAULT_RATE_LIMIT_PLUGIN_NAME = "conducord:rate-limit";

export interface RateLimitStoreOnlyPluginOptions<StoreE = never, StoreR = never> {
  readonly name?: string;
  readonly store?: Layer.Layer<RateLimitStore, StoreE, StoreR>;
}

export interface RateLimitPluginOptions<
  StoreE = never,
  StoreR = never,
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
> extends RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR> {
  readonly name?: string;
  readonly store?: Layer.Layer<RateLimitStore, StoreE, StoreR>;
}

export interface RateLimitExternalStorePluginOptions<
  PolicyE = never,
  PolicyR = never,
  BypassE = never,
  BypassR = never,
> extends RateLimitMiddlewareOptions<PolicyE, PolicyR, BypassE, BypassR> {
  readonly name?: string;
}

export const RateLimitPlugin = {
  storeOnly: <StoreE = never, StoreR = never>(
    options?: RateLimitStoreOnlyPluginOptions<StoreE, StoreR>,
  ): PluginDefinition<
    string,
    {
      readonly routeE: never;
      readonly routeR: never;
      readonly routeAckR: never;
      readonly routeAutoR: never;
      readonly layerE: StoreE;
      readonly layerR: StoreR;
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
    },
    RateLimitStore
  > => {
    const name = options?.name ?? DEFAULT_RATE_LIMIT_PLUGIN_NAME;

    const layer: Layer.Layer<RateLimitStore, StoreE, StoreR> =
      options?.store ?? RateLimitStore.memory();

    return Plugin.make({
      name,
      layer,
    });
  },

  make: <
    StoreE = never,
    StoreR = never,
    PolicyE = never,
    PolicyR = never,
    BypassE = never,
    BypassR = never,
  >(
    options: RateLimitPluginOptions<StoreE, StoreR, PolicyE, PolicyR, BypassE, BypassR>,
  ): PluginDefinition<
    string,
    {
      readonly routeE: never;
      readonly routeR: never;
      readonly routeAckR: never;
      readonly routeAutoR: never;
      readonly layerE: StoreE;
      readonly layerR: StoreR;
      readonly mwE: GuardError | PolicyE | BypassE;
      readonly mwR: RateLimitStore | PolicyR | BypassR;
      readonly mwProvides: never;
      readonly preMwProvides: never;
      readonly autoMwProvides: never;
      readonly httpE: never;
      readonly httpR: never;
      readonly daemonE: never;
      readonly daemonR: never;
      readonly ingressR: never;
    },
    RateLimitStore
  > => {
    const name = options.name ?? DEFAULT_RATE_LIMIT_PLUGIN_NAME;

    const layer: Layer.Layer<RateLimitStore, StoreE, StoreR> =
      options.store ??
      RateLimitStore.memory(options.refundOn !== undefined ? { enableRefunds: true } : undefined);

    const basePlugin = Plugin.make({
      name,
      layer,
    });

    const middleware = buildRateLimitPluginMiddlewares(options);

    return {
      ...basePlugin,
      middleware,
    };
  },

  withExternalStore: <PolicyE = never, PolicyR = never, BypassE = never, BypassR = never>(
    options: RateLimitExternalStorePluginOptions<PolicyE, PolicyR, BypassE, BypassR>,
  ): PluginDefinition<
    string,
    {
      readonly routeE: never;
      readonly routeR: never;
      readonly routeAckR: never;
      readonly routeAutoR: never;
      readonly layerE: never;
      readonly layerR: never;
      readonly mwE: GuardError | PolicyE | BypassE;
      readonly mwR: RateLimitStore | PolicyR | BypassR;
      readonly mwProvides: never;
      readonly preMwProvides: never;
      readonly autoMwProvides: never;
      readonly httpE: never;
      readonly httpR: never;
      readonly daemonE: never;
      readonly daemonR: never;
      readonly ingressR: never;
    }
  > => {
    const name = options.name ?? DEFAULT_RATE_LIMIT_PLUGIN_NAME;

    const basePlugin = Plugin.make({
      name,
    });

    const middleware = buildRateLimitPluginMiddlewares(options);

    return {
      ...basePlugin,
      middleware,
    };
  },
} as const;
