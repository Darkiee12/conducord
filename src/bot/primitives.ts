import {
  Array as Arr,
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
import type { GatewayEvent, GatewayEventTag } from "effecord/model/gateway";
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

const CommandGroupMetaTypeId: unique symbol = Symbol.for("conducord/CommandGroupMeta");
const SubcommandGroupMetaTypeId: unique symbol = Symbol.for("conducord/SubcommandGroupMeta");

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

export type ResponderRequirementsFor<Policy extends AckPolicy> = [Policy] extends ["Immediate"]
  ? InitialResponder | UpdateResponder | FollowupResponder
  : [Policy] extends [Exclude<AckPolicy, "Immediate">]
    ? DeferredResponder | FollowupResponder
    : InitialResponder | UpdateResponder | DeferredResponder | FollowupResponder;

export type AckPolicyResolver<Policy extends AckPolicy = AckPolicy, AckE = never, AckR = never> = (
  invocation: Invocation,
) => Effect.Effect<Policy, AckE, AckR>;

export type AckPolicyConfig<Policy extends AckPolicy = AckPolicy, AckE = never, AckR = never> =
  | Policy
  | AckPolicyResolver<Policy, AckE, AckR>;

export interface CommandHandlerContext<Opts extends CommandOptionsSchema = CommandOptionsSchema> {
  readonly invocation: Invocation;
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

export interface CommandTopLevelMetadata extends CommandDefaults, CommandLocalizationMetadata {}

export interface NormalizedCommandMetadata {
  readonly integrationTypes: Option.Option<ReadonlyArray<ApplicationIntegrationType>>;
  readonly contexts: Option.Option<ReadonlyArray<InteractionContextType>>;
  readonly defaultMemberPermissions: Option.Option<PermissionFlags | null>;
  readonly nsfw: Option.Option<boolean>;
  readonly nameLocalizations: Option.Option<LocalizationMap>;
  readonly descriptionLocalizations: Option.Option<LocalizationMap>;
}

export interface CommandMetadataInput {
  readonly integrationTypes?: ReadonlyArray<ApplicationIntegrationType> | undefined;
  readonly contexts?: ReadonlyArray<InteractionContextType> | undefined;
  readonly defaultMemberPermissions?: PermissionFlags | null | undefined;
  readonly nsfw?: boolean | undefined;
  readonly nameLocalizations?: LocalizationMap | undefined;
  readonly descriptionLocalizations?: LocalizationMap | undefined;
}

export const normalizeCommandMetadata = (
  metadata: CommandMetadataInput,
): NormalizedCommandMetadata => ({
  integrationTypes: Option.fromUndefinedOr(metadata.integrationTypes),
  contexts: Option.fromUndefinedOr(metadata.contexts),
  defaultMemberPermissions: Option.fromUndefinedOr(metadata.defaultMemberPermissions),
  nsfw: Option.fromUndefinedOr(metadata.nsfw),
  nameLocalizations: Option.fromUndefinedOr(metadata.nameLocalizations),
  descriptionLocalizations: Option.fromUndefinedOr(metadata.descriptionLocalizations),
});

const hasTopLevelOnlyMetadata = (metadata: NormalizedCommandMetadata): boolean =>
  Option.isSome(metadata.integrationTypes) ||
  Option.isSome(metadata.contexts) ||
  Option.isSome(metadata.defaultMemberPermissions) ||
  Option.isSome(metadata.nsfw);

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

export interface ActionRouteDefinition<E = never, R = never, Params = never, AckR = never> {
  readonly kind: "ActionRoute";
  readonly id: Option.Option<string>;
  readonly routePath: string;
  readonly resolveAckPolicy: (invocation: Invocation) => Effect.Effect<AckPolicy, E, AckR>;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AckR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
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

export type AnyBotRoute<E = never, R = never, AckR = never, AutoR = never> =
  | CommandRouteDefinition<E, R, AckR, CommandRouteScope, AutoR>
  | CommandGroupRouteDefinition<E, R, AckR, AutoR>
  | ActionRouteDefinition<E, R, never, AckR>
  | EventRouteDefinition<GatewayEventTag, E, R>;

type TriggerTuple = readonly [CommandTrigger, ...ReadonlyArray<CommandTrigger>];

type ValidCommandNameForTriggers<
  Name extends string,
  Triggers extends TriggerTuple,
> = "slash" extends Triggers[number] ? ValidSlashName<Name> : ValidContextMenuName<Name>;

type EmptyCommandOptions = { readonly [K in never]: never };

type IsTopLevelOnlyMetadata<IntegrationTypes, Contexts, Perms, Nsfw> = [IntegrationTypes] extends [
  undefined,
]
  ? [Contexts] extends [undefined]
    ? [Perms] extends [undefined]
      ? [Nsfw] extends [undefined]
        ? false
        : true
      : true
    : true
  : true;

type CommandScopeFor<
  Triggers extends TriggerTuple,
  IntegrationTypes,
  Contexts,
  Perms,
  Nsfw,
> = Triggers extends readonly ["slash"]
  ? IsTopLevelOnlyMetadata<IntegrationTypes, Contexts, Perms, Nsfw> extends false
    ? "leaf"
    : "top-level"
  : "top-level";

const DEFAULT_TRIGGERS: readonly [CommandTrigger] = ["slash"];

const toAckPolicyResolver = <Policy extends AckPolicy, AckE, AckR>(
  config: Option.Option<AckPolicyConfig<Policy, AckE, AckR>>,
  fallback: Policy,
): AckPolicyResolver<Policy, AckE, AckR> =>
  Option.match(config, {
    onNone: () => () => Effect.succeed(fallback),
    onSome: (policyOrFn) =>
      Predicate.isFunction(policyOrFn) ? policyOrFn : () => Effect.succeed(policyOrFn),
  });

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

  const effectiveDefaultPerms = Option.orElse(metadata.defaultMemberPermissions, () =>
    Option.flatMap(defaults, (d) => Option.fromUndefinedOr(d.defaultMemberPermissions)),
  );

  Option.match(effectiveDefaultPerms, {
    onNone: () => {},
    onSome: (defaultMemberPermissions) => {
      target.defaultMemberPermissions = defaultMemberPermissions;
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
  readonly handler: (context: CommandHandlerContext<Opts>) => Effect.Effect<void, E, R>;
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
> extends CommandMakeCommonOptions<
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
  Nsfw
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
> extends CommandMakeCommonOptions<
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
  Nsfw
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

const buildCommandRoute = <E, R, AckR, AutoE, AutoR, MwE, MwR, Opts extends CommandOptionsSchema>(
  name: string,
  description: string,
  triggers: TriggerTuple,
  compiledOptions: CompiledCommandOptions<Opts>,
  metadata: NormalizedCommandMetadata,
  resolveAckPolicy: AckPolicyResolver<AckPolicy, E, AckR>,
  middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  handler: (context: CommandHandlerContext<Opts>) => Effect.Effect<void, E, R>,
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
    const terminal: Effect.Effect<void, E | SlashOptionError, R> = Match.value(invocation).pipe(
      Match.tag("SlashInvocation", (slash) =>
        extractCompiledSlashOptions(slash.options, compiledOptions).pipe(
          Effect.flatMap((extracted) => handler({ invocation, options: extracted })),
        ),
      ),
      Match.orElse(() =>
        extractCompiledSlashOptions<Opts>(
          HashMap.empty(),
          emptyCompiledCommandOptions<Opts>(),
        ).pipe(Effect.flatMap((extracted) => handler({ invocation, options: extracted }))),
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
    Nsfw
  > &
    AutocompletePresenceCheck<NoInfer<Opts>>,
): CommandScopeFor<Triggers, IntegrationTypes, Contexts, Perms, Nsfw> extends "leaf"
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
    Nsfw
  > &
    AutocompletePresenceCheck<NoInfer<Opts>>,
): UnboundCommandRouteDefinition<
  E | AckE | AutocompleteMapError<AutoMap> | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >,
  Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>,
  CommandScopeFor<readonly ["slash"], IntegrationTypes, Contexts, Perms, Nsfw>,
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
        Nsfw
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
        Nsfw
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
      Opts
    >(
      explicitName.value,
      config.description,
      triggers,
      compiledOptions,
      metadata,
      resolveAckPolicy,
      middleware,
      config.handler,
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

interface ActionMakeOptions<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareTuple<MwE, MwR>,
  E,
  R,
> {
  readonly id?: string;
  readonly routePath?: string;
  readonly params?: Params;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly handler: (context: ActionHandlerContext<Params>) => Effect.Effect<void, E, R>;
}

function makeAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  Policy extends AckPolicy = "DeferUpdate",
  AckE = never,
  AckR = never,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
  E = never,
  R = never,
>(
  config: ActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): ActionRouteDefinition<
  E | AckE | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >,
  InferActionParams<Params>,
  Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>
>;
function makeAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  const Mws extends MiddlewareTuple<MwE, MwR>,
  E,
  R,
>(
  config: ActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): ActionRouteDefinition<
  E | AckE | MwE,
  Exclude<R | MwR, AllResponders>,
  InferActionParams<Params>,
  AckR
> {
  const id = Option.fromUndefinedOr(config.id);

  const routePath = Option.getOrElse(
    Option.orElse(Option.fromUndefinedOr(config.routePath), () => id),
    () => "action/anonymous",
  );

  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "DeferUpdate",
  );

  const paramCodecs = Option.fromUndefinedOr(config.params);

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = Option.getOrElse(
    Option.fromUndefinedOr(config.middleware),
    () => [],
  );

  const partitioned = partitionMiddlewareByPhase(middleware);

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
  ): Effect.Effect<void, E | AckE | MwE | CustomIdDecodeError, Exclude<R | MwR, AllResponders>> => {
    const terminal = Effect.gen(function* () {
      const decoded = yield* decodeActionParams<Params>(paramCodecs, rawParams);

      return yield* config.handler({
        invocation,
        params: decoded,
      });
    });

    if (partitioned.postAck.length === 0) {
      return Effect.provide(terminal, responders);
    }

    return Effect.provide(
      runMiddlewareChain<Invocation, E | AckE | MwE | CustomIdDecodeError, R | MwR>(
        partitioned.postAck,
        invocation,
        terminal,
      ),
      responders,
    );
  };

  return {
    kind: "ActionRoute",
    id,
    routePath,
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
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
