import { Effect, Option, Predicate, Schema } from "effect";
import { ApplicationIntegrationType } from "effecord/model/application";
import { GatewayEventBitSet, type GatewayEventTag } from "effecord/model/gateway";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type { Invocation } from "#bot/invocation";
import { SlashCommandName } from "#bot/metadata";
import {
  filterAutocompleteMiddleware,
  partitionMiddlewareByPhase,
  resolveMiddlewareList,
  runMiddlewareChain,
  type AnyMiddleware,
  type DisallowRespondersInMiddleware,
  type MiddlewareInput,
  type MiddlewareInputAutoProvides,
  type MiddlewareInputError,
  type MiddlewareInputPreAckProvides,
  type MiddlewareInputProvides,
  type MiddlewareInputRequirements,
} from "#bot/middleware";
import type { SlashOptionError } from "#bot/options";
import type { ActionRouteDefinition } from "#bot/action";
import type {
  CommandDefaults,
  CommandRegistration,
  CommandGroupRouteDefinition,
  CommandRouteDefinition,
  CommandRouteScope,
  CommandTrigger,
  SubcommandLeafDescriptor,
} from "#bot/command";
import type { EventRouteDefinition } from "#bot/event";
import type {
  AnyBotRoute,
  AnyBotRouteElement,
  BotRouteAckR,
  BotRouteAutoR,
  BotRouteE,
  BotRouteR,
} from "#bot/primitives";
import {
  CommandHierarchyError,
  RouteCollisionError,
  type CustomIdDecodeError,
  type ModalFieldDecodeError,
  type StaleInteractionError,
} from "#errors";

const isValidSlashCommandName = Schema.is(SlashCommandName);

const MAX_CHILDREN_PER_GROUP = 25;

export interface RegisteredCommandEntry {
  readonly command: CreateApplicationCommandBody;
  readonly registration: CommandRegistration;
}

export interface RouteRegistry<E = never, R = never> {
  readonly commands: ReadonlyMap<string, CommandRouteDefinition<E, R, R, CommandRouteScope, R>>;
  readonly commandGroups: ReadonlyMap<string, CommandGroupRouteDefinition<E, R, R, R>>;
  readonly actions: ReadonlyMap<string, ActionRouteDefinition<E, R, never, R>>;
  readonly events: ReadonlyArray<EventRouteDefinition<GatewayEventTag, E, R>>;
  readonly eventsByTag: ReadonlyMap<
    GatewayEventTag,
    ReadonlyArray<EventRouteDefinition<GatewayEventTag, E, R>>
  >;
  readonly findCommand: (
    trigger: CommandTrigger,
    name: string,
  ) => Option.Option<CommandRouteDefinition<E, R, R, CommandRouteScope, R>>;
  readonly findCommandGroup: (
    name: string,
  ) => Option.Option<CommandGroupRouteDefinition<E, R, R, R>>;
  readonly findAction: (routeKey: string) => Option.Option<ActionRouteDefinition<E, R, never, R>>;
  readonly toApplicationCommands: (
    filter?: (entry: RegisteredCommandEntry) => boolean,
  ) => ReadonlyArray<CreateApplicationCommandBody>;
  readonly requiredGatewayEvents: () => GatewayEventBitSet;
}

export interface RouteRegistryMakeOptions<
  MwE = unknown,
  MwR = unknown,
  Mws extends MiddlewareInput<MwE, MwR> = MiddlewareInput<MwE, MwR>,
> {
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly commandDefaults?: CommandDefaults;
}

const commandMapKey = (trigger: CommandTrigger, name: string): string => `${trigger}:${name}`;

