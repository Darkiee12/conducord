import type { Effect, Scope } from "effect";
import { Context, Layer, Option } from "effect";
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
  makeDiscordWorkerFetch,
  normalizeHttpPath,
  type ConducordApp,
  type WorkerHandlerBaseOptions,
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

export interface HttpEdgeFromAppBaseOptions<Env> extends WorkerHandlerBaseOptions<Env> {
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
  readonly ready: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

type HttpEdgeFromAppNoRequestLayerArgs<Env, E, AppR, AppE, HttpR, HttpE> = readonly [
  app: ConducordApp<E, AppR, AppR, AppE, HttpR, HttpE>,
  options: HttpEdgeFromAppBaseOptions<Env> & {
    readonly requestLayer?: undefined;
  },
];

type HttpEdgeFromAppWithRequestLayerArgs<Env, E, AppR, AppE, HttpR, HttpE, ReqR, ReqE> = readonly [
  app: ConducordApp<E, AppR | ReqR, AppR, AppE, HttpR, HttpE>,
  options: HttpEdgeFromAppBaseOptions<Env> & {
    readonly requestLayer: (
      request: Request,
      env: Env,
      executionCtx?: WebFetchExecutionContext,
    ) => Layer.Layer<ReqR, ReqE, AppR>;
  },
];

const hasFromAppRequestLayer = <Env, E, AppR, AppE, HttpR, HttpE, ReqR, ReqE>(
  args:
    | HttpEdgeFromAppNoRequestLayerArgs<Env, E, AppR, AppE, HttpR, HttpE>
    | HttpEdgeFromAppWithRequestLayerArgs<Env, E, AppR, AppE, HttpR, HttpE, ReqR, ReqE>,
): args is HttpEdgeFromAppWithRequestLayerArgs<Env, E, AppR, AppE, HttpR, HttpE, ReqR, ReqE> =>
  Option.isSome(Option.fromUndefinedOr(args[1].requestLayer));

const buildRequestContext = <Env>(
  env: Env | undefined,
  executionCtx: WebFetchExecutionContext | undefined,
): Context.Context<CloudflareEnv | CloudflareExecutionContext> => {
  const withEnv = Context.make(CloudflareEnv, env);

  if (executionCtx !== undefined) {
    return Context.add(withEnv, CloudflareExecutionContext, executionCtx);
  }

  const noopExecutionCtx: WebFetchExecutionContext = {
    waitUntil: () => undefined,
  };

  return Context.add(withEnv, CloudflareExecutionContext, noopExecutionCtx);
};

function invokeWebHandlerWithContext<Ctx>(
  handler:
    | ((request: Request, context?: Context.Context<never>) => Promise<Response>)
    | ((request: Request, context: Context.Context<Ctx>) => Promise<Response>),
  request: Request,
  context: Context.Context<CloudflareEnv | CloudflareExecutionContext>,
): Promise<Response>;
function invokeWebHandlerWithContext(
  handler: (
    request: Request,
    context: Context.Context<CloudflareEnv | CloudflareExecutionContext>,
  ) => Promise<Response>,
  request: Request,
  context: Context.Context<CloudflareEnv | CloudflareExecutionContext>,
): Promise<Response> {
  return handler(request, context);
}

function fromApp<
  Env = unknown,
  E = never,
  AppR = never,
  AppE = never,
  HttpR extends AppR | CloudflareEnv | CloudflareExecutionContext = never,
  HttpE = never,
>(
  app: ConducordApp<E, AppR, AppR, AppE, HttpR, HttpE>,
  options: HttpEdgeFromAppBaseOptions<Env> & {
    readonly requestLayer?: undefined;
  },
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
>(
  app: ConducordApp<E, AppR | ReqR, AppR, AppE, HttpR, HttpE>,
  options: HttpEdgeFromAppBaseOptions<Env> & {
    readonly requestLayer: (
      request: Request,
      env: Env,
      executionCtx?: WebFetchExecutionContext,
    ) => Layer.Layer<ReqR, ReqE, AppR>;
  },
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
>(
  ...args:
    | HttpEdgeFromAppNoRequestLayerArgs<Env, E, AppR, AppE, HttpR, HttpE>
    | HttpEdgeFromAppWithRequestLayerArgs<Env, E, AppR, AppE, HttpR, HttpE, ReqR, ReqE>
): HttpEdgeAppHandler<Env> {
  const app = args[0];
  const options = args[1];

  const interactionsPath = normalizeHttpPath(
    Option.getOrElse(Option.fromUndefinedOr(options.interactionsPath), () => "/interactions"),
  );

  const rpcPath: HttpRouter.PathInput = Option.getOrElse(
    Option.fromUndefinedOr(options.rpcPath),
    (): HttpRouter.PathInput => "/api/rpc",
  );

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

  const timeoutMs = Option.fromUndefinedOr(args[1].autocompleteTimeoutMs);

  const discordWorker = hasFromAppRequestLayer(args)
    ? makeDiscordWorkerFetch(
        args[0],
        Option.match(timeoutMs, {
          onNone: () => ({
            publicKey: args[1].publicKey,
            requestLayer: args[1].requestLayer,
            memoMap,
          }),
          onSome: (autocompleteTimeoutMs) => ({
            publicKey: args[1].publicKey,
            autocompleteTimeoutMs,
            requestLayer: args[1].requestLayer,
            memoMap,
          }),
        }),
      )
    : makeDiscordWorkerFetch(
        args[0],
        Option.match(timeoutMs, {
          onNone: () => ({
            publicKey: args[1].publicKey,
            memoMap,
          }),
          onSome: (autocompleteTimeoutMs) => ({
            publicKey: args[1].publicKey,
            autocompleteTimeoutMs,
            memoMap,
          }),
        }),
      );

  const hasHttp = app.rpcGroups.length > 0 || app.rawRoutes.length > 0;

  if (!hasHttp) {
    return {
      fetch: (request, env, executionCtx) => {
        const pathname = normalizeHttpPath(new URL(request.url).pathname);

        if (pathname === interactionsPath) {
          return discordWorker.fetch(request, env, executionCtx);
        }

        return Promise.resolve(new Response("Not Found", { status: 404 }));
      },
      ready: () => discordWorker.ready(),
      dispose: () => discordWorker.dispose(),
    };
  }

  const strict = Option.fromUndefinedOr(options.strict);

  const disableLogger = Option.getOrElse(
    Option.fromUndefinedOr(options.disableLogger),
    () => false,
  );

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
              Option.isSome(strict) ? { strict: strict.value } : undefined,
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

  return {
    fetch: (request, env, executionCtx) => {
      const pathname = normalizeHttpPath(new URL(request.url).pathname);

      if (pathname === interactionsPath) {
        return discordWorker.fetch(request, env, executionCtx);
      }

      const context = buildRequestContext(env, executionCtx);

      return invokeWebHandlerWithContext(httpWeb.handler, request, context);
    },
    ready: async () => {
      await Promise.all([discordWorker.ready(), httpWeb.ready()]);
    },
    dispose: async () => {
      const httpResult = await Promise.allSettled([httpWeb.dispose()]);
      const discordResult = await Promise.allSettled([discordWorker.dispose()]);

      for (const result of [...httpResult, ...discordResult]) {
        if (result.status === "rejected") {
          throw result.reason;
        }
      }
    },
  };
}

export const HttpEdge = {
  layer: <Rpcs extends Rpc.Any, RawE = never, RawR = never>(
    options: HttpEdgeLayerOptions<Rpcs, RawE, RawR>,
  ) => {
    const rpcPath: HttpRouter.PathInput = Option.getOrElse(
      Option.fromUndefinedOr(options.rpcPath),
      (): HttpRouter.PathInput => "/api/rpc",
    );

    const strict = Option.fromUndefinedOr(options.strict);

    const rpcLayer = RpcServer.layerHttp({
      group: options.group,
      path: rpcPath,
      protocol: "http",
      spanPrefix: "conducord.rpc",
    }).pipe(
      Layer.provide(
        RpcSerialization.layerJsonRpc(Option.isSome(strict) ? { strict: strict.value } : undefined),
      ),
    );

    const rawLayer = Option.match(Option.fromUndefinedOr(options.rawRoutes), {
      onNone: () => Layer.empty,
      onSome: (routes) => HttpRouter.addAll(routes),
    });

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
    const disableLogger = Option.getOrElse(
      Option.fromUndefinedOr(options.disableLogger),
      () => false,
    );

    const web = Option.match(Option.fromUndefinedOr(options.middleware), {
      onNone: () =>
        HttpRouter.toWebHandler<A, E, R, HE, never, never>(appLayer, {
          disableLogger,
          memoMap: options.memoMap,
          routerConfig: options.routerConfig,
        }),
      onSome: (middleware) =>
        HttpRouter.toWebHandler<A, E, R, HE, never, never>(appLayer, {
          disableLogger,
          memoMap: options.memoMap,
          routerConfig: options.routerConfig,
          middleware,
        }),
    });

    return {
      fetch: (request) => web.handler(request),
      ready: () => web.ready(),
      dispose: () => web.dispose(),
    };
  },

  fromApp,
} as const;
