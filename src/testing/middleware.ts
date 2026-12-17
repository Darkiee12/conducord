import { Effect, Option, Ref } from "effect";
import {
  type AnyMiddleware,
  type AnyMiddlewareStack,
  type MiddlewareDefinition,
  type MiddlewarePhase,
  type MiddlewareScope,
  type MiddlewareStack,
  runMiddlewareChain,
} from "#bot/middleware";

export type TestMiddlewareResult = {
  readonly nextCalled: boolean;
};

export type TestMiddlewareWithResult<A> = {
  readonly nextCalled: boolean;
  readonly value: Option.Option<A>;
};

const isMiddlewareStack = <Ctx, E, R>(
  input: AnyMiddleware<Ctx, E, R> | AnyMiddlewareStack<Ctx, E, R>,
): input is AnyMiddlewareStack<Ctx, E, R> => input.kind === "MiddlewareStack";

const executeMiddlewareWith = <Ctx, E, R, A, NextE, NextR>(
  input: AnyMiddleware<Ctx, E, R> | AnyMiddlewareStack<Ctx, E, R>,
  invocation: Ctx,
  next: Effect.Effect<A, NextE, NextR>,
): Effect.Effect<TestMiddlewareWithResult<A>, E | NextE, R | NextR> =>
  Effect.gen(function* () {
    const calledRef = yield* Ref.make(false);
    const valueRef = yield* Ref.make<Option.Option<A>>(Option.none());

    const terminal: Effect.Effect<void, NextE, NextR> = Effect.gen(function* () {
      yield* Ref.set(calledRef, true);
      const value = yield* next;
      yield* Ref.set(valueRef, Option.some(value));
    });

    const middlewares = isMiddlewareStack(input) ? input.middlewares : [input];

    yield* runMiddlewareChain<Ctx, E | NextE, R | NextR>(middlewares, invocation, terminal);

    const nextCalled = yield* Ref.get(calledRef);
    const value = yield* Ref.get(valueRef);

    return { nextCalled, value };
  });

function runTestMiddleware<
  Ctx,
  Provides,
  E,
  R,
  Scope extends MiddlewareScope,
  Phase extends MiddlewarePhase,
>(
  middleware: MiddlewareDefinition<Ctx, Provides, E, R, Scope, Phase>,
  invocation: Ctx,
): Effect.Effect<TestMiddlewareResult, E, R>;
function runTestMiddleware<Ctx, E, R>(
  stack: AnyMiddlewareStack<Ctx, E, R>,
  invocation: Ctx,
): Effect.Effect<TestMiddlewareResult, E, R>;
function runTestMiddleware<Ctx, E, R>(
  input: AnyMiddleware<Ctx, E, R> | AnyMiddlewareStack<Ctx, E, R>,
  invocation: Ctx,
): Effect.Effect<TestMiddlewareResult, E, R> {
  return Effect.map(executeMiddlewareWith(input, invocation, Effect.void), ({ nextCalled }) => ({
    nextCalled,
  }));
}

function runTestMiddlewareWith<
  Ctx,
  Provides,
  E,
  R,
  Scope extends MiddlewareScope,
  Phase extends MiddlewarePhase,
  A,
  NextE,
  NextR,
>(
  middleware: MiddlewareDefinition<Ctx, Provides, E, R, Scope, Phase>,
  invocation: Ctx,
  next: Effect.Effect<A, NextE, NextR>,
): Effect.Effect<TestMiddlewareWithResult<A>, E | NextE, Exclude<NextR, Provides> | R>;
function runTestMiddlewareWith<
  Ctx,
  E,
  R,
  PreProvides,
  PostProvides,
  AutoProvides,
  PreR,
  AutoR,
  A,
  NextE,
  NextR,
>(
  stack: MiddlewareStack<Ctx, E, R, PreProvides, PostProvides, AutoProvides, PreR, AutoR>,
  invocation: Ctx,
  next: Effect.Effect<A, NextE, NextR>,
): Effect.Effect<
  TestMiddlewareWithResult<A>,
  E | NextE,
  Exclude<NextR, PreProvides | PostProvides> | R
>;
function runTestMiddlewareWith<Ctx, E, R, A, NextE, NextR>(
  stack: AnyMiddlewareStack<Ctx, E, R>,
  invocation: Ctx,
  next: Effect.Effect<A, NextE, NextR>,
): Effect.Effect<TestMiddlewareWithResult<A>, E | NextE, R | NextR>;
function runTestMiddlewareWith<Ctx, E, R, A, NextE, NextR>(
  input: AnyMiddleware<Ctx, E, R> | AnyMiddlewareStack<Ctx, E, R>,
  invocation: Ctx,
  next: Effect.Effect<A, NextE, NextR>,
): Effect.Effect<TestMiddlewareWithResult<A>, E | NextE, R | NextR> {
  return executeMiddlewareWith(input, invocation, next);
}

export const TestMiddleware = {
  run: runTestMiddleware,
  runWith: runTestMiddlewareWith,
} as const;