const wrapCommandRoute = <E, R, AckR, AutoR, MwE, MwR>(
  route: CommandRouteDefinition<E, R, AckR, CommandRouteScope, AutoR>,
  globalPreAck: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  globalPostAck: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  globalAuto: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
): CommandRouteDefinition<E | MwE, R | MwR, AckR | MwR, CommandRouteScope, AutoR | MwR> => {
  if (globalPreAck.length === 0 && globalPostAck.length === 0 && globalAuto.length === 0) {
    return route;
  }

  return {
    ...route,
    preAckMiddleware: [...globalPreAck, ...route.preAckMiddleware],
    postAckMiddleware: [...globalPostAck, ...route.postAckMiddleware],
    autocompleteMiddleware: [...globalAuto, ...route.autocompleteMiddleware],
    execute: (invocation, responders) =>
      globalPostAck.length === 0
        ? route.execute(invocation, responders)
        : runMiddlewareChain<Invocation, E | MwE | SlashOptionError, R | MwR>(
            globalPostAck,
            invocation,
            route.execute(invocation, responders),
          ),
  };
};

const wrapCommandGroupRoute = <E, R, AckR, AutoR, MwE, MwR>(
  route: CommandGroupRouteDefinition<E, R, AckR, AutoR>,
  globalPreAck: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  globalPostAck: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  globalAuto: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
): CommandGroupRouteDefinition<E | MwE, R | MwR, AckR | MwR, AutoR | MwR> => {
  if (globalPreAck.length === 0 && globalPostAck.length === 0 && globalAuto.length === 0) {
    return route;
  }

  return {
    ...route,
    preAckMiddleware: [...globalPreAck, ...route.preAckMiddleware],
    postAckMiddleware: [...globalPostAck, ...route.postAckMiddleware],
    autocompleteMiddleware: [...globalAuto, ...route.autocompleteMiddleware],
    resolveSubcommand: (subcommandGroup, subcommand) =>
      Option.map(route.resolveSubcommand(subcommandGroup, subcommand), (resolved) => ({
        ...resolved,
        preAckMiddleware: [...globalPreAck, ...resolved.preAckMiddleware],
        postAckMiddleware: [...globalPostAck, ...resolved.postAckMiddleware],
        autocompleteMiddleware: [...globalAuto, ...resolved.autocompleteMiddleware],
        execute: (invocation, responders) =>
          globalPostAck.length === 0
            ? resolved.execute(invocation, responders)
            : runMiddlewareChain<Invocation, E | MwE | SlashOptionError, R | MwR>(
                globalPostAck,
                invocation,
                resolved.execute(invocation, responders),
              ),
      })),
  };
};

const wrapActionRoute = <E, R, AckR, MwE, MwR>(
  route: ActionRouteDefinition<E, R, never, AckR>,
  globalPreAck: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  globalPostAck: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
): ActionRouteDefinition<E | MwE, R | MwR, never, AckR | MwR> => {
  if (globalPreAck.length === 0 && globalPostAck.length === 0) {
    return route;
  }

  return {
    ...route,
    preAckMiddleware: [...globalPreAck, ...route.preAckMiddleware],
    postAckMiddleware: [...globalPostAck, ...route.postAckMiddleware],
    execute: (invocation, rawParams, responders) =>
      globalPostAck.length === 0
        ? route.execute(invocation, rawParams, responders)
        : runMiddlewareChain<
            Invocation,
            E | MwE | CustomIdDecodeError | StaleInteractionError | ModalFieldDecodeError,
            R | MwR
          >(globalPostAck, invocation, route.execute(invocation, rawParams, responders)),
  };
};

const validateLeafInGroup = (
  path: string,
  leaf: SubcommandLeafDescriptor,
): CommandHierarchyError | undefined => {
  if (!isValidSlashCommandName(leaf.name)) {
    return new CommandHierarchyError({
      path,
      reason: `Subcommand name "${leaf.name}" must be a valid Discord SlashCommandName (1-32 lowercase characters).`,
    });
  }

  if (leaf.triggers.length !== 1 || leaf.triggers[0] !== "slash") {
    return new CommandHierarchyError({
      path,
      reason: `Subcommand "${leaf.name}" must use slash-only triggers.`,
    });
  }

  if (leaf.hasTopLevelMetadata) {
    return new CommandHierarchyError({
      path,
      reason: `Subcommand "${leaf.name}" cannot specify top-level-only metadata (integrationTypes, contexts, defaultMemberPermissions, nsfw).`,
    });
  }

  return undefined;
};

