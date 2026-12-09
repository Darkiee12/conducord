import {
  Array as Arr,
  Data,
  Effect,
  HashMap,
  type Layer,
  Match,
  Option,
  Predicate,
  Record as EffectRecord,
  Schema,
} from "effect";
import type { ApplicationIntegrationType } from "effecord/model/application";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  type ApplicationCommandOption,
  type ApplicationCommandOptionChoice,
  type InteractionContextType,
  type LocalizationMap,
} from "effecord/model/interaction";
import type { PermissionFlags } from "effecord/model/permission";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type { Invocation } from "#bot/invocation";
import type {
  ValidCommandDescription,
  ValidContextMenuName,
  ValidOptionsMap,
  ValidSlashName,
} from "#bot/metadata";
import {
  filterAutocompleteMiddleware,
  partitionMiddlewareByPhase,
  runMiddlewareChain,
  type AnyMiddleware,
  type AutocompleteMiddlewareProvides,
  type DisallowRespondersInMiddleware,
  type MiddlewareError,
  type MiddlewareProvides,
  type MiddlewareRequirements,
  type MiddlewareTuple,
  type PostAckMiddlewareProvides,
  type PreAckMiddlewareProvides,
} from "#bot/middleware";
import {
  compileOptionsSchema,
  emptyCompiledCommandOptions,
  extractCompiledAutocompleteOptions,
  extractCompiledSlashOptions,
  type AutocompleteChoiceFor,
  type AutocompleteFocusedValue,
  type AutocompleteOptionKeys,
  type CommandOptionsSchema,
  type CompiledCommandOptions,
  type InferAutocompleteOptions,
  type InferCommandOptions,
  type SlashOptionError,
} from "#bot/options";
import {
  toAckPolicyResolver,
  type AckPolicy,
  type AckPolicyConfig,
  type AckPolicyResolver,
  type AllResponders,
  type ResponderRequirementsFor,
} from "#bot/primitives";

const CommandGroupMetaTypeId: unique symbol = Symbol.for("conducord/CommandGroupMeta");
const SubcommandGroupMetaTypeId: unique symbol = Symbol.for("conducord/SubcommandGroupMeta");

export const CommandTrigger = Schema.Literals(["slash", "user-menu", "message-menu"]);

export type CommandTrigger = typeof CommandTrigger.Type;

export const CommandRegistration = Schema.Literals(["global", "guild"]);

export type CommandRegistration = typeof CommandRegistration.Type;

export type InvocationForTrigger<T extends CommandTrigger> = T extends "slash"
  ? Extract<Invocation, { readonly _tag: "SlashInvocation" }>
  : T extends "user-menu"
    ? Extract<Invocation, { readonly _tag: "UserMenuInvocation" }>
    : T extends "message-menu"
      ? Extract<Invocation, { readonly _tag: "MessageMenuInvocation" }>
      : never;

export type InvocationForTriggers<
  Triggers extends readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>] = readonly [
    CommandTrigger,
    ...ReadonlyArray<CommandTrigger>,
  ],
> = InvocationForTrigger<Triggers[number]>;

export interface CommandHandlerContext<
  Opts extends CommandOptionsSchema = CommandOptionsSchema,
  Triggers extends readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>] = readonly [
    CommandTrigger,
    ...ReadonlyArray<CommandTrigger>,
  ],
> {
  readonly invocation: InvocationForTriggers<Triggers>;
  readonly options: InferCommandOptions<Opts>;
}

export type AutocompleteInvocationValue = Extract<
  Invocation,
  { readonly _tag: "AutocompleteInvocation" }
>;

export interface AutocompleteHandlerContext<
  Opts extends CommandOptionsSchema,
  K extends keyof Opts,
> {
  readonly focused: AutocompleteFocusedValue<Opts[K]>;
  readonly options: InferAutocompleteOptions<Opts>;
  readonly invocation: AutocompleteInvocationValue;
}

export type AutocompleteHandlersMap<
  Opts extends CommandOptionsSchema,
  AutoE = never,
  AutoR = never,
> = {
  readonly [K in AutocompleteOptionKeys<Opts>]: (
    context: AutocompleteHandlerContext<Opts, K>,
  ) => Effect.Effect<ReadonlyArray<AutocompleteChoiceFor<Opts[K]>>, AutoE, AutoR>;
};

type AutocompletePresenceCheck<Opts extends CommandOptionsSchema> = [
  AutocompleteOptionKeys<Opts>,
] extends [never]
  ? { readonly autocomplete?: never }
  : {
      readonly autocomplete: {
        readonly [K in AutocompleteOptionKeys<Opts>]: (
          context: AutocompleteHandlerContext<Opts, K>,
        ) => Effect.Effect<ReadonlyArray<AutocompleteChoiceFor<Opts[K]>>, unknown, unknown>;
      };
    };

type AutocompleteMapError<AutoMap> = [AutoMap] extends [undefined]
  ? never
  : {
      readonly [K in keyof AutoMap]: AutoMap[K] extends (
        ...args: ReadonlyArray<never>
      ) => Effect.Effect<unknown, infer E, unknown>
        ? E
        : never;
    }[keyof AutoMap];

type AutocompleteMapRequirements<AutoMap> = [AutoMap] extends [undefined]
  ? never
  : {
      readonly [K in keyof AutoMap]: AutoMap[K] extends (
        ...args: ReadonlyArray<never>
      ) => Effect.Effect<unknown, unknown, infer R>
        ? R
        : never;
    }[keyof AutoMap];

export type DefaultMemberPermissionsPolicy = Data.TaggedEnum<{
  readonly Inherit: {};
  readonly Public: {};
  readonly Restricted: { readonly permissions: PermissionFlags };
}>;

export const DefaultMemberPermissionsPolicy = Data.taggedEnum<DefaultMemberPermissionsPolicy>();

const toDefaultMemberPermissionsPolicy = (
  value: PermissionFlags | null | undefined,
): DefaultMemberPermissionsPolicy => {
  if (Predicate.isUndefined(value)) {
    return DefaultMemberPermissionsPolicy.Inherit();
  }

  if (Predicate.isNull(value)) {
    return DefaultMemberPermissionsPolicy.Public();
  }

  return DefaultMemberPermissionsPolicy.Restricted({ permissions: value });
};

export interface CommandDefaults {
  readonly integrationTypes?: ReadonlyArray<ApplicationIntegrationType>;
  readonly contexts?: ReadonlyArray<InteractionContextType>;
  readonly defaultMemberPermissions?: PermissionFlags | null;
  readonly nsfw?: boolean;
}

export interface CommandLocalizationMetadata {
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}

export interface CommandTopLevelMetadata extends CommandDefaults, CommandLocalizationMetadata {
  readonly registration?: CommandRegistration;
}

export interface NormalizedCommandMetadata {
  readonly integrationTypes: Option.Option<ReadonlyArray<ApplicationIntegrationType>>;
  readonly contexts: Option.Option<ReadonlyArray<InteractionContextType>>;
  readonly defaultMemberPermissions: DefaultMemberPermissionsPolicy;
  readonly nsfw: Option.Option<boolean>;
  readonly registration: Option.Option<CommandRegistration>;
  readonly nameLocalizations: Option.Option<LocalizationMap>;
  readonly descriptionLocalizations: Option.Option<LocalizationMap>;
}

