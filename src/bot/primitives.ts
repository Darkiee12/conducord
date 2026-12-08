import { Array as Arr, Effect, HashMap, type Layer, Match, Option, Schema } from "effect";
import type { GatewayEvent, GatewayEventTag } from "effecord/model/gateway";
import { ApplicationCommandType } from "effecord/model/interaction";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type { Invocation } from "#bot/invocation";
import type {
  ValidCommandDescription,
  ValidContextMenuName,
  ValidOptionsMap,
  ValidSlashName,
} from "#bot/metadata";
import type {
  MiddlewareDefinition,
  MiddlewareError,
  MiddlewareProvides,
  MiddlewareRequirements,
} from "#bot/middleware";
import {
  compileCommandOptions,
  extractSlashOptions,
  type CommandOptionsSchema,
  type InferCommandOptions,
  type SlashOptionError,
} from "#bot/options";
import type {
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  RenderableMessagePayload,
  UpdateResponder,
} from "#bot/responders";
import { encodeCustomId, hashRoutePath } from "#custom-id/codec";
import { CustomIdDecodeError, type CustomIdOverflowError } from "#errors";
import type { GatewayCapability } from "#runtime/context";

export const CommandTrigger = Schema.Literals(["slash", "user-menu", "message-menu"]);

export type CommandTrigger = typeof CommandTrigger.Type;

export const AckPolicy = Schema.Literals(["Immediate", "Defer", "DeferEphemeral", "DeferUpdate"]);

export type AckPolicy = typeof AckPolicy.Type;

export const PageDelivery = Schema.Literals(["reply", "update", "followup"]);

export type PageDelivery = typeof PageDelivery.Type;

export type AllResponders =
  | InitialResponder
  | UpdateResponder
  | DeferredResponder
  | FollowupResponder;

export type ResponderRequirementsFor<Policy extends AckPolicy> = Policy extends "Immediate"
  ? InitialResponder | UpdateResponder
  : DeferredResponder | FollowupResponder;

export interface CommandHandlerContext<Opts extends CommandOptionsSchema = CommandOptionsSchema> {
  readonly invocation: Invocation;
  readonly options: InferCommandOptions<Opts>;
}

export interface CommandRouteDefinition<E = never, R = never> {
  readonly kind: "CommandRoute";
  readonly name: string;
  readonly description: string;
  readonly triggers: readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>];
  readonly ackPolicy: AckPolicy;
  readonly toCreateApplicationCommandBodies: () => ReadonlyArray<CreateApplicationCommandBody>;
  readonly execute: (
    invocation: Invocation,
    responders: Layer.Layer<AllResponders>,
  ) => Effect.Effect<void, E | SlashOptionError, R>;
}

export interface PageMakeOptions<Props> {
  readonly delivery: PageDelivery;
  readonly render: (props: Props) => RenderableMessagePayload;
}

export interface PageDefinition<Props> {
  readonly kind: "Page";
  readonly delivery: PageDelivery;
  readonly render: (props: Props) => RenderableMessagePayload;
}

export type ActionParamValue = string | number | boolean;

export type ActionParamCodec<A extends ActionParamValue> = Schema.Codec<A, string, never, never>;

export type InferActionParams<Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>> = {
  readonly [K in keyof Params]: Params[K] extends ActionParamCodec<infer A> ? A : never;
};

export interface ActionHandlerContext<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
> {
  readonly invocation: Invocation;
  readonly params: InferActionParams<Params>;
}

export interface ActionRouteDefinition<E = never, R = never, Params = never> {
  readonly kind: "ActionRoute";
  readonly id: Option.Option<string>;
  readonly routePath: string;
  readonly ackPolicy: AckPolicy;
  readonly routeKey: Effect.Effect<string>;
  readonly link: (
    params: Params,
  ) => Effect.Effect<string, CustomIdOverflowError | CustomIdDecodeError>;
  readonly execute: (
    invocation: Invocation,
    rawParams: ReadonlyArray<string>,
    responders: Layer.Layer<AllResponders>,
  ) => Effect.Effect<void, E | CustomIdDecodeError, R>;
}

