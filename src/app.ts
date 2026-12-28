import { type Context, Effect, Layer, ManagedRuntime, Option, Predicate } from "effect";
import type { HttpRouter } from "effect/http";
import type { DiscordRest } from "effecord/rest";
import {
  WebFetchHandler,
  type InteractionCodec,
  type WebFetchExecutionContext,
  type WorkerFetchExport,
} from "effecord/interactions";
import type { CommandDefaults } from "#bot/command";
import { TelemetrySink } from "#observability";
import type { ConducordTypeError } from "#bot/metadata";
import type { Invocation } from "#bot/invocation";
import {
  InteractionDispatcher,
  type DispatcherOptions,
  type ErrorFormatter,
  type IngressInterceptor,
} from "#bot/lifecycle";
import {
  resolveMiddlewareList,
  type AnyMiddleware,
  type MiddlewareInputAutoProvides,
  type MiddlewareInputError,
  type MiddlewareInputPreAckProvides,
  type MiddlewareInputProvides,
  type MiddlewareInputRequirements,
  type MiddlewareTuple,
} from "#bot/middleware";
import type {
  AnyPlugin,
  AnyPluginSpec,
  DisallowRespondersInMiddleware,
  PluginAutoMwProvides,
  PluginDaemon,
  PluginDaemonR,
  PluginDefinition,
  PluginHttpE,
  PluginHttpR,
  PluginIngressR,
  PluginLayerE,
  PluginLayerR,
  PluginMiddlewareTuple,
  PluginMwE,
  PluginMwProvides,
  PluginMwR,
  PluginPreMwProvides,
  PluginProvides,
  PluginRouteAckR,
  PluginRouteAutoR,
  PluginRouteE,
  PluginRouteR,
  PluginRpcGroup,
} from "#bot/plugin";
import type {
  AnyBotRoute,
  AnyBotRouteElement,
  BotRouteAckR,
  BotRouteAutoR,
  BotRouteE,
  BotRouteR,
} from "#bot/primitives";
import { AllowedMentionsPolicy } from "#bot/responders";
import { PluginCollisionError, RouteCollisionError, type CommandHierarchyError } from "#errors";
import { buildRouteRegistry, type RouteRegistry } from "#registry";

export interface ConducordApp<
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  HttpR = never,
  HttpE = never,
  RuntimeOut = never,
  RuntimeE = never,
> {
  readonly kind: "ConducordApp";
  readonly registry: RouteRegistry<E, RouteR>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly runtimeLayer: Layer.Layer<RuntimeOut, RuntimeE, AppR | DiscordRest>;
  readonly onError: Option.Option<ErrorFormatter<E, RouteR>>;
  readonly defaultAllowedMentions: AllowedMentionsPolicy;
  readonly validateUi: boolean;
  readonly rpcGroups: ReadonlyArray<PluginRpcGroup>;
  readonly rawRoutes: ReadonlyArray<HttpRouter.Route<HttpE, HttpR>>;
  readonly daemons: ReadonlyArray<PluginDaemon<never, RouteR>>;
  readonly ingressInterceptors: ReadonlyArray<IngressInterceptor<RouteR>>;
}

export const normalizeHttpPath = (path: string): string =>
  path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

const URL_SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

export const extractPathname = (url: string): string => {
  const schemeEnd = URL_SCHEME_PREFIX.test(url) ? url.indexOf("://") : -1;

  if (schemeEnd === -1) {
    return new URL(url, "http://localhost").pathname;
  }

  const authorityStart = schemeEnd + 3;
  const queryBound = url.indexOf("?", authorityStart);
  const hashBound = url.indexOf("#", authorityStart);

  const authorityEnd =
    queryBound === -1 ? hashBound : hashBound === -1 ? queryBound : Math.min(queryBound, hashBound);

  const pathStart = url.indexOf("/", authorityStart);

  if (pathStart === -1 || (authorityEnd !== -1 && pathStart > authorityEnd)) {
    return "/";
  }

  const queryStart = url.indexOf("?", pathStart);
  const hashStart = url.indexOf("#", pathStart);

  if (queryStart === -1 && hashStart === -1) {
    return url.slice(pathStart);
  }

  if (queryStart === -1) {
    return url.slice(pathStart, hashStart);
  }

  if (hashStart === -1) {
    return url.slice(pathStart, queryStart);
  }

  return url.slice(pathStart, queryStart < hashStart ? queryStart : hashStart);
};

function pluginLayersOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<Layer.Layer<never, PluginLayerE<Plugins[number]>, PluginLayerR<Plugins[number]>>>;
function pluginLayersOf<LayerE, LayerR>(
  plugins: ReadonlyArray<
    PluginDefinition<string, AnyPluginSpec & { readonly layerE: LayerE; readonly layerR: LayerR }>
  >,
): ReadonlyArray<Layer.Layer<never, LayerE, LayerR>> {
  return plugins.map((plugin) => plugin.layer);
}

function pluginRoutesOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<
  AnyBotRoute<
    PluginRouteE<Plugins[number]>,
    PluginRouteR<Plugins[number]>,
    PluginRouteAckR<Plugins[number]>,
    PluginRouteAutoR<Plugins[number]>
  >
>;
function pluginRoutesOf<RouteE, RouteR, RouteAckR, RouteAutoR>(
  plugins: ReadonlyArray<
    PluginDefinition<
      string,
      AnyPluginSpec & {
        readonly routeE: RouteE;
        readonly routeR: RouteR;
        readonly routeAckR: RouteAckR;
        readonly routeAutoR: RouteAutoR;
      }
    >
  >,
): ReadonlyArray<AnyBotRoute<RouteE, RouteR, RouteAckR, RouteAutoR>> {
  return plugins.flatMap((plugin) => plugin.routes);
}

function pluginMiddlewareOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<AnyMiddleware<Invocation, PluginMwE<Plugins[number]>, PluginMwR<Plugins[number]>>>;
function pluginMiddlewareOf<MwE, MwR>(
  plugins: ReadonlyArray<
    PluginDefinition<string, AnyPluginSpec & { readonly mwE: MwE; readonly mwR: MwR }>
  >,
): ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> {
  return plugins.flatMap((plugin) => plugin.middleware);
}

function pluginRawRoutesOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<HttpRouter.Route<PluginHttpE<Plugins[number]>, PluginHttpR<Plugins[number]>>>;
function pluginRawRoutesOf<HttpE, HttpR>(
  plugins: ReadonlyArray<
    PluginDefinition<string, AnyPluginSpec & { readonly httpE: HttpE; readonly httpR: HttpR }>
  >,
): ReadonlyArray<HttpRouter.Route<HttpE, HttpR>> {
  return plugins.flatMap((plugin) => plugin.rawRoutes);
}

const normalizeDaemon = <DaemonE, DaemonR>(
  daemon: PluginDaemon<DaemonE, DaemonR>,
): PluginDaemon<never, DaemonR> => ({
  name: daemon.name,
  startAfter: daemon.startAfter,
  run: daemon.run.pipe(
    Effect.catch((error) => Effect.logError(`Plugin daemon failed (${daemon.name})`, error)),
  ),
});

function pluginDaemonsOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<PluginDaemon<never, PluginDaemonR<Plugins[number]>>>;
function pluginDaemonsOf<DaemonE, DaemonR>(
  plugins: ReadonlyArray<
    PluginDefinition<
      string,
      AnyPluginSpec & { readonly daemonE: DaemonE; readonly daemonR: DaemonR }
    >
  >,
): ReadonlyArray<PluginDaemon<never, DaemonR>> {
  return plugins.flatMap((plugin) => plugin.daemons.map(normalizeDaemon));
}

function pluginIngressInterceptorsOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<IngressInterceptor<PluginIngressR<Plugins[number]>>>;
function pluginIngressInterceptorsOf<IngressR>(
  plugins: ReadonlyArray<PluginDefinition<string, AnyPluginSpec & { readonly ingressR: IngressR }>>,
): ReadonlyArray<IngressInterceptor<IngressR>> {
  return plugins.flatMap((plugin) => plugin.ingressInterceptors);
}

function composePluginLayers<const Plugins extends ReadonlyArray<AnyPlugin>, AppR, AppE>(
  appLayer: Layer.Layer<AppR, AppE, never>,
  plugins: Plugins,
): Layer.Layer<AppR | PluginProvides<Plugins[number]>, AppE | PluginLayerE<Plugins[number]>, never>;
function composePluginLayers<const Plugins extends ReadonlyArray<AnyPlugin>, AppR, AppE>(
  appLayer: Layer.Layer<AppR, AppE, never>,
  plugins: Plugins,
): Layer.Layer<never, AppE | PluginLayerE<Plugins[number]>, PluginLayerR<Plugins[number]>> {
  let composed: Layer.Layer<
    never,
    AppE | PluginLayerE<Plugins[number]>,
    PluginLayerR<Plugins[number]>
  > = appLayer;

  for (const pluginLayer of pluginLayersOf(plugins)) {
    composed = Layer.provideMerge(pluginLayer, composed);
  }

  return composed;
}

