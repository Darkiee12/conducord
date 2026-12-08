import type { Effect, Scope } from "effect";
import { Layer, Option } from "effect";
import type {
  FindMyWay,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpRouter } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";

export { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

export { Rpc, RpcGroup, RpcMiddleware, RpcSchema, RpcSerialization, RpcServer } from "effect/rpc";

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
} as const;