export interface EventMakeOptions<Tag extends GatewayEventTag, E, R> {
  readonly event: Tag;
  readonly handler: (
    event: Extract<GatewayEvent, { readonly _tag: Tag }>,
  ) => Effect.Effect<void, E, R>;
}

export interface EventRouteDefinition<
  Tag extends GatewayEventTag = GatewayEventTag,
  E = never,
  R = never,
> {
  readonly kind: "EventRoute";
  readonly event: Tag;
  readonly execute: (event: GatewayEvent) => Effect.Effect<void, E, R | GatewayCapability>;
}

export type AnyBotRoute<E = never, R = never> =
  | CommandRouteDefinition<E, R>
  | ActionRouteDefinition<E, R>
  | EventRouteDefinition<GatewayEventTag, E, R>;

type TriggerTuple = readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>];

type ValidCommandNameForTriggers<
  Name extends string,
  Triggers extends TriggerTuple,
> = "slash" extends Triggers[number] ? ValidSlashName<Name> : ValidContextMenuName<Name>;

type EmptyCommandOptions = { readonly [K in never]: never };

type NonEmptyMiddlewareTuple<MwE = never, MwR = never> = readonly [
  MiddlewareDefinition<Invocation, never, MwE, MwR>,
  ...ReadonlyArray<MiddlewareDefinition<Invocation, never, MwE, MwR>>,
];

const DEFAULT_TRIGGERS: readonly [CommandTrigger] = ["slash"];

function applyNonEmptyMiddleware<
  MwE,
  MwR,
  const Mws extends NonEmptyMiddlewareTuple<MwE, MwR>,
  E,
  R,
>(
  middlewares: Mws,
  invocation: Invocation,
  terminal: Effect.Effect<void, E, R>,
): Effect.Effect<
  void,
  E | MiddlewareError<Mws[number]>,
  Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>
>;
function applyNonEmptyMiddleware<MwE, MwR, E, R>(
  middlewares: NonEmptyMiddlewareTuple<MwE, MwR>,
  invocation: Invocation,
  terminal: Effect.Effect<void, E, R>,
): Effect.Effect<void, E | MwE, R | MwR> {
  const [first, ...rest] = middlewares;
  let inner: Effect.Effect<void, E | MwE, R | MwR> = terminal;

  for (let index = rest.length - 1; index >= 0; index -= 1) {
    Option.match(Arr.get(rest, index), {
      onNone: () => {},
      onSome: (mw) => {
        const next = inner;

        inner = Effect.suspend(() =>
          mw.run<E | MwE, R | MwR>(invocation, next).pipe(
            Effect.withSpan("conducord.middleware", {
              attributes: { middleware: mw.name },
            }),
          ),
        );
      },
    });
  }

  return Effect.suspend(() =>
    first.run<E | MwE, R | MwR>(invocation, inner).pipe(
      Effect.withSpan("conducord.middleware", {
        attributes: { middleware: first.name },
      }),
    ),
  );
}

const compileCommandBodies = (
  name: string,
  description: string,
  triggers: TriggerTuple,
  options: Option.Option<CommandOptionsSchema>,
): ReadonlyArray<CreateApplicationCommandBody> => {
  const bodies: Array<CreateApplicationCommandBody> = [];

  for (const trigger of triggers) {
    switch (trigger) {
      case "slash":
        bodies.push({
          type: ApplicationCommandType.enums.ChatInput,
          name,
          description,
          options: compileCommandOptions(options),
        });
        break;
      case "user-menu":
        bodies.push({
          type: ApplicationCommandType.enums.User,
          name,
        });
        break;
      case "message-menu":
        bodies.push({
          type: ApplicationCommandType.enums.Message,
          name,
        });
        break;
    }
  }

  return bodies;
};

interface CommandMakeBaseOptions<
  Name extends string,
  Desc extends string,
  Triggers extends TriggerTuple,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  E,
  R,
> {
  readonly name: Name & ValidCommandNameForTriggers<Name, Triggers>;
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly triggers?: Triggers;
  readonly options?: Opts & ValidOptionsMap<Opts>;
  readonly ackPolicy?: Policy;
  readonly handler: (context: CommandHandlerContext<Opts>) => Effect.Effect<void, E, R>;
}

