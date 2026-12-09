import { Layer, Option } from "effect";
import type { Invocation } from "#bot/invocation";
import type {
  AnyMiddleware,
  AutocompleteMiddlewareProvides,
  DisallowRespondersInMiddleware,
  MiddlewareError,
  MiddlewareProvides,
  MiddlewareRequirements,
  MiddlewareTuple,
  PreAckMiddlewareProvides,
} from "#bot/middleware";
import type { AnyBotRoute } from "#bot/primitives";

const PluginTypeId: unique symbol = Symbol.for("conducord/Plugin");

export type PluginMiddlewareTuple<MwE = never, MwR = never> = MiddlewareTuple<MwE, MwR>;

export type { DisallowRespondersInMiddleware };

export interface PluginMakeOptions<
  Name extends string,
  RouteE = never,
  RouteR = never,
  RouteAckR = never,
  Provides = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAutoR = never,
> {
  readonly name: Name;
  readonly routes?: ReadonlyArray<AnyBotRoute<RouteE, RouteR, RouteAckR, RouteAutoR>>;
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
  RouteAckR = never,
  PreMwProvides = never,
  AutoMwProvides = never,
  RouteAutoR = never,
> {
  readonly [PluginTypeId]: {
    readonly mwProvides?: () => MwProvides;
    readonly preMwProvides?: () => PreMwProvides;
    readonly autoMwProvides?: () => AutoMwProvides;
  };
  readonly kind: "Plugin";
  readonly name: Name;
  readonly routes: ReadonlyArray<AnyBotRoute<RouteE, RouteR, RouteAckR, RouteAutoR>>;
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
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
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
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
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
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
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
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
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
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
  >
    ? RouteR
    : never;

export type PluginRouteAckR<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides,
    infer RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
  >
    ? RouteAckR
    : never;

export type PluginRouteAutoR<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer RouteAutoR
  >
    ? RouteAutoR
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
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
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
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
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
    infer MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
  >
    ? MwProvides
    : never;

export type PluginPreMwProvides<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides,
    infer _RouteAckR,
    infer PreMwProvides,
    infer _AutoMwProvides,
    infer _RouteAutoR
  >
    ? PreMwProvides
    : never;

export type PluginAutoMwProvides<P> =
  P extends PluginDefinition<
    infer _Name,
    infer _RouteE,
    infer _RouteR,
    infer _Provides,
    infer _LayerE,
    infer _LayerR,
    infer _MwE,
    infer _MwR,
    infer _MwProvides,
    infer _RouteAckR,
    infer _PreMwProvides,
    infer AutoMwProvides,
    infer _RouteAutoR
  >
    ? AutoMwProvides
    : never;

const EMPTY_ROUTES: ReadonlyArray<AnyBotRoute<never, never, never, never>> = [];

const EMPTY_MIDDLEWARE: ReadonlyArray<AnyMiddleware<Invocation, never, never>> = [];

function makePlugin<
  const Name extends string,
  RouteE = never,
  RouteR = never,
  RouteAckR = never,
  Provides = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAutoR = never,
>(
  options: PluginMakeOptions<
    Name,
    RouteE,
    RouteR,
    RouteAckR,
    Provides,
    LayerE,
    LayerR,
    MwE,
    MwR,
    Mws,
    RouteAutoR
  >,
): PluginDefinition<
  Name,
  RouteE,
  RouteR,
  Provides,
  LayerE,
  LayerR,
  MiddlewareError<Mws[number]>,
  MiddlewareRequirements<Mws[number]>,
  MiddlewareProvides<Mws[number]>,
  RouteAckR,
  PreAckMiddlewareProvides<Mws[number]>,
  AutocompleteMiddlewareProvides<Mws[number]>,
  RouteAutoR
>;
function makePlugin<
  const Name extends string,
  RouteE = never,
  RouteR = never,
  RouteAckR = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAutoR = never,
>(
  options: PluginMakeOptions<
    Name,
    RouteE,
    RouteR,
    RouteAckR,
    never,
    LayerE,
    LayerR,
    MwE,
    MwR,
    Mws,
    RouteAutoR
  >,
): PluginDefinition<
  Name,
  RouteE,
  RouteR,
  never,
  LayerE,
  LayerR,
  MwE,
  MwR,
  MiddlewareProvides<Mws[number]>,
  RouteAckR,
  PreAckMiddlewareProvides<Mws[number]>,
  AutocompleteMiddlewareProvides<Mws[number]>,
  RouteAutoR
> {
  const routes: ReadonlyArray<AnyBotRoute<RouteE, RouteR, RouteAckR, RouteAutoR>> =
    Option.getOrElse(Option.fromUndefinedOr(options.routes), () => EMPTY_ROUTES);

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
