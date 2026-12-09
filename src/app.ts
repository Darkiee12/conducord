import { Effect, HashSet, Layer, ManagedRuntime, Option, Predicate } from "effect";
import type { HttpRouter } from "effect/http";
import {
  WebFetchHandler,
  type WebFetchExecutionContext,
  type WorkerFetchExport,
} from "effecord/interactions";
import type { CommandDefaults } from "#bot/command";
import type { Invocation } from "#bot/invocation";
import { InteractionDispatcher, type DispatcherOptions, type ErrorFormatter } from "#bot/lifecycle";
import type {
  AnyMiddleware,
  AutocompleteMiddlewareProvides,
  MiddlewareError,
  MiddlewareProvides,
  MiddlewareRequirements,
  MiddlewareTuple,
  PreAckMiddlewareProvides,
} from "#bot/middleware";
import type {
  AnyPlugin,
  AnyPluginSpec,
  DisallowRespondersInMiddleware,
  PluginAutoMwProvides,
  PluginDefinition,
  PluginHttpE,
  PluginHttpR,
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
import type { AnyBotRoute } from "#bot/primitives";
import { AllowedMentionsPolicy } from "#bot/responders";
import {
  PluginCollisionError,
  type CommandHierarchyError,
  type RouteCollisionError,
} from "#errors";
import { RouteRegistry } from "#registry";

export interface ConducordMakeOptions<
  E,
  RouteR,
  AppR,
  AppE,
  MwE = never,
  MwR = never,
  Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAckR = never,
  RouteAutoR = never,
  ErrR = never,
> {
  readonly routes: ReadonlyArray<AnyBotRoute<E, RouteR, RouteAckR, RouteAutoR>>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly commandDefaults?: CommandDefaults;
  readonly defaultAllowedMentions?: AllowedMentionsPolicy;
  readonly onError?: ErrorFormatter<E | MiddlewareError<NoInfer<Mws>[number]>, ErrR>;
}

export interface ConducordMakeWithPluginsOptions<
  Plugins extends ReadonlyArray<AnyPlugin>,
  E,
  RouteR,
  AppR,
  AppE,
  MwE = never,
  MwR = never,
  Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAckR = never,
  RouteAutoR = never,
  ErrR = never,
> {
  readonly routes: ReadonlyArray<AnyBotRoute<E, RouteR, RouteAckR, RouteAutoR>>;
  readonly plugins: Plugins &
    ReadonlyArray<
      PluginDefinition<
        string,
        AnyPluginSpec & { readonly layerR: AppR | PluginProvides<NoInfer<Plugins>[number]> }
      >
    >;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly commandDefaults?: CommandDefaults;
  readonly defaultAllowedMentions?: AllowedMentionsPolicy;
  readonly onError?: ErrorFormatter<
    | E
    | PluginRouteE<NoInfer<Plugins>[number]>
    | PluginMwE<NoInfer<Plugins>[number]>
    | MiddlewareError<NoInfer<Mws>[number]>,
    ErrR
  >;
}

export interface ConducordApp<
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  HttpR = never,
  HttpE = never,
> {
  readonly kind: "ConducordApp";
  readonly registry: RouteRegistry<E, RouteR>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError: Option.Option<ErrorFormatter<E, RouteR>>;
  readonly defaultAllowedMentions: AllowedMentionsPolicy;
  readonly rpcGroups: ReadonlyArray<PluginRpcGroup>;
  readonly rawRoutes: ReadonlyArray<HttpRouter.Route<HttpE, HttpR>>;
}

export const normalizeHttpPath = (path: string): string =>
  path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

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
    E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]> | MiddlewareError<Mws[number]>,
    | Exclude<
        RouteR | PluginRouteR<Plugins[number]>,
        PluginMwProvides<Plugins[number]> | MiddlewareProvides<Mws[number]>
      >
    | Exclude<
        RouteAckR | PluginRouteAckR<Plugins[number]>,
        PluginPreMwProvides<Plugins[number]> | PreAckMiddlewareProvides<Mws[number]>
      >
    | Exclude<
        RouteAutoR | PluginRouteAutoR<Plugins[number]>,
        PluginAutoMwProvides<Plugins[number]> | AutocompleteMiddlewareProvides<Mws[number]>
      >
    | PluginMwR<Plugins[number]>
    | MiddlewareRequirements<Mws[number]>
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
    ? RouteRegistry.make<
        E | PluginRouteE<Plugins[number]>,
        RouteR | PluginRouteR<Plugins[number]>,
        RouteAckR | PluginRouteAckR<Plugins[number]>,
        RouteAutoR | PluginRouteAutoR<Plugins[number]>,
        MergedMwE,
        MergedMwR,
        MiddlewareTuple<MergedMwE, MergedMwR>
      >(routes, { middleware, commandDefaults })
    : RouteRegistry.make<
        E | PluginRouteE<Plugins[number]>,
        RouteR | PluginRouteR<Plugins[number]>,
        RouteAckR | PluginRouteAckR<Plugins[number]>,
        RouteAutoR | PluginRouteAutoR<Plugins[number]>,
        MergedMwE,
        MergedMwR,
        MiddlewareTuple<MergedMwE, MergedMwR>
      >(routes, { middleware });
}