interface CommandMakeWithMiddlewareOptions<
  Name extends string,
  Desc extends string,
  Triggers extends TriggerTuple,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  MwE,
  MwR,
  Mws extends NonEmptyMiddlewareTuple<MwE, MwR>,
  E,
  R,
> extends CommandMakeBaseOptions<Name, Desc, Triggers, Opts, Policy, E, R> {
  readonly middleware: Mws & NonEmptyMiddlewareTuple<MwE, MwR>;
}

function makeCommand<
  const Name extends string,
  const Desc extends string,
  const Triggers extends TriggerTuple = readonly ["slash"],
  Opts extends CommandOptionsSchema = EmptyCommandOptions,
  Policy extends AckPolicy = "Immediate",
  E = never,
  R = never,
>(
  config: CommandMakeBaseOptions<Name, Desc, Triggers, Opts, Policy, E, R> & {
    readonly middleware?: undefined;
  },
): CommandRouteDefinition<E, Exclude<R, ResponderRequirementsFor<Policy>>>;
function makeCommand<
  const Name extends string,
  const Desc extends string,
  const Triggers extends TriggerTuple = readonly ["slash"],
  Opts extends CommandOptionsSchema = EmptyCommandOptions,
  Policy extends AckPolicy = "Immediate",
  MwE = never,
  MwR = never,
  const Mws extends NonEmptyMiddlewareTuple<MwE, MwR> = NonEmptyMiddlewareTuple<MwE, MwR>,
  E = never,
  R = never,
>(
  config: CommandMakeWithMiddlewareOptions<Name, Desc, Triggers, Opts, Policy, MwE, MwR, Mws, E, R>,
): CommandRouteDefinition<
  E | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >
>;
function makeCommand<
  const Name extends string,
  const Desc extends string,
  const Triggers extends TriggerTuple,
  Opts extends CommandOptionsSchema,
  MwE = never,
  MwR = never,
  const Mws extends NonEmptyMiddlewareTuple<MwE, MwR> = NonEmptyMiddlewareTuple<MwE, MwR>,
  E = never,
  R = never,
>(
  config:
    | (CommandMakeBaseOptions<Name, Desc, Triggers, Opts, AckPolicy, E, R> & {
        readonly middleware?: undefined;
      })
    | CommandMakeWithMiddlewareOptions<Name, Desc, Triggers, Opts, AckPolicy, MwE, MwR, Mws, E, R>,
): CommandRouteDefinition<E | MwE, Exclude<R | MwR, AllResponders>> {
  const triggers: TriggerTuple = Option.getOrElse(
    Option.fromUndefinedOr(config.triggers),
    () => DEFAULT_TRIGGERS,
  );

  const ackPolicy: AckPolicy = Option.getOrElse(
    Option.fromUndefinedOr(config.ackPolicy),
    () => "Immediate",
  );

  const optionsSchema = Option.fromUndefinedOr(config.options);
  const middleware = Option.fromUndefinedOr(config.middleware);

  const toCreateApplicationCommandBodies = (): ReadonlyArray<CreateApplicationCommandBody> =>
    compileCommandBodies(config.name, config.description, triggers, optionsSchema);

  const execute = (
    invocation: Invocation,
    responders: Layer.Layer<AllResponders>,
  ): Effect.Effect<void, E | MwE | SlashOptionError, Exclude<R | MwR, AllResponders>> => {
    const terminal: Effect.Effect<void, E | SlashOptionError, R> = Match.value(invocation).pipe(
      Match.tag("SlashInvocation", (slash) =>
        extractSlashOptions(slash.options, optionsSchema).pipe(
          Effect.flatMap((extracted) => config.handler({ invocation, options: extracted })),
        ),
      ),
      Match.orElse(() =>
        extractSlashOptions<Opts>(HashMap.empty(), Option.none()).pipe(
          Effect.flatMap((extracted) => config.handler({ invocation, options: extracted })),
        ),
      ),
    );

    return Option.match(middleware, {
      onNone: () => Effect.provide(terminal, responders),
      onSome: (mws) =>
        Effect.provide(
          applyNonEmptyMiddleware<
            MwE,
            MwR,
            NonEmptyMiddlewareTuple<MwE, MwR>,
            E | SlashOptionError,
            R
          >(mws, invocation, terminal),
          responders,
        ),
    });
  };

  return {
    kind: "CommandRoute",
    name: config.name,
    description: config.description,
    triggers,
    ackPolicy,
    toCreateApplicationCommandBodies,
    execute,
  };
}

