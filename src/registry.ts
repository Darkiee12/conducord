import { Effect, Option } from "effect";
import { GatewayEventBitSet, type GatewayEventTag } from "effecord/model/gateway";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type { Invocation } from "#bot/invocation";
import {
  runMiddlewareChain,
  type AnyMiddleware,
  type MiddlewareDefinition,
  type MiddlewareError,
  type MiddlewareProvides,
  type MiddlewareRequirements,
} from "#bot/middleware";
import type { SlashOptionError } from "#bot/options";
import type {
  ActionRouteDefinition,
  AnyBotRoute,
  CommandDefaults,
  CommandRouteDefinition,
  CommandTrigger,
  EventRouteDefinition,
} from "#bot/primitives";
import { RouteCollisionError, type CustomIdDecodeError } from "#errors";

export interface RouteRegistry<E = never, R = never> {
  readonly commands: ReadonlyMap<string, CommandRouteDefinition<E, R>>;
  readonly actions: ReadonlyMap<string, ActionRouteDefinition<E, R>>;
  readonly events: ReadonlyArray<EventRouteDefinition<GatewayEventTag, E, R>>;
  readonly eventsByTag: ReadonlyMap<
    GatewayEventTag,
    ReadonlyArray<EventRouteDefinition<GatewayEventTag, E, R>>
  >;
  readonly findCommand: (
    trigger: CommandTrigger,
    name: string,
  ) => Option.Option<CommandRouteDefinition<E, R>>;
  readonly findAction: (routeKey: string) => Option.Option<ActionRouteDefinition<E, R>>;
  readonly toApplicationCommands: () => ReadonlyArray<CreateApplicationCommandBody>;
  readonly requiredGatewayEvents: () => GatewayEventBitSet;
}

export interface RouteRegistryMakeOptions<MwE = never, MwR = never> {
  readonly middleware?: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly commandDefaults?: CommandDefaults;
}

const commandMapKey = (trigger: CommandTrigger, name: string): string => `${trigger}:${name}`;

const wrapCommandRoute = <E, R, MwE, MwR>(
  route: CommandRouteDefinition<E, R>,
  middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
): CommandRouteDefinition<E | MwE, R | MwR> => {
  if (middleware.length === 0) {
    return route;
  }

  return {
    ...route,
    execute: (invocation, responders) =>
      runMiddlewareChain<Invocation, E | MwE | SlashOptionError, R | MwR>(
        middleware,
        invocation,
        route.execute(invocation, responders),
      ),
  };
};

const wrapActionRoute = <E, R, MwE, MwR>(
  route: ActionRouteDefinition<E, R>,
  middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
): ActionRouteDefinition<E | MwE, R | MwR> => {
  if (middleware.length === 0) {
    return route;
  }

  return {
    ...route,
    execute: (invocation, rawParams, responders) =>
      runMiddlewareChain<Invocation, E | MwE | CustomIdDecodeError, R | MwR>(
        middleware,
        invocation,
        route.execute(invocation, rawParams, responders),
      ),
  };
};

function makeRouteRegistry<E = never, R = never>(
  routes: ReadonlyArray<AnyBotRoute<E, R>>,
  options?: { readonly commandDefaults?: CommandDefaults; readonly middleware?: never },
): Effect.Effect<RouteRegistry<E, R>, RouteCollisionError>;
function makeRouteRegistry<
  E = never,
  R = never,
  MwE = never,
  MwR = never,
  const Mws extends ReadonlyArray<MiddlewareDefinition<Invocation, never, MwE, MwR>> = readonly [],
>(
  routes: ReadonlyArray<AnyBotRoute<E, R>>,
  options: { readonly middleware: Mws; readonly commandDefaults?: CommandDefaults },
): Effect.Effect<
  RouteRegistry<
    E | MiddlewareError<Mws[number]>,
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>
  >,
  RouteCollisionError
