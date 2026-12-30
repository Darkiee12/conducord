import {
  Context,
  Effect,
  Layer,
  type ManagedRuntime,
  Option,
  Predicate,
  type Scope,
  type Struct,
} from "effect";
import {
  HttpRouter,
  type FindMyWay,
  type HttpServerError,
  type HttpServerRequest,
  type HttpServerResponse,
} from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import type { WebFetchExecutionContext } from "effecord/interactions";
import {
  extractPathname,
  makeDiscordWorkerFetch,
  normalizeHttpPath,
  type ConducordApp,
  type WorkerHandlerBaseOptions,
  type WorkerRequestProvisionOption,
  type WorkerScheduledController,
} from "#app";
import { RouteCollisionError } from "#errors";
import type { RpcEndpointSignature } from "#client";

export {
  HttpEffect,
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

export { Rpc, RpcGroup, RpcMiddleware, RpcSchema, RpcSerialization, RpcServer } from "effect/rpc";

export class CloudflareEnv extends Context.Service<CloudflareEnv, unknown>()(
  "conducord/CloudflareEnv",
) {}

export class CloudflareExecutionContext extends Context.Service<
  CloudflareExecutionContext,
  WebFetchExecutionContext
>()("conducord/CloudflareExecutionContext") {}

export type { RpcEndpointSignature };

export type RpcContractEntry<R extends Rpc.Any> =
  R extends Rpc.Rpc<
    infer _Tag,
    infer Payload,
    infer Success,
    infer Error,
    infer Middleware,
    infer _Requires
  >
    ? RpcEndpointSignature<
        Payload["Encoded"],
        Success["Encoded"],
        Error["Encoded"] | Middleware["error"]["Encoded"]
      >
    : never;

export interface HttpEdgeLayerOptions<Rpcs extends Rpc.Any, RawE = never, RawR = never> {
  readonly group: RpcGroup.RpcGroup<Rpcs>;
  readonly rpcPath?: HttpRouter.PathInput;
  readonly rawRoutes?: ReadonlyArray<HttpRouter.Route<RawE, RawR>>;
  readonly strict?: boolean;
}

export interface HttpEdgeWebOptions<R = never, HE = never, HR = never> {
  readonly basePath?: string;
  readonly disableLogger?: boolean;
  readonly memoMap?: Layer.MemoMap;
  readonly routerConfig?: Partial<FindMyWay.RouterConfig>;
  readonly middleware?: (
    effect: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      | HttpRouter.Request.Only<"Error", R>
      | HttpRouter.Request.Only<"GlobalError", R>
      | HttpServerError.HttpServerError,
      | Scope.Scope
      | HttpServerRequest.HttpServerRequest
      | HttpRouter.Request.Only<"Requires", R>
      | HttpRouter.Request.Only<"GlobalRequires", R>
    >,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HE, HR | HttpRouter.GlobalProvided>;
}

export interface HttpEdgeHandler {
  readonly fetch: (request: Request) => Promise<Response>;
  readonly ready: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

export type HttpEdgeAppMiddleware<HE = never, HR = never> = <E, R>(
  effect: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    R | Scope.Scope | HttpServerRequest.HttpServerRequest
  >,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E | HE,
  R | HR | HttpRouter.GlobalProvided
>;

export interface HttpEdgeFromAppBaseOptions<
  Env,
  AppR = never,
  SchedE = unknown,
  HE = never,
  HR = never,
> extends WorkerHandlerBaseOptions<Env, AppR, SchedE> {
  readonly rpcPath?: HttpRouter.PathInput;
  readonly strict?: boolean;
  readonly disableLogger?: boolean;
  readonly memoMap?: Layer.MemoMap;
  readonly routerConfig?: Partial<FindMyWay.RouterConfig>;
  readonly middleware?: HttpEdgeAppMiddleware<HE, NoInfer<HR>>;
}

export interface HttpEdgeHttpFromAppOptions<HE = never, HR = never> {
  readonly rpcPath?: HttpRouter.PathInput;
  readonly basePath?: string;
  readonly strict?: boolean;
  readonly disableLogger?: boolean;
  readonly memoMap?: Layer.MemoMap;
  readonly routerConfig?: Partial<FindMyWay.RouterConfig>;
  readonly middleware?: HttpEdgeAppMiddleware<HE, NoInfer<HR>>;
}

export interface HttpEdgeFromRuntimeOptions<HE = never, HR = never> {
  readonly rpcPath?: HttpRouter.PathInput;
  readonly basePath?: string;
  readonly strict?: boolean;
  readonly disableLogger?: boolean;
  readonly routerConfig?: Partial<FindMyWay.RouterConfig>;
  readonly middleware?: HttpEdgeAppMiddleware<HE, NoInfer<HR>>;
}

export interface HttpEdgeAppHandler<Env = unknown> {
  readonly fetch: (
    request: Request,
    env: Env,
    executionCtx?: WebFetchExecutionContext,
  ) => Promise<Response>;
  readonly scheduled?: (
    controller: WorkerScheduledController,
    env: Env,
    executionCtx?: WebFetchExecutionContext,
  ) => Promise<void>;
  readonly ready: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

const noopExecutionContext: WebFetchExecutionContext = {
  waitUntil: () => undefined,
};

const normalizeBasePath = (basePath: string | undefined): Option.Option<string> => {
  if (basePath === undefined) {
    return Option.none();
  }

  const trimmed = basePath.trim();

  if (trimmed.length === 0) {
    return Option.none();
  }

  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const withoutTrailing = withLeading.replace(/\/+$/, "");

  return withoutTrailing.length === 0 ? Option.none() : Option.some(withoutTrailing);
};

const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c|\\/i;

const stripBasePath = (
  request: Request,
  normalizedBasePath: Option.Option<string>,
): Request | Response => {
  if (Option.isNone(normalizedBasePath)) {
    return request;
  }

  const basePath = normalizedBasePath.value;
  const url = new URL(request.url);
  const pathname = url.pathname;

  if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) {
    return new Response("Not Found", { status: 404 });
  }

  if (ENCODED_TRAVERSAL_RE.test(pathname)) {
    return new Response("Bad Request", { status: 400 });
  }

  if (request.bodyUsed) {
    return new Response("Request body already consumed", { status: 400 });
  }

  const stripped = pathname.slice(basePath.length).replace(/^\/+/, "/");
  url.pathname = stripped.length === 0 ? "/" : stripped;

  return new Request(url.toString(), request);
};

const buildRequestContext = <Env>(
  env: Env | undefined,
  executionCtx: WebFetchExecutionContext | undefined,
): Context.Context<CloudflareEnv | CloudflareExecutionContext> =>
  Context.make(CloudflareEnv, env).pipe(
    Context.add(CloudflareExecutionContext, executionCtx ?? noopExecutionContext),
  );

function callWebHandler<Ctx, Provided = never>(
  handler:
    | ((request: Request, context?: Context.Context<never>) => Promise<Response>)
    | ((request: Request, context: Context.Context<Ctx>) => Promise<Response>),
  request: Request,
  context: Context.Context<Provided>,
): Promise<Response>;
function callWebHandler<Provided = never>(
  handler: (request: Request, context: Context.Context<Provided>) => Promise<Response>,
  request: Request,
  context: Context.Context<Provided>,
): Promise<Response> {
  return handler(request, context);
}

const buildHttpOnlyLayer = <E, RouteR, AppR, AppE, HttpR, HttpE>(
  app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE, never, unknown>,
  rpcPath: HttpRouter.PathInput,
  strict: boolean | undefined,
) => {
  const rpcLayer =
    app.rpcGroups.length > 0
      ? RpcServer.layerHttp({
          group: RpcGroup.make().merge(...app.rpcGroups),
          path: rpcPath,
          protocol: "http",
          spanPrefix: "conducord.rpc",
        }).pipe(
          Layer.provide(
            RpcSerialization.layerJsonRpc(
              Predicate.isNotUndefined(strict) ? { strict } : undefined,
            ),
          ),
        )
      : Layer.empty;

  const rawLayer = app.rawRoutes.length > 0 ? HttpRouter.addAll(app.rawRoutes) : Layer.empty;

  return Layer.mergeAll(rpcLayer, rawLayer);
};

const buildAppHttpLayer = <E, RouteR, AppR, AppE, HttpR, HttpE>(
  app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE, never, unknown>,
  rpcPath: HttpRouter.PathInput,
  strict: boolean | undefined,
) => Layer.provideMerge(buildHttpOnlyLayer(app, rpcPath, strict), app.appLayer);

function fromApp<
  Env = unknown,
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  HttpR = never,
  HttpE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
  HE = never,
>(
  app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE, never, unknown>,
  options: HttpEdgeFromAppBaseOptions<
    Env,
    AppR,
    SchedE,
    HE,
    AppR | ReqR | CloudflareEnv | CloudflareExecutionContext
  > &
    WorkerRequestProvisionOption<
      Env,
      AppR,
      RouteR | Exclude<HttpR, CloudflareEnv | CloudflareExecutionContext>,
      ReqR,
      ReqE
    >,
): HttpEdgeAppHandler<Env>;
function fromApp<
  Env = unknown,
  E = never,
  AppR = never,
  AppE = never,
  HttpR = never,
  HttpE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
  HE = never,
>(
  app: ConducordApp<E, AppR, AppR, AppE, HttpR, HttpE, never, unknown>,
  options: HttpEdgeFromAppBaseOptions<
    Env,
    AppR,
    SchedE,
    HE,
    AppR | ReqR | CloudflareEnv | CloudflareExecutionContext
  > & {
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
): HttpEdgeAppHandler<Env> {
  const interactionsPath = normalizeHttpPath(options.interactionsPath ?? "/interactions");

  const rpcPath: HttpRouter.PathInput = options.rpcPath ?? "/api/rpc";

  const normalizedRpcPath = normalizeHttpPath(rpcPath);

  if (app.rpcGroups.length > 0 && interactionsPath === normalizedRpcPath) {
    throw new RouteCollisionError({
      routeKey: interactionsPath,
      paths: [interactionsPath, normalizedRpcPath],
    });
  }

  for (const route of app.rawRoutes) {
    const normalizedRoutePath = normalizeHttpPath(route.path);

    if (normalizedRoutePath === interactionsPath) {
      throw new RouteCollisionError({
        routeKey: interactionsPath,
        paths: [interactionsPath, route.path],
      });
    }
  }

  const memoMap = options.memoMap ?? Layer.makeMemoMapUnsafe();

  const baseWorkerOptions: Struct.Mutable<
    WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
      readonly memoMap: Layer.MemoMap;
    }
  > = {
    publicKey: options.publicKey,
    memoMap,
  };

  if (Predicate.isNotUndefined(options.autocompleteTimeoutMs)) {
    baseWorkerOptions.autocompleteTimeoutMs = options.autocompleteTimeoutMs;
  }

  if (Predicate.isNotUndefined(options.codec)) {
    baseWorkerOptions.codec = options.codec;
  }

  if (Predicate.isNotUndefined(options.onScheduled)) {
    baseWorkerOptions.onScheduled = options.onScheduled;
  }

  const discordWorker = Predicate.isNotUndefined(options.requestLayer)
    ? makeDiscordWorkerFetch(app, {
        ...baseWorkerOptions,
        requestLayer: options.requestLayer,
      })
    : Predicate.isNotUndefined(options.requestContext)
      ? makeDiscordWorkerFetch(app, {
          ...baseWorkerOptions,
          requestContext: options.requestContext,
        })
      : makeDiscordWorkerFetch(app, baseWorkerOptions);

  const hasHttp = app.rpcGroups.length > 0 || app.rawRoutes.length > 0;

  if (!hasHttp) {
    const fetch: HttpEdgeAppHandler<Env>["fetch"] = (request, env, executionCtx) => {
      const pathname = normalizeHttpPath(extractPathname(request.url));

      if (pathname === interactionsPath) {
        return discordWorker.fetch(request, env, executionCtx);
      }

      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    return Predicate.isNotUndefined(discordWorker.scheduled)
      ? {
          fetch,
          scheduled: discordWorker.scheduled,
          ready: () => discordWorker.ready(),
          dispose: () => discordWorker.dispose(),
        }
      : {
          fetch,
          ready: () => discordWorker.ready(),
          dispose: () => discordWorker.dispose(),
        };
  }

  const disableLogger = options.disableLogger ?? false;
  const httpAppLayer = buildAppHttpLayer(app, rpcPath, options.strict);

  const webOptions = {
    disableLogger,
    memoMap,
    routerConfig: options.routerConfig,
  };

  const httpWeb = HttpRouter.toWebHandler(
    httpAppLayer,
    Predicate.isNotUndefined(options.middleware)
      ? { ...webOptions, middleware: options.middleware }
      : webOptions,
  );

  const requestLayer = options.requestLayer;
  const requestContext = options.requestContext;

  const fetch: HttpEdgeAppHandler<Env>["fetch"] = (request, env, executionCtx) => {
    const pathname = normalizeHttpPath(extractPathname(request.url));

    if (pathname === interactionsPath) {
      return discordWorker.fetch(request, env, executionCtx);
    }

    const baseContext = buildRequestContext(env, executionCtx);

    if (Predicate.isNotUndefined(requestLayer)) {
      return (async (): Promise<Response> => {
        await httpWeb.ready();
        const perRequestLayer = requestLayer(request, env, executionCtx);

        return Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const scope = yield* Effect.scope;

              const reqContext = yield* Layer.buildWithMemoMap(
                Layer.provide(perRequestLayer, app.appLayer),
                memoMap,
                scope,
              );

              return yield* Effect.promise(() =>
                callWebHandler(httpWeb.handler, request, Context.merge(baseContext, reqContext)),
              );
            }),
          ),
        );
      })();
    }

    if (Predicate.isNotUndefined(requestContext)) {
      const reqContext = requestContext(request, env, executionCtx);

      return callWebHandler(httpWeb.handler, request, Context.merge(baseContext, reqContext));
    }

    return callWebHandler(httpWeb.handler, request, baseContext);
  };

  const ready = async (): Promise<void> => {
    await Promise.all([discordWorker.ready(), httpWeb.ready()]);
  };

  const dispose = async (): Promise<void> => {
    const httpResult = await Promise.allSettled([httpWeb.dispose()]);
    const discordResult = await Promise.allSettled([discordWorker.dispose()]);

    for (const result of [...httpResult, ...discordResult]) {
      if (result.status === "rejected") {
        throw result.reason;
      }
    }
  };

  return Predicate.isNotUndefined(discordWorker.scheduled)
    ? { fetch, scheduled: discordWorker.scheduled, ready, dispose }
    : { fetch, ready, dispose };
}

function httpFromApp<
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  HttpR extends AppR = never,
  HttpE = never,
  HE = never,
>(
  app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE, never, unknown>,
  options: HttpEdgeHttpFromAppOptions<HE, AppR> = {},
): HttpEdgeHandler {
  const rpcPath: HttpRouter.PathInput = options.rpcPath ?? "/api/rpc";
  const httpAppLayer = buildAppHttpLayer(app, rpcPath, options.strict);
  const normalizedBasePath = normalizeBasePath(options.basePath);

  const webOptions = {
    disableLogger: options.disableLogger ?? false,
    memoMap: options.memoMap,
    routerConfig: options.routerConfig,
  };

  const web = HttpRouter.toWebHandler(
    httpAppLayer,
    Predicate.isNotUndefined(options.middleware)
      ? { ...webOptions, middleware: options.middleware }
      : webOptions,
  );

  return {
    fetch: (request) => {
      const rewritten = stripBasePath(request, normalizedBasePath);

      return rewritten instanceof Response
        ? Promise.resolve(rewritten)
        : callWebHandler(web.handler, rewritten, Context.empty());
    },
    ready: () => web.ready(),
    dispose: () => web.dispose(),
  };
}

function fromRuntime<
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  RuntimeR = never,
  RuntimeE = never,
  HttpR extends RuntimeR = never,
  HttpE = never,
  HE = never,
>(
  app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE, never, unknown>,
  runtime: ManagedRuntime.ManagedRuntime<RuntimeR, RuntimeE>,
  options: HttpEdgeFromRuntimeOptions<HE, RuntimeR> = {},
): HttpEdgeHandler {
  const rpcPath: HttpRouter.PathInput = options.rpcPath ?? "/api/rpc";
  const httpOnlyLayer = buildHttpOnlyLayer(app, rpcPath, options.strict);
  const normalizedBasePath = normalizeBasePath(options.basePath);

  const webOptions = {
    disableLogger: options.disableLogger ?? false,
    routerConfig: options.routerConfig,
  };

  let generation = 0;

  let activeWeb:
    | {
        readonly handler: (request: Request) => Promise<Response>;
        readonly dispose: () => Promise<void>;
      }
    | undefined;

  let initPromise:
    | Promise<{
        readonly handler: (request: Request) => Promise<Response>;
        readonly dispose: () => Promise<void>;
      }>
    | undefined;

  const getWeb = () => {
    if (initPromise !== undefined) {
      return initPromise;
    }

    const myGeneration = generation;

    const pending = (async () => {
      let web:
        | {
            readonly handler: (
              request: Request,
              context?: Context.Context<never>,
            ) => Promise<Response>;
            readonly ready: () => Promise<void>;
            readonly dispose: () => Promise<void>;
          }
        | undefined;

      try {
        const runtimeContext = await runtime.context();
        const httpLayer = Layer.provideMerge(httpOnlyLayer, Layer.succeedContext(runtimeContext));

        const builtWeb = HttpRouter.toWebHandler(
          httpLayer,
          Predicate.isNotUndefined(options.middleware)
            ? { ...webOptions, middleware: options.middleware }
            : webOptions,
        );

        web = {
          handler: (request) => callWebHandler(builtWeb.handler, request, Context.empty()),
          ready: () => builtWeb.ready(),
          dispose: () => builtWeb.dispose(),
        };

        await web.ready();
      } catch (error) {
        if (generation === myGeneration) {
          initPromise = undefined;
        }

        if (web !== undefined) {
          await web.dispose();
        }

        throw error;
      }

      if (generation !== myGeneration) {
        await web.dispose();
        throw new Error("HttpEdge runtime handler was disposed during initialization");
      }

      const entry = {
        handler: web.handler,
        dispose: web.dispose,
      };

      activeWeb = entry;

      return entry;
    })();

    initPromise = pending;

    return pending;
  };

  return {
    fetch: async (request) => {
      const rewritten = stripBasePath(request, normalizedBasePath);

      if (rewritten instanceof Response) {
        return rewritten;
      }

      const web = await getWeb();

      return web.handler(rewritten);
    },
    ready: async () => {
      await getWeb();
    },
    dispose: async () => {
      generation += 1;
      const current = activeWeb;
      const pending = initPromise;
      activeWeb = undefined;
      initPromise = undefined;

      if (current !== undefined) {
        await current.dispose();
      } else if (pending !== undefined) {
        await pending.then(
          () => undefined,
          () => undefined,
        );
      }
    },
  };
}

export const HttpEdge = {
  layer: <Rpcs extends Rpc.Any, RawE = never, RawR = never>(
    options: HttpEdgeLayerOptions<Rpcs, RawE, RawR>,
  ) => {
    const rpcPath: HttpRouter.PathInput = options.rpcPath ?? "/api/rpc";

    const rpcLayer = RpcServer.layerHttp({
      group: options.group,
      path: rpcPath,
      protocol: "http",
      spanPrefix: "conducord.rpc",
    }).pipe(
      Layer.provide(
        RpcSerialization.layerJsonRpc(
          Predicate.isNotUndefined(options.strict) ? { strict: options.strict } : undefined,
        ),
      ),
    );

    const rawLayer = Predicate.isNotUndefined(options.rawRoutes)
      ? HttpRouter.addAll(options.rawRoutes)
      : Layer.empty;

    return Layer.mergeAll(rpcLayer, rawLayer);
  },

  toWebHandler: <
    A,
    E,
    R extends
      | HttpRouter.HttpRouter
      | HttpRouter.Request<"Requires", A | Scope.Scope | HttpServerRequest.HttpServerRequest>
      | HttpRouter.Request<"GlobalRequires", A | Scope.Scope | HttpServerRequest.HttpServerRequest>
      | HttpRouter.Request<"Error", unknown>
      | HttpRouter.Request<"GlobalError", unknown>,
    HE = never,
  >(
    appLayer: Layer.Layer<A, E, R>,
    options: HttpEdgeWebOptions<R, HE, never> = {},
  ): HttpEdgeHandler => {
    const normalizedBasePath = normalizeBasePath(options.basePath);

    const baseOptions = {
      disableLogger: options.disableLogger ?? false,
      memoMap: options.memoMap,
      routerConfig: options.routerConfig,
    };

    const web = HttpRouter.toWebHandler<A, E, R, HE, never, never>(
      appLayer,
      Predicate.isNotUndefined(options.middleware)
        ? { ...baseOptions, middleware: options.middleware }
        : baseOptions,
    );

    return {
      fetch: (request) => {
        const rewritten = stripBasePath(request, normalizedBasePath);

        return rewritten instanceof Response ? Promise.resolve(rewritten) : web.handler(rewritten);
      },
      ready: () => web.ready(),
      dispose: () => web.dispose(),
    };
  },

  fromApp,
  httpFromApp,
  fromRuntime,
} as const;