export interface CommandMetadataInput {
  readonly integrationTypes?: ReadonlyArray<ApplicationIntegrationType> | undefined;
  readonly contexts?: ReadonlyArray<InteractionContextType> | undefined;
  readonly defaultMemberPermissions?: PermissionFlags | null | undefined;
  readonly nsfw?: boolean | undefined;
  readonly registration?: CommandRegistration | undefined;
  readonly nameLocalizations?: LocalizationMap | undefined;
  readonly descriptionLocalizations?: LocalizationMap | undefined;
}

export const normalizeCommandMetadata = (
  metadata: CommandMetadataInput,
): NormalizedCommandMetadata => ({
  integrationTypes: Option.fromUndefinedOr(metadata.integrationTypes),
  contexts: Option.fromUndefinedOr(metadata.contexts),
  defaultMemberPermissions: toDefaultMemberPermissionsPolicy(metadata.defaultMemberPermissions),
  nsfw: Option.fromUndefinedOr(metadata.nsfw),
  registration: Option.fromUndefinedOr(metadata.registration),
  nameLocalizations: Option.fromUndefinedOr(metadata.nameLocalizations),
  descriptionLocalizations: Option.fromUndefinedOr(metadata.descriptionLocalizations),
});

const hasTopLevelOnlyMetadata = (metadata: NormalizedCommandMetadata): boolean =>
  Option.isSome(metadata.integrationTypes) ||
  Option.isSome(metadata.contexts) ||
  !Predicate.isTagged(metadata.defaultMemberPermissions, "Inherit") ||
  Option.isSome(metadata.nsfw) ||
  Option.isSome(metadata.registration);

export const CommandRouteScope = Schema.Literals(["leaf", "top-level"]);

export type CommandRouteScope = typeof CommandRouteScope.Type;

export interface CommandRouteDefinition<
  E = never,
  R = never,
  AckR = never,
  Scope extends CommandRouteScope = CommandRouteScope,
  AutoR = never,
> {
  readonly kind: "CommandRoute";
  readonly scope: Scope;
  readonly name: string;
  readonly description: string;
  readonly triggers: readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>];
  readonly hasTopLevelMetadata: boolean;
  readonly registration: CommandRegistration;
  readonly resolveAckPolicy: (invocation: Invocation) => Effect.Effect<AckPolicy, E, AckR>;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AckR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AutoR>>;
  readonly executeAutocomplete: Option.Option<
    (
      invocation: AutocompleteInvocationValue,
    ) => Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>, E, AutoR>
  >;
  readonly toCreateApplicationCommandBodies: (
    defaults?: Option.Option<CommandDefaults>,
  ) => ReadonlyArray<CreateApplicationCommandBody>;
  readonly toSubcommandOption: () => ApplicationCommandOption;
  readonly execute: (
    invocation: Invocation,
    responders: Layer.Layer<AllResponders>,
  ) => Effect.Effect<void, E | SlashOptionError, R>;
}

export type LeafCommandRouteDefinition<
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
> = CommandRouteDefinition<E, R, AckR, "leaf", AutoR>;

export type TopLevelCommandRouteDefinition<
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
> = CommandRouteDefinition<E, R, AckR, "top-level", AutoR>;

export interface UnboundCommandRouteDefinition<
  E = never,
  R = never,
  AckR = never,
  Scope extends CommandRouteScope = "leaf",
  AutoR = never,
> {
  readonly kind: "UnboundCommandRoute";
  readonly scope: Scope;
  readonly description: string;
  readonly bind: (name: string) => CommandRouteDefinition<E, R, AckR, Scope, AutoR>;
}

export interface CommandGroupMeta<
  MwE = never,
  MwR = never,
  PreMwProvides = never,
  PostMwProvides = never,
  AutoMwProvides = never,
> {
  readonly [CommandGroupMetaTypeId]: {
    readonly preMwProvides?: () => PreMwProvides;
    readonly postMwProvides?: () => PostMwProvides;
    readonly autoMwProvides?: () => AutoMwProvides;
  };
  readonly kind: "CommandGroupMeta";
  readonly description: string;
  readonly metadata: NormalizedCommandMetadata;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
}

export interface SubcommandGroupMeta<
  MwE = never,
  MwR = never,
  PreMwProvides = never,
  PostMwProvides = never,
  AutoMwProvides = never,
> {
  readonly [SubcommandGroupMetaTypeId]: {
    readonly preMwProvides?: () => PreMwProvides;
    readonly postMwProvides?: () => PostMwProvides;
    readonly autoMwProvides?: () => AutoMwProvides;
  };
  readonly kind: "SubcommandGroupMeta";
  readonly description: string;
  readonly metadata: NormalizedCommandMetadata;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
}

export interface SubcommandGroupDefinition<E = never, R = never, AckR = never, AutoR = never> {
  readonly kind: "SubcommandGroup";
  readonly name: string;
  readonly description: string;
  readonly metadata: NormalizedCommandMetadata;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AckR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AutoR>>;
  readonly subcommands: ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>>;
  readonly toSubcommandGroupOption: () => ApplicationCommandOption;
}

export interface ResolvedSubcommandLeaf<E = never, R = never, AckR = never, AutoR = never> {
  readonly routeKey: string;
  readonly leaf: LeafCommandRouteDefinition<E, R, AckR, AutoR>;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AckR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AutoR>>;
  readonly executeAutocomplete: Option.Option<
    (
      invocation: AutocompleteInvocationValue,
    ) => Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>, E, AutoR>
  >;
  readonly resolveAckPolicy: (invocation: Invocation) => Effect.Effect<AckPolicy, E, AckR>;
  readonly execute: (
    invocation: Invocation,
    responders: Layer.Layer<AllResponders>,
  ) => Effect.Effect<void, E | SlashOptionError, R>;
}

export interface CommandGroupRouteDefinition<E = never, R = never, AckR = never, AutoR = never> {
  readonly kind: "CommandGroupRoute";
  readonly name: string;
  readonly registration: CommandRegistration;
  readonly description: string;
  readonly metadata: NormalizedCommandMetadata;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AckR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AutoR>>;
  readonly children: ReadonlyArray<
    LeafCommandRouteDefinition<E, R, AckR, AutoR> | SubcommandGroupDefinition<E, R, AckR, AutoR>
  >;
  readonly toCreateApplicationCommandBodies: (
    defaults?: Option.Option<CommandDefaults>,
  ) => ReadonlyArray<CreateApplicationCommandBody>;
  readonly resolveSubcommand: (
    subcommandGroup: Option.Option<string>,
    subcommand: Option.Option<string>,
  ) => Option.Option<ResolvedSubcommandLeaf<E, R, AckR, AutoR>>;
}

type TriggerTuple = readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>];

type ValidCommandNameForTriggers<
  Name extends string,
  Triggers extends TriggerTuple,
> = "slash" extends Triggers[number] ? ValidSlashName<Name> : ValidContextMenuName<Name>;

type EmptyCommandOptions = { readonly [K in never]: never };