function buildRegistryWithPluginMiddleware<
  E,
  RouteR,
  RouteAckR,
  RouteAutoR,
  const Plugins extends ReadonlyArray<AnyPlugin>,
  MwE,
  MwR,
  const Mws extends PluginMiddlewareTuple<MwE, MwR>,
>(
  routes: ReadonlyArray<
    AnyBotRoute<
      E | PluginRouteE<Plugins[number]>,
      RouteR | PluginRouteR<Plugins[number]>,
      RouteAckR | PluginRouteAckR<Plugins[number]>,
      RouteAutoR | PluginRouteAutoR<Plugins[number]>
    >
  >,
  middleware: ReadonlyArray<
    AnyMiddleware<Invocation, PluginMwE<Plugins[number]> | MwE, PluginMwR<Plugins[number]> | MwR>
  >,
  commandDefaults: CommandDefaults | undefined,
): Effect.Effect<
  RouteRegistry<
    E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]> | MiddlewareInputError<Mws>,
    | Exclude<
        RouteR | PluginRouteR<Plugins[number]>,
        PluginMwProvides<Plugins[number]> | MiddlewareInputProvides<Mws>
      >
    | Exclude<
        RouteAckR | PluginRouteAckR<Plugins[number]>,
        PluginPreMwProvides<Plugins[number]> | MiddlewareInputPreAckProvides<Mws>
      >
    | Exclude<
        RouteAutoR | PluginRouteAutoR<Plugins[number]>,
        PluginAutoMwProvides<Plugins[number]> | MiddlewareInputAutoProvides<Mws>
      >
    | PluginMwR<Plugins[number]>
    | MiddlewareInputRequirements<Mws>
  >,
  RouteCollisionError | CommandHierarchyError
>;
function buildRegistryWithPluginMiddleware<
  E,
  RouteR,
  RouteAckR,
  RouteAutoR,
  const Plugins extends ReadonlyArray<AnyPlugin>,
  MwE,
  MwR,
>(
  routes: ReadonlyArray<
    AnyBotRoute<
      E | PluginRouteE<Plugins[number]>,
      RouteR | PluginRouteR<Plugins[number]>,
      RouteAckR | PluginRouteAckR<Plugins[number]>,
      RouteAutoR | PluginRouteAutoR<Plugins[number]>
    >
  >,
  middleware: ReadonlyArray<
    AnyMiddleware<Invocation, PluginMwE<Plugins[number]> | MwE, PluginMwR<Plugins[number]> | MwR>
  >,
  commandDefaults: CommandDefaults | undefined,
): Effect.Effect<
  RouteRegistry<
    E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]> | MwE,
    | RouteR
    | RouteAckR
    | RouteAutoR
    | PluginRouteR<Plugins[number]>
    | PluginRouteAckR<Plugins[number]>
    | PluginRouteAutoR<Plugins[number]>
    | PluginMwR<Plugins[number]>
    | MwR
  >,
  RouteCollisionError | CommandHierarchyError
> {
  type MergedMwE = PluginMwE<Plugins[number]> | MwE;

  type MergedMwR = PluginMwR<Plugins[number]> | MwR;

  return Predicate.isNotUndefined(commandDefaults)
    ? buildRouteRegistry<
        typeof routes,
        MergedMwE,
        MergedMwR,
        MiddlewareTuple<MergedMwE, MergedMwR>
      >(routes, { middleware, commandDefaults })
    : buildRouteRegistry<
        typeof routes,
        MergedMwE,
        MergedMwR,
        MiddlewareTuple<MergedMwE, MergedMwR>
      >(routes, { middleware });
}

type ValidPluginElements<Plugins extends ReadonlyArray<unknown>> = Extract<
  Plugins[number],
  AnyPlugin
>;

type ValidatePluginLayerOrder<
  Plugins extends ReadonlyArray<unknown>,
  Available,
> = Plugins extends readonly [infer Head, ...infer Tail]
  ? [Exclude<PluginLayerR<Extract<Head, AnyPlugin>>, Available>] extends [never]
    ? ValidatePluginLayerOrder<Tail, Available | PluginProvides<Extract<Head, AnyPlugin>>>
    : ConducordTypeError<"Plugin layer requires a service not provided by appLayer or an earlier plugin">
  : Plugins extends readonly []
    ? unknown
    : [Exclude<PluginLayerR<ValidPluginElements<Plugins>>, Available>] extends [never]
      ? unknown
      : ConducordTypeError<"Plugin layer requires a service not provided by appLayer or an earlier plugin">;

type ValidatePlugins<Plugins extends ReadonlyArray<unknown>, AppR> = [
  Exclude<Plugins[number], AnyPlugin>,
] extends [never]
  ? ValidatePluginLayerOrder<Plugins, AppR>
  : ConducordTypeError<"All entries in plugins must be PluginDefinition values created with Plugin.make">;

