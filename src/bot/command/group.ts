import { Option } from "effect";
import type { ApplicationCommandOption } from "effecord/model/interaction";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type { Invocation } from "#bot/invocation";
import type { IntegrationTypeInput, ValidCommandDescription, ValidSlashName } from "#bot/metadata";
import {
  filterAutocompleteMiddleware,
  partitionMiddlewareByPhase,
  runMiddlewareChain,
  type AnyMiddleware,
  type AutocompleteMiddlewareProvides,
  type DisallowRespondersInMiddleware,
  type MiddlewareError,
  type MiddlewareRequirements,
  type MiddlewareTuple,
  type PostAckMiddlewareProvides,
  type PreAckMiddlewareProvides,
} from "#bot/middleware";
import type { SlashOptionError } from "#bot/options";
import {
  buildSubcommandGroupOption,
  compileCommandGroupBody,
  normalizeCommandMetadata,
  type ValidRegistrationForIntegrationTypes,
} from "./metadata.ts";
import {
  CommandGroupMetaTypeId,
  SubcommandGroupMetaTypeId,
  type CommandDefaults,
  type CommandGroupMeta,
  type CommandGroupRouteDefinition,
  type CommandLocalizationMetadata,
  type CommandRegistration,
  type CommandRouteDefinition,
  type CommandTopLevelMetadata,
  type LeafCommandRouteDefinition,
  type NormalizedCommandMetadata,
  type ResolvedSubcommandLeaf,
  type SubcommandGroupDefinition,
  type SubcommandGroupMeta,
} from "./types.ts";

export interface CommandGroupMetaOptions<
  Desc extends string,
  MwE = never,
  MwR = never,
  Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
  IntegrationTypes extends ReadonlyArray<IntegrationTypeInput> | undefined = undefined,
  Registration extends CommandRegistration | undefined = undefined,
> extends Omit<CommandTopLevelMetadata, "integrationTypes" | "registration"> {
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly integrationTypes?: IntegrationTypes;
  readonly registration?: Registration &
    ValidRegistrationForIntegrationTypes<NoInfer<IntegrationTypes>, NoInfer<Registration>>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
}

export interface SubcommandGroupMetaOptions<
  Desc extends string,
  MwE = never,
  MwR = never,
  Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
> extends CommandLocalizationMetadata {
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
}

type AnyLeafCommandRoute = LeafCommandRouteDefinition<unknown, unknown, unknown, unknown>;

type AnyGroupChild =
  | LeafCommandRouteDefinition<unknown, unknown, unknown, unknown>
  | SubcommandGroupDefinition<unknown, unknown, unknown, unknown>;

type NonEmptyLeafSubcommands = readonly [
  AnyLeafCommandRoute,
  ...ReadonlyArray<AnyLeafCommandRoute>,
];

type NonEmptyGroupChildren = readonly [AnyGroupChild, ...ReadonlyArray<AnyGroupChild>];

type GroupChildChannels<C> =
  C extends CommandRouteDefinition<infer E, infer R, infer AckR, infer _Scope, infer AutoR>
    ? { readonly e: E; readonly r: R; readonly ackR: AckR; readonly autoR: AutoR }
    : C extends SubcommandGroupDefinition<infer E, infer R, infer AckR, infer AutoR>
      ? { readonly e: E; readonly r: R; readonly ackR: AckR; readonly autoR: AutoR }
      : never;

export interface SubcommandGroupInlineOptions<
  Name extends string,
  Desc extends string,
  Subcommands extends NonEmptyLeafSubcommands,
> extends CommandLocalizationMetadata {
  readonly name: Name & ValidSlashName<Name>;
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly subcommands: Subcommands;
}

export interface SubcommandGroupWithMetaOptions<
  Name extends string,
  Subcommands extends NonEmptyLeafSubcommands,
  MwE,
  MwR,
  PreMwProvides,
  PostMwProvides,
  AutoMwProvides,
> {
  readonly name: Name & ValidSlashName<Name>;
  readonly meta: SubcommandGroupMeta<MwE, MwR, PreMwProvides, PostMwProvides, AutoMwProvides>;
  readonly subcommands: Subcommands;
}

export interface CommandGroupInlineOptions<
  Name extends string,
  Desc extends string,
  Children extends NonEmptyGroupChildren,
  IntegrationTypes extends ReadonlyArray<IntegrationTypeInput> | undefined = undefined,
  Registration extends CommandRegistration | undefined = undefined,
> extends Omit<CommandTopLevelMetadata, "integrationTypes" | "registration"> {
  readonly name: Name & ValidSlashName<Name>;
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly integrationTypes?: IntegrationTypes;
  readonly registration?: Registration &
    ValidRegistrationForIntegrationTypes<NoInfer<IntegrationTypes>, NoInfer<Registration>>;
  readonly subcommands: Children;
}

