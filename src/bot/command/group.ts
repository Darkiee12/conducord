import { Option, Predicate } from "effect";
import type { ApplicationCommandOption } from "effecord/model/interaction";
import type { CreateApplicationCommandBody } from "effecord/rest";
import {
  toStoredErrorFormatterChain,
  type ErrorFormatter,
  type StoredErrorFormatter,
} from "#bot/error-formatter";
import type { Invocation } from "#bot/invocation";
import type { ValidCommandDescription, ValidSlashName } from "#bot/metadata";
import {
  filterAutocompleteMiddleware,
  partitionMiddlewareByPhase,
  resolveMiddlewareList,
  runMiddlewareChain,
  type AnyMiddleware,
  type DisallowRespondersInMiddleware,
  type MiddlewareInput,
  type MiddlewareInputAutoProvides,
  type MiddlewareInputAutoRequirements,
  type MiddlewareInputError,
  type MiddlewareInputPostAckProvides,
  type MiddlewareInputPreAckProvides,
  type MiddlewareInputPreAckRequirements,
  type MiddlewareInputRequirements,
} from "#bot/middleware";
import type { SlashOptionError } from "#bot/options";
import {
  buildRouteMetaMap,
  mergeRouteMetaMaps,
  type RouteMetaInput,
  type RouteMetaMap,
} from "#bot/route-meta";
import {
  buildSubcommandGroupOption,
  compileCommandGroupBody,
  normalizeCommandMetadata,
} from "./metadata.ts";
import {
  CommandGroupMetaTypeId,
  SubcommandGroupLeavesSymbol,
  SubcommandGroupMetaTypeId,
  type CommandDefaults,
  type CommandGroupChildDescriptor,
  type CommandGroupMeta,
  type CommandGroupRouteDefinition,
  type CommandLocalizationMetadata,
  type CommandRouteDefinition,
  type CommandTopLevelMetadata,
  type LeafCommandRouteDefinition,
  type NormalizedCommandMetadata,
  type ResolvedSubcommandLeaf,
  type SubcommandGroupDefinition,
  type SubcommandGroupMeta,
  type SubcommandLeafDescriptor,
} from "./types.ts";

export type CommandGroupMetaOptions<
  Desc extends string,
  MwE = unknown,
  MwR = unknown,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  ErrR = never,
> = CommandTopLevelMetadata & {
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?: ErrorFormatter<unknown, ErrR> | undefined;
};

export interface SubcommandGroupMetaOptions<
  Desc extends string,
  MwE = unknown,
  MwR = unknown,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  ErrR = never,
