import { Layer, Option } from "effect";
import type { HttpRouter } from "effect/http";
import type { Rpc, RpcGroup } from "effect/rpc";
import type { Invocation } from "#bot/invocation";
import type { ConducordTypeError } from "#bot/metadata";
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
import type {
  AnyBotRoute,
  AnyBotRouteElement,
  BotRouteAckR,
  BotRouteAutoR,
  BotRouteE,
  BotRouteR,
} from "#bot/primitives";

const PluginTypeId: unique symbol = Symbol.for("conducord/Plugin");

export type PluginMiddlewareTuple<MwE = never, MwR = never> = MiddlewareTuple<MwE, MwR>;

export type { DisallowRespondersInMiddleware };

export interface PluginRpcGroup extends RpcGroup.Any {
  readonly requests: ReadonlyMap<string, Rpc.Any>;
}

export interface PluginSpec {
  readonly routeE: unknown;
  readonly routeR: unknown;
  readonly routeAckR: unknown;
  readonly routeAutoR: unknown;
  readonly provides: unknown;
  readonly layerE: unknown;
  readonly layerR: unknown;
  readonly mwE: unknown;
  readonly mwR: unknown;
  readonly mwProvides: unknown;
  readonly preMwProvides: unknown;
  readonly autoMwProvides: unknown;
  readonly httpE: unknown;
  readonly httpR: unknown;
}

export interface EmptyPluginSpec extends PluginSpec {
  readonly routeE: never;
  readonly routeR: never;
  readonly routeAckR: never;
  readonly routeAutoR: never;
  readonly provides: never;
  readonly layerE: never;
  readonly layerR: never;
  readonly mwE: never;
  readonly mwR: never;
  readonly mwProvides: never;
  readonly preMwProvides: never;
  readonly autoMwProvides: never;
  readonly httpE: never;
  readonly httpR: never;
}

export interface AnyPluginSpec extends PluginSpec {
  readonly provides: never;
}

type ValidatePluginRoutes<Routes extends ReadonlyArray<unknown>> = [
  Exclude<Routes[number], AnyBotRouteElement>,
] extends [never]
  ? unknown
  : ConducordTypeError<"All entries in plugin routes must be Command, CommandGroup, Action, or Event routes">;

export interface PluginMakeOptions<
  Name extends string,
  Routes extends ReadonlyArray<unknown> = readonly [],
  Provides = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  Rpcs extends Rpc.Any = never,
  RawE = never,
  RawR = never,
> {
  readonly name: Name;
  readonly routes?: Routes & ValidatePluginRoutes<NoInfer<Routes>>;
  readonly layer?: Layer.Layer<Provides, LayerE, LayerR>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly rpcGroup?: RpcGroup.RpcGroup<Rpcs>;
  readonly rawRoutes?: ReadonlyArray<HttpRouter.Route<RawE, RawR>>;
}

export interface PluginDefinition<
  Name extends string = string,
  Spec extends PluginSpec = EmptyPluginSpec,
> {
  readonly [PluginTypeId]: {
    readonly provides?: (provides: Spec["provides"]) => void;
    readonly spec?: () => Omit<Spec, "provides">;
  };
  readonly kind: "Plugin";
  readonly name: Name;
  readonly routes: ReadonlyArray<
    AnyBotRoute<Spec["routeE"], Spec["routeR"], Spec["routeAckR"], Spec["routeAutoR"]>
  >;
  readonly layer: Layer.Layer<Spec["provides"], Spec["layerE"], Spec["layerR"]>;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, Spec["mwE"], Spec["mwR"]>>;
  readonly rpcGroup: Option.Option<PluginRpcGroup>;
  readonly rawRoutes: ReadonlyArray<HttpRouter.Route<Spec["httpE"], Spec["httpR"]>>;
}

export type AnyPlugin = PluginDefinition<string, AnyPluginSpec>;

type PluginSpecOf<P, K extends keyof PluginSpec> =
  P extends PluginDefinition<infer _Name, infer Spec> ? Spec[K] : never;

export type PluginProvides<P> = PluginSpecOf<P, "provides">;

export type PluginLayerE<P> = PluginSpecOf<P, "layerE">;

export type PluginLayerR<P> = PluginSpecOf<P, "layerR">;

export type PluginRouteE<P> = PluginSpecOf<P, "routeE">;

export type PluginRouteR<P> = PluginSpecOf<P, "routeR">;

export type PluginRouteAckR<P> = PluginSpecOf<P, "routeAckR">;