export interface CommandGroupWithMetaOptions<
  Name extends string,
  Children extends NonEmptyGroupChildren,
  MwE,
  MwR,
  PreMwProvides,
  PostMwProvides,
  AutoMwProvides,
> {
  readonly name: Name & ValidSlashName<Name>;
  readonly meta: CommandGroupMeta<MwE, MwR, PreMwProvides, PostMwProvides, AutoMwProvides>;
  readonly subcommands: Children;
}

const makeCommandGroupMeta = <
  const Desc extends string,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
  const IntegrationTypes extends ReadonlyArray<IntegrationTypeInput> | undefined = undefined,
  const Registration extends CommandRegistration | undefined = undefined,
>(
  options: CommandGroupMetaOptions<Desc, MwE, MwR, Mws, IntegrationTypes, Registration>,
): CommandGroupMeta<
  MiddlewareError<Mws[number]>,
  MiddlewareRequirements<Mws[number]>,
  PreAckMiddlewareProvides<Mws[number]>,
  PostAckMiddlewareProvides<Mws[number]>,
  AutocompleteMiddlewareProvides<Mws[number]>
> => {
  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = options.middleware ?? [];
  const partitioned = partitionMiddlewareByPhase(middleware);

  return {
    [CommandGroupMetaTypeId]: {},
    kind: "CommandGroupMeta",
    description: options.description,
    metadata: normalizeCommandMetadata(options),
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    autocompleteMiddleware: filterAutocompleteMiddleware(middleware),
  };
};

const makeSubcommandGroupMeta = <
  const Desc extends string,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
>(
  options: SubcommandGroupMetaOptions<Desc, MwE, MwR, Mws>,
): SubcommandGroupMeta<
  MiddlewareError<Mws[number]>,
  MiddlewareRequirements<Mws[number]>,
  PreAckMiddlewareProvides<Mws[number]>,
  PostAckMiddlewareProvides<Mws[number]>,
  AutocompleteMiddlewareProvides<Mws[number]>
> => {
  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = options.middleware ?? [];
  const partitioned = partitionMiddlewareByPhase(middleware);

  return {
    [SubcommandGroupMetaTypeId]: {},
    kind: "SubcommandGroupMeta",
    description: options.description,
    metadata: normalizeCommandMetadata(options),
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    autocompleteMiddleware: filterAutocompleteMiddleware(middleware),
  };
};

const createSubcommandGroup = <E, R, AckR, AutoR, MwE, MwR>(
  name: string,
  description: string,
  metadata: NormalizedCommandMetadata,
  preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  subcommands: ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>>,
): SubcommandGroupDefinition<E | MwE, R | MwR, AckR, AutoR> => ({
  kind: "SubcommandGroup",
  name,
  description,
  metadata,
  preAckMiddleware,
  postAckMiddleware,
  autocompleteMiddleware,
  subcommands,
  toSubcommandGroupOption: (): ApplicationCommandOption =>
    buildSubcommandGroupOption(
      name,
      description,
      subcommands.map((leaf) => leaf.toSubcommandOption()),
      metadata,
    ),
});

