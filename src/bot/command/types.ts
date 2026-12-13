import { Data, type Context, type Effect, type Layer, type Option, Schema } from "effect";
import type { ApplicationIntegrationType } from "effecord/model/application";
import type {
  ApplicationCommandOption,
  ApplicationCommandOptionChoice,
  InteractionContextType,
  LocalizationMap,
} from "effecord/model/interaction";
import type { PermissionFlags } from "effecord/model/permission";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type { Invocation } from "#bot/invocation";
import type { IntegrationTypeInput, InteractionContextInput } from "#bot/metadata";
import type { AnyMiddleware } from "#bot/middleware";
import type {
  AutocompleteChoiceFor,
  AutocompleteFocusedValue,
  AutocompleteOptionKeys,
  CommandOptionsSchema,
  InferAutocompleteOptions,
  InferCommandOptions,
  SlashOptionError,
} from "#bot/options";
import type { AckPolicy, AllResponders } from "#bot/primitives";
import type { InvocationForTriggers, TriggerTuple } from "./triggers.ts";

export const CommandGroupMetaTypeId: unique symbol = Symbol.for("conducord/CommandGroupMeta");
export const SubcommandGroupMetaTypeId: unique symbol = Symbol.for("conducord/SubcommandGroupMeta");

export const SubcommandGroupLeavesSymbol: unique symbol = Symbol.for(
  "conducord/SubcommandGroupLeaves",
);

export const CommandRegistration = Schema.Literals(["global", "guild"]);

export type CommandRegistration = typeof CommandRegistration.Type;

export const CommandRouteScope = Schema.Literals(["leaf", "top-level"]);

export type CommandRouteScope = typeof CommandRouteScope.Type;

export type GuildOnlyIntegrationTypeInput =
  | typeof ApplicationIntegrationType.enums.GuildInstall
  | "guild";

export type RegistrationConfig =
  | {
      readonly registration?: "global" | undefined;
      readonly integrationTypes?: ReadonlyArray<IntegrationTypeInput> | undefined;
    }
  | {
      readonly registration: "guild";
      readonly integrationTypes?: ReadonlyArray<GuildOnlyIntegrationTypeInput> | undefined;
    };

export type SlashInvocationValue = Extract<Invocation, { readonly _tag: "SlashInvocation" }>;

export type UserMenuInvocationValue = Extract<Invocation, { readonly _tag: "UserMenuInvocation" }>;

export type MessageMenuInvocationValue = Extract<
  Invocation,
  { readonly _tag: "MessageMenuInvocation" }
>;

export interface SlashCommandHandlerContext<
  Opts extends CommandOptionsSchema = CommandOptionsSchema,
> {
  readonly invocation: SlashInvocationValue;
  readonly options: InferCommandOptions<Opts>;
}

export interface UserMenuHandlerContext {
  readonly invocation: UserMenuInvocationValue;
}

export interface MessageMenuHandlerContext {
  readonly invocation: MessageMenuInvocationValue;
}

export interface CommandHandlerContext<
  Opts extends CommandOptionsSchema = CommandOptionsSchema,
  Triggers extends TriggerTuple = TriggerTuple,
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

export type DefaultMemberPermissionsPolicy = Data.TaggedEnum<{
  readonly Inherit: {};
  readonly Public: {};
  readonly Restricted: { readonly permissions: PermissionFlags };
}>;

export const DefaultMemberPermissionsPolicy = Data.taggedEnum<DefaultMemberPermissionsPolicy>();

export interface CommandDefaults {
  readonly integrationTypes?: ReadonlyArray<IntegrationTypeInput>;
  readonly contexts?: ReadonlyArray<InteractionContextInput>;
  readonly defaultMemberPermissions?: PermissionFlags | null;
  readonly nsfw?: boolean;
}

export interface CommandLocalizationMetadata {
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}

export type CommandTopLevelMetadata = Omit<CommandDefaults, "integrationTypes"> &
  CommandLocalizationMetadata &
  RegistrationConfig;

export type ContextMenuTopLevelMetadata = Omit<CommandDefaults, "integrationTypes"> & {
  readonly nameLocalizations?: LocalizationMap;
} & RegistrationConfig;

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
  readonly integrationTypes?: ReadonlyArray<IntegrationTypeInput> | undefined;
  readonly contexts?: ReadonlyArray<InteractionContextInput> | undefined;
  readonly defaultMemberPermissions?: PermissionFlags | null | undefined;
  readonly nsfw?: boolean | undefined;
  readonly registration?: CommandRegistration | undefined;
  readonly nameLocalizations?: LocalizationMap | undefined;
  readonly descriptionLocalizations?: LocalizationMap | undefined;
}

export interface CommandRouteDefinition<
  out E = never,
  out R = never,
  out AckR = never,
  out Scope extends CommandRouteScope = CommandRouteScope,
  out AutoR = never,
