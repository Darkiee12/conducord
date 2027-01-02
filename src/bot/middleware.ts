import {
  Array as Arr,
  Context,
  Effect,
  type Exit,
  Match,
  Pipeable,
  Predicate,
  Result,
  Schema,
} from "effect";
import type { Invocation } from "#bot/invocation";
import type { ConducordTypeError } from "#bot/metadata";
import type { AllResponders } from "#bot/primitives";

export const MiddlewareStackTypeId: unique symbol = Symbol.for("conducord/MiddlewareStack");

export const MiddlewareFilterableTypeId: unique symbol = Symbol.for(
  "conducord/MiddlewareFilterable",
);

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
  Filterable extends boolean = boolean,
> {
  readonly kind: "Middleware";
  readonly name: string;
  readonly scope: Scope;
  readonly phase: Phase;
  readonly filterable?: true;
  readonly [MiddlewareFilterableTypeId]?: () => Filterable;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}

export type MiddlewareTupleItem<MwE = never, MwR = never> =
  | MiddlewareDefinition<Invocation, never, MwE, MwR, MiddlewareScope, MiddlewarePhase>
  | AnyMiddlewareStack<Invocation, MwE, MwR>;

export type MiddlewareTuple<MwE = never, MwR = never> = ReadonlyArray<
  MiddlewareTupleItem<MwE, MwR>
>;

export interface MiddlewareStackProvidesWitness<
  PreProvides,
  PostProvides,
  AutoProvides,
  PreR = never,
  AutoR = never,
> {
  readonly preProvides?: (value: PreProvides) => PreProvides;
  readonly postProvides?: (value: PostProvides) => PostProvides;
  readonly autoProvides?: (value: AutoProvides) => AutoProvides;
  readonly preRequirements?: () => PreR;
  readonly autoRequirements?: () => AutoR;
}

export interface MiddlewareStack<
  ContextInput = Invocation,
  out E = never,
  out R = never,
  PreProvides = never,
  PostProvides = never,
  AutoProvides = never,
  out PreR = R,
  out AutoR = R,
>
  extends Pipeable.Pipeable {
  readonly [MiddlewareStackTypeId]: MiddlewareStackProvidesWitness<
    PreProvides,
    PostProvides,
    AutoProvides,
    PreR,
    AutoR
  >;
  readonly kind: "MiddlewareStack";
  readonly middlewares: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>;
}

export interface AnyMiddlewareStack<ContextInput = Invocation, out E = never, out R = never> {
  readonly kind: "MiddlewareStack";
  readonly middlewares: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>;
}

export type MiddlewareInput<MwE = never, MwR = never> =
  | MiddlewareTuple<MwE, MwR>
  | AnyMiddlewareStack<Invocation, MwE, MwR>;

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

export type PreAckMiddlewareRequirements<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer _Provides,
    infer _E,
    infer R,
    infer _Scope,
    infer Phase
  >
    ? [Phase] extends ["post-ack"]
      ? never
      : R
    : never;

export type AutocompleteMiddlewareRequirements<M> =
  M extends MiddlewareDefinition<
    infer _Ctx,
    infer _Provides,
    infer _E,
    infer R,
    infer Scope,
    infer _Phase
  >
    ? [Scope] extends ["execute"]
      ? never
      : R
    : never;

export type MiddlewareScopeOf<M> = M extends { readonly scope: infer Scope } ? Scope : never;

export type MiddlewarePhaseOf<M> = M extends { readonly phase: infer Phase } ? Phase : never;

interface MiddlewareFoldState<E, R, PreP, PostP, AutoP, PreR, AutoR> {
  readonly e: E;
  readonly r: R;
  readonly preP: PreP;
  readonly postP: PostP;
  readonly autoP: AutoP;
  readonly preR: PreR;
  readonly autoR: AutoR;
}

type InitialMiddlewareFoldState = MiddlewareFoldState<
  never,
  never,
  never,
  never,
  never,
  never,
  never
>;

