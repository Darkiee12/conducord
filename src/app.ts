import { Effect, Layer, ManagedRuntime, Option } from "effect";
import {
  WebFetchHandler,
  type WebFetchExecutionContext,
  type WorkerFetchExport,
} from "effecord/interactions";
import { InteractionDispatcher, type ErrorFormatter } from "#bot/lifecycle";
import type { AnyBotRoute } from "#bot/primitives";
import type { RouteCollisionError } from "#errors";
import { RouteRegistry } from "#registry";

export interface ConducordMakeOptions<E, RouteR, AppR, AppE> {
  readonly routes: ReadonlyArray<AnyBotRoute<E, RouteR>>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError?: ErrorFormatter<E>;
}

export interface ConducordApp<E = never, RouteR = never, AppR = never, AppE = never> {
  readonly kind: "ConducordApp";
  readonly registry: RouteRegistry<E, RouteR>;
  readonly appLayer: Layer.Layer<AppR, AppE, never>;
  readonly onError: Option.Option<ErrorFormatter<E>>;
}

export const Conducord = {
  make: <E = never, RouteR = never, AppR = never, AppE = never>(
    options: ConducordMakeOptions<E, RouteR, AppR, AppE>,
  ): Effect.Effect<ConducordApp<E, RouteR, AppR, AppE>, RouteCollisionError> =>
    RouteRegistry.make(options.routes).pipe(
      Effect.map((registry) => ({
        kind: "ConducordApp",
        registry,
        appLayer: options.appLayer,
        onError: Option.fromUndefinedOr(options.onError),
      })),
    ),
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