>;
function makeRouteRegistry<E = never, R = never, MwE = never, MwR = never>(
  routes: ReadonlyArray<AnyBotRoute<E, R>>,
  options?: RouteRegistryMakeOptions<MwE, MwR>,
): Effect.Effect<RouteRegistry<E | MwE, R | MwR>, RouteCollisionError>;
function makeRouteRegistry<E = never, R = never, MwE = never, MwR = never>(
  routes: ReadonlyArray<AnyBotRoute<E, R>>,
  options?: RouteRegistryMakeOptions<MwE, MwR>,
): Effect.Effect<RouteRegistry<E | MwE, R | MwR>, RouteCollisionError> {
  return Effect.gen(function* () {
    const globalMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = Option.getOrElse(
      Option.flatMap(Option.fromUndefinedOr(options), (opts) =>
        Option.fromUndefinedOr(opts.middleware),
      ),
      () => [],
    );

    const commandDefaults: Option.Option<CommandDefaults> = Option.flatMap(
      Option.fromUndefinedOr(options),
      (opts) => Option.fromUndefinedOr(opts.commandDefaults),
    );

    const commands = new Map<string, CommandRouteDefinition<E | MwE, R | MwR>>();
    const actions = new Map<string, ActionRouteDefinition<E | MwE, R | MwR>>();
    const actionPaths = new Map<string, string>();
    const events: Array<EventRouteDefinition<GatewayEventTag, E | MwE, R | MwR>> = [];

    const eventsByTag = new Map<
      GatewayEventTag,
      Array<EventRouteDefinition<GatewayEventTag, E | MwE, R | MwR>>
    >();

    const seenCommands = new Set<CommandRouteDefinition<E | MwE, R | MwR>>();

    for (const route of routes) {
      switch (route.kind) {
        case "CommandRoute": {
          const wrapped = wrapCommandRoute(route, globalMiddleware);

          seenCommands.add(wrapped);

          for (const trigger of wrapped.triggers) {
            const key = commandMapKey(trigger, wrapped.name);

            if (commands.has(key)) {
              return yield* new RouteCollisionError({
                routeKey: key,
                paths: [wrapped.name],
              });
            }

            commands.set(key, wrapped);
          }

          break;
        }

        case "ActionRoute": {
          const wrapped = wrapActionRoute(route, globalMiddleware);
          const routeKey = yield* wrapped.routeKey;
          const existingPath = Option.fromUndefinedOr(actionPaths.get(routeKey));

          if (Option.isSome(existingPath)) {
            return yield* new RouteCollisionError({
              routeKey,
              paths: [existingPath.value, wrapped.routePath],
            });
          }

          actionPaths.set(routeKey, wrapped.routePath);
          actions.set(routeKey, wrapped);
          break;
        }

        case "EventRoute": {
          events.push(route);

          const existing = Option.fromUndefinedOr(eventsByTag.get(route.event));

          if (Option.isSome(existing)) {
            existing.value.push(route);
          } else {
            eventsByTag.set(route.event, [route]);
          }

          break;
        }
      }
    }

    const findCommand = (
      trigger: CommandTrigger,
      name: string,
    ): Option.Option<CommandRouteDefinition<E | MwE, R | MwR>> =>
      Option.fromUndefinedOr(commands.get(commandMapKey(trigger, name)));

    const findAction = (routeKey: string): Option.Option<ActionRouteDefinition<E | MwE, R | MwR>> =>
      Option.fromUndefinedOr(actions.get(routeKey));

    const toApplicationCommands = (): ReadonlyArray<CreateApplicationCommandBody> => {
      const bodies: Array<CreateApplicationCommandBody> = [];

      for (const cmd of seenCommands) {
        bodies.push(...cmd.toCreateApplicationCommandBodies(commandDefaults));
      }

      return bodies;
    };

    const requiredGatewayEvents = (): GatewayEventBitSet => {
      const tags = new Set<GatewayEventTag>();

      if (commands.size > 0 || actions.size > 0) {
        tags.add("InteractionCreate");
      }

      for (const evt of events) {
        tags.add(evt.event);
      }

      return GatewayEventBitSet.of(...tags);
    };

    return {
      commands,
      actions,
      events,
      eventsByTag,
      findCommand,
      findAction,
      toApplicationCommands,
      requiredGatewayEvents,
    };
  });
}

export const RouteRegistry = {
  make: makeRouteRegistry,
} as const;