const isNoPluginsOptions = <AppR, Plugins extends ReadonlyArray<AnyPlugin>, RuntimeE>(
  options:
    | {
        readonly plugins?: undefined;
        readonly runtimeLayer?: Layer.Layer<never, RuntimeE, AppR | DiscordRest> | undefined;
      }
    | {
        readonly plugins: Plugins;
        readonly runtimeLayer?:
          | Layer.Layer<never, RuntimeE, AppR | PluginProvides<Plugins[number]> | DiscordRest>
          | undefined;
      },
): options is {
  readonly plugins?: undefined;
  readonly runtimeLayer?: Layer.Layer<never, RuntimeE, AppR | DiscordRest> | undefined;
} => options.plugins === undefined;

function makeConducord<
  AppR,
  AppE,
  const Routes extends ReadonlyArray<AnyBotRouteElement>,
  const Plugins extends ReadonlyArray<unknown> = readonly [],
  MwE = unknown,
  MwR = unknown,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  ErrR = never,
  IngressR = never,
  RawE = never,
  RawR = never,
  DaemonE = never,
  DaemonR = never,
  RuntimeOut = never,
  RuntimeE = never,
>(options: {
  readonly routes: Routes;
  readonly plugins?: Plugins & ValidatePlugins<NoInfer<Plugins>, NoInfer<AppR>>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly runtimeLayer?:
    | Layer.Layer<
        RuntimeOut,
        RuntimeE,
        NoInfer<AppR> | PluginProvides<ValidPluginElements<NoInfer<Plugins>>> | DiscordRest
      >
    | undefined;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly ingressInterceptors?: ReadonlyArray<IngressInterceptor<IngressR>>;
  readonly rpcGroup?: PluginRpcGroup;
  readonly rpcGroups?: ReadonlyArray<PluginRpcGroup>;
  readonly rawRoutes?: ReadonlyArray<HttpRouter.Route<RawE, RawR>>;
  readonly daemons?: ReadonlyArray<PluginDaemon<DaemonE, DaemonR>>;
  readonly commandDefaults?: CommandDefaults;
  readonly defaultAllowedMentions?: AllowedMentionsPolicy;
  readonly validateUi?: boolean;
  readonly onError?: ErrorFormatter<
    | BotRouteE<NoInfer<Routes>[number]>
    | PluginRouteE<ValidPluginElements<NoInfer<Plugins>>>
    | PluginMwE<ValidPluginElements<NoInfer<Plugins>>>
    | MiddlewareInputError<NoInfer<Mws>>,
    ErrR
  >;
}): Effect.Effect<
  ConducordApp<
    | BotRouteE<Routes[number]>
    | PluginRouteE<ValidPluginElements<Plugins>>
    | PluginMwE<ValidPluginElements<Plugins>>
    | MiddlewareInputError<Mws>,
    | Exclude<
        BotRouteR<Routes[number]> | PluginRouteR<ValidPluginElements<Plugins>>,
        PluginMwProvides<ValidPluginElements<Plugins>> | MiddlewareInputProvides<Mws>
      >
    | Exclude<
        BotRouteAckR<Routes[number]> | PluginRouteAckR<ValidPluginElements<Plugins>>,
        PluginPreMwProvides<ValidPluginElements<Plugins>> | MiddlewareInputPreAckProvides<Mws>
      >
    | Exclude<
        BotRouteAutoR<Routes[number]> | PluginRouteAutoR<ValidPluginElements<Plugins>>,
        PluginAutoMwProvides<ValidPluginElements<Plugins>> | MiddlewareInputAutoProvides<Mws>
      >
    | PluginMwR<ValidPluginElements<Plugins>>
    | PluginDaemonR<ValidPluginElements<Plugins>>
    | PluginIngressR<ValidPluginElements<Plugins>>
    | MiddlewareInputRequirements<Mws>
    | ErrR
    | IngressR
    | DaemonR,
    AppR | PluginProvides<ValidPluginElements<Plugins>>,
    AppE | PluginLayerE<ValidPluginElements<Plugins>>,
    PluginHttpR<ValidPluginElements<Plugins>> | RawR,
    PluginHttpE<ValidPluginElements<Plugins>> | RawE,
    RuntimeOut,
    RuntimeE
  >,
  [Plugins] extends [readonly []]
    ? RouteCollisionError | CommandHierarchyError
    : RouteCollisionError | CommandHierarchyError | PluginCollisionError