export type PluginRouteAutoR<P> = PluginSpecOf<P, "routeAutoR">;

export type PluginMwE<P> = PluginSpecOf<P, "mwE">;

export type PluginMwR<P> = PluginSpecOf<P, "mwR">;

export type PluginMwProvides<P> = PluginSpecOf<P, "mwProvides">;

export type PluginPreMwProvides<P> = PluginSpecOf<P, "preMwProvides">;

export type PluginAutoMwProvides<P> = PluginSpecOf<P, "autoMwProvides">;

export type PluginHttpE<P> = PluginSpecOf<P, "httpE">;

export type PluginHttpR<P> = PluginSpecOf<P, "httpR">;

const EMPTY_ROUTES: ReadonlyArray<AnyBotRoute<never, never, never, never>> = [];

const EMPTY_MIDDLEWARE: ReadonlyArray<AnyMiddleware<Invocation, never, never>> = [];

const EMPTY_RAW_ROUTES: ReadonlyArray<HttpRouter.Route<never, never>> = [];

function makePlugin<
  const Name extends string,
  const Routes extends ReadonlyArray<unknown> = readonly [],
  Provides = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  Rpcs extends Rpc.Any = never,
  RawE = never,
  RawR = never,
>(
  options: PluginMakeOptions<
    Name,
    Routes,
    Provides,
    LayerE,
    LayerR,
    MwE,
    MwR,
    Mws,
    Rpcs,
    RawE,
    RawR
  >,
): PluginDefinition<
  Name,
  {
    readonly routeE: BotRouteE<Routes[number]>;
    readonly routeR: BotRouteR<Routes[number]>;
    readonly routeAckR: BotRouteAckR<Routes[number]>;
    readonly routeAutoR: BotRouteAutoR<Routes[number]>;
    readonly provides: Provides;
    readonly layerE: LayerE;
    readonly layerR: LayerR;
    readonly mwE: MiddlewareError<Mws[number]>;
    readonly mwR: MiddlewareRequirements<Mws[number]>;
    readonly mwProvides: MiddlewareProvides<Mws[number]>;
    readonly preMwProvides: PreAckMiddlewareProvides<Mws[number]>;
    readonly autoMwProvides: AutocompleteMiddlewareProvides<Mws[number]>;
    readonly httpE: RawE;
    readonly httpR: RawR;
  }
>;
function makePlugin<
  const Name extends string,
  RouteE = never,
  RouteR = never,
  RouteAckR = never,
  RouteAutoR = never,
  LayerE = never,
  LayerR = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  Rpcs extends Rpc.Any = never,
  RawE = never,
  RawR = never,
>(
  options: PluginMakeOptions<
    Name,
    ReadonlyArray<AnyBotRoute<RouteE, RouteR, RouteAckR, RouteAutoR>>,
    never,
    LayerE,
    LayerR,
    MwE,
    MwR,
    Mws,
    Rpcs,
    RawE,
    RawR
  >,
): PluginDefinition<
  Name,
  {
    readonly routeE: RouteE;
    readonly routeR: RouteR;
    readonly routeAckR: RouteAckR;
    readonly routeAutoR: RouteAutoR;
    readonly provides: never;
    readonly layerE: LayerE;
    readonly layerR: LayerR;
    readonly mwE: MwE;
    readonly mwR: MwR;
    readonly mwProvides: MiddlewareProvides<Mws[number]>;
    readonly preMwProvides: PreAckMiddlewareProvides<Mws[number]>;
    readonly autoMwProvides: AutocompleteMiddlewareProvides<Mws[number]>;
    readonly httpE: RawE;
    readonly httpR: RawR;
  }
> {
  const routes: ReadonlyArray<AnyBotRoute<RouteE, RouteR, RouteAckR, RouteAutoR>> =
    options.routes ?? EMPTY_ROUTES;

  const layer: Layer.Layer<never, LayerE, LayerR> = options.layer ?? Layer.empty;

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> =
    options.middleware ?? EMPTY_MIDDLEWARE;

  const rpcGroup: Option.Option<PluginRpcGroup> = Option.fromUndefinedOr(options.rpcGroup);

  const rawRoutes: ReadonlyArray<HttpRouter.Route<RawE, RawR>> =
    options.rawRoutes ?? EMPTY_RAW_ROUTES;

  return {
    [PluginTypeId]: {},
    kind: "Plugin",
    name: options.name,
    routes,
    layer,
    middleware,
    rpcGroup,
    rawRoutes,
  };
}

export const Plugin = {
  make: makePlugin,
} as const;