const createCommandGroupRoute = <E, R, AckR, AutoR, MwE, MwR>(
  name: string,
  description: string,
  metadata: NormalizedCommandMetadata,
  preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  children: ReadonlyArray<
    LeafCommandRouteDefinition<E, R, AckR, AutoR> | SubcommandGroupDefinition<E, R, AckR, AutoR>
  >,
): CommandGroupRouteDefinition<E | MwE, R | MwR, AckR, AutoR> => {
  type GroupE = E | MwE;

  type GroupR = R | MwR;

  const toCreateApplicationCommandBodies = (
    defaults: Option.Option<CommandDefaults> = Option.none(),
  ): ReadonlyArray<CreateApplicationCommandBody> => {
    const childOptions: ReadonlyArray<ApplicationCommandOption> = children.map((child) =>
      child.kind === "SubcommandGroup"
        ? child.toSubcommandGroupOption()
        : child.toSubcommandOption(),
    );

    return [compileCommandGroupBody(name, description, childOptions, metadata, defaults)];
  };

  const directLeaves = new Map<
    string,
    Option.Option<ResolvedSubcommandLeaf<GroupE, GroupR, AckR, AutoR>>
  >();

  const groupedLeaves = new Map<
    string,
    Map<string, Option.Option<ResolvedSubcommandLeaf<GroupE, GroupR, AckR, AutoR>>>
  >();

  for (const child of children) {
    if (child.kind === "CommandRoute") {
      if (directLeaves.has(child.name)) {
        continue;
      }

      const combinedPre: ReadonlyArray<AnyMiddleware<Invocation, GroupE, GroupR | AckR>> = [
        ...preAckMiddleware,
        ...child.preAckMiddleware,
      ];

      directLeaves.set(
        child.name,
        Option.some({
          routeKey: `slash:${name} ${child.name}`,
          leaf: child,
          preAckMiddleware: combinedPre,
          postAckMiddleware: [...postAckMiddleware, ...child.postAckMiddleware],
          autocompleteMiddleware: [...autocompleteMiddleware, ...child.autocompleteMiddleware],
          executeAutocomplete: child.executeAutocomplete,
          resolveAckPolicy: child.resolveAckPolicy,
          execute: (invocation, responders) =>
            postAckMiddleware.length === 0
              ? child.execute(invocation, responders)
              : runMiddlewareChain<Invocation, GroupE | SlashOptionError, GroupR>(
                  postAckMiddleware,
                  invocation,
                  child.execute(invocation, responders),
                ),
        }),
      );
    } else if (!groupedLeaves.has(child.name)) {
      const subMap = new Map<
        string,
        Option.Option<ResolvedSubcommandLeaf<GroupE, GroupR, AckR, AutoR>>
      >();

      const combinedPost: ReadonlyArray<AnyMiddleware<Invocation, GroupE, GroupR>> = [
        ...postAckMiddleware,
        ...child.postAckMiddleware,
      ];

      for (const leaf of child.subcommands) {
        if (subMap.has(leaf.name)) {
          continue;
        }

        const combinedPre: ReadonlyArray<AnyMiddleware<Invocation, GroupE, GroupR | AckR>> = [
          ...preAckMiddleware,
          ...child.preAckMiddleware,
          ...leaf.preAckMiddleware,
        ];

        subMap.set(
          leaf.name,
          Option.some({
            routeKey: `slash:${name} ${child.name} ${leaf.name}`,
            leaf,
            preAckMiddleware: combinedPre,
            postAckMiddleware: [...combinedPost, ...leaf.postAckMiddleware],
            autocompleteMiddleware: [
              ...autocompleteMiddleware,
              ...child.autocompleteMiddleware,
              ...leaf.autocompleteMiddleware,
            ],
            executeAutocomplete: leaf.executeAutocomplete,
            resolveAckPolicy: leaf.resolveAckPolicy,
            execute: (invocation, responders) =>
              combinedPost.length === 0
                ? leaf.execute(invocation, responders)
                : runMiddlewareChain<Invocation, GroupE | SlashOptionError, GroupR>(
                    combinedPost,
                    invocation,
                    leaf.execute(invocation, responders),
                  ),
          }),
        );
      }

      groupedLeaves.set(child.name, subMap);
    }
  }

  const resolveSubcommand = (
    subcommandGroup: Option.Option<string>,
    subcommand: Option.Option<string>,
  ): Option.Option<ResolvedSubcommandLeaf<GroupE, GroupR, AckR, AutoR>> => {
    if (Option.isNone(subcommand)) {
      return Option.none();
    }

    const leafName = subcommand.value;

    if (Option.isSome(subcommandGroup)) {
      return groupedLeaves.get(subcommandGroup.value)?.get(leafName) ?? Option.none();
    }

    return directLeaves.get(leafName) ?? Option.none();
  };

  return {
    kind: "CommandGroupRoute",
    name,
    registration: Option.getOrElse(metadata.registration, () => "global"),
    description,
    metadata,
    preAckMiddleware,
    postAckMiddleware,
    autocompleteMiddleware,
    children,
    toCreateApplicationCommandBodies,
    resolveSubcommand,
  };
};

function makeSubcommandGroup<
  const Name extends string,
  const Desc extends string,
  const Subcommands extends NonEmptyLeafSubcommands,
>(
  options: SubcommandGroupInlineOptions<Name, Desc, Subcommands>,
): SubcommandGroupDefinition<
  GroupChildChannels<Subcommands[number]>["e"],
  GroupChildChannels<Subcommands[number]>["r"],
  GroupChildChannels<Subcommands[number]>["ackR"],
  GroupChildChannels<Subcommands[number]>["autoR"]
>;
function makeSubcommandGroup<E, R, AckR, AutoR>(
  options: CommandLocalizationMetadata & {
    readonly name: string;
    readonly description: string;
    readonly subcommands: ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>>;
  },
): SubcommandGroupDefinition<E, R, AckR, AutoR> {
  return createSubcommandGroup<E, R, AckR, AutoR, never, never>(
    options.name,
    options.description,
    normalizeCommandMetadata(options),
    [],
    [],
    [],
    options.subcommands,
  );
}

function makeSubcommandGroupFromMeta<
  const Name extends string,
  const Subcommands extends NonEmptyLeafSubcommands,
  MwE = never,
  MwR = never,
  PreMwProvides = never,
  PostMwProvides = never,
  AutoMwProvides = never,
