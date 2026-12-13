import {
  Context,
  Effect,
  HashMap,
  type Layer,
  Match,
  Option,
  Predicate,
  Record as EffectRecord,
} from "effect";
import type {
  ApplicationCommandOption,
  ApplicationCommandOptionChoice,
} from "effecord/model/interaction";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type { Invocation } from "#bot/invocation";
import type {
  ConducordTypeError,
  ValidCommandDescription,
  ValidContextMenuName,
  ValidOptionsMap,
  ValidSlashName,
} from "#bot/metadata";
import {
  filterAutocompleteMiddleware,
  partitionMiddlewareByPhase,
  resolveMiddlewareList,
  runMiddlewareChain,
  type AnyMiddleware,
  type MiddlewareInput,
  type MiddlewareInputAutoProvides,
  type MiddlewareInputError,
  type MiddlewareInputPreAckProvides,
  type MiddlewareInputProvides,
  type MiddlewareInputRequirements,
} from "#bot/middleware";
import {
  compileOptionsSchema,
  emptyCompiledCommandOptions,
  extractCompiledAutocompleteOptions,
  extractCompiledSlashOptions,
  type AutocompleteChoiceFor,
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
import {
  buildSubcommandOption,
  compileCommandBodies,
  hasTopLevelOnlyMetadata,
  normalizeCommandMetadata,
} from "./metadata.ts";
import { DEFAULT_TRIGGERS, matchInvocationForTriggers, type TriggerTuple } from "./triggers.ts";
import type {
  AutocompleteHandlerContext,
  AutocompleteHandlersMap,
  AutocompleteInvocationValue,
  CommandDefaults,
  CommandHandlerContext,
  CommandLocalizationMetadata,
  CommandMetadataInput,
  CommandRouteDefinition,
  CommandRouteScope,
  CommandTopLevelMetadata,
  ContextMenuTopLevelMetadata,
  MessageMenuHandlerContext,
  NormalizedCommandMetadata,
  SlashCommandHandlerContext,
  TopLevelCommandRouteDefinition,
  UnboundCommandRouteDefinition,
  UserMenuHandlerContext,
} from "./types.ts";

type EmptyCommandOptions = { readonly [K in never]: never };

const USER_MENU_TRIGGERS: readonly ["user-menu"] = ["user-menu"];
const MESSAGE_MENU_TRIGGERS: readonly ["message-menu"] = ["message-menu"];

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

type ValidOptionalSlashName<Name extends string | undefined> = [Name] extends [undefined]
  ? undefined
  : Name extends string
    ? ValidSlashName<Name>
    : never;

type SlashCommandResult<
  Name extends string | undefined,
  Scope extends CommandRouteScope,
  E,
  R,
  AckR,
  AutoR,
> = [Name] extends [undefined]
  ? UnboundCommandRouteDefinition<E, R, AckR, Scope, AutoR>
  : CommandRouteDefinition<E, R, AckR, Scope, AutoR>;

type SlashCommandOptions<
  Name extends string | undefined,
  Desc extends string,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  AutoMap,
> = CommandTopLevelMetadata & {
  readonly name?: Name & ValidOptionalSlashName<NoInfer<Name>>;
  readonly description: Desc & ValidCommandDescription<NoInfer<Desc>>;
  readonly options?: Opts & ValidOptionsMap<NoInfer<Opts>>;
  readonly autocomplete?: AutoMap;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly handler: (context: SlashCommandHandlerContext<Opts>) => Effect.Effect<void, E, R>;
};

type SubcommandOptions<
  Name extends string | undefined,
  Desc extends string,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  AutoMap,
> = CommandLocalizationMetadata & {
  readonly name?: Name & ValidOptionalSlashName<NoInfer<Name>>;
  readonly description: Desc & ValidCommandDescription<NoInfer<Desc>>;
  readonly options?: Opts & ValidOptionsMap<NoInfer<Opts>>;
  readonly autocomplete?: AutoMap;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly handler: (context: SlashCommandHandlerContext<Opts>) => Effect.Effect<void, E, R>;
};

type UserMenuOptions<
  Name extends string,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
> = ContextMenuTopLevelMetadata & {
  readonly name: Name & ValidContextMenuName<NoInfer<Name>>;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly handler: (context: UserMenuHandlerContext) => Effect.Effect<void, E, R>;
};

type MessageMenuOptions<
  Name extends string,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
> = ContextMenuTopLevelMetadata & {
  readonly name: Name & ValidContextMenuName<NoInfer<Name>>;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly handler: (context: MessageMenuHandlerContext) => Effect.Effect<void, E, R>;
};

type RawAutocompleteHandler<AutoE, AutoR> = (context: {
  readonly focused: string | number;
  readonly options: InferAutocompleteOptions<CommandOptionsSchema>;
  readonly invocation: AutocompleteInvocationValue;
}) => Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>, AutoE, AutoR>;

const provideResponders = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
): Effect.Effect<A, E, Exclude<R, AllResponders>> =>
  Context.isContext(responders)
    ? Effect.provideContext(effect, responders)
    : Effect.provide(effect, responders);