function hasPlugins<
  const Plugins extends ReadonlyArray<AnyPlugin>,
  E,
  RouteR,
  AppR,
  AppE,
  MwE,
  MwR,
  const Mws extends PluginMiddlewareTuple<MwE, MwR>,
  RouteAckR,
  RouteAutoR,
  ErrR,
>(
  options:
    | (ConducordMakeOptions<E, RouteR, AppR, AppE, MwE, MwR, Mws, RouteAckR, RouteAutoR, ErrR> & {
        readonly plugins?: never;
      })
    | ConducordMakeWithPluginsOptions<
        Plugins,
        E,
        RouteR,
        AppR,
        AppE,
        MwE,
        MwR,
        Mws,
        RouteAckR,
        RouteAutoR,
        ErrR
      >,
): options is ConducordMakeWithPluginsOptions<
  Plugins,
  E,
  RouteR,
  AppR,
  AppE,
  MwE,
  MwR,
  Mws,
  RouteAckR,
  RouteAutoR,
  ErrR
> {
  return Predicate.isNotUndefined(options.plugins);
}

function makeConducord<
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAckR = never,
  RouteAutoR = never,
  ErrR = never,
>(
  options: ConducordMakeOptions<
    E,
    RouteR,
    AppR,
    AppE,
    MwE,
    MwR,
    Mws,
    RouteAckR,
    RouteAutoR,
    ErrR
  > & {
    readonly plugins?: never;
  },
): Effect.Effect<
  ConducordApp<
    E | MiddlewareError<Mws[number]>,
    | Exclude<RouteR, MiddlewareProvides<Mws[number]>>
    | Exclude<RouteAckR, PreAckMiddlewareProvides<Mws[number]>>
    | Exclude<RouteAutoR, AutocompleteMiddlewareProvides<Mws[number]>>
    | MiddlewareRequirements<Mws[number]>
    | ErrR,
    AppR,
    AppE
  >,
  RouteCollisionError | CommandHierarchyError
>;
function makeConducord<
  const Plugins extends ReadonlyArray<AnyPlugin>,
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAckR = never,
  RouteAutoR = never,
  ErrR = never,
>(
  options: ConducordMakeWithPluginsOptions<
    Plugins,
    E,
    RouteR,
    AppR,
    AppE,
    MwE,
    MwR,
    Mws,
    RouteAckR,
    RouteAutoR,
    ErrR
  >,
): Effect.Effect<
  ConducordApp<
    E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]> | MiddlewareError<Mws[number]>,
    | Exclude<
        RouteR | PluginRouteR<Plugins[number]>,
        PluginMwProvides<Plugins[number]> | MiddlewareProvides<Mws[number]>
      >
    | Exclude<
        RouteAckR | PluginRouteAckR<Plugins[number]>,
        PluginPreMwProvides<Plugins[number]> | PreAckMiddlewareProvides<Mws[number]>
      >
    | Exclude<
        RouteAutoR | PluginRouteAutoR<Plugins[number]>,
        PluginAutoMwProvides<Plugins[number]> | AutocompleteMiddlewareProvides<Mws[number]>
      >
    | PluginMwR<Plugins[number]>
    | MiddlewareRequirements<Mws[number]>
    | ErrR,
    AppR | PluginProvides<Plugins[number]>,
    AppE | PluginLayerE<Plugins[number]>,
    PluginHttpR<Plugins[number]>,
    PluginHttpE<Plugins[number]>
  >,
  RouteCollisionError | CommandHierarchyError | PluginCollisionError
>;
function makeConducord<
  const Plugins extends ReadonlyArray<AnyPlugin>,
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  MwE = never,
  MwR = never,
  const Mws extends PluginMiddlewareTuple<MwE, MwR> = readonly [],
  RouteAckR = never,
  RouteAutoR = never,
  ErrR = never,