type FoldMiddlewareStep<State, Item> =
  State extends MiddlewareFoldState<
    infer E1,
    infer R1,
    infer PreP1,
    infer PostP1,
    infer AutoP1,
    infer PreR1,
    infer AutoR1
  >
    ? Item extends MiddlewareDefinition<
        infer _Ctx,
        infer Provides2,
        infer E2,
        infer R2,
        infer Scope2,
        infer Phase2
      >
      ? MiddlewareFoldState<
          E1 | E2,
          R1 | Exclude<R2, AvailableProvidesFor<PreP1, PostP1, AutoP1, Scope2, Phase2>>,
          [Phase2] extends ["pre-ack"] ? PreP1 | Provides2 : PreP1,
          [Phase2] extends ["post-ack"] ? PostP1 | Provides2 : PostP1,
          [Scope2] extends ["all"] ? AutoP1 | Provides2 : AutoP1,
          [Phase2] extends ["post-ack"] ? PreR1 : PreR1 | Exclude<R2, PreP1>,
          [Scope2] extends ["execute"] ? AutoR1 : AutoR1 | Exclude<R2, AutoP1>
        >
      : Item extends MiddlewareStack<
            infer _Ctx,
            infer E2,
            infer R2,
            infer PreP2,
            infer PostP2,
            infer AutoP2,
            infer PreR2,
            infer AutoR2
          >
        ? MiddlewareFoldState<
            E1 | E2,
            R1 | Exclude<R2, Extract<PreP1, AutoP1>>,
            PreP1 | PreP2,
            PostP1 | PostP2,
            AutoP1 | AutoP2,
            PreR1 | Exclude<PreR2, PreP1>,
            AutoR1 | Exclude<AutoR2, AutoP1>
          >
        : Item extends AnyMiddlewareStack<infer _Ctx, infer E2, infer R2>
          ? MiddlewareFoldState<
              E1 | E2,
              R1 | Exclude<R2, Extract<PreP1, AutoP1>>,
              PreP1,
              PostP1,
              AutoP1,
              PreR1 | Exclude<R2, PreP1>,
              AutoR1 | Exclude<R2, AutoP1>
            >
          : State
    : State;

type FoldMiddlewareTuple<
  Tuple extends ReadonlyArray<unknown>,
  State = InitialMiddlewareFoldState,
> = Tuple extends readonly [infer Head, ...infer Tail]
  ? FoldMiddlewareTuple<Tail, FoldMiddlewareStep<State, Head>>
  : State;

type MiddlewareTupleItemError<Item> =
  Item extends AnyMiddlewareStack<infer _Ctx, infer E, infer _R> ? E : MiddlewareError<Item>;

type MiddlewareTupleItemRequirements<Item> =
  Item extends AnyMiddlewareStack<infer _Ctx, infer _E, infer R> ? R : MiddlewareRequirements<Item>;

type MiddlewareTupleItemPreAckRequirements<Item> =
  Item extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer _Pre,
    infer _Post,
    infer _Auto,
    infer PreR,
    infer _AutoR
  >
    ? PreR
    : Item extends AnyMiddlewareStack<infer _Ctx, infer _E, infer R>
      ? R
      : PreAckMiddlewareRequirements<Item>;

type MiddlewareTupleItemAutoRequirements<Item> =
  Item extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer _Pre,
    infer _Post,
    infer _Auto,
    infer _PreR,
    infer AutoR
  >
    ? AutoR
    : Item extends AnyMiddlewareStack<infer _Ctx, infer _E, infer R>
      ? R
      : AutocompleteMiddlewareRequirements<Item>;

type MiddlewareTupleItemProvides<Item> =
  Item extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer Pre,
    infer Post,
    infer _Auto,
    infer _PreR,
    infer _AutoR
  >
    ? Pre | Post
    : MiddlewareProvides<Item>;

type MiddlewareTupleItemPreAckProvides<Item> =
  Item extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer Pre,
    infer _Post,
    infer _Auto,
    infer _PreR,
    infer _AutoR
  >
    ? Pre
    : PreAckMiddlewareProvides<Item>;