const validateCommandGroup = <E, R, AckR, AutoR>(
  group: CommandGroupRouteDefinition<E, R, AckR, AutoR>,
): CommandHierarchyError | undefined => {
  if (!isValidSlashCommandName(group.name)) {
    return new CommandHierarchyError({
      path: group.name,
      reason: `Command group name "${group.name}" must be a valid Discord SlashCommandName (1-32 lowercase characters).`,
    });
  }

  if (group.children.length === 0 || group.children.length > MAX_CHILDREN_PER_GROUP) {
    return new CommandHierarchyError({
      path: group.name,
      reason: `Command group "${group.name}" must contain between 1 and ${String(MAX_CHILDREN_PER_GROUP)} children (found ${String(group.children.length)}).`,
    });
  }

  const seenChildNames = new Set<string>();

  for (const child of group.children) {
    if (seenChildNames.has(child.name)) {
      return new CommandHierarchyError({
        path: `${group.name}/${child.name}`,
        reason: `Duplicate child name "${child.name}" in command group "${group.name}".`,
      });
    }

    seenChildNames.add(child.name);

    if (child.kind === "SubcommandGroup") {
      const subGroupPath = `${group.name}/${child.name}`;

      if (!isValidSlashCommandName(child.name)) {
        return new CommandHierarchyError({
          path: subGroupPath,
          reason: `Subcommand group name "${child.name}" must be a valid Discord SlashCommandName (1-32 lowercase characters).`,
        });
      }

      if (child.subcommands.length === 0 || child.subcommands.length > MAX_CHILDREN_PER_GROUP) {
        return new CommandHierarchyError({
          path: subGroupPath,
          reason: `Subcommand group "${subGroupPath}" must contain between 1 and ${String(MAX_CHILDREN_PER_GROUP)} subcommands (found ${String(child.subcommands.length)}).`,
        });
      }

      const seenLeafNames = new Set<string>();

      for (const leaf of child.subcommands) {
        if (seenLeafNames.has(leaf.name)) {
          return new CommandHierarchyError({
            path: `${subGroupPath}/${leaf.name}`,
            reason: `Duplicate subcommand name "${leaf.name}" in subcommand group "${subGroupPath}".`,
          });
        }

        seenLeafNames.add(leaf.name);

        const leafErr = validateLeafInGroup(`${subGroupPath}/${leaf.name}`, leaf);

        if (Predicate.isNotUndefined(leafErr)) {
          return leafErr;
        }
      }
    } else {
      const leafErr = validateLeafInGroup(`${group.name}/${child.name}`, child);

      if (Predicate.isNotUndefined(leafErr)) {
        return leafErr;
      }
    }
  }

  return undefined;
};

const validateGuildCommandIntegrations = <E, CombinedR>(
  registeredCommandSources: ReadonlyArray<
    | CommandRouteDefinition<E, CombinedR, CombinedR, CommandRouteScope, CombinedR>
    | CommandGroupRouteDefinition<E, CombinedR, CombinedR, CombinedR>
  >,
  commandDefaults: Option.Option<CommandDefaults>,
): CommandHierarchyError | undefined => {
  for (const source of registeredCommandSources) {
    if (source.registration !== "guild") {
      continue;
    }

    const compiled = source.toCreateApplicationCommandBodies(commandDefaults);

    for (const body of compiled) {
      if (
        Predicate.isNotUndefined(body.integrationTypes) &&
        body.integrationTypes.includes(ApplicationIntegrationType.enums.UserInstall)
      ) {
        return new CommandHierarchyError({
          path: source.name,
          reason:
            'Command registration "guild" cannot be combined with UserInstall integration type.',
        });
      }
    }
  }

  return undefined;
};

export interface InternalRouteRegistryOptions<
  MwE = unknown,
  MwR = unknown,
  Mws extends MiddlewareInput<MwE, MwR> = MiddlewareInput<MwE, MwR>,