export const Command = {
  make: makeCommand,
} as const;

export const Page = {
  make: <Props>(config: PageMakeOptions<Props>): PageDefinition<Props> => ({
    kind: "Page",
    delivery: config.delivery,
    render: config.render,
  }),
} as const;

function encodeActionParams<const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>>(
  paramCodecs: Option.Option<Params>,
  params: InferActionParams<Params>,
): Effect.Effect<ReadonlyArray<string>, CustomIdDecodeError>;
function encodeActionParams(
  paramCodecs: Option.Option<ReadonlyArray<ActionParamCodec<ActionParamValue>>>,
  params: ReadonlyArray<ActionParamValue>,
): Effect.Effect<ReadonlyArray<string>, CustomIdDecodeError> {
  return Effect.gen(function* () {
    const encodedParams: Array<string> = [];

    if (Option.isSome(paramCodecs)) {
      const codecs = paramCodecs.value;

      for (let index = 0; index < codecs.length; index += 1) {
        const codecOption = Arr.get(codecs, index);
        const valueOption = Arr.get(params, index);

        if (Option.isSome(codecOption) && Option.isSome(valueOption)) {
          const value = valueOption.value;

          const encoded = yield* Schema.encodeEffect(codecOption.value)(value).pipe(
            Effect.mapError(
              (err) =>
                new CustomIdDecodeError({
                  raw: String(value),
                  reason: String(err),
                }),
            ),
          );

          encodedParams.push(encoded);
        } else {
          encodedParams.push("");
        }
      }
    }

    return encodedParams;
  });
}