>(
  options: SubcommandGroupWithMetaOptions<
    Name,
    Subcommands,
    MwE,
    MwR,
    PreMwProvides,
    PostMwProvides,
    AutoMwProvides
  >,
): SubcommandGroupDefinition<
  GroupChildChannels<Subcommands[number]>["e"] | MwE,
  Exclude<GroupChildChannels<Subcommands[number]>["r"], PreMwProvides | PostMwProvides> | MwR,
  Exclude<GroupChildChannels<Subcommands[number]>["ackR"], PreMwProvides>,
  Exclude<GroupChildChannels<Subcommands[number]>["autoR"], AutoMwProvides>
>;
function makeSubcommandGroupFromMeta<
  E,
  R,
  AckR,
  AutoR,
  MwE,
  MwR,
  PreMwProvides,
  PostMwProvides,
  AutoMwProvides,
>(options: {
  readonly name: string;
  readonly meta: SubcommandGroupMeta<MwE, MwR, PreMwProvides, PostMwProvides, AutoMwProvides>;
  readonly subcommands: ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>>;
}): SubcommandGroupDefinition<E | MwE, R | MwR, AckR, AutoR> {
  return createSubcommandGroup(
    options.name,
    options.meta.description,
    options.meta.metadata,
    options.meta.preAckMiddleware,
    options.meta.postAckMiddleware,
    options.meta.autocompleteMiddleware,
    options.subcommands,
  );
}

function makeCommandGroup<
  const Name extends string,
  const Desc extends string,
  const Children extends NonEmptyGroupChildren,
  const IntegrationTypes extends ReadonlyArray<IntegrationTypeInput> | undefined = undefined,
  const Registration extends CommandRegistration | undefined = undefined,
>(
  options: CommandGroupInlineOptions<Name, Desc, Children, IntegrationTypes, Registration>,
): CommandGroupRouteDefinition<
  GroupChildChannels<Children[number]>["e"],
  GroupChildChannels<Children[number]>["r"],
  GroupChildChannels<Children[number]>["ackR"],
  GroupChildChannels<Children[number]>["autoR"]
>;
function makeCommandGroup<E, R, AckR, AutoR>(
  options: CommandTopLevelMetadata & {
    readonly name: string;
    readonly description: string;
    readonly subcommands: ReadonlyArray<
      LeafCommandRouteDefinition<E, R, AckR, AutoR> | SubcommandGroupDefinition<E, R, AckR, AutoR>
    >;
  },
): CommandGroupRouteDefinition<E, R, AckR, AutoR> {
  return createCommandGroupRoute<E, R, AckR, AutoR, never, never>(
    options.name,
    options.description,
    normalizeCommandMetadata(options),
    [],
    [],
    [],
    options.subcommands,
  );
}

function makeCommandGroupFromMeta<
  const Name extends string,
  const Children extends NonEmptyGroupChildren,
  MwE = never,
  MwR = never,
  PreMwProvides = never,
  PostMwProvides = never,
  AutoMwProvides = never,
>(
  options: CommandGroupWithMetaOptions<
    Name,
    Children,
    MwE,
    MwR,
    PreMwProvides,
    PostMwProvides,
    AutoMwProvides
  >,
): CommandGroupRouteDefinition<
  GroupChildChannels<Children[number]>["e"] | MwE,
  Exclude<GroupChildChannels<Children[number]>["r"], PreMwProvides | PostMwProvides> | MwR,
  Exclude<GroupChildChannels<Children[number]>["ackR"], PreMwProvides>,
  Exclude<GroupChildChannels<Children[number]>["autoR"], AutoMwProvides>
>;
function makeCommandGroupFromMeta<
  E,
  R,
  AckR,
  AutoR,
  MwE,
  MwR,
  PreMwProvides,
  PostMwProvides,
  AutoMwProvides,
>(options: {
  readonly name: string;
  readonly meta: CommandGroupMeta<MwE, MwR, PreMwProvides, PostMwProvides, AutoMwProvides>;
  readonly subcommands: ReadonlyArray<
    LeafCommandRouteDefinition<E, R, AckR, AutoR> | SubcommandGroupDefinition<E, R, AckR, AutoR>
  >;
}): CommandGroupRouteDefinition<E | MwE, R | MwR, AckR, AutoR> {
  return createCommandGroupRoute(
    options.name,
    options.meta.description,
    options.meta.metadata,
    options.meta.preAckMiddleware,
    options.meta.postAckMiddleware,
    options.meta.autocompleteMiddleware,
    options.subcommands,
  );
}

export const CommandGroup = {
  make: makeCommandGroup,
  fromMeta: makeCommandGroupFromMeta,
  meta: makeCommandGroupMeta,
} as const;

export const SubcommandGroup = {
  make: makeSubcommandGroup,
  fromMeta: makeSubcommandGroupFromMeta,
  meta: makeSubcommandGroupMeta,
} as const;