>;
function makeConducord<
  const Plugins extends ReadonlyArray<AnyPlugin> = readonly [],
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAckR = never,
  RouteAutoR = never,
  ErrR = never,
  IngressR = never,
  RawE = never,
  RawR = never,
  DaemonE = never,
  DaemonR = never,
  RuntimeE = never,
>(
  options: {
    readonly routes: ReadonlyArray<AnyBotRoute<E, RouteR, RouteAckR, RouteAutoR>>;
    readonly appLayer: Layer.Layer<AppR, AppE, never>;
    readonly middleware?: Mws;
    readonly ingressInterceptors?: ReadonlyArray<IngressInterceptor<IngressR>>;
    readonly rpcGroup?: PluginRpcGroup;
    readonly rpcGroups?: ReadonlyArray<PluginRpcGroup>;
    readonly rawRoutes?: ReadonlyArray<HttpRouter.Route<RawE, RawR>>;
    readonly daemons?: ReadonlyArray<PluginDaemon<DaemonE, DaemonR>>;
    readonly commandDefaults?: CommandDefaults;
    readonly defaultAllowedMentions?: AllowedMentionsPolicy;
    readonly validateUi?: boolean;
    readonly onError?: ErrorFormatter<
      E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]> | MiddlewareInputError<Mws>,
      ErrR
    >;
  } & (
    | {
        readonly plugins?: undefined;
        readonly runtimeLayer?: Layer.Layer<never, RuntimeE, AppR | DiscordRest> | undefined;
      }
    | {
        readonly plugins: Plugins;
        readonly runtimeLayer?:
          | Layer.Layer<never, RuntimeE, AppR | PluginProvides<Plugins[number]> | DiscordRest>
          | undefined;
      }
  ),
): Effect.Effect<
  | ConducordApp<
      E | MiddlewareInputError<Mws>,
      | Exclude<RouteR, MiddlewareInputProvides<Mws>>
      | Exclude<RouteAckR, MiddlewareInputPreAckProvides<Mws>>
      | Exclude<RouteAutoR, MiddlewareInputAutoProvides<Mws>>
      | MiddlewareInputRequirements<Mws>
      | ErrR
      | IngressR
      | DaemonR,
      AppR,
      AppE,
      RawR,
      RawE,
      never,
      RuntimeE
    >
  | ConducordApp<
      E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]> | MiddlewareInputError<Mws>,
      | Exclude<
          RouteR | PluginRouteR<Plugins[number]>,
          PluginMwProvides<Plugins[number]> | MiddlewareInputProvides<Mws>
        >
      | Exclude<
          RouteAckR | PluginRouteAckR<Plugins[number]>,
          PluginPreMwProvides<Plugins[number]> | MiddlewareInputPreAckProvides<Mws>
        >
      | Exclude<
          RouteAutoR | PluginRouteAutoR<Plugins[number]>,
          PluginAutoMwProvides<Plugins[number]> | MiddlewareInputAutoProvides<Mws>
        >
      | PluginMwR<Plugins[number]>
      | PluginDaemonR<Plugins[number]>
      | PluginIngressR<Plugins[number]>
      | MiddlewareInputRequirements<Mws>
      | ErrR
      | IngressR
      | DaemonR,
      AppR | PluginProvides<Plugins[number]>,
      AppE | PluginLayerE<Plugins[number]>,
      PluginHttpR<Plugins[number]> | RawR,
      PluginHttpE<Plugins[number]> | RawE,
      never,
      RuntimeE
    >,
  RouteCollisionError | CommandHierarchyError | PluginCollisionError
