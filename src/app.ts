import { Effect, HashSet, Layer, ManagedRuntime, Option } from "effect";
import {
  WebFetchHandler,
  type WebFetchExecutionContext,
  type WorkerFetchExport,
} from "effecord/interactions";
import type { Invocation } from "#bot/invocation";
import { InteractionDispatcher, type ErrorFormatter } from "#bot/lifecycle";
import type { AnyMiddleware } from "#bot/middleware";
import type {
  AnyPlugin,
  PluginDefinition,
  PluginLayerE,
  PluginLayerR,
  PluginMwE,
  PluginMwProvides,
  PluginMwR,
  PluginProvides,
  PluginRouteE,
  PluginRouteR,
} from "#bot/plugin";
import type { AnyBotRoute } from "#bot/primitives";
import { PluginCollisionError, type RouteCollisionError } from "#errors";
import { RouteRegistry } from "#registry";

export interface ConducordMakeOptions<E, RouteR, AppR, AppE> {
  readonly routes: ReadonlyArray<AnyBotRoute<E, RouteR>>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError?: ErrorFormatter<E>;
}

export interface ConducordMakeWithPluginsOptions<
  Plugins extends ReadonlyArray<AnyPlugin>,
  E,
  RouteR,
  AppR,
  AppE,
> {
  readonly routes: ReadonlyArray<AnyBotRoute<E, RouteR>>;
  readonly plugins: Plugins &
    ReadonlyArray<
      PluginDefinition<
        string,
        unknown,
        unknown,
        never,
        unknown,
        AppR | PluginProvides<NoInfer<Plugins>[number]>,
        unknown,
        unknown,
        unknown
      >
    >;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError?: ErrorFormatter<
    E | PluginRouteE<NoInfer<Plugins>[number]> | PluginMwE<NoInfer<Plugins>[number]>
  >;
}

export interface ConducordApp<E = never, RouteR = never, AppR = never, AppE = never> {
  readonly kind: "ConducordApp";
  readonly registry: RouteRegistry<E, RouteR>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError: Option.Option<ErrorFormatter<E>>;
}

function pluginLayersOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<Layer.Layer<never, PluginLayerE<Plugins[number]>, PluginLayerR<Plugins[number]>>>;
function pluginLayersOf<LayerE, LayerR>(
  plugins: ReadonlyArray<
    PluginDefinition<string, unknown, unknown, never, LayerE, LayerR, unknown, unknown, unknown>
  >,
): ReadonlyArray<Layer.Layer<never, LayerE, LayerR>> {
  return plugins.map((plugin) => plugin.layer);
}

function pluginRoutesOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<AnyBotRoute<PluginRouteE<Plugins[number]>, PluginRouteR<Plugins[number]>>>;
function pluginRoutesOf<RouteE, RouteR>(
  plugins: ReadonlyArray<
    PluginDefinition<string, RouteE, RouteR, never, unknown, unknown, unknown, unknown, unknown>
  >,
): ReadonlyArray<AnyBotRoute<RouteE, RouteR>> {
  return plugins.flatMap((plugin) => plugin.routes);
}

function pluginMiddlewareOf<const Plugins extends ReadonlyArray<AnyPlugin>>(
  plugins: Plugins,
): ReadonlyArray<AnyMiddleware<Invocation, PluginMwE<Plugins[number]>, PluginMwR<Plugins[number]>>>;
function pluginMiddlewareOf<MwE, MwR>(
  plugins: ReadonlyArray<
    PluginDefinition<string, unknown, unknown, never, unknown, unknown, MwE, MwR, unknown>
  >,
): ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> {
  return plugins.flatMap((plugin) => plugin.middleware);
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
  const Plugins extends ReadonlyArray<AnyPlugin>,
>(
  routes: ReadonlyArray<
    AnyBotRoute<E | PluginRouteE<Plugins[number]>, RouteR | PluginRouteR<Plugins[number]>>
  >,
  middleware: ReadonlyArray<
    AnyMiddleware<Invocation, PluginMwE<Plugins[number]>, PluginMwR<Plugins[number]>>
  >,
): Effect.Effect<
  RouteRegistry<
    E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]>,
    | Exclude<RouteR | PluginRouteR<Plugins[number]>, PluginMwProvides<Plugins[number]>>
    | PluginMwR<Plugins[number]>
  >,
  RouteCollisionError
>;
function buildRegistryWithPluginMiddleware<
  E,
  RouteR,
  const Plugins extends ReadonlyArray<AnyPlugin>,