>(
  options:
    | (ConducordMakeOptions<E, RouteR, AppR, AppE, MwE, MwR, Mws, RouteAckR, RouteAutoR, ErrR> & {
        readonly plugins?: never;
      })
    | ConducordMakeWithPluginsOptions<
        Plugins,
        E,
        RouteR,
        AppR,
        AppE,
        MwE,
        MwR,
        Mws,
        RouteAckR,
        RouteAutoR,
        ErrR
      >,
): Effect.Effect<
  | ConducordApp<
      E | MiddlewareError<Mws[number]>,
      | Exclude<RouteR, MiddlewareProvides<Mws[number]>>
      | Exclude<RouteAckR, PreAckMiddlewareProvides<Mws[number]>>
      | Exclude<RouteAutoR, AutocompleteMiddlewareProvides<Mws[number]>>
      | MiddlewareRequirements<Mws[number]>
      | ErrR,
      AppR,
      AppE
    >
  | ConducordApp<
      E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]> | MiddlewareError<Mws[number]>,
      | Exclude<
          RouteR | PluginRouteR<Plugins[number]>,
          PluginMwProvides<Plugins[number]> | MiddlewareProvides<Mws[number]>
        >
      | Exclude<
          RouteAckR | PluginRouteAckR<Plugins[number]>,
          PluginPreMwProvides<Plugins[number]> | PreAckMiddlewareProvides<Mws[number]>
        >
      | Exclude<
          RouteAutoR | PluginRouteAutoR<Plugins[number]>,
          PluginAutoMwProvides<Plugins[number]> | AutocompleteMiddlewareProvides<Mws[number]>
        >
      | PluginMwR<Plugins[number]>
      | MiddlewareRequirements<Mws[number]>
      | ErrR,
      AppR | PluginProvides<Plugins[number]>,
      AppE | PluginLayerE<Plugins[number]>,
      PluginHttpR<Plugins[number]>,
      PluginHttpE<Plugins[number]>
    >,
  RouteCollisionError | CommandHierarchyError | PluginCollisionError