> {
  readonly kind: "CommandRoute";
  readonly scope: Scope;
  readonly name: string;
  readonly description: string;
  readonly triggers: TriggerTuple;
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
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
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
  out E = never,
  out R = never,
  out AckR = never,
  out Scope extends CommandRouteScope = "leaf",
  out AutoR = never,
> {
  readonly kind: "UnboundCommandRoute";
  readonly scope: Scope;
  readonly description: string;
  readonly bind: (name: string) => CommandRouteDefinition<E, R, AckR, Scope, AutoR>;
}

export interface SubcommandLeafDescriptor {
  readonly kind: "Subcommand";
  readonly name: string;
  readonly description: string;
  readonly triggers: TriggerTuple;
  readonly hasTopLevelMetadata: boolean;
}

export interface SubcommandGroupDescriptor {
  readonly kind: "SubcommandGroup";
  readonly name: string;
  readonly description: string;
  readonly subcommands: ReadonlyArray<SubcommandLeafDescriptor>;
}

export type CommandGroupChildDescriptor = SubcommandLeafDescriptor | SubcommandGroupDescriptor;

export interface CommandRouteModule<
  Default = undefined,
  UserMenu = undefined,
  MessageMenu = undefined,
> {
  readonly default?: Default;
  readonly userMenu?: UserMenu;
  readonly messageMenu?: MessageMenu;
}

export interface ContextMenuModule<UserMenu = undefined, MessageMenu = undefined> {
  readonly userMenu?: UserMenu;
  readonly messageMenu?: MessageMenu;
}

interface GroupMetaBase<out MwE = never, out MwR = never> {
  readonly description: string;
  readonly metadata: NormalizedCommandMetadata;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
}

interface GroupMetaProvidesWitness<PreMwProvides, PostMwProvides, AutoMwProvides> {
  readonly preMwProvides?: (value: PreMwProvides) => PreMwProvides;
  readonly postMwProvides?: (value: PostMwProvides) => PostMwProvides;
  readonly autoMwProvides?: (value: AutoMwProvides) => AutoMwProvides;
}

export interface CommandGroupMeta<
  out MwE = never,
  out MwR = never,
  PreMwProvides = never,
  PostMwProvides = never,
  AutoMwProvides = never,
> extends GroupMetaBase<MwE, MwR> {
  readonly [CommandGroupMetaTypeId]: GroupMetaProvidesWitness<
    PreMwProvides,
    PostMwProvides,
    AutoMwProvides
  >;
  readonly kind: "CommandGroupMeta";
}

export interface SubcommandGroupMeta<
  out MwE = never,
  out MwR = never,
  PreMwProvides = never,
  PostMwProvides = never,
  AutoMwProvides = never,
> extends GroupMetaBase<MwE, MwR> {
  readonly [SubcommandGroupMetaTypeId]: GroupMetaProvidesWitness<
    PreMwProvides,
    PostMwProvides,
    AutoMwProvides
  >;
  readonly kind: "SubcommandGroupMeta";
}

export interface SubcommandGroupDefinition<
  out E = never,
  out R = never,
  out AckR = never,
  out AutoR = never,
> {
  readonly kind: "SubcommandGroup";
  readonly name: string;
  readonly description: string;
  readonly metadata: NormalizedCommandMetadata;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AckR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AutoR>>;
  readonly subcommands: ReadonlyArray<SubcommandLeafDescriptor>;
  readonly [SubcommandGroupLeavesSymbol]: ReadonlyArray<
    LeafCommandRouteDefinition<E, R, AckR, AutoR>
  >;
  readonly toSubcommandGroupOption: () => ApplicationCommandOption;
}

export interface ResolvedSubcommandLeaf<
  out E = never,
  out R = never,
  out AckR = never,
  out AutoR = never,
> {
  readonly routeKey: string;
  readonly name: string;
  readonly description: string;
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
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
  ) => Effect.Effect<void, E | SlashOptionError, R>;
}

export interface CommandGroupRouteDefinition<
  out E = never,
  out R = never,
  out AckR = never,
  out AutoR = never,
> {
  readonly kind: "CommandGroupRoute";
  readonly name: string;
  readonly registration: CommandRegistration;
  readonly description: string;
  readonly metadata: NormalizedCommandMetadata;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AckR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AutoR>>;
  readonly children: ReadonlyArray<CommandGroupChildDescriptor>;
  readonly toCreateApplicationCommandBodies: (
    defaults?: Option.Option<CommandDefaults>,
  ) => ReadonlyArray<CreateApplicationCommandBody>;
  readonly resolveSubcommand: (
    subcommandGroup: Option.Option<string>,
    subcommand: Option.Option<string>,
  ) => Option.Option<ResolvedSubcommandLeaf<E, R, AckR, AutoR>>;
}