type IsTopLevelOnlyMetadata<IntegrationTypes, Contexts, Perms, Nsfw, Registration> = [
  IntegrationTypes,
] extends [undefined]
  ? [Contexts] extends [undefined]
    ? [Perms] extends [undefined]
      ? [Nsfw] extends [undefined]
        ? [Registration] extends [undefined]
          ? false
          : true
        : true
      : true
    : true
  : true;

type ValidRegistrationForIntegrationTypes<
  IntegrationTypes extends ReadonlyArray<ApplicationIntegrationType> | undefined,
  Registration extends CommandRegistration | undefined,
> = [Registration] extends ["guild"]
  ? [IntegrationTypes] extends [ReadonlyArray<infer Item>]
    ? Extract<Item, typeof ApplicationIntegrationType.enums.UserInstall> extends never
      ? Registration
      : never
    : Registration
  : Registration;

type CommandScopeFor<
  Triggers extends TriggerTuple,
  IntegrationTypes,
  Contexts,
  Perms,
  Nsfw,
  Registration,
> = Triggers extends readonly ["slash"]
  ? IsTopLevelOnlyMetadata<IntegrationTypes, Contexts, Perms, Nsfw, Registration> extends false
    ? "leaf"
    : "top-level"
  : "top-level";

const DEFAULT_TRIGGERS: readonly [CommandTrigger] = ["slash"];

interface MutableCommandBodyCommon {
  integrationTypes?: ReadonlyArray<ApplicationIntegrationType>;
  contexts?: ReadonlyArray<InteractionContextType>;
  defaultMemberPermissions?: PermissionFlags | null;
  nsfw?: boolean;
  nameLocalizations?: LocalizationMap;
  descriptionLocalizations?: LocalizationMap;
}

const applyCommandMetadata = (
  target: MutableCommandBodyCommon,
  metadata: NormalizedCommandMetadata,
  defaults: Option.Option<CommandDefaults>,
  includeDescriptionLocalizations: boolean,
): void => {
  const effectiveIntegrationTypes = Option.orElse(metadata.integrationTypes, () =>
    Option.flatMap(defaults, (d) => Option.fromUndefinedOr(d.integrationTypes)),
  );

  Option.match(effectiveIntegrationTypes, {
    onNone: () => {},
    onSome: (integrationTypes) => {
      target.integrationTypes = integrationTypes;
    },
  });

  const effectiveContexts = Option.orElse(metadata.contexts, () =>
    Option.flatMap(defaults, (d) => Option.fromUndefinedOr(d.contexts)),
  );

  Option.match(effectiveContexts, {
    onNone: () => {},
    onSome: (contexts) => {
      target.contexts = contexts;
    },
  });

  const fallbackPerms = Option.match(defaults, {
    onNone: () => DefaultMemberPermissionsPolicy.Inherit(),
    onSome: (d) => toDefaultMemberPermissionsPolicy(d.defaultMemberPermissions),
  });

  const effectiveDefaultPerms = Predicate.isTagged(metadata.defaultMemberPermissions, "Inherit")
    ? fallbackPerms
    : metadata.defaultMemberPermissions;

  Match.valueTags(effectiveDefaultPerms, {
    Inherit: () => {},
    Public: () => {
      target.defaultMemberPermissions = null;
    },
    Restricted: ({ permissions }) => {
      target.defaultMemberPermissions = permissions;
    },
  });

  const effectiveNsfw = Option.orElse(metadata.nsfw, () =>
    Option.flatMap(defaults, (d) => Option.fromUndefinedOr(d.nsfw)),
  );

  Option.match(effectiveNsfw, {
    onNone: () => {},
    onSome: (nsfw) => {
      target.nsfw = nsfw;
    },
  });

  Option.match(metadata.nameLocalizations, {
    onNone: () => {},
    onSome: (nameLocalizations) => {
      target.nameLocalizations = nameLocalizations;
    },
  });

  if (includeDescriptionLocalizations) {
    Option.match(metadata.descriptionLocalizations, {
      onNone: () => {},
      onSome: (descriptionLocalizations) => {
        target.descriptionLocalizations = descriptionLocalizations;
      },
    });
  }
};

const compileCommandBodies = (
  name: string,
  description: string,
  triggers: TriggerTuple,
  compiledOptions: CompiledCommandOptions,
  metadata: NormalizedCommandMetadata,
  defaults: Option.Option<CommandDefaults>,
): ReadonlyArray<CreateApplicationCommandBody> => {
  const bodies: Array<CreateApplicationCommandBody> = [];

  for (const trigger of triggers) {
    switch (trigger) {
      case "slash": {
        const body: MutableCommandBodyCommon & {
          type: typeof ApplicationCommandType.enums.ChatInput;
          name: string;
          description: string;
          options: ReadonlyArray<ApplicationCommandOption>;
        } = {
          type: ApplicationCommandType.enums.ChatInput,
          name,
          description,
          options: compiledOptions.discordOptions,
        };

        applyCommandMetadata(body, metadata, defaults, true);
        bodies.push(body);
        break;
      }

      case "user-menu": {
        const body: MutableCommandBodyCommon & {
          type: typeof ApplicationCommandType.enums.User;
          name: string;
        } = {
          type: ApplicationCommandType.enums.User,
          name,
        };

        applyCommandMetadata(body, metadata, defaults, false);
        bodies.push(body);
        break;
      }

      case "message-menu": {
        const body: MutableCommandBodyCommon & {
          type: typeof ApplicationCommandType.enums.Message;
          name: string;
        } = {
          type: ApplicationCommandType.enums.Message,
          name,
        };

        applyCommandMetadata(body, metadata, defaults, false);
        bodies.push(body);
        break;
      }
    }
  }

  return bodies;
};

interface MutableSubcommandOption {
  type: typeof ApplicationCommandOptionType.enums.SubCommand;
  name: string;
  description: string;
  nameLocalizations?: LocalizationMap;
  descriptionLocalizations?: LocalizationMap;
  options?: ReadonlyArray<ApplicationCommandOption>;
}

interface MutableSubcommandGroupOption {
  type: typeof ApplicationCommandOptionType.enums.SubCommandGroup;
  name: string;
  description: string;
  nameLocalizations?: LocalizationMap;
  descriptionLocalizations?: LocalizationMap;
  options: ReadonlyArray<ApplicationCommandOption>;
}

const buildSubcommandOption = (
  name: string,
  description: string,
  compiledOptions: CompiledCommandOptions,
  metadata: NormalizedCommandMetadata,
): ApplicationCommandOption => {
  const compiled = compiledOptions.discordOptions;

  const option: MutableSubcommandOption = {
    type: ApplicationCommandOptionType.enums.SubCommand,
    name,
    description,
  };

  if (compiled.length > 0) {
    option.options = compiled;
  }

  Option.match(metadata.nameLocalizations, {
    onNone: () => {},
    onSome: (nameLocalizations) => {
      option.nameLocalizations = nameLocalizations;
    },
  });

  Option.match(metadata.descriptionLocalizations, {
    onNone: () => {},
    onSome: (descriptionLocalizations) => {
      option.descriptionLocalizations = descriptionLocalizations;
    },
  });

  return option;
};