function decodeActionParams<const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>>(
  paramCodecs: Option.Option<Params>,
  rawParams: ReadonlyArray<string>,
): Effect.Effect<InferActionParams<Params>, CustomIdDecodeError>;
function decodeActionParams(
  paramCodecs: Option.Option<ReadonlyArray<ActionParamCodec<ActionParamValue>>>,
  rawParams: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<ActionParamValue>, CustomIdDecodeError> {
  return Effect.gen(function* () {
    const decoded: Array<ActionParamValue> = [];

    if (Option.isSome(paramCodecs)) {
      const codecs = paramCodecs.value;

      for (let index = 0; index < codecs.length; index += 1) {
        const codecOption = Arr.get(codecs, index);
        const raw = Option.getOrElse(Arr.get(rawParams, index), () => "");

        if (Option.isSome(codecOption)) {
          const value = yield* Schema.decodeEffect(codecOption.value)(raw).pipe(
            Effect.mapError(
              (err) =>
                new CustomIdDecodeError({
                  raw,
                  reason: String(err),
                }),
            ),
          );

          decoded.push(value);
        }
      }
    }

    return decoded;
  });
}

interface ActionMakeBaseOptions<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  E,
  R,
> {
  readonly id?: string;
  readonly routePath?: string;
  readonly params?: Params;
  readonly ackPolicy?: Policy;
  readonly handler: (context: ActionHandlerContext<Params>) => Effect.Effect<void, E, R>;
}

interface ActionMakeWithMiddlewareOptions<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  MwE,
  MwR,
  Mws extends NonEmptyMiddlewareTuple<MwE, MwR>,
  E,
  R,
> extends ActionMakeBaseOptions<Params, Policy, E, R> {
  readonly middleware: Mws & NonEmptyMiddlewareTuple<MwE, MwR>;
}

function makeAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  Policy extends AckPolicy = "DeferUpdate",
  E = never,
  R = never,
>(
  config: ActionMakeBaseOptions<Params, Policy, E, R> & { readonly middleware?: undefined },
): ActionRouteDefinition<
  E,
  Exclude<R, ResponderRequirementsFor<Policy>>,
  InferActionParams<Params>
>;
function makeAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  Policy extends AckPolicy = "DeferUpdate",
  MwE = never,
  MwR = never,
  const Mws extends NonEmptyMiddlewareTuple<MwE, MwR> = NonEmptyMiddlewareTuple<MwE, MwR>,
  E = never,
  R = never,
>(
  config: ActionMakeWithMiddlewareOptions<Params, Policy, MwE, MwR, Mws, E, R>,
): ActionRouteDefinition<
  E | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >,
  InferActionParams<Params>
>;
function makeAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  MwE = never,
  MwR = never,
  const Mws extends NonEmptyMiddlewareTuple<MwE, MwR> = NonEmptyMiddlewareTuple<MwE, MwR>,
  E = never,
  R = never,
>(
  config:
    | (ActionMakeBaseOptions<Params, AckPolicy, E, R> & { readonly middleware?: undefined })
    | ActionMakeWithMiddlewareOptions<Params, AckPolicy, MwE, MwR, Mws, E, R>,
): ActionRouteDefinition<E | MwE, Exclude<R | MwR, AllResponders>, InferActionParams<Params>> {
  const id = Option.fromUndefinedOr(config.id);

  const routePath = Option.getOrElse(
    Option.orElse(Option.fromUndefinedOr(config.routePath), () => id),
    () => "action/anonymous",
  );

  const ackPolicy: AckPolicy = Option.getOrElse(
    Option.fromUndefinedOr(config.ackPolicy),
    () => "DeferUpdate",
  );

  const paramCodecs = Option.fromUndefinedOr(config.params);
  const middleware = Option.fromUndefinedOr(config.middleware);

  const routeKey: Effect.Effect<string> = Option.match(id, {
    onNone: () => hashRoutePath(routePath),
    onSome: (explicitId) => Effect.succeed(explicitId),
  });

  const link = (
    params: InferActionParams<Params>,
  ): Effect.Effect<string, CustomIdOverflowError | CustomIdDecodeError> =>
    Effect.gen(function* () {
      const resolvedKey = yield* routeKey;
      const encodedParams = yield* encodeActionParams<Params>(paramCodecs, params);

      return yield* encodeCustomId(resolvedKey, encodedParams);
    });

  const execute = (
    invocation: Invocation,
    rawParams: ReadonlyArray<string>,
    responders: Layer.Layer<AllResponders>,
  ): Effect.Effect<void, E | MwE | CustomIdDecodeError, Exclude<R | MwR, AllResponders>> => {
    const terminal = Effect.gen(function* () {
      const decoded = yield* decodeActionParams<Params>(paramCodecs, rawParams);

      return yield* config.handler({
        invocation,
        params: decoded,
      });
    });

    return Option.match(middleware, {
      onNone: () => Effect.provide(terminal, responders),
      onSome: (mws) =>
        Effect.provide(
          applyNonEmptyMiddleware<
            MwE,
            MwR,
            NonEmptyMiddlewareTuple<MwE, MwR>,
            E | CustomIdDecodeError,
            R
          >(mws, invocation, terminal),
          responders,
        ),
    });
  };

  return {
    kind: "ActionRoute",
    id,
    routePath,
    ackPolicy,
    routeKey,
    link,
    execute,
  };
}

export const Action = {
  make: makeAction,
} as const;

const isMatchingGatewayEvent = <Tag extends GatewayEventTag>(
  event: GatewayEvent,
  expectedTag: Tag,
): event is Extract<GatewayEvent, { readonly _tag: Tag }> => event._tag === expectedTag;

function makeEvent<Tag extends GatewayEventTag, E = never, R = never>(
  config: EventMakeOptions<Tag, E, R>,
): EventRouteDefinition<Tag, E, Exclude<R, GatewayCapability>>;
function makeEvent<Tag extends GatewayEventTag, E = never, R = never>(
  config: EventMakeOptions<Tag, E, R>,
): EventRouteDefinition<Tag, E, R> {
  return {
    kind: "EventRoute",
    event: config.event,
    execute: (event) => {
      if (!isMatchingGatewayEvent(event, config.event)) {
        return Effect.void;
      }

      return config.handler(event);
    },
  };
}

export const Event = {
  make: makeEvent,
} as const;

export type { MiddlewareError, MiddlewareProvides, MiddlewareRequirements };