>(
  routes: ReadonlyArray<
    AnyBotRoute<E | PluginRouteE<Plugins[number]>, RouteR | PluginRouteR<Plugins[number]>>
  >,
  middleware: ReadonlyArray<
    AnyMiddleware<Invocation, PluginMwE<Plugins[number]>, PluginMwR<Plugins[number]>>
  >,
): Effect.Effect<
  RouteRegistry<
    E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]>,
    RouteR | PluginRouteR<Plugins[number]> | PluginMwR<Plugins[number]>
  >,
  RouteCollisionError
> {
  return RouteRegistry.make(routes, { middleware });
}

function hasPlugins<const Plugins extends ReadonlyArray<AnyPlugin>, E, RouteR, AppR, AppE>(
  options:
    | (ConducordMakeOptions<E, RouteR, AppR, AppE> & { readonly plugins?: never })
    | ConducordMakeWithPluginsOptions<Plugins, E, RouteR, AppR, AppE>,
): options is ConducordMakeWithPluginsOptions<Plugins, E, RouteR, AppR, AppE> {
  return Option.isSome(Option.fromUndefinedOr(options.plugins));
}

function makeConducord<E = never, RouteR = never, AppR = never, AppE = never>(
  options: ConducordMakeOptions<E, RouteR, AppR, AppE> & { readonly plugins?: never },
): Effect.Effect<ConducordApp<E, RouteR, AppR, AppE>, RouteCollisionError>;
function makeConducord<
  const Plugins extends ReadonlyArray<AnyPlugin>,
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
>(
  options: ConducordMakeWithPluginsOptions<Plugins, E, RouteR, AppR, AppE>,
): Effect.Effect<
  ConducordApp<
    E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]>,
    | Exclude<RouteR | PluginRouteR<Plugins[number]>, PluginMwProvides<Plugins[number]>>
    | PluginMwR<Plugins[number]>,
    AppR | PluginProvides<Plugins[number]>,
    AppE | PluginLayerE<Plugins[number]>
  >,
  RouteCollisionError | PluginCollisionError
>;
function makeConducord<
  const Plugins extends ReadonlyArray<AnyPlugin>,
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
>(
  options:
    | (ConducordMakeOptions<E, RouteR, AppR, AppE> & { readonly plugins?: never })
    | ConducordMakeWithPluginsOptions<Plugins, E, RouteR, AppR, AppE>,
): Effect.Effect<
  | ConducordApp<E, RouteR, AppR, AppE>
  | ConducordApp<
      E | PluginRouteE<Plugins[number]> | PluginMwE<Plugins[number]>,
      | Exclude<RouteR | PluginRouteR<Plugins[number]>, PluginMwProvides<Plugins[number]>>
      | PluginMwR<Plugins[number]>,
      AppR | PluginProvides<Plugins[number]>,
      AppE | PluginLayerE<Plugins[number]>
    >,
  RouteCollisionError | PluginCollisionError
> {
  if (!hasPlugins(options)) {
    return RouteRegistry.make(options.routes).pipe(
      Effect.map((registry) => ({
        kind: "ConducordApp" as const,
        registry,
        appLayer: options.appLayer,
        onError: Option.fromUndefinedOr(options.onError),
      })),
    );
  }

  const plugins = options.plugins;

  return Effect.gen(function* () {
    let seenNames = HashSet.empty<string>();

    for (const plugin of plugins) {
      if (HashSet.has(seenNames, plugin.name)) {
        return yield* new PluginCollisionError({
          pluginName: plugin.name,
          message: `Duplicate plugin name "${plugin.name}". Plugin names must be unique.`,
        });
      }

      seenNames = HashSet.add(seenNames, plugin.name);
    }

    const mergedRoutes: ReadonlyArray<
      AnyBotRoute<E | PluginRouteE<Plugins[number]>, RouteR | PluginRouteR<Plugins[number]>>
    > = [...options.routes, ...pluginRoutesOf(plugins)];

    const registry = yield* buildRegistryWithPluginMiddleware<E, RouteR, Plugins>(
      mergedRoutes,
      pluginMiddlewareOf(plugins),
    );

    const appLayer = composePluginLayers(options.appLayer, plugins);

    return {
      kind: "ConducordApp" as const,
      registry,
      appLayer,
      onError: Option.fromUndefinedOr(options.onError),
    };
  });
}

export const Conducord = {
  make: makeConducord,
} as const;