> {
  const defaultAllowedMentions = options.defaultAllowedMentions ?? AllowedMentionsPolicy.None();

  if (!hasPlugins(options)) {
    const emptyRpcGroups: ReadonlyArray<PluginRpcGroup> = [];
    const emptyRawRoutes: ReadonlyArray<HttpRouter.Route<never, never>> = [];

    const registryEffect = Predicate.isNotUndefined(options.middleware)
      ? Predicate.isNotUndefined(options.commandDefaults)
        ? RouteRegistry.make<E, RouteR, RouteAckR, RouteAutoR, MwE, MwR, Mws>(options.routes, {
            middleware: options.middleware,
            commandDefaults: options.commandDefaults,
          })
        : RouteRegistry.make<E, RouteR, RouteAckR, RouteAutoR, MwE, MwR, Mws>(options.routes, {
            middleware: options.middleware,
          })
      : Predicate.isNotUndefined(options.commandDefaults)
        ? RouteRegistry.make<E, RouteR, RouteAckR, RouteAutoR, MwE, MwR, Mws>(options.routes, {
            commandDefaults: options.commandDefaults,
          })
        : RouteRegistry.make<E, RouteR, RouteAckR, RouteAutoR, MwE, MwR, Mws>(options.routes);

    return registryEffect.pipe(
      Effect.map((registry) => ({
        kind: "ConducordApp" as const,
        registry,
        appLayer: options.appLayer,
        onError: Option.fromUndefinedOr(options.onError),
        defaultAllowedMentions,
        rpcGroups: emptyRpcGroups,
        rawRoutes: emptyRawRoutes,
      })),
    );
  }

  const appMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> =
    options.middleware ?? [];

  const plugins = options.plugins;

  return Effect.gen(function* () {
    let seenNames = HashSet.empty<string>();
    let seenRpcTags = HashSet.empty<string>();
    let seenRawRoutes = HashSet.empty<string>();
    const rpcGroups: Array<PluginRpcGroup> = [];

    for (const plugin of plugins) {
      if (HashSet.has(seenNames, plugin.name)) {
        return yield* new PluginCollisionError({
          pluginName: plugin.name,
          message: `Duplicate plugin name "${plugin.name}". Plugin names must be unique.`,
        });
      }

      seenNames = HashSet.add(seenNames, plugin.name);

      if (Option.isSome(plugin.rpcGroup)) {
        const group = plugin.rpcGroup.value;

        for (const tag of group.requests.keys()) {
          if (HashSet.has(seenRpcTags, tag)) {
            return yield* new PluginCollisionError({
              pluginName: plugin.name,
              message: `Duplicate RPC request tag "${tag}" in plugin "${plugin.name}".`,
            });
          }

          seenRpcTags = HashSet.add(seenRpcTags, tag);
        }

        rpcGroups.push(group);
      }

      for (const route of plugin.rawRoutes) {
        const routeKey = `${route.method.toUpperCase()} ${normalizeHttpPath(route.path)}`;

        if (HashSet.has(seenRawRoutes, routeKey)) {
          return yield* new PluginCollisionError({
            pluginName: plugin.name,
            message: `Duplicate HTTP route "${routeKey}" in plugin "${plugin.name}".`,
          });
        }

        seenRawRoutes = HashSet.add(seenRawRoutes, routeKey);
      }
    }

    const rawRoutes = pluginRawRoutesOf(plugins);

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

    return {
      kind: "ConducordApp" as const,
      registry,
      appLayer,
      onError: Option.fromUndefinedOr(options.onError),
      defaultAllowedMentions,
      rpcGroups,
      rawRoutes,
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
  readonly onScheduled?: WorkerScheduledHandler<Env, AppR, SchedE>;
}

type WorkerRequestLayerOption<Env, AppR, RouteR, ReqR, ReqE> = {
  readonly requestLayer?:
    | ((
        request: Request,
        env: Env,
        executionCtx?: WebFetchExecutionContext,
      ) => Layer.Layer<ReqR, ReqE, AppR>)
    | undefined;
} & ([Exclude<RouteR, AppR | ReqR>] extends [never]
  ? unknown
  : {
      readonly requestLayer: (
        request: Request,
        env: Env,
        executionCtx?: WebFetchExecutionContext,
      ) => Layer.Layer<Exclude<RouteR, AppR>, ReqE, AppR>;
    });

const buildWorkerDispatcherOptions = <E, R>(
  onError: Option.Option<ErrorFormatter<E, R>>,
  autocompleteTimeoutMs: number | undefined,
  defaultAllowedMentions: AllowedMentionsPolicy,
): DispatcherOptions<E, R> => {
  const withTimeout: DispatcherOptions<E, R> = Predicate.isNotUndefined(autocompleteTimeoutMs)
    ? { defaultAllowedMentions, autocompleteTimeoutMs }
    : { defaultAllowedMentions };

  return Option.isSome(onError) ? { ...withTimeout, onError: onError.value } : withTimeout;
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
  app: ConducordApp<E, RouteR, AppR, AppE, unknown, unknown>,
  options: WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
    readonly memoMap?: Layer.MemoMap;
  } & WorkerRequestLayerOption<Env, AppR, RouteR, ReqR, ReqE>,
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
  app: ConducordApp<E, AppR, AppR, AppE, unknown, unknown>,
  options: WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
    readonly memoMap?: Layer.MemoMap;
    readonly requestLayer?:
      | ((
          request: Request,
          env: Env,
          executionCtx?: WebFetchExecutionContext,
        ) => Layer.Layer<ReqR, ReqE, AppR>)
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
    ),
  );

  const workerExport = Predicate.isNotUndefined(options.requestLayer)
    ? WebFetchHandler.worker({
        publicKey: options.publicKey,
        router: dispatcher,
        runtime,
        requestLayer: options.requestLayer,
      })
    : WebFetchHandler.worker({
        publicKey: options.publicKey,
        router: dispatcher,
        runtime,
      });

  const onScheduled = options.onScheduled;

  if (Predicate.isNotUndefined(onScheduled)) {
    return {
      fetch: workerExport.fetch,
      scheduled: (controller, env, executionCtx) =>
        runtime.runPromise(onScheduled(controller, env, executionCtx)),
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
    const url = new URL(request.url);

    if (url.pathname !== interactionsPath) {
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    }

    return workerExport.fetch(request, env, executionCtx);
  };

  return Predicate.isNotUndefined(workerExport.scheduled)
    ? { fetch, scheduled: workerExport.scheduled }
    : { fetch };
};

function makeWorkerHandler<Env = unknown, E = never, AppR = never, AppE = never, SchedE = unknown>(
  app: ConducordApp<E, AppR, AppR, AppE, unknown, unknown>,
  options: WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
    readonly requestLayer?: undefined;
  },
): WorkerHandlerExport<Env>;
function makeWorkerHandler<
  Env = unknown,
  E = never,
  AppR = never,
  AppE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
>(
  app: ConducordApp<E, AppR | ReqR, AppR, AppE, unknown, unknown>,
  options: WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
    readonly requestLayer: (
      request: Request,
      env: Env,
      executionCtx?: WebFetchExecutionContext,
    ) => Layer.Layer<ReqR, ReqE, AppR>;
  },
): WorkerHandlerExport<Env>;
function makeWorkerHandler<
  Env = unknown,
  E = never,
  AppR = never,
  AppE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
>(
  app: ConducordApp<E, AppR | ReqR, AppR, AppE, unknown, unknown>,
  options: WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
    readonly requestLayer?:
      | ((
          request: Request,
          env: Env,
          executionCtx?: WebFetchExecutionContext,
        ) => Layer.Layer<ReqR, ReqE, AppR>)
      | undefined;
  },
): WorkerHandlerExport<Env> {
  const workerHandle = makeDiscordWorkerFetch(app, options);

  return applyInteractionsPath(workerHandle, options.interactionsPath);
}

export const WorkerHandler = {
  make: makeWorkerHandler,
} as const;
