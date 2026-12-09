import { Array as Arr, Effect, Match, Option, Schema } from "effect";
import type { Invocation } from "#bot/invocation";
import type {
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  UpdateResponder,
} from "#bot/responders";

type ResponderService = InitialResponder | UpdateResponder | DeferredResponder | FollowupResponder;

export const MiddlewarePhase = Schema.Literals(["pre-ack", "post-ack"]);

export type MiddlewarePhase = typeof MiddlewarePhase.Type;

export const MiddlewareScope = Schema.Literals(["all", "execute"]);

export type MiddlewareScope = typeof MiddlewareScope.Type;

export interface MiddlewareDefinition<
  ContextInput = Invocation,
  Provides = never,
  E = never,
  R = never,
  Scope extends MiddlewareScope = "all",
  Phase extends MiddlewarePhase = "post-ack",
> {
  readonly kind: "Middleware";
  readonly name: string;
  readonly scope: Scope;
  readonly phase: Phase;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}

export type MiddlewareTuple<MwE = never, MwR = never> = ReadonlyArray<
  MiddlewareDefinition<Invocation, never, MwE, MwR, MiddlewareScope, MiddlewarePhase>
>;

export type MiddlewareProvides<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer Provides,
    infer _E,
    infer _R,
    infer _Scope,
    infer _Phase
  >
    ? Provides
    : never;

export type PreAckMiddlewareProvides<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer Provides,
    infer _E,
    infer _R,
    infer _Scope,
    "pre-ack"
  >
    ? Provides
    : never;

export type PostAckMiddlewareProvides<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer Provides,
    infer _E,
    infer _R,
    infer _Scope,
    "post-ack"
  >
    ? Provides
    : never;

export type AutocompleteMiddlewareProvides<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer Provides,
    infer _E,
    infer _R,
    "all",
    infer _Phase
  >
    ? Provides
    : never;

export type MiddlewareError<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer _Provides,
    infer E,
    infer _R,
    infer _Scope,
    infer _Phase
  >
    ? E
    : never;

export type MiddlewareRequirements<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer _Provides,
    infer _E,
    infer R,
    infer _Scope,
    infer _Phase
  >
    ? R
    : never;

export type MiddlewareScopeOf<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer _Provides,
    infer _E,
    infer _R,
    infer Scope,
    infer _Phase
  >
    ? Scope
    : never;

export type MiddlewarePhaseOf<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer _Provides,
    infer _E,
    infer _R,
    infer _Scope,
    infer Phase
  >
    ? Phase
    : never;

export type DisallowRespondersInMiddleware<Mws> =
  Extract<
    MiddlewareRequirements<Mws extends ReadonlyArray<infer Item> ? Item : never>,
    ResponderService
  > extends never
    ? Mws
    : never;

export interface AnyMiddleware<ContextInput = Invocation, E = never, R = never> {
  readonly kind: "Middleware";
  readonly name: string;
  readonly scope: MiddlewareScope;
  readonly phase: MiddlewarePhase;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, NextR | R>;
}

export interface MiddlewareMakeOptions<
  ContextInput,
  Provides,
  E,
  R,
  Scope extends MiddlewareScope = Extract<R, ResponderService> extends never ? "all" : "execute",
  Phase extends MiddlewarePhase = "post-ack",
> {
  readonly name: string;
  readonly scope?: Scope;
  readonly phase?: Phase;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}

export interface PartitionedMiddleware<ContextInput, E, R> {
  readonly preAck: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>;
  readonly postAck: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>;
}

export const filterAutocompleteMiddleware = <ContextInput, E, R>(
  middlewares: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>,
): ReadonlyArray<AnyMiddleware<ContextInput, E, R>> =>
  middlewares.filter((middleware) => middleware.scope === "all");

export const partitionMiddlewareByPhase = <ContextInput, E, R>(
  middlewares: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>,
): PartitionedMiddleware<ContextInput, E, R> => {
  const preAck: Array<AnyMiddleware<ContextInput, E, R>> = [];
  const postAck: Array<AnyMiddleware<ContextInput, E, R>> = [];

  for (const middleware of middlewares) {
    Match.value(middleware.phase).pipe(
      Match.when("pre-ack", () => {
        preAck.push(middleware);
      }),
      Match.when("post-ack", () => {
        postAck.push(middleware);
      }),
      Match.exhaustive,
    );
  }

  return { preAck, postAck };
};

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
              attributes: {
                middleware: middleware.name,
                phase: middleware.phase,
              },
            }),
          ),
        );
      },
    });
  }

  return current;
};

type RequireNoResponders<R, T> = Extract<R, ResponderService> extends never ? T : never;

function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: MiddlewareMakeOptions<ContextInput, Provides, E, R, "execute", "pre-ack"> & {
    readonly phase: RequireNoResponders<R, "pre-ack">;
    readonly scope: "execute";
  },
): MiddlewareDefinition<ContextInput, Provides, E, R, "execute", "pre-ack">;
function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: MiddlewareMakeOptions<ContextInput, Provides, E, R, "all", "pre-ack"> & {
    readonly phase: RequireNoResponders<R, "pre-ack">;
    readonly scope?: RequireNoResponders<R, "all">;
  },
): MiddlewareDefinition<ContextInput, Provides, E, R, "all", "pre-ack">;
function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: MiddlewareMakeOptions<ContextInput, Provides, E, R, "execute", "post-ack"> & {
    readonly phase?: "post-ack";
    readonly scope: "execute";
  },
): MiddlewareDefinition<ContextInput, Provides, E, R, "execute", "post-ack">;
function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: MiddlewareMakeOptions<
    ContextInput,
    Provides,
    E,
    R,
    Extract<R, ResponderService> extends never ? "all" : "execute",
    "post-ack"
  > &
    (Extract<R, ResponderService> extends never
      ? { readonly phase?: "post-ack"; readonly scope?: "all" }
      : { readonly phase?: "post-ack"; readonly scope: "execute" }),
): MiddlewareDefinition<ContextInput, Provides, E, R, "all", "post-ack">;
function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: MiddlewareMakeOptions<ContextInput, Provides, E, R, MiddlewareScope, MiddlewarePhase>,
): MiddlewareDefinition<ContextInput, Provides, E, R, MiddlewareScope, MiddlewarePhase> {
  const scope: MiddlewareScope = Option.getOrElse(
    Option.fromUndefinedOr(options.scope),
    () => "all",
  );

  const phase: MiddlewarePhase = Option.getOrElse(
    Option.fromUndefinedOr(options.phase),
    () => "post-ack",
  );

  return {
    kind: "Middleware",
    name: options.name,
    scope,
    phase,
    run: options.run,
  };
}

export const Middleware = {
  make: makeMiddleware,
  runChain: runMiddlewareChain,
} as const;