interface WorkerHandlerBaseOptions<Env> {
  readonly publicKey: string | ((env: Env) => string);
  readonly interactionsPath?: string;
}

type WorkerHandlerNoRequestLayerArgs<Env, E, AppR, AppE> = readonly [
  app: ConducordApp<E, AppR, AppR, AppE>,
  options: WorkerHandlerBaseOptions<Env> & {
    readonly requestLayer?: undefined;
  },
];

type WorkerHandlerWithRequestLayerArgs<Env, E, AppR, AppE, ReqR, ReqE> = readonly [
  app: ConducordApp<E, AppR | ReqR, AppR, AppE>,
  options: WorkerHandlerBaseOptions<Env> & {
    readonly requestLayer: (
      request: Request,
      env: Env,
      executionCtx?: WebFetchExecutionContext,
    ) => Layer.Layer<ReqR, ReqE, AppR>;
  },
];

const hasRequestLayer = <Env, E, AppR, AppE, ReqR, ReqE>(
  args:
    | WorkerHandlerNoRequestLayerArgs<Env, E, AppR, AppE>
    | WorkerHandlerWithRequestLayerArgs<Env, E, AppR, AppE, ReqR, ReqE>,
): args is WorkerHandlerWithRequestLayerArgs<Env, E, AppR, AppE, ReqR, ReqE> =>
  Option.isSome(Option.fromUndefinedOr(args[1].requestLayer));

const applyInteractionsPath = <Env>(
  workerExport: WorkerFetchExport<Env>,
  interactionsPath: Option.Option<string>,
): WorkerFetchExport<Env> =>
  Option.match(interactionsPath, {
    onNone: () => workerExport,
    onSome: (targetPath) => ({
      fetch: (request, env, executionCtx) => {
        const url = new URL(request.url);

        if (url.pathname !== targetPath) {
          return Promise.resolve(new Response("Not Found", { status: 404 }));
        }

        return workerExport.fetch(request, env, executionCtx);
      },
    }),
  });

function makeWorkerHandler<Env = unknown, E = never, AppR = never, AppE = never>(
  app: ConducordApp<E, AppR, AppR, AppE>,
  options: WorkerHandlerBaseOptions<Env> & {
    readonly requestLayer?: undefined;
  },
): WorkerFetchExport<Env>;

function makeWorkerHandler<
  Env = unknown,
  E = never,
  AppR = never,
  AppE = never,
  ReqR = never,
  ReqE = never,
>(
  app: ConducordApp<E, AppR | ReqR, AppR, AppE>,
  options: WorkerHandlerBaseOptions<Env> & {
    readonly requestLayer: (
      request: Request,
      env: Env,
      executionCtx?: WebFetchExecutionContext,
    ) => Layer.Layer<ReqR, ReqE, AppR>;
  },
): WorkerFetchExport<Env>;

function makeWorkerHandler<
  Env = unknown,
  E = never,
  AppR = never,
  AppE = never,
  ReqR = never,
  ReqE = never,
>(
  ...args:
    | WorkerHandlerNoRequestLayerArgs<Env, E, AppR, AppE>
    | WorkerHandlerWithRequestLayerArgs<Env, E, AppR, AppE, ReqR, ReqE>
): WorkerFetchExport<Env> {
  if (hasRequestLayer(args)) {
    const [app, options] = args;
    const runtime = ManagedRuntime.make(app.appLayer);

    const dispatcher = Option.match(app.onError, {
      onNone: () => InteractionDispatcher.make(app.registry),
      onSome: (onError) => InteractionDispatcher.make(app.registry, { onError }),
    });

    const workerExport = WebFetchHandler.worker({
      publicKey: options.publicKey,
      router: dispatcher,
      runtime,
      requestLayer: options.requestLayer,
    });

    return applyInteractionsPath(workerExport, Option.fromUndefinedOr(options.interactionsPath));
  }

  const [app, options] = args;
  const runtime = ManagedRuntime.make(app.appLayer);

  const dispatcher = Option.match(app.onError, {
    onNone: () => InteractionDispatcher.make(app.registry),
    onSome: (onError) => InteractionDispatcher.make(app.registry, { onError }),
  });

  const workerExport = WebFetchHandler.worker({
    publicKey: options.publicKey,
    router: dispatcher,
    runtime,
  });

  return applyInteractionsPath(workerExport, Option.fromUndefinedOr(options.interactionsPath));
}

export const WorkerHandler = {
  make: makeWorkerHandler,
} as const;