> {
  const defaultAllowedMentions = options.defaultAllowedMentions ?? AllowedMentionsPolicy.None();
  const validateUi = options.validateUi ?? true;

  const appIngressInterceptors: ReadonlyArray<IngressInterceptor<IngressR>> =
    options.ingressInterceptors ?? [];

  const topLevelRpcGroups: Array<PluginRpcGroup> = [];

  if (Predicate.isNotUndefined(options.rpcGroup)) {
    topLevelRpcGroups.push(options.rpcGroup);
  }

  if (Predicate.isNotUndefined(options.rpcGroups)) {
    topLevelRpcGroups.push(...options.rpcGroups);
  }

  const topLevelRawRoutes: ReadonlyArray<HttpRouter.Route<RawE, RawR>> = options.rawRoutes ?? [];

  const topLevelDaemons: ReadonlyArray<PluginDaemon<never, DaemonR>> = (options.daemons ?? []).map(
    normalizeDaemon,
  );

  const registerTopLevelHttp = (
    seenRpcTags: Set<string>,
    seenRawRoutes: Set<string>,
  ): Effect.Effect<void, RouteCollisionError> =>
    Effect.gen(function* () {
      for (const group of topLevelRpcGroups) {
        for (const tag of group.requests.keys()) {
          if (seenRpcTags.has(tag)) {
            return yield* new RouteCollisionError({
              routeKey: `rpc:${tag}`,
              paths: [tag],
            });
          }

          seenRpcTags.add(tag);
        }
      }

      for (const route of topLevelRawRoutes) {
        const routeKey = `${route.method.toUpperCase()} ${normalizeHttpPath(route.path)}`;

        if (seenRawRoutes.has(routeKey)) {
          return yield* new RouteCollisionError({
            routeKey,
            paths: [route.path],
          });
        }

        seenRawRoutes.add(routeKey);
      }
    });

  if (isNoPluginsOptions(options)) {
    const registryEffect = Predicate.isNotUndefined(options.middleware)
      ? Predicate.isNotUndefined(options.commandDefaults)
        ? buildRouteRegistry<typeof options.routes, MwE, MwR, Mws>(options.routes, {
            middleware: options.middleware,
            commandDefaults: options.commandDefaults,
          })
        : buildRouteRegistry<typeof options.routes, MwE, MwR, Mws>(options.routes, {
            middleware: options.middleware,
          })
      : Predicate.isNotUndefined(options.commandDefaults)
        ? buildRouteRegistry<typeof options.routes, MwE, MwR, Mws>(options.routes, {
            commandDefaults: options.commandDefaults,
          })
        : buildRouteRegistry<typeof options.routes, MwE, MwR, Mws>(options.routes);

    const runtimeLayer: Layer.Layer<never, RuntimeE, AppR | DiscordRest> =
      options.runtimeLayer ?? Layer.empty;

    return Effect.gen(function* () {
      yield* registerTopLevelHttp(new Set<string>(), new Set<string>());
      const registry = yield* registryEffect;

      return {
        kind: "ConducordApp" as const,
        registry,
        appLayer: options.appLayer,
        runtimeLayer,
        onError: Option.fromUndefinedOr(options.onError),
        defaultAllowedMentions,
        validateUi,
        rpcGroups: topLevelRpcGroups,
        rawRoutes: topLevelRawRoutes,
        daemons: topLevelDaemons,
        ingressInterceptors: appIngressInterceptors,
      };
    });
  }

  const appMiddleware = resolveMiddlewareList(options.middleware);

  const plugins = options.plugins;

  return Effect.gen(function* () {
    const seenNames = new Set<string>();
    const seenRpcTags = new Set<string>();
    const seenRawRoutes = new Set<string>();
    const rpcGroups: Array<PluginRpcGroup> = [...topLevelRpcGroups];

    yield* registerTopLevelHttp(seenRpcTags, seenRawRoutes);

    for (const plugin of plugins) {
      if (seenNames.has(plugin.name)) {
        return yield* new PluginCollisionError({
          pluginName: plugin.name,
          message: `Duplicate plugin name "${plugin.name}". Plugin names must be unique.`,
        });
      }

      seenNames.add(plugin.name);

      if (Option.isSome(plugin.rpcGroup)) {
        const group = plugin.rpcGroup.value;

        for (const tag of group.requests.keys()) {
          if (seenRpcTags.has(tag)) {
            return yield* new PluginCollisionError({
              pluginName: plugin.name,
              message: `Duplicate RPC request tag "${tag}" in plugin "${plugin.name}".`,
            });
          }

          seenRpcTags.add(tag);
        }

        rpcGroups.push(group);
      }

      for (const route of plugin.rawRoutes) {
        const routeKey = `${route.method.toUpperCase()} ${normalizeHttpPath(route.path)}`;

        if (seenRawRoutes.has(routeKey)) {
          return yield* new PluginCollisionError({
            pluginName: plugin.name,
            message: `Duplicate HTTP route "${routeKey}" in plugin "${plugin.name}".`,
          });
        }

        seenRawRoutes.add(routeKey);
      }
    }

    const rawRoutes: ReadonlyArray<
      HttpRouter.Route<RawE | PluginHttpE<Plugins[number]>, RawR | PluginHttpR<Plugins[number]>>
    > = [...topLevelRawRoutes, ...pluginRawRoutesOf(plugins)];

    const mergedRoutes: ReadonlyArray<
      AnyBotRoute<
        E | PluginRouteE<Plugins[number]>,
        RouteR | PluginRouteR<Plugins[number]>,
        RouteAckR | PluginRouteAckR<Plugins[number]>,
        RouteAutoR | PluginRouteAutoR<Plugins[number]>
      >
    > = [...options.routes, ...pluginRoutesOf(plugins)];

    const mergedMiddleware: ReadonlyArray<
      AnyMiddleware<Invocation, PluginMwE<Plugins[number]> | MwE, PluginMwR<Plugins[number]> | MwR>
    > = [...appMiddleware, ...pluginMiddlewareOf(plugins)];

    const registry = yield* buildRegistryWithPluginMiddleware<
      E,
      RouteR,
      RouteAckR,
      RouteAutoR,
      Plugins,
      MwE,
      MwR,
      Mws
    >(mergedRoutes, mergedMiddleware, options.commandDefaults);

    const appLayer = composePluginLayers(options.appLayer, plugins);

    const daemons: ReadonlyArray<PluginDaemon<never, DaemonR | PluginDaemonR<Plugins[number]>>> = [
      ...topLevelDaemons,
      ...pluginDaemonsOf(plugins),
    ];

    const ingressInterceptors: ReadonlyArray<
      IngressInterceptor<IngressR | PluginIngressR<Plugins[number]>>
    > = [...appIngressInterceptors, ...pluginIngressInterceptorsOf(plugins)];

    return {
      kind: "ConducordApp" as const,
      registry,
      appLayer,
      runtimeLayer: options.runtimeLayer ?? Layer.empty,
      onError: Option.fromUndefinedOr(options.onError),
      defaultAllowedMentions,
      validateUi,
      rpcGroups,
      rawRoutes,
      daemons,
      ingressInterceptors,
    };
  });
}

