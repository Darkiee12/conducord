import { Effect, Option } from "effect";
import { GatewayEventBitSet, type GatewayEventTag } from "effecord/model/gateway";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type {
  ActionRouteDefinition,
  AnyBotRoute,
  CommandRouteDefinition,
  CommandTrigger,
  EventRouteDefinition,
} from "#bot/primitives";
import { RouteCollisionError } from "#errors";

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

const commandMapKey = (trigger: CommandTrigger, name: string): string => `${trigger}:${name}`;

export const RouteRegistry = {
  make: <E = never, R = never>(
    routes: ReadonlyArray<AnyBotRoute<E, R>>,
  ): Effect.Effect<RouteRegistry<E, R>, RouteCollisionError> =>
    Effect.gen(function* () {
      const commands = new Map<string, CommandRouteDefinition<E, R>>();
      const actions = new Map<string, ActionRouteDefinition<E, R>>();
      const actionPaths = new Map<string, string>();
      const events: Array<EventRouteDefinition<GatewayEventTag, E, R>> = [];

      const eventsByTag = new Map<
        GatewayEventTag,
        Array<EventRouteDefinition<GatewayEventTag, E, R>>
      >();

      const seenCommands = new Set<CommandRouteDefinition<E, R>>();

      for (const route of routes) {
        switch (route.kind) {
          case "CommandRoute":
            seenCommands.add(route);

            for (const trigger of route.triggers) {
              const key = commandMapKey(trigger, route.name);

              if (commands.has(key)) {
                return yield* new RouteCollisionError({
                  routeKey: key,
                  paths: [route.name],
                });
              }

              commands.set(key, route);
            }

            break;
          case "ActionRoute": {
            const routeKey = yield* route.routeKey;
            const existingPath = Option.fromUndefinedOr(actionPaths.get(routeKey));

            if (Option.isSome(existingPath)) {
              return yield* new RouteCollisionError({
                routeKey,
                paths: [existingPath.value, route.routePath],
              });
            }

            actionPaths.set(routeKey, route.routePath);
            actions.set(routeKey, route);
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
      ): Option.Option<CommandRouteDefinition<E, R>> =>
        Option.fromUndefinedOr(commands.get(commandMapKey(trigger, name)));

      const findAction = (routeKey: string): Option.Option<ActionRouteDefinition<E, R>> =>
        Option.fromUndefinedOr(actions.get(routeKey));

      const toApplicationCommands = (): ReadonlyArray<CreateApplicationCommandBody> => {
        const bodies: Array<CreateApplicationCommandBody> = [];

        for (const cmd of seenCommands) {
          bodies.push(...cmd.toCreateApplicationCommandBodies());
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
    }),
} as const;
