import { Effect, type Layer, Match, Schema } from "effect";
import type { GatewayEvent, GatewayEventTag } from "effecord/model/gateway";
import { ApplicationCommandType } from "effecord/model/interaction";
import type { CreateApplicationCommandBody } from "effecord/rest";
import { encodeCustomId, hashRoutePath } from "../custom-id/codec";
import { CustomIdDecodeError, type CustomIdOverflowError } from "../errors";
import type { GatewayCapability } from "../runtime/context";
import type { Invocation, SlashOptionRecord } from "./invocation";
import type {
  MiddlewareDefinition,
  MiddlewareError,
  MiddlewareProvides,
  MiddlewareRequirements,
} from "./middleware";
import { compileCommandOptions, extractSlashOptions, type CommandOptionsSchema } from "./options";
import type {
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  RenderableMessagePayload,
  UpdateResponder,
} from "./responders";

export type CommandTrigger = "slash" | "user-menu" | "message-menu";

export type AckPolicy = "Immediate" | "Defer" | "DeferEphemeral" | "DeferUpdate";

export type AllResponders =
  | InitialResponder
  | UpdateResponder
  | DeferredResponder
  | FollowupResponder;

export type ResponderRequirementsFor<Policy extends AckPolicy> = Policy extends "Immediate"
  ? InitialResponder | UpdateResponder
  : DeferredResponder | FollowupResponder;

export interface CommandHandlerContext {
  readonly invocation: Invocation;
  readonly options: SlashOptionRecord;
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
  ) => Effect.Effect<void, E, R>;
}

export type PageDelivery = "reply" | "update" | "followup";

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

export interface ActionHandlerContext {
  readonly invocation: Invocation;
  readonly params: ReadonlyArray<ActionParamValue>;
}

export interface ActionRouteDefinition<E = never, R = never> {
  readonly kind: "ActionRoute";
  readonly id?: string;
  readonly routePath: string;
  readonly ackPolicy: AckPolicy;
  readonly routeKey: Effect.Effect<string>;
  readonly link: (
    params: ReadonlyArray<ActionParamValue>,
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
  readonly execute: (
    event: GatewayEvent,
    gatewayLayer: Layer.Layer<GatewayCapability>,
  ) => Effect.Effect<void, E, R>;
}

export type AnyBotRoute<E = never, R = never> =
  | CommandRouteDefinition<E, R>
  | ActionRouteDefinition<E, R>
  | EventRouteDefinition<GatewayEventTag, E, R>;

const DEFAULT_TRIGGERS: readonly [CommandTrigger] = ["slash"];

const applyNonEmptyMiddleware = <Provides, MwE, MwR, E, R>(
  middlewares: readonly [
    MiddlewareDefinition<Invocation, Provides, MwE, MwR>,
    ...ReadonlyArray<MiddlewareDefinition<Invocation, Provides, MwE, MwR>>,
  ],
  invocation: Invocation,
  terminal: Effect.Effect<void, E, R>,
): Effect.Effect<void, E | MwE, Exclude<R | MwR, Provides> | MwR> => {
  const [first, ...rest] = middlewares;
  let inner: Effect.Effect<void, E | MwE, R | MwR> = terminal;

  for (let index = rest.length - 1; index >= 0; index -= 1) {
    const mw = rest[index];

    if (mw !== undefined) {
      const next = inner;

      inner = Effect.suspend(() =>
        mw.run<E | MwE, R | MwR>(invocation, next).pipe(
          Effect.withSpan("conducord.middleware", {
            attributes: { middleware: mw.name },
          }),
        ),
      );
    }
  }

  return Effect.suspend(() =>
    first.run<E | MwE, R | MwR>(invocation, inner).pipe(
      Effect.withSpan("conducord.middleware", {
        attributes: { middleware: first.name },
      }),
    ),
  );
};

const compileCommandBodies = (
  name: string,
  description: string,
  triggers: readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>],
  options: CommandOptionsSchema | undefined,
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
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  E,
  R,
> {
  readonly name: string;
  readonly description: string;
  readonly triggers?: readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>];
  readonly options?: Opts;
  readonly ackPolicy?: Policy;
  readonly handler: (context: CommandHandlerContext) => Effect.Effect<void, E, R>;
}

