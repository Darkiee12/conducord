import type { Effect, Scope } from "effect";
import { Context, Layer, Predicate, type Struct } from "effect";
import type {
  FindMyWay,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpRouter } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import type { WebFetchExecutionContext } from "effecord/interactions";
import {
  extractPathname,
  makeDiscordWorkerFetch,
  normalizeHttpPath,
  type ConducordApp,
  type WorkerHandlerBaseOptions,
  type WorkerScheduledController,
} from "#app";
import { RouteCollisionError } from "#errors";

export { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

export { Rpc, RpcGroup, RpcMiddleware, RpcSchema, RpcSerialization, RpcServer } from "effect/rpc";

export class CloudflareEnv extends Context.Service<CloudflareEnv, unknown>()(
  "conducord/CloudflareEnv",
) {}

export class CloudflareExecutionContext extends Context.Service<
  CloudflareExecutionContext,
  WebFetchExecutionContext
>()("conducord/CloudflareExecutionContext") {}

export interface RpcEndpointSignature<Payload, Success, Error> {
  readonly payload: Payload;
  readonly success: Success;
  readonly error: Error;
}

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

export interface HttpEdgeFromAppBaseOptions<
  Env,
  AppR = never,
  SchedE = unknown,
> extends WorkerHandlerBaseOptions<Env, AppR, SchedE> {
  readonly rpcPath?: HttpRouter.PathInput;
  readonly strict?: boolean;
  readonly disableLogger?: boolean;
  readonly routerConfig?: Partial<FindMyWay.RouterConfig>;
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

const buildRequestContext = <Env>(
  env: Env | undefined,
  executionCtx: WebFetchExecutionContext | undefined,
): Context.Context<CloudflareEnv | CloudflareExecutionContext> =>
  Context.make(CloudflareEnv, env).pipe(
    Context.add(CloudflareExecutionContext, executionCtx ?? noopExecutionContext),
  );

function callWebHandler<Ctx>(
  handler:
    | ((request: Request, context?: Context.Context<never>) => Promise<Response>)
    | ((request: Request, context: Context.Context<Ctx>) => Promise<Response>),
  request: Request,
  context: Context.Context<CloudflareEnv | CloudflareExecutionContext>,
): Promise<Response>;
function callWebHandler(
  handler: (
    request: Request,
    context: Context.Context<CloudflareEnv | CloudflareExecutionContext>,
  ) => Promise<Response>,
  request: Request,
  context: Context.Context<CloudflareEnv | CloudflareExecutionContext>,
): Promise<Response> {
  return handler(request, context);
}

type FromAppRequestLayerOption<Env, AppR, RouteR, ReqR, ReqE> = {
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

function fromApp<
  Env = unknown,
  E = never,
  RouteR = never,
  AppR = never,
  AppE = never,
  HttpR extends AppR | CloudflareEnv | CloudflareExecutionContext = never,
  HttpE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
>(
  app: ConducordApp<E, RouteR, AppR, AppE, HttpR, HttpE>,
  options: HttpEdgeFromAppBaseOptions<Env, AppR, SchedE> &
    FromAppRequestLayerOption<Env, AppR, RouteR, ReqR, ReqE>,
): HttpEdgeAppHandler<Env>;
function fromApp<
  Env = unknown,
  E = never,
  AppR = never,
  AppE = never,
  HttpR extends AppR | CloudflareEnv | CloudflareExecutionContext = never,
  HttpE = never,
  ReqR = never,
  ReqE = never,
  SchedE = unknown,
>(
  app: ConducordApp<E, AppR, AppR, AppE, HttpR, HttpE>,
  options: HttpEdgeFromAppBaseOptions<Env, AppR, SchedE> & {
    readonly requestLayer?:
      | ((
          request: Request,
          env: Env,
          executionCtx?: WebFetchExecutionContext,
        ) => Layer.Layer<ReqR, ReqE, AppR>)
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

  const memoMap = Layer.makeMemoMapUnsafe();

  const workerOptions: Struct.Mutable<
    WorkerHandlerBaseOptions<Env, AppR, SchedE> & {
      readonly memoMap: Layer.MemoMap;
      readonly requestLayer?:
        | ((
            request: Request,
            env: Env,
            executionCtx?: WebFetchExecutionContext,
          ) => Layer.Layer<ReqR, ReqE, AppR>)
        | undefined;
    }
  > = {
    publicKey: options.publicKey,
    memoMap,
  };

  if (Predicate.isNotUndefined(options.autocompleteTimeoutMs)) {
    workerOptions.autocompleteTimeoutMs = options.autocompleteTimeoutMs;
  }

  if (Predicate.isNotUndefined(options.onScheduled)) {
    workerOptions.onScheduled = options.onScheduled;
  }

  if (Predicate.isNotUndefined(options.requestLayer)) {
    workerOptions.requestLayer = options.requestLayer;
  }

  const discordWorker = makeDiscordWorkerFetch(app, workerOptions);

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
              Predicate.isNotUndefined(options.strict) ? { strict: options.strict } : undefined,
            ),
          ),
        )
      : Layer.empty;

  const rawLayer = app.rawRoutes.length > 0 ? HttpRouter.addAll(app.rawRoutes) : Layer.empty;

  const httpAppLayer = Layer.provideMerge(Layer.mergeAll(rpcLayer, rawLayer), app.appLayer);

  const httpWeb = HttpRouter.toWebHandler(httpAppLayer, {
    disableLogger,
    memoMap,
    routerConfig: options.routerConfig,
  });

  const fetch: HttpEdgeAppHandler<Env>["fetch"] = (request, env, executionCtx) => {
    const pathname = normalizeHttpPath(extractPathname(request.url));

    if (pathname === interactionsPath) {
      return discordWorker.fetch(request, env, executionCtx);
    }

    return callWebHandler(httpWeb.handler, request, buildRequestContext(env, executionCtx));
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
      fetch: (request) => web.handler(request),
      ready: () => web.ready(),
      dispose: () => web.dispose(),
    };
  },

  fromApp,
} as const;