export const Conducord = {
  make: makeConducord,
} as const;

export interface WorkerScheduledController {
  readonly cron: string;
  readonly scheduledTime: number;
  readonly noRetry?: () => void;
}

export type WorkerScheduledHandler<Env, AppR = never, E = unknown> = (
  controller: WorkerScheduledController,
  env: Env,
  executionCtx?: WebFetchExecutionContext,
) => Effect.Effect<void, E, AppR>;

export interface WorkerHandlerExport<Env> extends WorkerFetchExport<Env> {
  readonly scheduled?: (
    controller: WorkerScheduledController,
    env: Env,
    executionCtx?: WebFetchExecutionContext,
  ) => Promise<void>;
}

export interface WorkerHandlerBaseOptions<Env, AppR = never, SchedE = unknown> {
  readonly publicKey: string | ((env: Env) => string);
  readonly interactionsPath?: string;
  readonly autocompleteTimeoutMs?: number;
  readonly codec?: InteractionCodec;
  readonly onScheduled?: WorkerScheduledHandler<Env, AppR, SchedE>;
}

export type WorkerRequestProvisionOption<Env, AppR, RouteR, ReqR, ReqE> =
  | ({
      readonly requestLayer?:
        | ((
            request: Request,
            env: Env,
            executionCtx?: WebFetchExecutionContext,
          ) => Layer.Layer<ReqR, ReqE, AppR>)
        | undefined;
      readonly requestContext?: never;
    } & ([Exclude<RouteR, AppR | ReqR>] extends [never]
      ? unknown
      : {
          readonly requestLayer: (
            request: Request,
            env: Env,
            executionCtx?: WebFetchExecutionContext,
          ) => Layer.Layer<Exclude<RouteR, AppR>, ReqE, AppR>;
        }))
  | ({
      readonly requestContext: (
        request: Request,
        env: Env,
        executionCtx?: WebFetchExecutionContext,
      ) => Context.Context<ReqR>;
      readonly requestLayer?: never;
    } & ([Exclude<RouteR, AppR | ReqR>] extends [never]
      ? unknown
      : {
          readonly requestContext: (
            request: Request,
            env: Env,
            executionCtx?: WebFetchExecutionContext,
          ) => Context.Context<Exclude<RouteR, AppR>>;
        }));

const buildWorkerDispatcherOptions = <E, R>(
  onError: Option.Option<ErrorFormatter<E, R>>,
  autocompleteTimeoutMs: number | undefined,
  defaultAllowedMentions: AllowedMentionsPolicy,
  validateUi: boolean,
  ingressInterceptors: ReadonlyArray<IngressInterceptor<R>>,
): DispatcherOptions<E, R, R> => {
  const base: DispatcherOptions<E, R, R> = Predicate.isNotUndefined(autocompleteTimeoutMs)
    ? { defaultAllowedMentions, autocompleteTimeoutMs, validateUi, ingressInterceptors }
    : { defaultAllowedMentions, validateUi, ingressInterceptors };

  return Option.isSome(onError) ? { ...base, onError: onError.value } : base;
};

