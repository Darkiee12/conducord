import { Array as Arr, Effect, Match, Predicate, Result, Schema } from "effect";
import type { Invocation } from "#bot/invocation";
import type { ConducordTypeError } from "#bot/metadata";
import type { AllResponders } from "#bot/primitives";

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

export type MiddlewareScopeOf<M> = M extends { readonly scope: infer Scope } ? Scope : never;

export type MiddlewarePhaseOf<M> = M extends { readonly phase: infer Phase } ? Phase : never;

export type DisallowRespondersInMiddleware<Mws> =
  Extract<
    MiddlewareRequirements<Mws extends ReadonlyArray<infer Item> ? Item : never>,
    AllResponders
  > extends never
    ? Mws
    : ConducordTypeError<"Global, plugin, and group middleware cannot require responder services (InitialResponder, DeferredResponder, UpdateResponder, FollowupResponder)">;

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
  Scope extends MiddlewareScope = Extract<R, AllResponders> extends never ? "all" : "execute",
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
  const [preAck, postAck] = Arr.partition(middlewares, (middleware) =>
    Match.value(middleware.phase).pipe(
      Match.when("pre-ack", () => Result.succeed(middleware)),
      Match.when("post-ack", () => Result.fail(middleware)),
      Match.exhaustive,
    ),
  );

  return { preAck, postAck };
};

export const runMiddlewareChain = <ContextInput, E, R>(
  middlewares: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>,
  context: ContextInput,
  terminal: Effect.Effect<void, E, R>,
): Effect.Effect<void, E, R> =>
  Arr.reduceRight(middlewares, terminal, (next, middleware) =>
    Effect.suspend(() =>
      middleware.run(context, next).pipe(
        Effect.withSpan("conducord.middleware", {
          attributes: {
            middleware: middleware.name,
            phase: middleware.phase,
          },
        }),
      ),
    ),
  );

type RequireNoRespondersForPreAck<R> =
  Extract<R, AllResponders> extends never
    ? "pre-ack"
    : ConducordTypeError<"Pre-ack middleware (phase: 'pre-ack') cannot require responder services">;

type RequireNoRespondersForAllScope<R> =
  Extract<R, AllResponders> extends never
    ? "all"
    : ConducordTypeError<"Middleware with scope: 'all' (which runs on autocomplete) cannot require responder services; set scope: 'execute'">;

type RequireExecuteScopeForResponders<R> =
  Extract<R, AllResponders> extends never
    ? { readonly phase?: "post-ack"; readonly scope?: "all" }
    : {
        readonly phase?:
          | "post-ack"
          | ConducordTypeError<"Pre-ack middleware (phase: 'pre-ack') cannot require responder services">;
        readonly scope:
          | "execute"
          | ConducordTypeError<"Middleware requiring responder services cannot use scope: 'all' (which runs on autocomplete) or omit scope; set scope: 'execute'">;
      };

function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: MiddlewareMakeOptions<ContextInput, Provides, E, R, "execute", "pre-ack"> & {
    readonly phase: RequireNoRespondersForPreAck<R>;
    readonly scope: "execute";
  },
): MiddlewareDefinition<ContextInput, Provides, E, R, "execute", "pre-ack">;
function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: MiddlewareMakeOptions<ContextInput, Provides, E, R, "all", "pre-ack"> & {
    readonly phase: RequireNoRespondersForPreAck<R>;
    readonly scope?: RequireNoRespondersForAllScope<R>;
  },
): MiddlewareDefinition<ContextInput, Provides, E, R, "all", "pre-ack">;
function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: MiddlewareMakeOptions<ContextInput, Provides, E, R, "execute", "post-ack"> & {
    readonly phase?: "post-ack";
    readonly scope: "execute";
  },
): MiddlewareDefinition<ContextInput, Provides, E, R, "execute", "post-ack">;
function makeMiddleware<Provides = never, E = never, R = never, ContextInput = Invocation>(
  options: {
    readonly name: string;
    readonly run: <NextE, NextR>(
      context: ContextInput,
      next: Effect.Effect<void, NextE, NextR>,
    ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
  } & RequireExecuteScopeForResponders<R>,
): MiddlewareDefinition<
  ContextInput,
  Provides,
  E,
  R,
  Extract<R, AllResponders> extends never ? "all" : "execute",
  "post-ack"
>;
function makeMiddleware<
  Provides = never,
  E = never,
  R = never,
  ContextInput = Invocation,
>(options: {
  readonly name: string;
  readonly scope?: MiddlewareScope | ConducordTypeError<string>;
  readonly phase?: MiddlewarePhase | ConducordTypeError<string>;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}): MiddlewareDefinition<ContextInput, Provides, E, R, MiddlewareScope, MiddlewarePhase> {
  return {
    kind: "Middleware",
    name: options.name,
    scope: Predicate.isString(options.scope) ? options.scope : "all",
    phase: Predicate.isString(options.phase) ? options.phase : "post-ack",
    run: options.run,
  };
}

export const Middleware = {
  make: makeMiddleware,
  runChain: runMiddlewareChain,
} as const;
