import { Array as Arr, Effect, Option } from "effect";
import type { Invocation } from "#bot/invocation";

export interface MiddlewareDefinition<
  ContextInput = Invocation,
  Provides = never,
  E = never,
  R = never,
> {
  readonly kind: "Middleware";
  readonly name: string;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}

export type MiddlewareProvides<M> =
  M extends MiddlewareDefinition<infer _Ctx, infer Provides, infer _E, infer _R> ? Provides : never;

export type MiddlewareError<M> =
  M extends MiddlewareDefinition<infer _Ctx, infer _Provides, infer E, infer _R> ? E : never;

export type MiddlewareRequirements<M> =
  M extends MiddlewareDefinition<infer _Ctx, infer _Provides, infer _E, infer R> ? R : never;

export interface AnyMiddleware<ContextInput = Invocation, E = never, R = never> {
  readonly kind: "Middleware";
  readonly name: string;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, NextR | R>;
}

export interface MiddlewareMakeOptions<ContextInput, Provides, E, R> {
  readonly name: string;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}

export const runMiddlewareChain = <ContextInput, E, R>(
  middlewares: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>,
  context: ContextInput,
  terminal: Effect.Effect<void, E, R>,
): Effect.Effect<void, E, R> => {
  let current: Effect.Effect<void, E, R> = terminal;

  for (let index = middlewares.length - 1; index >= 0; index -= 1) {
    Option.match(Arr.get(middlewares, index), {
      onNone: () => {},
      onSome: (middleware) => {
        const next = current;

        current = Effect.suspend(() =>
          middleware.run(context, next).pipe(
            Effect.withSpan("conducord.middleware", {
              attributes: { middleware: middleware.name },
            }),
          ),
        );
      },
    });
  }

  return current;
};

export const Middleware = {
  make: <Provides = never, E = never, R = never, ContextInput = Invocation>(
    options: MiddlewareMakeOptions<ContextInput, Provides, E, R>,
  ): MiddlewareDefinition<ContextInput, Provides, E, R> => ({
    kind: "Middleware",
    name: options.name,
    run: options.run,
  }),
  runChain: runMiddlewareChain,
} as const;