> {
  readonly middleware?: Mws;
  readonly commandDefaults?: CommandDefaults;
}

export function buildRouteRegistry<
  const Routes extends ReadonlyArray<AnyBotRouteElement>,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  routes: Routes,
  options?: InternalRouteRegistryOptions<MwE, MwR, Mws>,
): Effect.Effect<
  RouteRegistry<
    BotRouteE<Routes[number]> | MiddlewareInputError<Mws>,
    | Exclude<BotRouteR<Routes[number]>, MiddlewareInputProvides<Mws>>
    | Exclude<BotRouteAckR<Routes[number]>, MiddlewareInputPreAckProvides<Mws>>
    | Exclude<BotRouteAutoR<Routes[number]>, MiddlewareInputAutoProvides<Mws>>
    | MiddlewareInputRequirements<Mws>
  >,
  RouteCollisionError | CommandHierarchyError
>;
export function buildRouteRegistry<
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
  MwE = never,
  MwR = never,
>(
  routes: ReadonlyArray<AnyBotRoute<E, R, AckR, AutoR>>,
  options?: InternalRouteRegistryOptions<MwE, MwR>,
): Effect.Effect<
  RouteRegistry<E | MwE, R | AckR | AutoR | MwR>,
  RouteCollisionError | CommandHierarchyError