export interface DiscordWorkerFetchHandle<Env> extends WorkerHandlerExport<Env> {
  readonly ready: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

export function makeDiscordWorkerFetch<
  Env = unknown,
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
>(
  app: ConducordApp<E, RouteR, AppR, AppE, unknown, unknown, never, unknown>,
  options: WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
    readonly memoMap?: Layer.MemoMap;
  } & WorkerRequestProvisionOption<Env, AppR, RouteR, ReqR, ReqE>,
): DiscordWorkerFetchHandle<Env>;
export function makeDiscordWorkerFetch<
  Env = unknown,
  E = never,
  AppR = never,
  AppE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
>(
  app: ConducordApp<E, AppR, AppR, AppE, unknown, unknown, never, unknown>,
  options: WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
    readonly memoMap?: Layer.MemoMap;
    readonly requestLayer?:
      | ((
          request: Request,
          env: Env,
          executionCtx?: WebFetchExecutionContext,
        ) => Layer.Layer<ReqR, ReqE, AppR>)
      | undefined;
    readonly requestContext?:
      | ((
          request: Request,
          env: Env,
          executionCtx?: WebFetchExecutionContext,
        ) => Context.Context<ReqR>)
      | undefined;
  },
): DiscordWorkerFetchHandle<Env> {
  const runtime = Predicate.isNotUndefined(options.memoMap)
    ? ManagedRuntime.make(app.appLayer, { memoMap: options.memoMap })
    : ManagedRuntime.make(app.appLayer);

  const dispatcher = InteractionDispatcher.make(
    app.registry,
    buildWorkerDispatcherOptions(
      app.onError,
      options.autocompleteTimeoutMs,
      app.defaultAllowedMentions,
      app.validateUi,
      app.ingressInterceptors,
    ),
  );

  const baseWorkerOptions = Predicate.isNotUndefined(options.codec)
    ? {
        publicKey: options.publicKey,
        router: dispatcher,
        runtime,
        codec: options.codec,
      }
    : {
        publicKey: options.publicKey,
        router: dispatcher,
        runtime,
      };

  const workerExport = Predicate.isNotUndefined(options.requestLayer)
    ? WebFetchHandler.workerWithRuntimeLayer({
        ...baseWorkerOptions,
        requestLayer: options.requestLayer,
      })
    : Predicate.isNotUndefined(options.requestContext)
      ? WebFetchHandler.workerWithRuntimeContext({
          ...baseWorkerOptions,
          requestContext: options.requestContext,
        })
      : WebFetchHandler.workerWithRuntime(baseWorkerOptions);

  const onScheduled = options.onScheduled;

  if (Predicate.isNotUndefined(onScheduled)) {
    return {
      fetch: workerExport.fetch,
      scheduled: (controller, env, executionCtx) =>
        runtime.runPromise(
          Effect.serviceOption(TelemetrySink).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => onScheduled(controller, env, executionCtx),
                onSome: (sink) =>
                  sink.withInvocationBuffer((slot) =>
                    onScheduled(controller, env, executionCtx).pipe(Effect.ensuring(slot.flush)),
                  ),
              }),
            ),
          ),
        ),
      ready: () => runtime.runPromise(Effect.void),
      dispose: () => runtime.dispose(),
    };
  }

  return {
    fetch: workerExport.fetch,
    ready: () => runtime.runPromise(Effect.void),
    dispose: () => runtime.dispose(),
  };
}

const applyInteractionsPath = <Env>(
  workerExport: WorkerHandlerExport<Env>,
  interactionsPath: string | undefined,
): WorkerHandlerExport<Env> => {
  if (Predicate.isUndefined(interactionsPath)) {
    return Predicate.isNotUndefined(workerExport.scheduled)
      ? { fetch: workerExport.fetch, scheduled: workerExport.scheduled }
      : { fetch: workerExport.fetch };
  }

  const fetch: WorkerFetchExport<Env>["fetch"] = (request, env, executionCtx) => {
    if (normalizeHttpPath(extractPathname(request.url)) !== normalizeHttpPath(interactionsPath)) {
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    }

    return workerExport.fetch(request, env, executionCtx);
  };

  return Predicate.isNotUndefined(workerExport.scheduled)
    ? { fetch, scheduled: workerExport.scheduled }
    : { fetch };
};

function makeWorkerHandler<
  Env = unknown,
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
>(
  app: ConducordApp<E, RouteR, AppR, AppE, unknown, unknown, never, unknown>,
  options: WorkerHandlerBaseOptions<Env, AppR, SchedE> &
    WorkerRequestProvisionOption<Env, AppR, RouteR, ReqR, ReqE>,
): WorkerHandlerExport<Env> {
  const workerHandle = makeDiscordWorkerFetch(app, options);

  return applyInteractionsPath(workerHandle, options.interactionsPath);
}

export const WorkerHandler = {
  make: makeWorkerHandler,
} as const;