interface CommandMakeCommonOptions<
  Desc extends string,
  Triggers extends TriggerTuple,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareTuple<MwE, MwR>,
  E,
  R,
  AutoMap,
  IntegrationTypes extends ReadonlyArray<ApplicationIntegrationType> | undefined,
  Contexts extends ReadonlyArray<InteractionContextType> | undefined,
  Perms extends PermissionFlags | null | undefined,
  Nsfw extends boolean | undefined,
  Registration extends CommandRegistration | undefined,
> extends CommandLocalizationMetadata {
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly options?: Opts & ValidOptionsMap<Opts>;
  readonly autocomplete?: AutoMap;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly integrationTypes?: IntegrationTypes;
  readonly contexts?: Contexts;
  readonly defaultMemberPermissions?: Perms;
  readonly nsfw?: Nsfw;
  readonly registration?: Registration &
    ValidRegistrationForIntegrationTypes<IntegrationTypes, Registration>;
  readonly handler: (context: CommandHandlerContext<Opts, Triggers>) => Effect.Effect<void, E, R>;
}

interface CommandMakeNamedOptions<
  Name extends string,
  Desc extends string,
  Triggers extends TriggerTuple,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareTuple<MwE, MwR>,
  E,
  R,
  AutoMap,
  IntegrationTypes extends ReadonlyArray<ApplicationIntegrationType> | undefined,
  Contexts extends ReadonlyArray<InteractionContextType> | undefined,
  Perms extends PermissionFlags | null | undefined,
  Nsfw extends boolean | undefined,
  Registration extends CommandRegistration | undefined,
> extends CommandMakeCommonOptions<
  Desc,
  Triggers,
  Opts,
  Policy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws,
  E,
  R,
  AutoMap,
  IntegrationTypes,
  Contexts,
  Perms,
  Nsfw,
  Registration
> {
  readonly name: Name & ValidCommandNameForTriggers<Name, Triggers>;
  readonly triggers?: Triggers;
}

interface CommandMakeUnnamedOptions<
  Desc extends string,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareTuple<MwE, MwR>,
  E,
  R,
  AutoMap,
  IntegrationTypes extends ReadonlyArray<ApplicationIntegrationType> | undefined,
  Contexts extends ReadonlyArray<InteractionContextType> | undefined,
  Perms extends PermissionFlags | null | undefined,
  Nsfw extends boolean | undefined,
  Registration extends CommandRegistration | undefined,
> extends CommandMakeCommonOptions<
  Desc,
  readonly ["slash"],
  Opts,
  Policy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws,
  E,
  R,
  AutoMap,
  IntegrationTypes,
  Contexts,
  Perms,
  Nsfw,
  Registration
> {
  readonly name?: never;
  readonly triggers?: readonly ["slash"];
}

type RawAutocompleteHandler<AutoE, AutoR> = (context: {
  readonly focused: string | number;
  readonly options: InferAutocompleteOptions<CommandOptionsSchema>;
  readonly invocation: AutocompleteInvocationValue;
}) => Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>, AutoE, AutoR>;

const deriveCommandRouteScope = (
  triggers: TriggerTuple,
  metadata: NormalizedCommandMetadata,
): CommandRouteScope => {
  const isSlashOnly = triggers.length === 1 && triggers[0] === "slash";

  return isSlashOnly && !hasTopLevelOnlyMetadata(metadata) ? "leaf" : "top-level";
};

const buildCommandRoute = <
  E,
  R,
  AckR,
  AutoE,
  AutoR,
  MwE,
  MwR,
  Opts extends CommandOptionsSchema,
  Triggers extends TriggerTuple = TriggerTuple,
>(
  name: string,
  description: string,
  triggers: TriggerTuple,
  compiledOptions: CompiledCommandOptions<Opts>,
  metadata: NormalizedCommandMetadata,
  resolveAckPolicy: AckPolicyResolver<AckPolicy, E, AckR>,
  middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  handler: (context: CommandHandlerContext<Opts, Triggers>) => Effect.Effect<void, E, R>,
  autocompleteHandlers: Option.Option<
    HashMap.HashMap<string, RawAutocompleteHandler<AutoE, AutoR>>
  >,
): CommandRouteDefinition<
  E | AutoE | MwE,
  Exclude<R | MwR, AllResponders>,
  AckR,
  CommandRouteScope,
  AutoR | MwR
> => {
  const partitioned = partitionMiddlewareByPhase<Invocation, MwE, MwR>(middleware);
  const autocompleteMiddleware = filterAutocompleteMiddleware<Invocation, MwE, MwR>(middleware);
  const topLevelMeta = hasTopLevelOnlyMetadata(metadata);
  const scope = deriveCommandRouteScope(triggers, metadata);

  const toCreateApplicationCommandBodies = (
    defaults: Option.Option<CommandDefaults> = Option.none(),
  ): ReadonlyArray<CreateApplicationCommandBody> =>
    compileCommandBodies(name, description, triggers, compiledOptions, metadata, defaults);

  const toSubcommandOption = (): ApplicationCommandOption =>
    buildSubcommandOption(name, description, compiledOptions, metadata);

  const execute = (
    invocation: Invocation,
    responders: Layer.Layer<AllResponders>,
  ): Effect.Effect<void, E | AutoE | MwE | SlashOptionError, Exclude<R | MwR, AllResponders>> => {
    function narrowInvocation(inv: Invocation): InvocationForTriggers<Triggers>;
    function narrowInvocation(inv: Invocation): Invocation {
      return inv;
    }

    const invokeWithNarrowed = (
      inv: Invocation,
      options: InferCommandOptions<Opts>,
    ): Effect.Effect<void, E, R> =>
      handler({
        invocation: narrowInvocation(inv),
        options,
      });

    const terminal: Effect.Effect<void, E | SlashOptionError, R> = Match.value(invocation).pipe(
      Match.tag("SlashInvocation", (slash) =>
        extractCompiledSlashOptions(slash.options, compiledOptions).pipe(
          Effect.flatMap((extracted) => invokeWithNarrowed(slash, extracted)),
        ),
      ),
      Match.orElse(() =>
        extractCompiledSlashOptions<Opts>(
          HashMap.empty(),
          emptyCompiledCommandOptions<Opts>(),
        ).pipe(Effect.flatMap((extracted) => invokeWithNarrowed(invocation, extracted))),
      ),
    );

    if (partitioned.postAck.length === 0) {
      return Effect.provide(terminal, responders);
    }

    return Effect.provide(
      runMiddlewareChain<Invocation, E | AutoE | MwE | SlashOptionError, R | MwR>(
        partitioned.postAck,
        invocation,
        terminal,
      ),
      responders,
    );
  };

  const executeAutocomplete: Option.Option<
    (
      invocation: AutocompleteInvocationValue,
    ) => Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>, E | AutoE | MwE, AutoR | MwR>
  > = Option.map(autocompleteHandlers, (handlers) => (invocation) => {
    const matchedHandler = HashMap.get(handlers, invocation.focusedOptionName);

    if (Option.isNone(matchedHandler)) {
      return Effect.succeed([]);
    }

    const extractedOptions = extractCompiledAutocompleteOptions(
      invocation.options,
      compiledOptions,
    );

    return matchedHandler.value({
      focused: invocation.focusedOptionValue,
      options: extractedOptions,
      invocation,
    });
  });

  return {
    kind: "CommandRoute",
    scope,
    name,
    description,
    triggers,
    hasTopLevelMetadata: topLevelMeta,
    registration: Option.getOrElse(metadata.registration, () => "global"),
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    autocompleteMiddleware,
    executeAutocomplete,
    toCreateApplicationCommandBodies,
    toSubcommandOption,
    execute,
  };
};