interface CommandMakeWithMiddlewareOptions<
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  Provides,
  MwE,
  MwR,
  E,
  R,
> extends CommandMakeBaseOptions<Opts, Policy, E, R> {
  readonly middleware: readonly [
    MiddlewareDefinition<Invocation, Provides, MwE, MwR>,
    ...ReadonlyArray<MiddlewareDefinition<Invocation, Provides, MwE, MwR>>,
  ];
}

function makeCommand<
  Opts extends CommandOptionsSchema = Readonly<Record<string, never>>,
  Policy extends AckPolicy = "Immediate",
  E = never,
  R = never,
>(
  config: CommandMakeBaseOptions<Opts, Policy, E, R> & { readonly middleware?: undefined },
): CommandRouteDefinition<E, Exclude<R, AllResponders>>;
function makeCommand<
  Opts extends CommandOptionsSchema = Readonly<Record<string, never>>,
  Policy extends AckPolicy = "Immediate",
  Provides = never,
  MwE = never,
  MwR = never,
  E = never,
  R = never,
>(
  config: CommandMakeWithMiddlewareOptions<Opts, Policy, Provides, MwE, MwR, E, R>,
): CommandRouteDefinition<E | MwE, Exclude<Exclude<R | MwR, Provides> | MwR, AllResponders>>;
function makeCommand<
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  Provides = never,
  MwE = never,
  MwR = never,
  E = never,
  R = never,
