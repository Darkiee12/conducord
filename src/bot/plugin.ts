import { Layer, Option } from "effect";
import type { Invocation } from "#bot/invocation";
import type {
  AnyMiddleware,
  MiddlewareDefinition,
  MiddlewareError,
  MiddlewareProvides,
  MiddlewareRequirements,
} from "#bot/middleware";
import type { AllResponders, AnyBotRoute } from "#bot/primitives";

const PluginTypeId: unique symbol = Symbol.for("conducord/Plugin");

export type PluginMiddlewareTuple<MwE = never, MwR = never> = ReadonlyArray<
  MiddlewareDefinition<Invocation, never, MwE, MwR>
>;

export type DisallowRespondersInMiddleware<Mws> =
  Extract<
    MiddlewareRequirements<Mws extends ReadonlyArray<infer Item> ? Item : never>,
    AllResponders
  > extends never
    ? Mws
    : never;

export interface PluginMakeOptions<
  Name extends string,
  RouteE = never,
  RouteR = never,
  Provides = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
> {
  readonly name: Name;
  readonly routes?: ReadonlyArray<AnyBotRoute<RouteE, RouteR>>;
  readonly layer?: Layer.Layer<Provides, LayerE, LayerR>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
}

export interface PluginDefinition<
  Name extends string = string,
  RouteE = never,
  RouteR = never,
  Provides = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  MwProvides = never,
> {
  readonly [PluginTypeId]: {
    readonly mwProvides?: () => MwProvides;
  };
  readonly kind: "Plugin";
  readonly name: Name;
  readonly routes: ReadonlyArray<AnyBotRoute<RouteE, RouteR>>;
  readonly layer: Layer.Layer<Provides, LayerE, LayerR>;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
}

export type AnyPlugin = PluginDefinition<
  string,
  unknown,
  unknown,
  never,
  unknown,
  unknown,
  unknown,
  unknown,
  unknown
>;

export type PluginProvides<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides
  >
    ? Provides
    : never;

export type PluginLayerE<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides
  >
    ? LayerE
    : never;

export type PluginLayerR<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides
  >
    ? LayerR
    : never;

export type PluginRouteE<P> =
  P extends PluginDefinition<
    infer _Name,
    infer RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides
  >
    ? RouteE
    : never;

export type PluginRouteR<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides
  >
    ? RouteR
    : never;

export type PluginMwE<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer MwE,
    infer _MwR,
    infer _MwProvides
  >
    ? MwE
    : never;

export type PluginMwR<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer MwR,
    infer _MwProvides
  >
    ? MwR
    : never;

export type PluginMwProvides<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer MwProvides
  >
    ? MwProvides
    : never;

const EMPTY_ROUTES: ReadonlyArray<AnyBotRoute<never, never>> = [];

const EMPTY_MIDDLEWARE: ReadonlyArray<AnyMiddleware<Invocation, never, never>> = [];

function makePlugin<
  const Name extends string,
  RouteE = never,
  RouteR = never,
  Provides = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
>(
  options: PluginMakeOptions<Name, RouteE, RouteR, Provides, LayerE, LayerR, MwE, MwR, Mws>,
): PluginDefinition<
  Name,
  RouteE,
  RouteR,
  Provides,
  LayerE,
  LayerR,
  MiddlewareError<Mws[number]>,
  MiddlewareRequirements<Mws[number]>,
  MiddlewareProvides<Mws[number]>
>;
function makePlugin<
  const Name extends string,
  RouteE = never,
  RouteR = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
>(
  options: PluginMakeOptions<Name, RouteE, RouteR, never, LayerE, LayerR, MwE, MwR, Mws>,
): PluginDefinition<
  Name,
  RouteE,
  RouteR,
  never,
  LayerE,
  LayerR,
  MwE,
  MwR,
  MiddlewareProvides<Mws[number]>
> {
  const routes: ReadonlyArray<AnyBotRoute<RouteE, RouteR>> = Option.getOrElse(
    Option.fromUndefinedOr(options.routes),
    () => EMPTY_ROUTES,
  );

  const layer: Layer.Layer<never, LayerE, LayerR> = Option.getOrElse(
    Option.fromUndefinedOr(options.layer),
    () => Layer.empty,
  );

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = Option.getOrElse(
    Option.fromUndefinedOr(options.middleware),
    () => EMPTY_MIDDLEWARE,
  );

  return {
    [PluginTypeId]: {},
    kind: "Plugin",
    name: options.name,
    routes,
    layer,
    middleware,
  };
}

export const Plugin = {
  make: makePlugin,
} as const;