function normalizeAutocompleteHandlers<Opts extends CommandOptionsSchema, AutoE, AutoR>(
  raw: AutocompleteHandlersMap<Opts, unknown, unknown> | undefined,
): Option.Option<HashMap.HashMap<string, RawAutocompleteHandler<AutoE, AutoR>>>;
function normalizeAutocompleteHandlers<AutoE, AutoR>(
  raw: Record<string, RawAutocompleteHandler<AutoE, AutoR>> | undefined,
): Option.Option<HashMap.HashMap<string, RawAutocompleteHandler<AutoE, AutoR>>> {
  return Option.flatMap(Option.fromUndefinedOr(raw), (record) => {
    const map = HashMap.fromIterable(EffectRecord.toEntries(record));

    return HashMap.isEmpty(map) ? Option.none() : Option.some(map);
  });
}

function wrapCommandHandler<Opts extends CommandOptionsSchema, Triggers extends TriggerTuple, E, R>(
  handler:
    | ((context: CommandHandlerContext<Opts, Triggers>) => Effect.Effect<void, E, R>)
    | ((context: CommandHandlerContext<Opts, readonly ["slash"]>) => Effect.Effect<void, E, R>),
): (context: CommandHandlerContext<Opts, Triggers>) => Effect.Effect<void, E, R>;
function wrapCommandHandler<Opts extends CommandOptionsSchema, E, R>(
  handler: (context: CommandHandlerContext<Opts, TriggerTuple>) => Effect.Effect<void, E, R>,
): (context: CommandHandlerContext<Opts, TriggerTuple>) => Effect.Effect<void, E, R> {
  return handler;
}

function makeCommand<
  const Name extends string,
  const Desc extends string,
  const Triggers extends TriggerTuple = readonly ["slash"],
  Opts extends CommandOptionsSchema = EmptyCommandOptions,
  Policy extends AckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
  E = never,
  R = never,
  AutoMap extends AutocompleteHandlersMap<Opts, unknown, unknown> = AutocompleteHandlersMap<
    Opts,
    never,
    never
  >,
  IntegrationTypes extends ReadonlyArray<ApplicationIntegrationType> | undefined = undefined,
  Contexts extends ReadonlyArray<InteractionContextType> | undefined = undefined,
  Perms extends PermissionFlags | null | undefined = undefined,
  Nsfw extends boolean | undefined = undefined,
  Registration extends CommandRegistration | undefined = undefined,
>(
  config: CommandMakeNamedOptions<
    Name,
    Desc,
    Triggers,
    Opts,
    Policy,
    AckE,
    AckR,
    MwE,
    MwR,
    Mws,
    E,
    R,
    AutoMap,
    IntegrationTypes,
    Contexts,
    Perms,
    Nsfw,
    Registration
  > &
    AutocompletePresenceCheck<NoInfer<Opts>>,
): CommandScopeFor<Triggers, IntegrationTypes, Contexts, Perms, Nsfw, Registration> extends "leaf"
  ? LeafCommandRouteDefinition<
      E | AckE | AutocompleteMapError<AutoMap> | MiddlewareError<Mws[number]>,
      Exclude<
        Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
        ResponderRequirementsFor<Policy>
      >,
      Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>,
      Exclude<AutocompleteMapRequirements<AutoMap>, AutocompleteMiddlewareProvides<Mws[number]>>
    >
  : TopLevelCommandRouteDefinition<
      E | AckE | AutocompleteMapError<AutoMap> | MiddlewareError<Mws[number]>,
      Exclude<
        Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
        ResponderRequirementsFor<Policy>
      >,
      Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>,
      Exclude<AutocompleteMapRequirements<AutoMap>, AutocompleteMiddlewareProvides<Mws[number]>>
    >;
function makeCommand<
  const Desc extends string,
  Opts extends CommandOptionsSchema = EmptyCommandOptions,
  Policy extends AckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
  E = never,
  R = never,
  AutoMap extends AutocompleteHandlersMap<Opts, unknown, unknown> = AutocompleteHandlersMap<
    Opts,
    never,
    never
  >,
  IntegrationTypes extends ReadonlyArray<ApplicationIntegrationType> | undefined = undefined,
  Contexts extends ReadonlyArray<InteractionContextType> | undefined = undefined,
  Perms extends PermissionFlags | null | undefined = undefined,
  Nsfw extends boolean | undefined = undefined,
  Registration extends CommandRegistration | undefined = undefined,
>(
  config: CommandMakeUnnamedOptions<
    Desc,
    Opts,
    Policy,
    AckE,
    AckR,
    MwE,
    MwR,
    Mws,
    E,
    R,
    AutoMap,
    IntegrationTypes,
    Contexts,
    Perms,
    Nsfw,
    Registration
  > &
    AutocompletePresenceCheck<NoInfer<Opts>>,
): UnboundCommandRouteDefinition<
  E | AckE | AutocompleteMapError<AutoMap> | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >,
  Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>,
  CommandScopeFor<readonly ["slash"], IntegrationTypes, Contexts, Perms, Nsfw, Registration>,
  Exclude<AutocompleteMapRequirements<AutoMap>, AutocompleteMiddlewareProvides<Mws[number]>>
>;
function makeCommand<
  const Name extends string,
  const Desc extends string,
  const Triggers extends TriggerTuple,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  const Mws extends MiddlewareTuple<MwE, MwR>,
  E,
  R,
  AutoMap extends AutocompleteHandlersMap<Opts, unknown, unknown>,
  IntegrationTypes extends ReadonlyArray<ApplicationIntegrationType> | undefined,
  Contexts extends ReadonlyArray<InteractionContextType> | undefined,
  Perms extends PermissionFlags | null | undefined,
  Nsfw extends boolean | undefined,
  Registration extends CommandRegistration | undefined,