type MiddlewareTupleItemPostAckProvides<Item> =
  Item extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer _Pre,
    infer Post,
    infer _Auto,
    infer _PreR,
    infer _AutoR
  >
    ? Post
    : PostAckMiddlewareProvides<Item>;

type MiddlewareTupleItemAutoProvides<Item> =
  Item extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer _Pre,
    infer _Post,
    infer Auto,
    infer _PreR,
    infer _AutoR
  >
    ? Auto
    : AutocompleteMiddlewareProvides<Item>;

export type MiddlewareInputError<M> =
  M extends AnyMiddlewareStack<infer _Ctx, infer E, infer _R>
    ? E
    : M extends ReadonlyArray<infer Item>
      ? number extends M["length"]
        ? MiddlewareTupleItemError<Item>
        : FoldMiddlewareTuple<M>["e"]
      : never;

export type MiddlewareInputRequirements<M> =
  M extends AnyMiddlewareStack<infer _Ctx, infer _E, infer R>
    ? R
    : M extends ReadonlyArray<infer Item>
      ? number extends M["length"]
        ? MiddlewareTupleItemRequirements<Item>
        : FoldMiddlewareTuple<M>["r"]
      : never;

export type MiddlewareInputPreAckRequirements<M> =
  M extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer _Pre,
    infer _Post,
    infer _Auto,
    infer PreR,
    infer _AutoR
  >
    ? PreR
    : M extends AnyMiddlewareStack<infer _Ctx, infer _E, infer R>
      ? R
      : M extends ReadonlyArray<infer Item>
        ? number extends M["length"]
          ? MiddlewareTupleItemPreAckRequirements<Item>
          : FoldMiddlewareTuple<M>["preR"]
        : never;

export type MiddlewareInputAutoRequirements<M> =
  M extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer _Pre,
    infer _Post,
    infer _Auto,
    infer _PreR,
    infer AutoR
  >
    ? AutoR
    : M extends AnyMiddlewareStack<infer _Ctx, infer _E, infer R>
      ? R
      : M extends ReadonlyArray<infer Item>
        ? number extends M["length"]
          ? MiddlewareTupleItemAutoRequirements<Item>
          : FoldMiddlewareTuple<M>["autoR"]
        : never;

export type MiddlewareInputProvides<M> =
  M extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer Pre,
    infer Post,
    infer _Auto,
    infer _PreR,
    infer _AutoR
  >
    ? Pre | Post
    : M extends ReadonlyArray<infer Item>
      ? number extends M["length"]
        ? MiddlewareTupleItemProvides<Item>
        : FoldMiddlewareTuple<M>["preP"] | FoldMiddlewareTuple<M>["postP"]
      : never;

export type MiddlewareInputPreAckProvides<M> =
  M extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer Pre,
    infer _Post,
    infer _Auto,
    infer _PreR,
    infer _AutoR
  >
    ? Pre
    : M extends ReadonlyArray<infer Item>
      ? number extends M["length"]
        ? MiddlewareTupleItemPreAckProvides<Item>
        : FoldMiddlewareTuple<M>["preP"]
      : never;

export type MiddlewareInputPostAckProvides<M> =
  M extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer _Pre,
    infer Post,
    infer _Auto,
    infer _PreR,
    infer _AutoR
  >
    ? Post
    : M extends ReadonlyArray<infer Item>
      ? number extends M["length"]
        ? MiddlewareTupleItemPostAckProvides<Item>
        : FoldMiddlewareTuple<M>["postP"]
      : never;

export type MiddlewareInputAutoProvides<M> =
  M extends MiddlewareStack<
    infer _Ctx,
    infer _E,
    infer _R,
    infer _Pre,
    infer _Post,
    infer Auto,
    infer _PreR,
    infer _AutoR
  >
    ? Auto
    : M extends ReadonlyArray<infer Item>
      ? number extends M["length"]
        ? MiddlewareTupleItemAutoProvides<Item>
        : FoldMiddlewareTuple<M>["autoP"]
      : never;