const normalizeAutocompleteHandlers = <AutoE, AutoR>(
  raw: Record<string, RawAutocompleteHandler<AutoE, AutoR>> | undefined,
): Option.Option<HashMap.HashMap<string, RawAutocompleteHandler<AutoE, AutoR>>> =>
  Option.fromUndefinedOr(raw).pipe(
    Option.map((record) => HashMap.fromIterable(EffectRecord.toEntries(record))),
    Option.filter(Predicate.not(HashMap.isEmpty)),
  );

const buildCommandRoute = <
  E,
  R,
  AckR,
  AutoE,
  AutoR,
  MwE,
  MwR,
  Scope extends CommandRouteScope,
  Opts extends CommandOptionsSchema,
  Triggers extends TriggerTuple = TriggerTuple,
>(
  scope: Scope,
  name: string,
  description: string,
  triggers: Triggers,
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
  Scope,
  AutoR | MwR
> => {
  const partitioned = partitionMiddlewareByPhase<Invocation, MwE, MwR>(middleware);
  const autocompleteMiddleware = filterAutocompleteMiddleware<Invocation, MwE, MwR>(middleware);
  const topLevelMeta = hasTopLevelOnlyMetadata(metadata);

  const toCreateApplicationCommandBodies = (
    defaults: Option.Option<CommandDefaults> = Option.none(),
  ): ReadonlyArray<CreateApplicationCommandBody> =>
    compileCommandBodies(name, description, triggers, compiledOptions, metadata, defaults);

  const toSubcommandOption = (): ApplicationCommandOption =>
    buildSubcommandOption(name, description, compiledOptions, metadata);

  const execute = (
    invocation: Invocation,
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
  ): Effect.Effect<void, E | AutoE | MwE | SlashOptionError, Exclude<R | MwR, AllResponders>> => {
    const invokeWithNarrowed = (
      inv: Invocation,
      options: InferCommandOptions<Opts>,
    ): Effect.Effect<void, E, R> =>
      Option.match(matchInvocationForTriggers(triggers, inv), {
        onNone: () =>
          Effect.die(
            new Error(
              `Command "${name}" received unexpected invocation kind for triggers [${triggers.join(", ")}]`,
            ),
          ),
        onSome: (narrowed) =>
          handler({
            invocation: narrowed,
            options,
          }),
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
      return provideResponders(terminal, responders);
    }

    return provideResponders(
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

interface RawSlashConfig<
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  E,
  R,
  AutoE,
  AutoR,
> extends CommandMetadataInput {
  readonly name?: string;
  readonly description: string;
  readonly options?: Opts;
  readonly autocomplete?: Record<string, RawAutocompleteHandler<AutoE, AutoR>>;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: MiddlewareInput<MwE, MwR>;
  readonly handler: (context: SlashCommandHandlerContext<Opts>) => Effect.Effect<void, E, R>;
}

const createSlashOrSubcommand = <
  Scope extends CommandRouteScope,
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  E,
  R,
  AutoE,
  AutoR,
>(
  scope: Scope,
  config: RawSlashConfig<Opts, Policy, AckE, AckR, MwE, MwR, E, R, AutoE, AutoR>,
):
  | CommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR, AckR, Scope, AutoR | MwR>
  | UnboundCommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR, AckR, Scope, AutoR | MwR> => {
  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "Immediate",
  );

  const compiledOptions = compileOptionsSchema(Option.fromUndefinedOr(config.options));
  const middleware = resolveMiddlewareList(config.middleware);
  const autocompleteHandlers = normalizeAutocompleteHandlers<AutoE, AutoR>(config.autocomplete);
  const metadata = normalizeCommandMetadata(config);

  if (Predicate.isString(config.name)) {
    return buildCommandRoute<
      E | AckE,
      R,
      AckR,
      AutoE,
      AutoR,
      MwE,
      MwR,
      Scope,
      Opts,
      readonly ["slash"]
    >(
      scope,
      config.name,
      config.description,
      DEFAULT_TRIGGERS,
      compiledOptions,
      metadata,
      resolveAckPolicy,
      middleware,
      config.handler,
      autocompleteHandlers,
    );
  }

  return {
    kind: "UnboundCommandRoute",
    scope,
    description: config.description,
    bind: (name: string) =>
      buildCommandRoute<E | AckE, R, AckR, AutoE, AutoR, MwE, MwR, Scope, Opts, readonly ["slash"]>(
        scope,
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
};

function makeSlashCommand<
  const Name extends string | undefined = undefined,
  const Desc extends string = string,
  Opts extends CommandOptionsSchema = EmptyCommandOptions,
  Policy extends AckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  AutoMap extends AutocompleteHandlersMap<Opts, unknown, unknown> = AutocompleteHandlersMap<
    Opts,
    never,
    never
  >,
>(
  config: SlashCommandOptions<Name, Desc, Opts, Policy, AckE, AckR, MwE, MwR, Mws, E, R, AutoMap> &
    AutocompletePresenceCheck<NoInfer<Opts>>,
): SlashCommandResult<
  Name,
  "top-level",
  E | AckE | AutocompleteMapError<AutoMap> | MiddlewareInputError<Mws>,
  Exclude<
    Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
    ResponderRequirementsFor<Policy>
  >,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>>,
  Exclude<AutocompleteMapRequirements<AutoMap>, MiddlewareInputAutoProvides<Mws>>
>;
function makeSlashCommand<
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  E,
  R,
  AutoE,
  AutoR,
>(
  config: RawSlashConfig<Opts, Policy, AckE, AckR, MwE, MwR, E, R, AutoE, AutoR>,
):
  | CommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR, AckR, "top-level", AutoR | MwR>
  | UnboundCommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR, AckR, "top-level", AutoR | MwR> {
  return createSlashOrSubcommand("top-level", config);
}

function makeSubcommand<
  const Name extends string | undefined = undefined,
  const Desc extends string = string,
  Opts extends CommandOptionsSchema = EmptyCommandOptions,
  Policy extends AckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  AutoMap extends AutocompleteHandlersMap<Opts, unknown, unknown> = AutocompleteHandlersMap<
    Opts,
    never,
    never
  >,
>(
  config: SubcommandOptions<Name, Desc, Opts, Policy, AckE, AckR, MwE, MwR, Mws, E, R, AutoMap> &
    AutocompletePresenceCheck<NoInfer<Opts>>,
): SlashCommandResult<
  Name,
  "leaf",
  E | AckE | AutocompleteMapError<AutoMap> | MiddlewareInputError<Mws>,
  Exclude<
    Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
    ResponderRequirementsFor<Policy>
  >,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>>,
  Exclude<AutocompleteMapRequirements<AutoMap>, MiddlewareInputAutoProvides<Mws>>
>;
function makeSubcommand<
  Opts extends CommandOptionsSchema,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  E,
  R,
  AutoE,
  AutoR,
>(
  config: RawSlashConfig<Opts, Policy, AckE, AckR, MwE, MwR, E, R, AutoE, AutoR>,
):
  | CommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR, AckR, "leaf", AutoR | MwR>
  | UnboundCommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR, AckR, "leaf", AutoR | MwR> {
  return createSlashOrSubcommand("leaf", config);
}

function makeUserMenuCommand<
  const Name extends string,
  Policy extends AckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
>(
  config: UserMenuOptions<Name, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): TopLevelCommandRouteDefinition<
  E | AckE | MiddlewareInputError<Mws>,
  Exclude<
    Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
    ResponderRequirementsFor<Policy>
  >,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>>,
  never
>;
function makeUserMenuCommand<Policy extends AckPolicy, AckE, AckR, MwE, MwR, E, R>(
  config: CommandMetadataInput & {
    readonly name: string;
    readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
    readonly middleware?: MiddlewareInput<MwE, MwR>;
    readonly handler: (context: UserMenuHandlerContext) => Effect.Effect<void, E, R>;
  },
): TopLevelCommandRouteDefinition<E | AckE | MwE, R | MwR, AckR, MwR> {
  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "Immediate",
  );

  const middleware = resolveMiddlewareList(config.middleware);
  const metadata = normalizeCommandMetadata(config);

  return buildCommandRoute<
    E | AckE,
    R,
    AckR,
    never,
    never,
    MwE,
    MwR,
    "top-level",
    EmptyCommandOptions,
    readonly ["user-menu"]
  >(
    "top-level",
    config.name,
    "",
    USER_MENU_TRIGGERS,
    emptyCompiledCommandOptions<EmptyCommandOptions>(),
    metadata,
    resolveAckPolicy,
    middleware,
    ({ invocation }) => config.handler({ invocation }),
    Option.none(),
  );
}

function makeMessageMenuCommand<
  const Name extends string,
  Policy extends AckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
>(
  config: MessageMenuOptions<Name, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): TopLevelCommandRouteDefinition<
  E | AckE | MiddlewareInputError<Mws>,
  Exclude<
    Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
    ResponderRequirementsFor<Policy>
  >,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>>,
  never
>;
function makeMessageMenuCommand<Policy extends AckPolicy, AckE, AckR, MwE, MwR, E, R>(
  config: CommandMetadataInput & {
    readonly name: string;
    readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
    readonly middleware?: MiddlewareInput<MwE, MwR>;
    readonly handler: (context: MessageMenuHandlerContext) => Effect.Effect<void, E, R>;
  },
): TopLevelCommandRouteDefinition<E | AckE | MwE, R | MwR, AckR, MwR> {
  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "Immediate",
  );

  const middleware = resolveMiddlewareList(config.middleware);
  const metadata = normalizeCommandMetadata(config);

  return buildCommandRoute<
    E | AckE,
    R,
    AckR,
    never,
    never,
    MwE,
    MwR,
    "top-level",
    EmptyCommandOptions,
    readonly ["message-menu"]
  >(
    "top-level",
    config.name,
    "",
    MESSAGE_MENU_TRIGGERS,
    emptyCompiledCommandOptions<EmptyCommandOptions>(),
    metadata,
    resolveAckPolicy,
    middleware,
    ({ invocation }) => config.handler({ invocation }),
    Option.none(),
  );
}

const bindCommandName = <
  const Name extends string,
  E,
  R,
  AckR,
  Scope extends CommandRouteScope,
  AutoR = never,
>(
  route: UnboundCommandRouteDefinition<E, R, AckR, Scope, AutoR>,
  name: Name & ValidSlashName<NoInfer<Name>>,
): CommandRouteDefinition<E, R, AckR, Scope, AutoR> => route.bind(name);

type AnyBoundCommand = CommandRouteDefinition<
  unknown,
  unknown,
  unknown,
  CommandRouteScope,
  unknown
>;

type AnyUnboundCommand = UnboundCommandRouteDefinition<
  unknown,
  unknown,
  unknown,
  CommandRouteScope,
  unknown
>;

type AnyTopLevelCommand = TopLevelCommandRouteDefinition<unknown, unknown, unknown, unknown>;

type ResolvedDefaultExport<T> =
  T extends UnboundCommandRouteDefinition<infer E, infer R, infer AckR, infer Scope, infer AutoR>
    ? CommandRouteDefinition<E, R, AckR, Scope, AutoR>
    : T extends CommandRouteDefinition<infer E, infer R, infer AckR, infer Scope, infer AutoR>
      ? CommandRouteDefinition<E, R, AckR, Scope, AutoR>
      : never;

type ResolvedContextMenuExport<T> =
  T extends TopLevelCommandRouteDefinition<infer E, infer R, infer AckR, infer AutoR>
    ? TopLevelCommandRouteDefinition<E, R, AckR, AutoR>
    : never;

type ValidateOptionalDefaultExport<Mod> = Mod extends { readonly default: infer D }
  ? [D] extends [undefined]
    ? unknown
    : [D] extends [AnyBoundCommand | AnyUnboundCommand | undefined]
      ? unknown
      : ConducordTypeError<"Default command export must be created with Command.slash, Command.subcommand, Command.userMenu, or Command.messageMenu">
  : unknown;

type ValidateOptionalUserMenuExport<Mod> = Mod extends { readonly userMenu: infer U }
  ? [U] extends [undefined]
    ? unknown
    : [U] extends [AnyTopLevelCommand | undefined]
      ? unknown
      : ConducordTypeError<"Named 'userMenu' export must be created with Command.userMenu">
  : unknown;

type ValidateOptionalMessageMenuExport<Mod> = Mod extends { readonly messageMenu: infer M }
  ? [M] extends [undefined]
    ? unknown
    : [M] extends [AnyTopLevelCommand | undefined]
      ? unknown
      : ConducordTypeError<"Named 'messageMenu' export must be created with Command.messageMenu">
  : unknown;

export type CollectedCommandModuleEntry<Mod> =
  | (Mod extends { readonly default: infer D } ? ResolvedDefaultExport<D> : never)
  | (Mod extends { readonly userMenu: infer U } ? ResolvedContextMenuExport<U> : never)
  | (Mod extends { readonly messageMenu: infer M } ? ResolvedContextMenuExport<M> : never);

export type CollectedContextMenuEntry<Mod> =
  | (Mod extends { readonly userMenu: infer U } ? ResolvedContextMenuExport<U> : never)
  | (Mod extends { readonly messageMenu: infer M } ? ResolvedContextMenuExport<M> : never);

const isUnboundCommandRoute = (value: unknown): value is AnyUnboundCommand =>
  Predicate.isObject(value) && "kind" in value && value.kind === "UnboundCommandRoute";

const isCommandRoute = (value: unknown): value is AnyBoundCommand =>
  Predicate.isObject(value) && "kind" in value && value.kind === "CommandRoute";

interface CollectibleRouteModule {
  readonly default?: unknown;
  readonly userMenu?: unknown;
  readonly messageMenu?: unknown;
}

function collectRouteModule<const Mod extends object, const Name extends string>(
  mod: Mod &
    ValidateOptionalDefaultExport<NoInfer<Mod>> &
    ValidateOptionalUserMenuExport<NoInfer<Mod>> &
    ValidateOptionalMessageMenuExport<NoInfer<Mod>>,
  name: Name & ValidSlashName<NoInfer<Name>>,
): ReadonlyArray<CollectedCommandModuleEntry<Mod>>;

function collectRouteModule(
  mod: CollectibleRouteModule,
  name: string,
): ReadonlyArray<AnyBoundCommand> {
  const routes: Array<AnyBoundCommand> = [];

  if ("default" in mod) {
    if (isUnboundCommandRoute(mod.default)) {
      routes.push(mod.default.bind(name));
    } else if (isCommandRoute(mod.default)) {
      routes.push(mod.default);
    }
  }

  if ("userMenu" in mod && isCommandRoute(mod.userMenu)) {
    routes.push(mod.userMenu);
  }

  if ("messageMenu" in mod && isCommandRoute(mod.messageMenu)) {
    routes.push(mod.messageMenu);
  }

  return routes;
}

function collectContextMenus<const Mod extends object>(
  mod: Mod &
    ValidateOptionalUserMenuExport<NoInfer<Mod>> &
    ValidateOptionalMessageMenuExport<NoInfer<Mod>>,
): ReadonlyArray<CollectedContextMenuEntry<Mod>>;
function collectContextMenus(mod: CollectibleRouteModule): ReadonlyArray<AnyBoundCommand> {
  const routes: Array<AnyBoundCommand> = [];

  if ("userMenu" in mod && isCommandRoute(mod.userMenu)) {
    routes.push(mod.userMenu);
  }

  if ("messageMenu" in mod && isCommandRoute(mod.messageMenu)) {
    routes.push(mod.messageMenu);
  }

  return routes;
}

export const Command = {
  slash: makeSlashCommand,
  subcommand: makeSubcommand,
  userMenu: makeUserMenuCommand,
  messageMenu: makeMessageMenuCommand,
  bindName: bindCommandName,
  collectRouteModule,
  collectContextMenus,
} as const;