>(
  config:
    | CommandMakeNamedOptions<
        Name,
        Desc,
        Triggers,
        Opts,
        Policy,
        AckE,
        AckR,
        MwE,
        MwR,
        Mws,
        E,
        R,
        AutoMap,
        IntegrationTypes,
        Contexts,
        Perms,
        Nsfw,
        Registration
      >
    | CommandMakeUnnamedOptions<
        Desc,
        Opts,
        Policy,
        AckE,
        AckR,
        MwE,
        MwR,
        Mws,
        E,
        R,
        AutoMap,
        IntegrationTypes,
        Contexts,
        Perms,
        Nsfw,
        Registration
      >,
):
  | CommandRouteDefinition<
      E | AckE | AutocompleteMapError<AutoMap> | MwE,
      Exclude<R | MwR, AllResponders>,
      AckR,
      CommandRouteScope,
      AutocompleteMapRequirements<AutoMap> | MwR
    >
  | UnboundCommandRouteDefinition<
      E | AckE | AutocompleteMapError<AutoMap> | MwE,
      Exclude<R | MwR, AllResponders>,
      AckR,
      CommandRouteScope,
      AutocompleteMapRequirements<AutoMap> | MwR
    > {
  const triggers: TriggerTuple = Option.getOrElse(
    Option.fromUndefinedOr(config.triggers),
    () => DEFAULT_TRIGGERS,
  );

  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "Immediate",
  );

  const compiledOptions = compileOptionsSchema(Option.fromUndefinedOr(config.options));

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = Option.getOrElse(
    Option.fromUndefinedOr(config.middleware),
    () => [],
  );

  const autocompleteHandlers = normalizeAutocompleteHandlers<
    Opts,
    AutocompleteMapError<AutoMap>,
    AutocompleteMapRequirements<AutoMap>
  >(config.autocomplete);

  const metadata = normalizeCommandMetadata(config);
  const explicitName = Option.fromUndefinedOr(config.name);

  if (Option.isSome(explicitName)) {
    return buildCommandRoute<
      E | AckE,
      R,
      AckR,
      AutocompleteMapError<AutoMap>,
      AutocompleteMapRequirements<AutoMap>,
      MwE,
      MwR,
      Opts,
      Triggers
    >(
      explicitName.value,
      config.description,
      triggers,
      compiledOptions,
      metadata,
      resolveAckPolicy,
      middleware,
      wrapCommandHandler(config.handler),
      autocompleteHandlers,
    );
  }

  const scope = deriveCommandRouteScope(triggers, metadata);

  return {
    kind: "UnboundCommandRoute",
    scope,
    description: config.description,
    bind: (name: string) =>
      buildCommandRoute<
        E | AckE,
        R,
        AckR,
        AutocompleteMapError<AutoMap>,
        AutocompleteMapRequirements<AutoMap>,
        MwE,
        MwR,
        Opts
      >(
        name,
        config.description,
        DEFAULT_TRIGGERS,
        compiledOptions,
        metadata,
        resolveAckPolicy,
        middleware,
        config.handler,
        autocompleteHandlers,
      ),
  };
}

function bindCommandName<
  const Name extends string,
  E,
  R,
  AckR,
  Scope extends CommandRouteScope,
  AutoR = never,
>(
  route: UnboundCommandRouteDefinition<E, R, AckR, Scope, AutoR>,
  name: Name & ValidSlashName<Name>,
): Scope extends "leaf"
  ? LeafCommandRouteDefinition<E, R, AckR, AutoR>
  : TopLevelCommandRouteDefinition<E, R, AckR, AutoR>;
function bindCommandName<E, R, AckR, AutoR = never>(
  route: LeafCommandRouteDefinition<E, R, AckR, AutoR>,
  name: string,
): LeafCommandRouteDefinition<E, R, AckR, AutoR>;
function bindCommandName<E, R, AckR, AutoR = never>(
  route: TopLevelCommandRouteDefinition<E, R, AckR, AutoR>,
  name: string,
): TopLevelCommandRouteDefinition<E, R, AckR, AutoR>;
function bindCommandName<E, R, AckR, AutoR = never>(
  route: CommandRouteDefinition<E, R, AckR, CommandRouteScope, AutoR>,
  name: string,
): CommandRouteDefinition<E, R, AckR, CommandRouteScope, AutoR>;
function bindCommandName<E, R, AckR, AutoR = never>(
  route:
    | UnboundCommandRouteDefinition<E, R, AckR, CommandRouteScope, AutoR>
    | CommandRouteDefinition<E, R, AckR, CommandRouteScope, AutoR>,
  name: string,
): CommandRouteDefinition<E, R, AckR, CommandRouteScope, AutoR> {
  if (route.kind === "UnboundCommandRoute") {
    return route.bind(name);
  }

  return route;
}

export interface CommandGroupMetaOptions<
  Desc extends string,
  MwE = never,
  MwR = never,
  Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