export type DisallowRespondersInMiddleware<Mws> =
  Extract<MiddlewareInputRequirements<Mws>, AllResponders> extends never
    ? Mws
    : ConducordTypeError<"Global, plugin, and group middleware cannot require responder services (InitialResponder, DeferredResponder, UpdateResponder, FollowupResponder)">;

export interface AnyMiddleware<ContextInput = Invocation, E = never, R = never> {
  readonly kind: "Middleware";
  readonly name: string;
  readonly scope: MiddlewareScope;
  readonly phase: MiddlewarePhase;
  readonly filterable?: true;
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
  readonly filterable?: true;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}

export interface PartitionedMiddleware<ContextInput, E, R> {
  readonly preAck: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>;
  readonly postAck: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>;
}

export const resolveMiddlewareList = <ContextInput, E, R>(
  input:
    | ReadonlyArray<AnyMiddleware<ContextInput, E, R> | AnyMiddlewareStack<ContextInput, E, R>>
    | AnyMiddlewareStack<ContextInput, E, R>
    | undefined,
): ReadonlyArray<AnyMiddleware<ContextInput, E, R>> => {
  if (Predicate.isUndefined(input)) {
    return [];
  }

  if (Predicate.hasProperty(input, "kind")) {
    return input.middlewares;
  }

  const flattened: Array<AnyMiddleware<ContextInput, E, R>> = [];

  for (const item of input) {
    if (item.kind === "MiddlewareStack") {
      flattened.push(...item.middlewares);
    } else {
      flattened.push(item);
    }
  }

  return flattened;
};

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
): Effect.Effect<void, E, R> => {
  let current = terminal;

  for (let i = middlewares.length - 1; i >= 0; i -= 1) {
    const middleware = middlewares[i];

    if (middleware === undefined) {
      continue;
    }

    const next = current;

    current = middleware.run(context, next).pipe(
      Effect.withSpan("conducord.middleware", {
        attributes: {
          middleware: middleware.name,
          phase: middleware.phase,
        },
      }),
    );
  }

  return current;
};

type AvailableProvidesFor<
  PreP,
  PostP,
  AutoP,
  Scope extends MiddlewareScope,
  Phase extends MiddlewarePhase,
> = [Scope] extends ["execute"]
  ? [Phase] extends ["post-ack"]
    ? PreP | PostP
    : PreP
  : [Phase] extends ["post-ack"]
    ? Extract<PreP | PostP, AutoP>
    : Extract<PreP, AutoP>;

const makeStack = <
  ContextInput,
  E,
  R,
  PreProvides,
  PostProvides,
  AutoProvides,
  PreR = R,
  AutoR = R,
>(
  middlewares: ReadonlyArray<AnyMiddleware<ContextInput, E, R>>,
): MiddlewareStack<ContextInput, E, R, PreProvides, PostProvides, AutoProvides, PreR, AutoR> => ({
  [MiddlewareStackTypeId]: {},
  kind: "MiddlewareStack",
  middlewares,
  pipe() {
    return Pipeable.pipeArguments(this, arguments);
  },
});

const emptyMiddlewareStack: MiddlewareStack<
  Invocation,
  never,
  never,
  never,
  never,
  never,
  never,
  never
> = makeStack([]);

const fromMiddleware = <
  ContextInput,
  Provides,
  E,
  R,
  Scope extends MiddlewareScope,
  Phase extends MiddlewarePhase,
>(
  middleware: MiddlewareDefinition<ContextInput, Provides, E, R, Scope, Phase>,
): MiddlewareStack<
  ContextInput,
  E,
  R,
  [Phase] extends ["pre-ack"] ? Provides : never,
  [Phase] extends ["post-ack"] ? Provides : never,
  [Scope] extends ["all"] ? Provides : never,
  [Phase] extends ["post-ack"] ? never : R,
  [Scope] extends ["execute"] ? never : R