> extends CommandLocalizationMetadata {
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?: ErrorFormatter<unknown, ErrR> | undefined;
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
  MwE = unknown,
  MwR = unknown,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  ErrR = never,
> extends CommandLocalizationMetadata {
  readonly name: Name & ValidSlashName<Name>;
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?:
    | ErrorFormatter<
        GroupChildChannels<NoInfer<Subcommands>[number]>["e"] | MiddlewareInputError<NoInfer<Mws>>,
        ErrR
      >
    | undefined;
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
  PreMwR = MwR,
  AutoMwR = MwR,
> {
  readonly name: Name & ValidSlashName<Name>;
  readonly meta: SubcommandGroupMeta<
    MwE,
    MwR,
    PreMwProvides,
    PostMwProvides,
    AutoMwProvides,
    PreMwR,
    AutoMwR
  >;
  readonly subcommands: Subcommands;
}

export type CommandGroupInlineOptions<
  Name extends string,
  Desc extends string,
  Children extends NonEmptyGroupChildren,
  MwE = unknown,
  MwR = unknown,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  ErrR = never,
> = CommandTopLevelMetadata & {
  readonly name: Name & ValidSlashName<Name>;
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly middleware?: Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?:
    | ErrorFormatter<
        GroupChildChannels<NoInfer<Children>[number]>["e"] | MiddlewareInputError<NoInfer<Mws>>,
        ErrR
      >
    | undefined;
  readonly subcommands: Children;
};

export interface CommandGroupWithMetaOptions<
  Name extends string,
  Children extends NonEmptyGroupChildren,
  MwE,
  MwR,
  PreMwProvides,
  PostMwProvides,
  AutoMwProvides,
  PreMwR = MwR,
  AutoMwR = MwR,
> {
  readonly name: Name & ValidSlashName<Name>;
  readonly meta: CommandGroupMeta<
    MwE,
    MwR,
    PreMwProvides,
    PostMwProvides,
    AutoMwProvides,
    PreMwR,
    AutoMwR
  >;
  readonly subcommands: Children;
}

interface CompiledGroupMiddleware<MwE, MwR> {
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
}

const compileGroupMiddleware = <MwE, MwR>(
  middlewareInput: MiddlewareInput<MwE, MwR> | undefined,
): CompiledGroupMiddleware<MwE, MwR> => {
  const middleware = resolveMiddlewareList(middlewareInput);
  const partitioned = partitionMiddlewareByPhase(middleware);

  return {
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    autocompleteMiddleware: filterAutocompleteMiddleware(middleware),
  };
};

const toLeafDescriptor = <E, R, AckR, AutoR>(
  leaf: LeafCommandRouteDefinition<E, R, AckR, AutoR>,
): SubcommandLeafDescriptor => ({
  kind: "Subcommand",
  name: leaf.name,
  description: leaf.description,
  triggers: leaf.triggers,
  hasTopLevelMetadata: leaf.hasTopLevelMetadata,
});

const makeCommandGroupMeta = <
  const Desc extends string,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  ErrR = never,
>(
  options: CommandGroupMetaOptions<Desc, MwE, MwR, Mws, ErrR>,
): CommandGroupMeta<
  MiddlewareInputError<Mws>,
  MiddlewareInputRequirements<Mws> | NoInfer<ErrR>,
  MiddlewareInputPreAckProvides<Mws>,
  MiddlewareInputPostAckProvides<Mws>,
  MiddlewareInputAutoProvides<Mws>,
  MiddlewareInputPreAckRequirements<Mws>,
  MiddlewareInputAutoRequirements<Mws>
> => {
  const compiled = compileGroupMiddleware(options.middleware);

  return {
    [CommandGroupMetaTypeId]: {},
    kind: "CommandGroupMeta",
    description: options.description,
    metadata: normalizeCommandMetadata(options),
    routeMeta: buildRouteMetaMap(options.routeMeta),
    onErrorChain: toStoredErrorFormatterChain(options.onError),
    preAckMiddleware: compiled.preAckMiddleware,
    postAckMiddleware: compiled.postAckMiddleware,
    autocompleteMiddleware: compiled.autocompleteMiddleware,
  };
};

const makeSubcommandGroupMeta = <
  const Desc extends string,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  ErrR = never,
>(
  options: SubcommandGroupMetaOptions<Desc, MwE, MwR, Mws, ErrR>,
): SubcommandGroupMeta<
  MiddlewareInputError<Mws>,
  MiddlewareInputRequirements<Mws> | NoInfer<ErrR>,
  MiddlewareInputPreAckProvides<Mws>,
  MiddlewareInputPostAckProvides<Mws>,
  MiddlewareInputAutoProvides<Mws>,
  MiddlewareInputPreAckRequirements<Mws>,
  MiddlewareInputAutoRequirements<Mws>
> => {
  const compiled = compileGroupMiddleware(options.middleware);

  return {
    [SubcommandGroupMetaTypeId]: {},
    kind: "SubcommandGroupMeta",
    description: options.description,
    metadata: normalizeCommandMetadata(options),
    routeMeta: buildRouteMetaMap(options.routeMeta),
    onErrorChain: toStoredErrorFormatterChain(options.onError),
    preAckMiddleware: compiled.preAckMiddleware,
    postAckMiddleware: compiled.postAckMiddleware,
    autocompleteMiddleware: compiled.autocompleteMiddleware,
  };
};

const createSubcommandGroup = <E, R, AckR, AutoR, MwE, MwR>(
  name: string,
  description: string,
  metadata: NormalizedCommandMetadata,
  routeMeta: RouteMetaMap,
  onErrorChain: ReadonlyArray<StoredErrorFormatter<MwR>>,
  preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  subcommands: ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>>,
): SubcommandGroupDefinition<E | MwE, R | MwR, AckR, AutoR> => {
  const snapshot = [...subcommands];

  return {
    kind: "SubcommandGroup",
    name,
    description,
    metadata,
    routeMeta,
    onErrorChain,
    preAckMiddleware,
    postAckMiddleware,
    autocompleteMiddleware,
    subcommands: snapshot.map(toLeafDescriptor),
    [SubcommandGroupLeavesSymbol]: snapshot,
    toSubcommandGroupOption: (): ApplicationCommandOption =>
      buildSubcommandGroupOption(
        name,
        description,
        snapshot.map((leaf) => leaf.toSubcommandOption()),
        metadata,
      ),
  };
};

const createCommandGroupRoute = <E, R, AckR, AutoR, MwE, MwR>(
  name: string,
  description: string,
  metadata: NormalizedCommandMetadata,
  routeMeta: RouteMetaMap,
  onErrorChain: ReadonlyArray<StoredErrorFormatter<MwR>>,
  preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  children: ReadonlyArray<
    LeafCommandRouteDefinition<E, R, AckR, AutoR> | SubcommandGroupDefinition<E, R, AckR, AutoR>
  >,
): CommandGroupRouteDefinition<E | MwE, R | MwR, AckR, AutoR> => {
  type GroupE = E | MwE;

  type GroupR = R | MwR;

  const snapshot = [...children];

  const toCreateApplicationCommandBodies = (
    defaults: Option.Option<CommandDefaults> = Option.none(),
  ): ReadonlyArray<CreateApplicationCommandBody> => {
    const childOptions: ReadonlyArray<ApplicationCommandOption> = snapshot.map((child) =>
      child.kind === "SubcommandGroup"
        ? child.toSubcommandGroupOption()
        : child.toSubcommandOption(),
    );

    return [compileCommandGroupBody(name, description, childOptions, metadata, defaults)];
  };

  const childDescriptors: ReadonlyArray<CommandGroupChildDescriptor> = snapshot.map((child) =>
    child.kind === "SubcommandGroup"
      ? {
          kind: "SubcommandGroup",
          name: child.name,
          description: child.description,
          subcommands: child.subcommands,
        }
      : toLeafDescriptor(child),
  );

  const directLeaves = new Map<
    string,
    Option.Option<ResolvedSubcommandLeaf<GroupE, GroupR, AckR, AutoR>>
  >();

  const groupedLeaves = new Map<
    string,
    Map<string, Option.Option<ResolvedSubcommandLeaf<GroupE, GroupR, AckR, AutoR>>>
  >();

  for (const child of snapshot) {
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
          name: child.name,
          description: child.description,
          routeMeta: mergeRouteMetaMaps(routeMeta, child.routeMeta),
          onErrorChain: [...child.onErrorChain, ...onErrorChain],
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

      for (const leaf of child[SubcommandGroupLeavesSymbol]) {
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
            name: leaf.name,
            description: leaf.description,
            routeMeta: mergeRouteMetaMaps(routeMeta, child.routeMeta, leaf.routeMeta),
            onErrorChain: [...leaf.onErrorChain, ...child.onErrorChain, ...onErrorChain],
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
    routeMeta,
    onErrorChain,
    preAckMiddleware,
    postAckMiddleware,
    autocompleteMiddleware,
    children: childDescriptors,
    toCreateApplicationCommandBodies,
    resolveSubcommand,
  };
};

function makeSubcommandGroup<
  const Name extends string,
  const Subcommands extends NonEmptyLeafSubcommands,
  MwE = never,
  MwR = never,
  PreMwProvides = never,
  PostMwProvides = never,
  AutoMwProvides = never,
  PreMwR = MwR,
  AutoMwR = MwR,
>(
  options: SubcommandGroupWithMetaOptions<
    Name,
    Subcommands,
    MwE,
    MwR,
    PreMwProvides,
    PostMwProvides,
    AutoMwProvides,
    PreMwR,
    AutoMwR
  >,
): SubcommandGroupDefinition<
  GroupChildChannels<Subcommands[number]>["e"] | MwE,
  Exclude<GroupChildChannels<Subcommands[number]>["r"], PreMwProvides | PostMwProvides> | MwR,
  Exclude<GroupChildChannels<Subcommands[number]>["ackR"], PreMwProvides> | PreMwR,
  Exclude<GroupChildChannels<Subcommands[number]>["autoR"], AutoMwProvides> | AutoMwR
>;
function makeSubcommandGroup<
  const Name extends string,
  const Desc extends string,
  const Subcommands extends NonEmptyLeafSubcommands,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  ErrR = never,
>(
  options: SubcommandGroupInlineOptions<Name, Desc, Subcommands, MwE, MwR, Mws, ErrR>,
): SubcommandGroupDefinition<
  GroupChildChannels<Subcommands[number]>["e"] | MiddlewareInputError<Mws>,
  | Exclude<
      GroupChildChannels<Subcommands[number]>["r"],
      MiddlewareInputPreAckProvides<Mws> | MiddlewareInputPostAckProvides<Mws>
    >
  | MiddlewareInputRequirements<Mws>
  | NoInfer<ErrR>,
  | Exclude<GroupChildChannels<Subcommands[number]>["ackR"], MiddlewareInputPreAckProvides<Mws>>
  | MiddlewareInputPreAckRequirements<Mws>,
  | Exclude<GroupChildChannels<Subcommands[number]>["autoR"], MiddlewareInputAutoProvides<Mws>>
  | MiddlewareInputAutoRequirements<Mws>
>;
function makeSubcommandGroup<E, R, AckR, AutoR, MwE, MwR, ErrR = never>(
  options:
    | {
        readonly name: string;
        readonly meta: SubcommandGroupMeta<MwE, MwR, unknown, unknown, unknown>;
        readonly subcommands: ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>>;
      }
    | (CommandLocalizationMetadata & {
        readonly name: string;
        readonly description: string;
        readonly middleware?: MiddlewareInput<MwE, MwR>;
        readonly routeMeta?: RouteMetaInput | undefined;
        readonly onError?: ErrorFormatter<E | MwE, ErrR> | undefined;
        readonly subcommands: ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>>;
      }),
): SubcommandGroupDefinition<E | MwE, R | MwR | ErrR, AckR, AutoR> {
  if (Predicate.hasProperty(options, "meta")) {
    return createSubcommandGroup(
      options.name,
      options.meta.description,
      options.meta.metadata,
      options.meta.routeMeta,
      options.meta.onErrorChain,
      options.meta.preAckMiddleware,
      options.meta.postAckMiddleware,
      options.meta.autocompleteMiddleware,
      options.subcommands,
    );
  }

  const compiled = compileGroupMiddleware(options.middleware);

  return createSubcommandGroup<E, R, AckR, AutoR, MwE, MwR | ErrR>(
    options.name,
    options.description,
    normalizeCommandMetadata(options),
    buildRouteMetaMap(options.routeMeta),
    toStoredErrorFormatterChain(options.onError),
    compiled.preAckMiddleware,
    compiled.postAckMiddleware,
    compiled.autocompleteMiddleware,
    options.subcommands,
  );
}

function makeCommandGroup<
  const Name extends string,
  const Children extends NonEmptyGroupChildren,
  MwE = never,
  MwR = never,
  PreMwProvides = never,
  PostMwProvides = never,
  AutoMwProvides = never,
  PreMwR = MwR,
  AutoMwR = MwR,
>(
  options: CommandGroupWithMetaOptions<
    Name,
    Children,
    MwE,
    MwR,
    PreMwProvides,
    PostMwProvides,
    AutoMwProvides,
    PreMwR,
    AutoMwR
  >,
): CommandGroupRouteDefinition<
  GroupChildChannels<Children[number]>["e"] | MwE,
  Exclude<GroupChildChannels<Children[number]>["r"], PreMwProvides | PostMwProvides> | MwR,
  Exclude<GroupChildChannels<Children[number]>["ackR"], PreMwProvides> | PreMwR,
  Exclude<GroupChildChannels<Children[number]>["autoR"], AutoMwProvides> | AutoMwR
>;
function makeCommandGroup<
  const Name extends string,
  const Desc extends string,
  const Children extends NonEmptyGroupChildren,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  ErrR = never,
>(
  options: CommandGroupInlineOptions<Name, Desc, Children, MwE, MwR, Mws, ErrR>,
): CommandGroupRouteDefinition<
  GroupChildChannels<Children[number]>["e"] | MiddlewareInputError<Mws>,
  | Exclude<
      GroupChildChannels<Children[number]>["r"],
      MiddlewareInputPreAckProvides<Mws> | MiddlewareInputPostAckProvides<Mws>
    >
  | MiddlewareInputRequirements<Mws>
  | NoInfer<ErrR>,
  | Exclude<GroupChildChannels<Children[number]>["ackR"], MiddlewareInputPreAckProvides<Mws>>
  | MiddlewareInputPreAckRequirements<Mws>,
  | Exclude<GroupChildChannels<Children[number]>["autoR"], MiddlewareInputAutoProvides<Mws>>
  | MiddlewareInputAutoRequirements<Mws>
>;
function makeCommandGroup<E, R, AckR, AutoR, MwE, MwR, ErrR = never>(
  options:
    | {
        readonly name: string;
        readonly meta: CommandGroupMeta<MwE, MwR, unknown, unknown, unknown>;
        readonly subcommands: ReadonlyArray<
          | LeafCommandRouteDefinition<E, R, AckR, AutoR>
          | SubcommandGroupDefinition<E, R, AckR, AutoR>
        >;
      }
    | (CommandTopLevelMetadata & {
        readonly name: string;
        readonly description: string;
        readonly middleware?: MiddlewareInput<MwE, MwR>;
        readonly routeMeta?: RouteMetaInput | undefined;
        readonly onError?: ErrorFormatter<E | MwE, ErrR> | undefined;
        readonly subcommands: ReadonlyArray<
          | LeafCommandRouteDefinition<E, R, AckR, AutoR>
          | SubcommandGroupDefinition<E, R, AckR, AutoR>
        >;
      }),
): CommandGroupRouteDefinition<E | MwE, R | MwR | ErrR, AckR, AutoR> {
  if (Predicate.hasProperty(options, "meta")) {
    return createCommandGroupRoute(
      options.name,
      options.meta.description,
      options.meta.metadata,
      options.meta.routeMeta,
      options.meta.onErrorChain,
      options.meta.preAckMiddleware,
      options.meta.postAckMiddleware,
      options.meta.autocompleteMiddleware,
      options.subcommands,
    );
  }

  const compiled = compileGroupMiddleware(options.middleware);

  return createCommandGroupRoute<E, R, AckR, AutoR, MwE, MwR | ErrR>(
    options.name,
    options.description,
    normalizeCommandMetadata(options),
    buildRouteMetaMap(options.routeMeta),
    toStoredErrorFormatterChain(options.onError),
    compiled.preAckMiddleware,
    compiled.postAckMiddleware,
    compiled.autocompleteMiddleware,
    options.subcommands,
  );
}

export const CommandGroup = {
  make: makeCommandGroup,
  meta: makeCommandGroupMeta,
} as const;

export const SubcommandGroup = {
  make: makeSubcommandGroup,
  meta: makeSubcommandGroupMeta,
} as const;