> extends CommandTopLevelMetadata {
  readonly description: Desc & ValidCommandDescription<Desc>;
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

function makeCommandGroupMeta<
  const Desc extends string,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
>(
  options: CommandGroupMetaOptions<Desc, MwE, MwR, Mws>,
): CommandGroupMeta<
  MiddlewareError<Mws[number]>,
  MiddlewareRequirements<Mws[number]>,
  PreAckMiddlewareProvides<Mws[number]>,
  PostAckMiddlewareProvides<Mws[number]>,
  AutocompleteMiddlewareProvides<Mws[number]>
>;
function makeCommandGroupMeta<
  const Desc extends string,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
>(
  options: CommandGroupMetaOptions<Desc, MwE, MwR, Mws>,
): CommandGroupMeta<MwE, MwR, never, never, never> {
  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = Option.getOrElse(
    Option.fromUndefinedOr(options.middleware),
    () => [],
  );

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
}

function makeSubcommandGroupMeta<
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
>;
function makeSubcommandGroupMeta<
  const Desc extends string,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
>(
  options: SubcommandGroupMetaOptions<Desc, MwE, MwR, Mws>,
): SubcommandGroupMeta<MwE, MwR, never, never, never> {
  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = Option.getOrElse(
    Option.fromUndefinedOr(options.middleware),
    () => [],
  );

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

type ChildError<C> =
  C extends CommandRouteDefinition<infer E, infer _R, infer _AckR, infer _Scope, infer _AutoR>
    ? E
    : C extends SubcommandGroupDefinition<infer E, infer _R, infer _AckR, infer _AutoR>
      ? E
      : never;

type ChildRequirements<C> =
  C extends CommandRouteDefinition<infer _E, infer R, infer _AckR, infer _Scope, infer _AutoR>
    ? R
    : C extends SubcommandGroupDefinition<infer _E, infer R, infer _AckR, infer _AutoR>
      ? R
      : never;

type ChildAckRequirements<C> =
  C extends CommandRouteDefinition<infer _E, infer _R, infer AckR, infer _Scope, infer _AutoR>
    ? AckR
    : C extends SubcommandGroupDefinition<infer _E, infer _R, infer AckR, infer _AutoR>
      ? AckR
      : never;

type ChildAutoRequirements<C> =
  C extends CommandRouteDefinition<infer _E, infer _R, infer _AckR, infer _Scope, infer AutoR>
    ? AutoR
    : C extends SubcommandGroupDefinition<infer _E, infer _R, infer _AckR, infer AutoR>
      ? AutoR
      : never;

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
  readonly description?: never;
  readonly subcommands: Subcommands;
}

export interface SubcommandGroupInlineOptions<
  Name extends string,
  Desc extends string,
  Subcommands extends NonEmptyLeafSubcommands,
> extends CommandLocalizationMetadata {
  readonly name: Name & ValidSlashName<Name>;
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly meta?: never;
  readonly subcommands: Subcommands;
}

function narrowLeafSubcommands<const Subcommands extends NonEmptyLeafSubcommands>(
  subcommands: Subcommands,
): ReadonlyArray<
  LeafCommandRouteDefinition<
    ChildError<Subcommands[number]>,
    ChildRequirements<Subcommands[number]>,
    ChildAckRequirements<Subcommands[number]>,
    ChildAutoRequirements<Subcommands[number]>
  >
>;
function narrowLeafSubcommands<E, R, AckR, AutoR>(
  subcommands: ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>>,
): ReadonlyArray<LeafCommandRouteDefinition<E, R, AckR, AutoR>> {
  return subcommands;
}

function narrowGroupChildren<const Children extends NonEmptyGroupChildren>(
  children: Children,
): ReadonlyArray<
  | LeafCommandRouteDefinition<
      ChildError<Children[number]>,
      ChildRequirements<Children[number]>,
      ChildAckRequirements<Children[number]>,
      ChildAutoRequirements<Children[number]>
    >
  | SubcommandGroupDefinition<
      ChildError<Children[number]>,
      ChildRequirements<Children[number]>,
      ChildAckRequirements<Children[number]>,
      ChildAutoRequirements<Children[number]>
    >
>;
function narrowGroupChildren<E, R, AckR, AutoR>(
  children: ReadonlyArray<
    LeafCommandRouteDefinition<E, R, AckR, AutoR> | SubcommandGroupDefinition<E, R, AckR, AutoR>
  >,
): ReadonlyArray<
  LeafCommandRouteDefinition<E, R, AckR, AutoR> | SubcommandGroupDefinition<E, R, AckR, AutoR>
> {
  return children;
}

function buildSubcommandGroup<
  Name extends string,
  Subcommands extends NonEmptyLeafSubcommands,
  MwE,
  MwR,
  PreMwProvides,
  PostMwProvides,
  AutoMwProvides,
>(
  name: Name,
  description: string,
  metadata: NormalizedCommandMetadata,
  preAckMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Subcommands[number]> | MwE,
      ChildRequirements<Subcommands[number]> | MwR | ChildAckRequirements<Subcommands[number]>
    >
  >,
  postAckMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Subcommands[number]> | MwE,
      ChildRequirements<Subcommands[number]> | MwR
    >
  >,
  autocompleteMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Subcommands[number]> | MwE,
      ChildRequirements<Subcommands[number]> | MwR | ChildAutoRequirements<Subcommands[number]>
    >
  >,
  rawSubcommands: Subcommands,
): SubcommandGroupDefinition<
  ChildError<Subcommands[number]> | MwE,
  Exclude<ChildRequirements<Subcommands[number]>, PreMwProvides | PostMwProvides> | MwR,
  Exclude<ChildAckRequirements<Subcommands[number]>, PreMwProvides>,
  Exclude<ChildAutoRequirements<Subcommands[number]>, AutoMwProvides>
>;
function buildSubcommandGroup<
  Name extends string,
  Subcommands extends NonEmptyLeafSubcommands,
  MwE,
  MwR,
>(
  name: Name,
  description: string,
  metadata: NormalizedCommandMetadata,
  preAckMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Subcommands[number]> | MwE,
      ChildRequirements<Subcommands[number]> | MwR | ChildAckRequirements<Subcommands[number]>
    >
  >,
  postAckMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Subcommands[number]> | MwE,
      ChildRequirements<Subcommands[number]> | MwR
    >
  >,
  autocompleteMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Subcommands[number]> | MwE,
      ChildRequirements<Subcommands[number]> | MwR | ChildAutoRequirements<Subcommands[number]>
    >
  >,
  rawSubcommands: Subcommands,
): SubcommandGroupDefinition<
  ChildError<Subcommands[number]> | MwE,
  ChildRequirements<Subcommands[number]> | MwR,
  ChildAckRequirements<Subcommands[number]>,
  ChildAutoRequirements<Subcommands[number]>
> {
  type GroupE = ChildError<Subcommands[number]> | MwE;

  type GroupR = ChildRequirements<Subcommands[number]> | MwR;

  type GroupAckR = ChildAckRequirements<Subcommands[number]>;

  type GroupAutoR = ChildAutoRequirements<Subcommands[number]>;

  const subcommands: ReadonlyArray<
    LeafCommandRouteDefinition<GroupE, GroupR, GroupAckR, GroupAutoR>
  > = narrowLeafSubcommands(rawSubcommands);

  const toSubcommandGroupOption = (): ApplicationCommandOption => {
    const option: MutableSubcommandGroupOption = {
      type: ApplicationCommandOptionType.enums.SubCommandGroup,
      name,
      description,
      options: subcommands.map((leaf) => leaf.toSubcommandOption()),
    };

    Option.match(metadata.nameLocalizations, {
      onNone: () => {},
      onSome: (nameLocalizations) => {
        option.nameLocalizations = nameLocalizations;
      },
    });

    Option.match(metadata.descriptionLocalizations, {
      onNone: () => {},
      onSome: (descriptionLocalizations) => {
        option.descriptionLocalizations = descriptionLocalizations;
      },
    });

    return option;
  };

  return {
    kind: "SubcommandGroup",
    name,
    description,
    metadata,
    preAckMiddleware,
    postAckMiddleware,
    autocompleteMiddleware,
    subcommands,
    toSubcommandGroupOption,
  };
}

const makeSubcommandGroup = <
  const Name extends string,
  const Desc extends string,
  const Subcommands extends NonEmptyLeafSubcommands,
>(
  options: SubcommandGroupInlineOptions<Name, Desc, Subcommands>,
): SubcommandGroupDefinition<
  ChildError<Subcommands[number]>,
  ChildRequirements<Subcommands[number]>,
  ChildAckRequirements<Subcommands[number]>,
  ChildAutoRequirements<Subcommands[number]>
> =>
  buildSubcommandGroup<Name, Subcommands, never, never, never, never, never>(
    options.name,
    options.description,
    normalizeCommandMetadata(options),
    [],
    [],
    [],
    options.subcommands,
  );

const makeSubcommandGroupFromMeta = <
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
  ChildError<Subcommands[number]> | MwE,
  Exclude<ChildRequirements<Subcommands[number]>, PreMwProvides | PostMwProvides> | MwR,
  Exclude<ChildAckRequirements<Subcommands[number]>, PreMwProvides>,
  Exclude<ChildAutoRequirements<Subcommands[number]>, AutoMwProvides>
> =>
  buildSubcommandGroup<Name, Subcommands, MwE, MwR, PreMwProvides, PostMwProvides, AutoMwProvides>(
    options.name,
    options.meta.description,
    options.meta.metadata,
    options.meta.preAckMiddleware,
    options.meta.postAckMiddleware,
    options.meta.autocompleteMiddleware,
    options.subcommands,
  );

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
  readonly description?: never;
  readonly subcommands: Children;
}

export interface CommandGroupInlineOptions<
  Name extends string,
  Desc extends string,
  Children extends NonEmptyGroupChildren,
> extends CommandTopLevelMetadata {
  readonly name: Name & ValidSlashName<Name>;
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly meta?: never;
  readonly subcommands: Children;
}

function buildCommandGroupRoute<
  Name extends string,
  Children extends NonEmptyGroupChildren,
  MwE,
  MwR,
  PreMwProvides,
  PostMwProvides,
  AutoMwProvides,