> => makeStack([middleware]);

function appendToStack<
  ContextInput,
  E1,
  R1,
  PreP1,
  PostP1,
  AutoP1,
  PreR1,
  AutoR1,
  Provides2,
  E2,
  R2,
  Scope2 extends MiddlewareScope,
  Phase2 extends MiddlewarePhase,
>(
  stack: MiddlewareStack<ContextInput, E1, R1, PreP1, PostP1, AutoP1, PreR1, AutoR1>,
  middleware: MiddlewareDefinition<ContextInput, Provides2, E2, R2, Scope2, Phase2>,
): MiddlewareStack<
  ContextInput,
  E1 | E2,
  R1 | Exclude<R2, AvailableProvidesFor<PreP1, PostP1, AutoP1, Scope2, Phase2>>,
  [Phase2] extends ["pre-ack"] ? PreP1 | Provides2 : PreP1,
  [Phase2] extends ["post-ack"] ? PostP1 | Provides2 : PostP1,
  [Scope2] extends ["all"] ? AutoP1 | Provides2 : AutoP1,
  [Phase2] extends ["post-ack"] ? PreR1 : PreR1 | Exclude<R2, PreP1>,
  [Scope2] extends ["execute"] ? AutoR1 : AutoR1 | Exclude<R2, AutoP1>
>;
function appendToStack<ContextInput, E1, R1, E2, R2, PreP, PostP, AutoP>(
  stack: AnyMiddlewareStack<ContextInput, E1, R1>,
  middleware: AnyMiddleware<ContextInput, E2, R2>,
): MiddlewareStack<ContextInput, E1 | E2, R1 | R2, PreP, PostP, AutoP, R1 | R2, R1 | R2> {
  return makeStack([...stack.middlewares, middleware]);
}

function mergeStacks<
  ContextInput,
  E1,
  R1,
  PreP1,
  PostP1,
  AutoP1,
  PreR1,
  AutoR1,
  E2,
  R2,
  PreP2,
  PostP2,
  AutoP2,
  PreR2,
  AutoR2,
>(
  first: MiddlewareStack<ContextInput, E1, R1, PreP1, PostP1, AutoP1, PreR1, AutoR1>,
  second: MiddlewareStack<ContextInput, E2, R2, PreP2, PostP2, AutoP2, PreR2, AutoR2>,
): MiddlewareStack<
  ContextInput,
  E1 | E2,
  R1 | Exclude<R2, Extract<PreP1, AutoP1>>,
  PreP1 | PreP2,
  PostP1 | PostP2,
  AutoP1 | AutoP2,
  PreR1 | Exclude<PreR2, PreP1>,
  AutoR1 | Exclude<AutoR2, AutoP1>
>;
function mergeStacks<ContextInput, E1, R1, E2, R2, PreP, PostP, AutoP>(
  first: AnyMiddlewareStack<ContextInput, E1, R1>,
  second: AnyMiddlewareStack<ContextInput, E2, R2>,
): MiddlewareStack<ContextInput, E1 | E2, R1 | R2, PreP, PostP, AutoP, R1 | R2, R1 | R2> {
  return makeStack([...first.middlewares, ...second.middlewares]);
}

const andThenMiddleware =
  <ContextInput, Provides2, E2, R2, Scope2 extends MiddlewareScope, Phase2 extends MiddlewarePhase>(
    middleware: MiddlewareDefinition<ContextInput, Provides2, E2, R2, Scope2, Phase2>,
  ) =>
  <E1, R1, PreP1, PostP1, AutoP1, PreR1, AutoR1>(
    stack: MiddlewareStack<ContextInput, E1, R1, PreP1, PostP1, AutoP1, PreR1, AutoR1>,
  ): MiddlewareStack<
    ContextInput,
    E1 | E2,
    R1 | Exclude<R2, AvailableProvidesFor<PreP1, PostP1, AutoP1, Scope2, Phase2>>,
    [Phase2] extends ["pre-ack"] ? PreP1 | Provides2 : PreP1,
    [Phase2] extends ["post-ack"] ? PostP1 | Provides2 : PostP1,
    [Scope2] extends ["all"] ? AutoP1 | Provides2 : AutoP1,
    [Phase2] extends ["post-ack"] ? PreR1 : PreR1 | Exclude<R2, PreP1>,
    [Scope2] extends ["execute"] ? AutoR1 : AutoR1 | Exclude<R2, AutoP1>
  > =>
    appendToStack(stack, middleware);