> {
  return Effect.gen(function* () {
    const globalMiddleware = resolveMiddlewareList(options?.middleware);

    const partitionedGlobal = partitionMiddlewareByPhase(globalMiddleware);
    const globalAuto = filterAutocompleteMiddleware(globalMiddleware);

    const commandDefaults = Option.fromUndefinedOr(options?.commandDefaults);

    type CombinedR = R | AckR | AutoR | MwR;

    const commands = new Map<
      string,
      CommandRouteDefinition<E | MwE, CombinedR, CombinedR, CommandRouteScope, CombinedR>
    >();

    const commandGroups = new Map<
      string,
      CommandGroupRouteDefinition<E | MwE, CombinedR, CombinedR, CombinedR>
    >();

    const actions = new Map<string, ActionRouteDefinition<E | MwE, CombinedR, never, CombinedR>>();

    const actionPaths = new Map<string, string>();
    const events: Array<EventRouteDefinition<GatewayEventTag, E | MwE, CombinedR>> = [];

    const eventsByTag = new Map<
      GatewayEventTag,
      Array<EventRouteDefinition<GatewayEventTag, E | MwE, CombinedR>>
    >();

    const registeredCommandSources: Array<
      | CommandRouteDefinition<E | MwE, CombinedR, CombinedR, CommandRouteScope, CombinedR>
      | CommandGroupRouteDefinition<E | MwE, CombinedR, CombinedR, CombinedR>
    > = [];

    for (const route of routes) {
      switch (route.kind) {
        case "CommandRoute": {
          const wrapped = wrapCommandRoute(
            route,
            partitionedGlobal.preAck,
            partitionedGlobal.postAck,
            globalAuto,
          );

          for (const trigger of wrapped.triggers) {
            const key = commandMapKey(trigger, wrapped.name);

            if (commands.has(key) || (trigger === "slash" && commandGroups.has(wrapped.name))) {
              return yield* new RouteCollisionError({
                routeKey: key,
                paths: [wrapped.name],
              });
            }

            commands.set(key, wrapped);
          }

          registeredCommandSources.push(wrapped);
          break;
        }

        case "CommandGroupRoute": {
          const hierarchyErr = validateCommandGroup(route);

          if (Predicate.isNotUndefined(hierarchyErr)) {
            return yield* hierarchyErr;
          }

          const key = commandMapKey("slash", route.name);

          if (commands.has(key) || commandGroups.has(route.name)) {
            return yield* new RouteCollisionError({
              routeKey: key,
              paths: [route.name],
            });
          }

          const wrapped = wrapCommandGroupRoute(
            route,
            partitionedGlobal.preAck,
            partitionedGlobal.postAck,
            globalAuto,
          );

          commandGroups.set(wrapped.name, wrapped);
          registeredCommandSources.push(wrapped);
          break;
        }

        case "ActionRoute": {
          const wrapped = wrapActionRoute(
            route,
            partitionedGlobal.preAck,
            partitionedGlobal.postAck,
          );

          const routeKey = yield* wrapped.routeKey;
          const existingPath = actionPaths.get(routeKey);

          if (Predicate.isNotUndefined(existingPath)) {
            return yield* new RouteCollisionError({
              routeKey,
              paths: [existingPath, wrapped.routePath],
            });
          }

          actionPaths.set(routeKey, wrapped.routePath);
          actions.set(routeKey, wrapped);
          break;
        }

        case "EventRoute": {
          events.push(route);

          const existing = eventsByTag.get(route.event);

          if (Predicate.isNotUndefined(existing)) {
            existing.push(route);
          } else {
            eventsByTag.set(route.event, [route]);
          }

          break;
        }
      }
    }

    const guildErr = validateGuildCommandIntegrations(registeredCommandSources, commandDefaults);

    if (Predicate.isNotUndefined(guildErr)) {
      return yield* guildErr;
    }

    const findCommand = (
      trigger: CommandTrigger,
      name: string,
    ): Option.Option<
      CommandRouteDefinition<E | MwE, CombinedR, CombinedR, CommandRouteScope, CombinedR>
    > => Option.fromUndefinedOr(commands.get(commandMapKey(trigger, name)));

    const findCommandGroup = (
      name: string,
    ): Option.Option<CommandGroupRouteDefinition<E | MwE, CombinedR, CombinedR, CombinedR>> =>
      Option.fromUndefinedOr(commandGroups.get(name));

    const findAction = (
      routeKey: string,
    ): Option.Option<ActionRouteDefinition<E | MwE, CombinedR, never, CombinedR>> =>
      Option.fromUndefinedOr(actions.get(routeKey));

    const toApplicationCommands = (
      filter?: (entry: RegisteredCommandEntry) => boolean,
    ): ReadonlyArray<CreateApplicationCommandBody> => {
      const bodies: Array<CreateApplicationCommandBody> = [];

      for (const source of registeredCommandSources) {
        for (const command of source.toCreateApplicationCommandBodies(commandDefaults)) {
          if (
            Predicate.isUndefined(filter) ||
            filter({ command, registration: source.registration })
          ) {
            bodies.push(command);
          }
        }
      }

      return bodies;
    };

    const requiredGatewayEvents = (): GatewayEventBitSet => {
      const tags = new Set<GatewayEventTag>();

      if (commands.size > 0 || commandGroups.size > 0 || actions.size > 0) {
        tags.add("InteractionCreate");
      }

      for (const evt of events) {
        tags.add(evt.event);
      }

      return GatewayEventBitSet.of(...tags);
    };

    return {
      commands,
      commandGroups,
      actions,
      events,
      eventsByTag,
      findCommand,
      findCommandGroup,
      findAction,
      toApplicationCommands,
      requiredGatewayEvents,
    };
  });
}

function makeRouteRegistry<
  const Routes extends ReadonlyArray<AnyBotRouteElement>,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  routes: Routes,
  options?: RouteRegistryMakeOptions<MwE, MwR, Mws>,
): Effect.Effect<
  RouteRegistry<
    BotRouteE<Routes[number]> | MiddlewareInputError<Mws>,
    | Exclude<BotRouteR<Routes[number]>, MiddlewareInputProvides<Mws>>
    | Exclude<BotRouteAckR<Routes[number]>, MiddlewareInputPreAckProvides<Mws>>
    | Exclude<BotRouteAutoR<Routes[number]>, MiddlewareInputAutoProvides<Mws>>
    | MiddlewareInputRequirements<Mws>
  >,
  RouteCollisionError | CommandHierarchyError
> {
  return buildRouteRegistry<Routes, MwE, MwR, Mws>(routes, options);
}

export const RouteRegistry = {
  make: makeRouteRegistry,
} as const;
