import { Effect, Layer, ManagedRuntime } from "effect";
import {
  WebFetchHandler,
  type WebFetchExecutionContext,
  type WorkerFetchExport,
} from "effecord/interactions";
import {
  createInteractionDispatcher,
  type DispatcherOptions,
  type ErrorFormatter,
} from "./bot/lifecycle";
import type { AnyBotRoute } from "./bot/primitives";
import type { RouteCollisionError } from "./errors";
import { RouteRegistry } from "./registry";

export interface ConducordMakeOptions<E, AppR, AppE> {
  readonly routes: ReadonlyArray<AnyBotRoute<E, AppR>>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError?: ErrorFormatter<E>;
}

export interface ConducordApp<E = never, AppR = never, AppE = never> {
  readonly kind: "ConducordApp";
  readonly registry: RouteRegistry<E, AppR>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError?: ErrorFormatter<E>;
}

interface MutableConducordApp<E, AppR, AppE> {
  kind: "ConducordApp";
  registry: RouteRegistry<E, AppR>;
  appLayer: Layer.Layer<AppR, AppE, never>;
  onError?: ErrorFormatter<E>;
}

interface MutableWorkerDispatcherOptions<E> {
  onError?: ErrorFormatter<E>;
}

export const Conducord = {
  make: <E = never, AppR = never, AppE = never>(
    options: ConducordMakeOptions<E, AppR, AppE>,
  ): Effect.Effect<ConducordApp<E, AppR, AppE>, RouteCollisionError> =>
    RouteRegistry.make(options.routes).pipe(
      Effect.map((registry) => {
        const app: MutableConducordApp<E, AppR, AppE> = {
          kind: "ConducordApp",
          registry,
          appLayer: options.appLayer,
        };

        if (options.onError !== undefined) {
          app.onError = options.onError;
        }

        return app;
      }),
    ),
} as const;

export const createWorkerHandler = <
  Env,
  E = never,
  AppR = never,
  AppE = never,
  ReqR = never,
  ReqE = never,
>(
  app: ConducordApp<E, AppR, AppE>,
  options: {
    readonly publicKey: string | ((env: Env) => string);
    readonly requestLayer?: (
      request: Request,
      env: Env,
      executionCtx?: WebFetchExecutionContext,
    ) => Layer.Layer<ReqR, ReqE, AppR>;
    readonly interactionsPath?: string;
  },
): WorkerFetchExport<Env> => {
  const runtime = ManagedRuntime.make(app.appLayer);
  const dispatcherOptions: MutableWorkerDispatcherOptions<E> = {};

  if (app.onError !== undefined) {
    dispatcherOptions.onError = app.onError;
  }

  const dispatcher = createInteractionDispatcher(
    app.registry,
    dispatcherOptions satisfies DispatcherOptions<E>,
  );

  const workerExport =
    options.requestLayer !== undefined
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

  if (options.interactionsPath === undefined) {
    return workerExport;
  }

  const targetPath = options.interactionsPath;

  return {
    fetch: (request, env, executionCtx) => {
      const url = new URL(request.url);

      if (url.pathname !== targetPath) {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }

      return workerExport.fetch(request, env, executionCtx);
    },
  };
};