const concatMiddlewareStack =
  <ContextInput, E2, R2, PreP2, PostP2, AutoP2, PreR2, AutoR2>(
    second: MiddlewareStack<ContextInput, E2, R2, PreP2, PostP2, AutoP2, PreR2, AutoR2>,
  ) =>
  <E1, R1, PreP1, PostP1, AutoP1, PreR1, AutoR1>(
    first: MiddlewareStack<ContextInput, E1, R1, PreP1, PostP1, AutoP1, PreR1, AutoR1>,
  ): MiddlewareStack<
    ContextInput,
    E1 | E2,
    R1 | Exclude<R2, Extract<PreP1, AutoP1>>,
    PreP1 | PreP2,
    PostP1 | PostP2,
    AutoP1 | AutoP2,
    PreR1 | Exclude<PreR2, PreP1>,
    AutoR1 | Exclude<AutoR2, AutoP1>
  > =>
    mergeStacks(first, second);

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
  readonly filterable?: true;
  readonly run: <NextE, NextR>(
    context: ContextInput,
    next: Effect.Effect<void, NextE, NextR>,
  ) => Effect.Effect<void, E | NextE, Exclude<NextR, Provides> | R>;
}): MiddlewareDefinition<ContextInput, Provides, E, R, MiddlewareScope, MiddlewarePhase> {
  const scope = Predicate.isString(options.scope) ? options.scope : "all";
  const phase = Predicate.isString(options.phase) ? options.phase : "post-ack";

  if (options.filterable === true) {
    return {
      kind: "Middleware",
      name: options.name,
      scope,
      phase,
      filterable: true as const,
      run: options.run,
    };
  }

  return {
    kind: "Middleware",
    name: options.name,
    scope,
    phase,
    run: options.run,
  };
}

const chainMiddleware = <const Mws extends ReadonlyArray<MiddlewareTupleItem<unknown, unknown>>>(
  ...middlewares: Mws
): MiddlewareStack<
  Invocation,
  FoldMiddlewareTuple<Mws>["e"],
  FoldMiddlewareTuple<Mws>["r"],
  FoldMiddlewareTuple<Mws>["preP"],
  FoldMiddlewareTuple<Mws>["postP"],
  FoldMiddlewareTuple<Mws>["autoP"],
  FoldMiddlewareTuple<Mws>["preR"],
  FoldMiddlewareTuple<Mws>["autoR"]
> => makeStack(resolveMiddlewareList(middlewares));

export const Middleware = {
  make: makeMiddleware,
  empty: emptyMiddlewareStack,
  from: fromMiddleware,
  chain: chainMiddleware,
  andThen: andThenMiddleware,
  concat: concatMiddlewareStack,
  runChain: runMiddlewareChain,
} as const;

export type PreAckRollbackHook = (exit: Exit.Exit<void, unknown>) => Effect.Effect<void>;

export const PreAckRollbackHooks = Context.Reference<ReadonlyArray<PreAckRollbackHook>>(
  "conducord/PreAckRollbackHooks",
  { defaultValue: () => [] },
);

export const runPreAckRollbackHooks = (
  context: Context.Context<never>,
  exit: Exit.Exit<void, unknown>,
): Effect.Effect<void> => {
  const hooks = Context.get(context, PreAckRollbackHooks);

  if (hooks.length === 0) {
    return Effect.void;
  }

  return Effect.forEach(
    hooks,
    (hook) => Effect.suspend(() => hook(exit)).pipe(Effect.ignoreCause),
    { discard: true },
  );
};
