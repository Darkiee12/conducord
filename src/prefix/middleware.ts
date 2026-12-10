import { Array as Arr, Effect } from "effect";
import type { PrefixInvocationData } from "./types.js";

const PrefixMiddlewareTypeId: unique symbol = Symbol.for("conducord/PrefixMiddleware");

export const DEFAULT_PREFIX_MIDDLEWARE_NAME = "prefix:middleware";

export interface PrefixMiddlewareDefinition<Provides = never, E = never, R = never> {
  readonly [PrefixMiddlewareTypeId]: {
    readonly provides?: (provides: Provides) => void;
    readonly error?: () => E;
    readonly requirements?: () => R;
  };
  readonly kind: "PrefixMiddleware";
  readonly name: string;
  readonly handle: <NextE, NextR>(
    invocation: PrefixInvocationData,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}

export interface AnyPrefixMiddleware<E = never, R = never> {
  readonly [PrefixMiddlewareTypeId]: {
    readonly error?: () => E;
    readonly requirements?: () => R;
  };
  readonly kind: "PrefixMiddleware";
  readonly name: string;
  readonly handle: <NextE, NextR>(
    invocation: PrefixInvocationData,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, NextR | R>;
}

export type PrefixMiddlewareTuple<MwE = never, MwR = never> = ReadonlyArray<
  AnyPrefixMiddleware<MwE, MwR>
>;

export type PrefixMiddlewareProvides<M> =
  M extends PrefixMiddlewareDefinition<infer Provides, infer _E, infer _R> ? Provides : never;

export type PrefixMiddlewareError<M> = M extends AnyPrefixMiddleware<infer E, infer _R> ? E : never;

export type PrefixMiddlewareRequirements<M> =
  M extends AnyPrefixMiddleware<infer _E, infer R> ? R : never;

export interface PrefixMiddlewareMakeOptions<Provides = never, E = never, R = never> {
  readonly name?: string;
  readonly handle: <NextE, NextR>(
    invocation: PrefixInvocationData,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}

export const runPrefixMiddlewareChain = <MwE, MwR, NextE, NextR>(
  middlewares: ReadonlyArray<AnyPrefixMiddleware<MwE, MwR>>,
  invocation: PrefixInvocationData,
  terminal: Effect.Effect<void, NextE, NextR>,
): Effect.Effect<void, MwE | NextE, MwR | NextR> => {
  const initial: Effect.Effect<void, MwE | NextE, MwR | NextR> = terminal;

  return Arr.reduceRight(middlewares, initial, (next, middleware) =>
    Effect.suspend(() =>
      middleware.handle(invocation, next).pipe(
        Effect.withSpan("conducord.prefix.middleware", {
          attributes: {
            middleware: middleware.name,
          },
        }),
      ),
    ),
  );
};

export const PrefixMiddleware = {
  make: <Provides = never, E = never, R = never>(
    options: PrefixMiddlewareMakeOptions<Provides, E, R>,
  ): PrefixMiddlewareDefinition<Provides, E, R> => ({
    [PrefixMiddlewareTypeId]: {},
    kind: "PrefixMiddleware",
    name: options.name ?? DEFAULT_PREFIX_MIDDLEWARE_NAME,
    handle: options.handle,
  }),
  runChain: runPrefixMiddlewareChain,
} as const;
