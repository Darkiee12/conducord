import { Effect, Layer, Option } from "effect";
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
}

export interface HttpEdgeWebOptions {
  readonly disableLogger?: boolean;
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

    const rpcLayer = RpcServer.layerHttp({
      group: options.group,
      path: rpcPath,
      protocol: "http",
      spanPrefix: "conducord.rpc",
    }).pipe(Layer.provide(RpcSerialization.layerJsonRpc()));

    const rawLayer = Option.match(Option.fromUndefinedOr(options.rawRoutes), {
      onNone: () => Layer.empty,
      onSome: (routes) => HttpRouter.addAll(routes),
    });

    return Layer.mergeAll(rpcLayer, rawLayer);
  },

  toWebHandler: <E = never>(
    appLayer: Layer.Layer<HttpRouter.HttpRouter, E, never>,
    options: HttpEdgeWebOptions = {},
  ): HttpEdgeHandler => {
    const disableLogger = Option.getOrElse(
      Option.fromUndefinedOr(options.disableLogger),
      () => false,
    );

    const web = HttpRouter.toWebHandler(appLayer, {
      disableLogger,
    });

    return {
      fetch: (request) => web.handler(request),
      ready: () => web.ready(),
      dispose: () => web.dispose(),
    };
  },
} as const;

export const withRpcSpan =
  (method: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    effect.pipe(
      Effect.withSpan("conducord.rpc", {
        attributes: { method },
      }),
    );
