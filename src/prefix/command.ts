import { Effect, Option } from "effect";
import type { PrefixArgumentError } from "./errors.js";
import {
  runPrefixMiddlewareChain,
  type AnyPrefixMiddleware,
  type PrefixMiddlewareError,
  type PrefixMiddlewareProvides,
  type PrefixMiddlewareRequirements,
  type PrefixMiddlewareTuple,
} from "./middleware.js";
import {
  validatePrefixArgs,
  type AnyPrefixOptionDescriptor,
  type InferPrefixArgs,
  type ValidatePrefixArgs,
} from "./options.js";
import { parsePositionalArgs, type TokenSpan } from "./parser.js";
import { PrefixResponder, type PrefixResponderService } from "./responder.js";
import { PrefixInvocation, type PrefixInvocationData } from "./types.js";

export interface PrefixCommandContext<ParsedArgs> {
  readonly args: ParsedArgs;
  readonly invocation: PrefixInvocationData;
  readonly responder: PrefixResponderService;
}

export interface PrefixCommandMakeOptions<
  Name extends string,
  Args extends ReadonlyArray<AnyPrefixOptionDescriptor>,
  MwE,
  MwR,
  Mws extends PrefixMiddlewareTuple<MwE, MwR>,
  E,
  R,
> {
  readonly name: Name;
  readonly aliases?: ReadonlyArray<string>;
  readonly description?: string;
  readonly args?: Args & ValidatePrefixArgs<NoInfer<Args>>;
  readonly middleware?: Mws & PrefixMiddlewareTuple<MwE, MwR>;
  readonly handler: (ctx: PrefixCommandContext<InferPrefixArgs<Args>>) => Effect.Effect<void, E, R>;
}

export interface PrefixCommandDefinition<Name extends string = string, E = never, R = never> {
  readonly kind: "PrefixCommand";
  readonly name: Name;
  readonly aliases: ReadonlyArray<string>;
  readonly description: Option.Option<string>;
  readonly args: ReadonlyArray<AnyPrefixOptionDescriptor>;
  readonly execute: (
    invocation: PrefixInvocationData,
    responder: PrefixResponderService,
    argsSlice: string,
    tokens: ReadonlyArray<TokenSpan>,
  ) => Effect.Effect<void, E | PrefixArgumentError, R>;
}

export type AnyPrefixCommand<E = never, R = never> = PrefixCommandDefinition<string, E, R>;

export type PrefixCommandError<C> =
  C extends PrefixCommandDefinition<infer _Name, infer E, infer _R> ? E : never;

export type PrefixCommandRequirements<C> =
  C extends PrefixCommandDefinition<infer _Name, infer _E, infer R> ? R : never;

const EMPTY_ALIASES: ReadonlyArray<string> = [];
const EMPTY_ARGS: ReadonlyArray<AnyPrefixOptionDescriptor> = [];
const EMPTY_MIDDLEWARE: ReadonlyArray<AnyPrefixMiddleware<never, never>> = [];

function makePrefixCommand<
  const Name extends string,
  const Args extends ReadonlyArray<AnyPrefixOptionDescriptor> = readonly [],
  MwE = never,
  MwR = never,
  const Mws extends PrefixMiddlewareTuple<MwE, MwR> = readonly [],
  E = never,
  R = never,
>(
  options: PrefixCommandMakeOptions<Name, Args, MwE, MwR, Mws, E, R>,
): PrefixCommandDefinition<
  Name,
  E | PrefixMiddlewareError<Mws[number]>,
  | Exclude<R, PrefixInvocation | PrefixResponder | PrefixMiddlewareProvides<Mws[number]>>
  | PrefixMiddlewareRequirements<Mws[number]>
>;
function makePrefixCommand<
  Name extends string,
  Args extends ReadonlyArray<AnyPrefixOptionDescriptor>,
  MwE,
  MwR,
  Mws extends PrefixMiddlewareTuple<MwE, MwR>,
  E,
  R,
>(
  options: PrefixCommandMakeOptions<Name, Args, MwE, MwR, Mws, E, R>,
): PrefixCommandDefinition<Name, E | MwE, R | MwR> {
  const args: ReadonlyArray<AnyPrefixOptionDescriptor> = options.args ?? EMPTY_ARGS;

  validatePrefixArgs(args);

  const aliases = options.aliases ?? EMPTY_ALIASES;
  const description = Option.fromUndefinedOr(options.description);

  const middlewares: ReadonlyArray<AnyPrefixMiddleware<MwE, MwR>> =
    options.middleware ?? EMPTY_MIDDLEWARE;

  return {
    kind: "PrefixCommand",
    name: options.name,
    aliases,
    description,
    args,
    execute: (invocation, responder, argsSlice, tokens) => {
      const terminal: Effect.Effect<void, E | MwE | PrefixArgumentError, R | MwR> =
        parsePositionalArgs(options.name, options.args ?? EMPTY_ARGS, argsSlice, tokens).pipe(
          Effect.flatMap((parsedArgs) =>
            options.handler({
              args: parsedArgs,
              invocation,
              responder,
            }),
          ),
          Effect.provideService(PrefixInvocation, invocation),
          Effect.provideService(PrefixResponder, responder),
        );

      return runPrefixMiddlewareChain(middlewares, invocation, terminal).pipe(
        Effect.provideService(PrefixInvocation, invocation),
        Effect.provideService(PrefixResponder, responder),
      );
    },
  };
}

export const PrefixCommand = {
  make: makePrefixCommand,
} as const;
