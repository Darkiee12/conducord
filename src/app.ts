import { Effect, Layer, ManagedRuntime, Option } from "effect";
import {
  WebFetchHandler,
  type WebFetchExecutionContext,
  type WorkerFetchExport,
} from "effecord/interactions";
import { InteractionDispatcher, type DispatcherOptions, type ErrorFormatter } from "#bot/lifecycle";
import type { AnyBotRoute } from "#bot/primitives";
import type { RouteCollisionError } from "#errors";
import { RouteRegistry } from "#registry";

export interface ConducordMakeOptions<E, AppR, AppE> {
  readonly routes: ReadonlyArray<AnyBotRoute<E, AppR>>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError?: ErrorFormatter<E>;
}

export interface ConducordApp<E = never, AppR = never, AppE = never> {
  readonly kind: "ConducordApp";
  readonly registry: RouteRegistry<E, AppR>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError: Option.Option<ErrorFormatter<E>>;
}

interface MutableWorkerDispatcherOptions<E> {
  onError?: ErrorFormatter<E>;
}

export const Conducord = {
  make: <E = never, AppR = never, AppE = never>(
    options: ConducordMakeOptions<E, AppR, AppE>,
  ): Effect.Effect<ConducordApp<E, AppR, AppE>, RouteCollisionError> =>
    RouteRegistry.make(options.routes).pipe(
      Effect.map((registry) => ({
        kind: "ConducordApp",
        registry,
        appLayer: options.appLayer,
        onError: Option.fromUndefinedOr(options.onError),
      })),
    ),
} as const;

export const WorkerHandler = {
  make: <Env, E = never, AppR = never, AppE = never, ReqR = never, ReqE = never>(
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

    Option.match(app.onError, {
      onNone: () => {},
      onSome: (onError) => {
        dispatcherOptions.onError = onError;
      },
    });

    const dispatcher = InteractionDispatcher.make(
      app.registry,
      dispatcherOptions satisfies DispatcherOptions<E>,
    );

    const workerExport = Option.match(Option.fromUndefinedOr(options.requestLayer), {
      onSome: (requestLayer) =>
        WebFetchHandler.worker({
          publicKey: options.publicKey,
          router: dispatcher,
          runtime,
          requestLayer,
        }),
      onNone: () =>
        WebFetchHandler.worker({
          publicKey: options.publicKey,
          router: dispatcher,
          runtime,
        }),
    });

    return Option.match(Option.fromUndefinedOr(options.interactionsPath), {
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
  },
} as const;