>(
  name: Name,
  description: string,
  metadata: NormalizedCommandMetadata,
  preAckMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Children[number]> | MwE,
      ChildRequirements<Children[number]> | MwR | ChildAckRequirements<Children[number]>
    >
  >,
  postAckMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Children[number]> | MwE,
      ChildRequirements<Children[number]> | MwR
    >
  >,
  autocompleteMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Children[number]> | MwE,
      ChildRequirements<Children[number]> | MwR | ChildAutoRequirements<Children[number]>
    >
  >,
  rawChildren: Children,
): CommandGroupRouteDefinition<
  ChildError<Children[number]> | MwE,
  Exclude<ChildRequirements<Children[number]>, PreMwProvides | PostMwProvides> | MwR,
  Exclude<ChildAckRequirements<Children[number]>, PreMwProvides>,
  Exclude<ChildAutoRequirements<Children[number]>, AutoMwProvides>
>;
function buildCommandGroupRoute<
  Name extends string,
  Children extends NonEmptyGroupChildren,
  MwE,
  MwR,
>(
  name: Name,
  description: string,
  metadata: NormalizedCommandMetadata,
  preAckMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Children[number]> | MwE,
      ChildRequirements<Children[number]> | MwR | ChildAckRequirements<Children[number]>
    >
  >,
  postAckMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Children[number]> | MwE,
      ChildRequirements<Children[number]> | MwR
    >
  >,
  autocompleteMiddleware: ReadonlyArray<
    AnyMiddleware<
      Invocation,
      ChildError<Children[number]> | MwE,
      ChildRequirements<Children[number]> | MwR | ChildAutoRequirements<Children[number]>
    >
  >,
  rawChildren: Children,
): CommandGroupRouteDefinition<
  ChildError<Children[number]> | MwE,
  ChildRequirements<Children[number]> | MwR,
  ChildAckRequirements<Children[number]>,
  ChildAutoRequirements<Children[number]>
> {
  type GroupE = ChildError<Children[number]> | MwE;

  type GroupR = ChildRequirements<Children[number]> | MwR;

  type GroupAckR = ChildAckRequirements<Children[number]>;

  type GroupAutoR = ChildAutoRequirements<Children[number]>;

  const children: ReadonlyArray<
    | LeafCommandRouteDefinition<GroupE, GroupR, GroupAckR, GroupAutoR>
    | SubcommandGroupDefinition<GroupE, GroupR, GroupAckR, GroupAutoR>
  > = narrowGroupChildren(rawChildren);

  const toCreateApplicationCommandBodies = (
    defaults: Option.Option<CommandDefaults> = Option.none(),
  ): ReadonlyArray<CreateApplicationCommandBody> => {
    const childOptions: ReadonlyArray<ApplicationCommandOption> = children.map((child) =>
      child.kind === "SubcommandGroup"
        ? child.toSubcommandGroupOption()
        : child.toSubcommandOption(),
    );

    const body: MutableCommandBodyCommon & {
      type: typeof ApplicationCommandType.enums.ChatInput;
      name: string;
      description: string;
      options: ReadonlyArray<ApplicationCommandOption>;
    } = {
      type: ApplicationCommandType.enums.ChatInput,
      name,
      description,
      options: childOptions,
    };

    applyCommandMetadata(body, metadata, defaults, true);

    return [body];
  };

  const resolveSubcommand = (
    subcommandGroup: Option.Option<string>,
    subcommand: Option.Option<string>,
  ): Option.Option<ResolvedSubcommandLeaf<GroupE, GroupR, GroupAckR, GroupAutoR>> => {
    if (Option.isNone(subcommand)) {
      return Option.none();
    }

    const leafName = subcommand.value;

    if (Option.isSome(subcommandGroup)) {
      const groupName = subcommandGroup.value;

      const matchingSubGroup = Arr.findFirst(
        children,
        (child): child is SubcommandGroupDefinition<GroupE, GroupR, GroupAckR, GroupAutoR> =>
          child.kind === "SubcommandGroup" && child.name === groupName,
      );

      if (Option.isNone(matchingSubGroup)) {
        return Option.none();
      }

      const subGroup = matchingSubGroup.value;

      return Option.map(
        Arr.findFirst(subGroup.subcommands, (leaf) => leaf.name === leafName),
        (leaf) => {
          const combinedPre: ReadonlyArray<AnyMiddleware<Invocation, GroupE, GroupR | GroupAckR>> =
            [...preAckMiddleware, ...subGroup.preAckMiddleware, ...leaf.preAckMiddleware];

          const combinedPost: ReadonlyArray<AnyMiddleware<Invocation, GroupE, GroupR>> = [
            ...postAckMiddleware,
            ...subGroup.postAckMiddleware,
          ];

          return {
            routeKey: `slash:${name} ${groupName} ${leafName}`,
            leaf,
            preAckMiddleware: combinedPre,
            postAckMiddleware: [...combinedPost, ...leaf.postAckMiddleware],
            autocompleteMiddleware: [
              ...autocompleteMiddleware,
              ...subGroup.autocompleteMiddleware,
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
          };
        },
      );
    }

    return Option.map(
      Arr.findFirst(
        children,
        (child): child is LeafCommandRouteDefinition<GroupE, GroupR, GroupAckR, GroupAutoR> =>
          child.kind === "CommandRoute" && child.name === leafName,
      ),
      (child) => {
        const combinedPre: ReadonlyArray<AnyMiddleware<Invocation, GroupE, GroupR | GroupAckR>> = [
          ...preAckMiddleware,
          ...child.preAckMiddleware,
        ];

        return {
          routeKey: `slash:${name} ${leafName}`,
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
        };
      },
    );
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
}

const makeCommandGroup = <
  const Name extends string,
  const Desc extends string,
  const Children extends NonEmptyGroupChildren,
>(
  options: CommandGroupInlineOptions<Name, Desc, Children>,
): CommandGroupRouteDefinition<
  ChildError<Children[number]>,
  ChildRequirements<Children[number]>,
  ChildAckRequirements<Children[number]>,
  ChildAutoRequirements<Children[number]>
> =>
  buildCommandGroupRoute<Name, Children, never, never, never, never, never>(
    options.name,
    options.description,
    normalizeCommandMetadata(options),
    [],
    [],
    [],
    options.subcommands,
  );

const makeCommandGroupFromMeta = <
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
  ChildError<Children[number]> | MwE,
  Exclude<ChildRequirements<Children[number]>, PreMwProvides | PostMwProvides> | MwR,
  Exclude<ChildAckRequirements<Children[number]>, PreMwProvides>,
  Exclude<ChildAutoRequirements<Children[number]>, AutoMwProvides>
> =>
  buildCommandGroupRoute<Name, Children, MwE, MwR, PreMwProvides, PostMwProvides, AutoMwProvides>(
    options.name,
    options.meta.description,
    options.meta.metadata,
    options.meta.preAckMiddleware,
    options.meta.postAckMiddleware,
    options.meta.autocompleteMiddleware,
    options.subcommands,
  );

export const Command = {
  make: makeCommand,
  bindName: bindCommandName,
} as const;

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