>(
  config:
    | (CommandMakeBaseOptions<Opts, Policy, E, R> & { readonly middleware?: undefined })
    | CommandMakeWithMiddlewareOptions<Opts, Policy, Provides, MwE, MwR, E, R>,
): CommandRouteDefinition<E | MwE, Exclude<R | MwR, AllResponders>> {
  const triggers = config.triggers ?? DEFAULT_TRIGGERS;
  const ackPolicy: AckPolicy = config.ackPolicy ?? "Immediate";
  const middleware = config.middleware;

  const toCreateApplicationCommandBodies = (): ReadonlyArray<CreateApplicationCommandBody> =>
    compileCommandBodies(config.name, config.description, triggers, config.options);

  const execute = (
    invocation: Invocation,
    responders: Layer.Layer<AllResponders>,
  ): Effect.Effect<void, E | MwE, Exclude<R | MwR, AllResponders>> => {
    const rawOptions = Match.value(invocation).pipe(
      Match.tag("SlashInvocation", (slash) => slash.options),
      Match.orElse(() => ({})),
    );

    const extracted = extractSlashOptions(rawOptions, config.options);
    const terminal = config.handler({ invocation, options: extracted });

    if (middleware === undefined) {
      return Effect.provide(terminal, responders);
    }

    return Effect.provide(
      applyNonEmptyMiddleware<Provides, MwE, MwR, E, R>(middleware, invocation, terminal),
      responders,
    );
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

interface MutableActionRouteDefinition<E, R> {
  kind: "ActionRoute";
  id?: string;
  routePath: string;
  ackPolicy: AckPolicy;
  routeKey: Effect.Effect<string>;
  link: ActionRouteDefinition<E, R>["link"];
  execute: ActionRouteDefinition<E, R>["execute"];
}

interface ActionMakeBaseOptions<Policy extends AckPolicy, E, R> {
  readonly id?: string;
  readonly routePath?: string;
  readonly params?: ReadonlyArray<ActionParamCodec<ActionParamValue>>;
  readonly ackPolicy?: Policy;
  readonly handler: (context: ActionHandlerContext) => Effect.Effect<void, E, R>;
}

interface ActionMakeWithMiddlewareOptions<
  Policy extends AckPolicy,
  Provides,
  MwE,
  MwR,
  E,
  R,
> extends ActionMakeBaseOptions<Policy, E, R> {
  readonly middleware: readonly [
    MiddlewareDefinition<Invocation, Provides, MwE, MwR>,
    ...ReadonlyArray<MiddlewareDefinition<Invocation, Provides, MwE, MwR>>,
  ];
}

function makeAction<Policy extends AckPolicy = "DeferUpdate", E = never, R = never>(
  config: ActionMakeBaseOptions<Policy, E, R> & { readonly middleware?: undefined },
): ActionRouteDefinition<E, Exclude<R, AllResponders>>;
function makeAction<
  Policy extends AckPolicy = "DeferUpdate",
  Provides = never,
  MwE = never,
  MwR = never,
  E = never,
  R = never,
>(
  config: ActionMakeWithMiddlewareOptions<Policy, Provides, MwE, MwR, E, R>,
): ActionRouteDefinition<E | MwE, Exclude<Exclude<R | MwR, Provides> | MwR, AllResponders>>;
function makeAction<
  Policy extends AckPolicy,
  Provides = never,
  MwE = never,
  MwR = never,
  E = never,
  R = never,
>(
  config:
    | (ActionMakeBaseOptions<Policy, E, R> & { readonly middleware?: undefined })
    | ActionMakeWithMiddlewareOptions<Policy, Provides, MwE, MwR, E, R>,
): ActionRouteDefinition<E | MwE, Exclude<R | MwR, AllResponders>> {
  const routePath = config.routePath ?? config.id ?? "action/anonymous";
  const ackPolicy: AckPolicy = config.ackPolicy ?? "DeferUpdate";
  const middleware = config.middleware;

  const routeKey: Effect.Effect<string> =
    config.id !== undefined ? Effect.succeed(config.id) : hashRoutePath(routePath);

  const link = (
    params: ReadonlyArray<ActionParamValue>,
  ): Effect.Effect<string, CustomIdOverflowError | CustomIdDecodeError> =>
    Effect.gen(function* () {
      const resolvedKey = yield* routeKey;
      const encodedParams: Array<string> = [];

      if (config.params !== undefined) {
        for (let index = 0; index < config.params.length; index += 1) {
          const codec = config.params[index];
          const value = params[index];

          if (codec !== undefined && value !== undefined) {
            const encoded = yield* Schema.encodeEffect(codec)(value).pipe(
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

      return yield* encodeCustomId(resolvedKey, encodedParams);
    });

  const execute = (
    invocation: Invocation,
    rawParams: ReadonlyArray<string>,
    responders: Layer.Layer<AllResponders>,
  ): Effect.Effect<void, E | MwE | CustomIdDecodeError, Exclude<R | MwR, AllResponders>> => {
    const terminal = Effect.gen(function* () {
      const decoded: Array<ActionParamValue> = [];

      if (config.params !== undefined) {
        for (let index = 0; index < config.params.length; index += 1) {
          const codec = config.params[index];
          const raw = rawParams[index] ?? "";

          if (codec !== undefined) {
            const value = yield* Schema.decodeEffect(codec)(raw).pipe(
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

      return yield* config.handler({
        invocation,
        params: decoded,
      });
    });

    if (middleware === undefined) {
      return Effect.provide(terminal, responders);
    }

    return Effect.provide(
      applyNonEmptyMiddleware<Provides, MwE, MwR, E | CustomIdDecodeError, R>(
        middleware,
        invocation,
        terminal,
      ),
      responders,
    );
  };

  const definition: MutableActionRouteDefinition<E | MwE, Exclude<R | MwR, AllResponders>> = {
    kind: "ActionRoute",
    routePath,
    ackPolicy,
    routeKey,
    link,
    execute,
  };

  if (config.id !== undefined) {
    definition.id = config.id;
  }

  return definition;
}

export const Action = {
  make: makeAction,
} as const;

const isMatchingGatewayEvent = <Tag extends GatewayEventTag>(
  event: GatewayEvent,
  expectedTag: Tag,
): event is Extract<GatewayEvent, { readonly _tag: Tag }> => event._tag === expectedTag;

export const Event = {
  make: <Tag extends GatewayEventTag, E = never, R = never>(
    config: EventMakeOptions<Tag, E, R>,
  ): EventRouteDefinition<Tag, E, Exclude<R, GatewayCapability>> => ({
    kind: "EventRoute",
    event: config.event,
    execute: (event, gatewayLayer) => {
      if (!isMatchingGatewayEvent(event, config.event)) {
        return Effect.void;
      }

      return Effect.provide(config.handler(event), gatewayLayer);
    },
  }),
} as const;

export type { MiddlewareError, MiddlewareProvides, MiddlewareRequirements };
