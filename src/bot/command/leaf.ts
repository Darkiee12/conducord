import {
  Array as Arr,
  Context,
  Effect,
  HashMap,
  type Layer,
  Option,
  Predicate,
  Record as EffectRecord,
} from "effect";
import type {
  ApplicationCommandOption,
  ApplicationCommandOptionChoice,
} from "effecord/model/interaction";
import type { CreateApplicationCommandBody } from "effecord/rest";
import {
  EMPTY_ERROR_FORMATTER_CHAIN,
  toStoredErrorFormatterChain,
  type ErrorFormatter,
  type StoredErrorFormatter,
} from "#bot/error-formatter";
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
  type MiddlewareInputAutoRequirements,
  type MiddlewareInputError,
  type MiddlewareInputPreAckProvides,
  type MiddlewareInputPreAckRequirements,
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
  type CommandAckPolicy,
  type CommandResponderRequirementsFor,
} from "#bot/primitives";
import {
  buildRouteMetaMap,
  EMPTY_ROUTE_META,
  type RouteMetaInput,
  type RouteMetaMap,
} from "#bot/route-meta";
import {
  buildSubcommandOption,
  compileCommandBodies,
  hasTopLevelOnlyMetadata,
  normalizeCommandMetadata,
} from "./metadata.ts";
import {
  DEFAULT_TRIGGERS,
  matchInvocationForTriggers,
  type InvocationForTriggers,
  type TriggerTuple,
} from "./triggers.ts";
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
  MessageMenuCommandRouteDefinition,
  MessageMenuHandlerContext,
  NormalizedCommandMetadata,
  SlashCommandHandlerContext,
  TopLevelCommandRouteDefinition,
  UnboundCommandRouteDefinition,
  UserMenuCommandRouteDefinition,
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
  Policy extends CommandAckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  AutoMap,
  ErrR = never,
> = CommandTopLevelMetadata & {
  readonly name?: Name & ValidOptionalSlashName<NoInfer<Name>>;
  readonly description: Desc & ValidCommandDescription<NoInfer<Desc>>;
  readonly options?: Opts & ValidOptionsMap<NoInfer<Opts>>;
  readonly autocomplete?: AutoMap;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?:
    | ErrorFormatter<
        NoInfer<E | AckE | AutocompleteMapError<AutoMap> | MiddlewareInputError<Mws>>,
        ErrR
      >
    | undefined;
  readonly handler: (context: SlashCommandHandlerContext<Opts>) => Effect.Effect<void, E, R>;
};

type SubcommandOptions<
  Name extends string | undefined,
  Desc extends string,
  Opts extends CommandOptionsSchema,
  Policy extends CommandAckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  AutoMap,
  ErrR = never,
> = CommandLocalizationMetadata & {
  readonly name?: Name & ValidOptionalSlashName<NoInfer<Name>>;
  readonly description: Desc & ValidCommandDescription<NoInfer<Desc>>;
  readonly options?: Opts & ValidOptionsMap<NoInfer<Opts>>;
  readonly autocomplete?: AutoMap;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?:
    | ErrorFormatter<
        NoInfer<E | AckE | AutocompleteMapError<AutoMap> | MiddlewareInputError<Mws>>,
        ErrR
      >
    | undefined;
  readonly handler: (context: SlashCommandHandlerContext<Opts>) => Effect.Effect<void, E, R>;
};

type UserMenuOptions<
  Name extends string,
  Policy extends CommandAckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
> = ContextMenuTopLevelMetadata & {
  readonly name: Name & ValidContextMenuName<NoInfer<Name>>;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?:
    | ErrorFormatter<NoInfer<E | AckE | MiddlewareInputError<Mws>>, ErrR>
    | undefined;
  readonly handler: (context: UserMenuHandlerContext) => Effect.Effect<void, E, R>;
};

type MessageMenuOptions<
  Name extends string,
  Policy extends CommandAckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
> = ContextMenuTopLevelMetadata & {
  readonly name: Name & ValidContextMenuName<NoInfer<Name>>;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?:
    | ErrorFormatter<NoInfer<E | AckE | MiddlewareInputError<Mws>>, ErrR>
    | undefined;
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
  ErrR,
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
  routeMeta: RouteMetaMap,
  onErrorChain: ReadonlyArray<StoredErrorFormatter<ErrR>>,
  resolveAckPolicy: AckPolicyResolver<AckPolicy, E, AckR>,
  middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>,
  handler: (context: CommandHandlerContext<Opts, Triggers>) => Effect.Effect<void, E, R>,
  autocompleteHandlers: Option.Option<
    HashMap.HashMap<string, RawAutocompleteHandler<AutoE, AutoR>>
  >,
): CommandRouteDefinition<
  E | AutoE | MwE,
  Exclude<R | MwR, AllResponders> | ErrR,
  AckR,
  Scope,
  AutoR | MwR,
  Triggers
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

  const hasCompiledOptions = compiledOptions.entries.length > 0;

  const emptyExtractedOptions: InferCommandOptions<Opts> = Effect.runSync(
    extractCompiledSlashOptions<Opts>(HashMap.empty(), emptyCompiledCommandOptions<Opts>()),
  );

  const invokeWithNarrowed = (
    inv: Invocation,
    options: InferCommandOptions<Opts>,
  ): Effect.Effect<void, E, R> => {
    const narrowed = matchInvocationForTriggers(triggers, inv);

    if (Option.isNone(narrowed)) {
      return Effect.die(
        new Error(
          `Command "${name}" received unexpected invocation kind for triggers [${triggers.join(", ")}]`,
        ),
      );
    }

    return handler({
      invocation: narrowed.value,
      options,
    });
  };

  const execute = (
    invocation: Invocation,
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
  ): Effect.Effect<void, E | AutoE | MwE | SlashOptionError, Exclude<R | MwR, AllResponders>> => {
    const terminal: Effect.Effect<void, E | SlashOptionError, R> =
      hasCompiledOptions && Predicate.isTagged(invocation, "SlashInvocation")
        ? extractCompiledSlashOptions(invocation.options, compiledOptions).pipe(
            Effect.flatMap((extracted) => invokeWithNarrowed(invocation, extracted)),
          )
        : invokeWithNarrowed(invocation, emptyExtractedOptions);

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
    routeMeta,
    onErrorChain,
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
  ErrR = never,
> extends CommandMetadataInput {
  readonly name?: string;
  readonly description: string;
  readonly options?: Opts;
  readonly autocomplete?: Record<string, RawAutocompleteHandler<AutoE, AutoR>>;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: MiddlewareInput<MwE, MwR>;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?: ErrorFormatter<E | AckE | AutoE | MwE, ErrR> | undefined;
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
  ErrR = never,
>(
  scope: Scope,
  config: RawSlashConfig<Opts, Policy, AckE, AckR, MwE, MwR, E, R, AutoE, AutoR, ErrR>,
):
  | CommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR | ErrR, AckR, Scope, AutoR | MwR>
  | UnboundCommandRouteDefinition<
      E | AckE | AutoE | MwE,
      R | MwR | ErrR,
      AckR,
      Scope,
      AutoR | MwR
    > => {
  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "Immediate",
  );

  const compiledOptions = compileOptionsSchema(Option.fromUndefinedOr(config.options));
  const middleware = resolveMiddlewareList(config.middleware);
  const autocompleteHandlers = normalizeAutocompleteHandlers<AutoE, AutoR>(config.autocomplete);
  const metadata = normalizeCommandMetadata(config);
  const routeMeta = buildRouteMetaMap(config.routeMeta);
  const onErrorChain = toStoredErrorFormatterChain(config.onError);

  if (Predicate.isString(config.name)) {
    return buildCommandRoute<
      E | AckE,
      R,
      AckR,
      AutoE,
      AutoR,
      MwE,
      MwR,
      ErrR,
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
      routeMeta,
      onErrorChain,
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
      buildCommandRoute<
        E | AckE,
        R,
        AckR,
        AutoE,
        AutoR,
        MwE,
        MwR,
        ErrR,
        Scope,
        Opts,
        readonly ["slash"]
      >(
        scope,
        name,
        config.description,
        DEFAULT_TRIGGERS,
        compiledOptions,
        metadata,
        routeMeta,
        onErrorChain,
        resolveAckPolicy,
        middleware,
        config.handler,
        autocompleteHandlers,
      ),
  };
};

const createContextMenuCommand = <
  Trigger extends "user-menu" | "message-menu",
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  E,
  R,
  ErrR = never,
>(
  triggers: readonly [Trigger],
  config: CommandMetadataInput & {
    readonly name: string;
    readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
    readonly middleware?: MiddlewareInput<MwE, MwR>;
    readonly routeMeta?: RouteMetaInput | undefined;
    readonly onError?: ErrorFormatter<E | AckE | MwE, ErrR> | undefined;
    readonly handler: (context: {
      readonly invocation: InvocationForTriggers<readonly [Trigger]>;
    }) => Effect.Effect<void, E, R>;
  },
): TopLevelCommandRouteDefinition<
  E | AckE | MwE,
  R | MwR | ErrR,
  AckR,
  MwR,
  readonly [Trigger]
> => {
  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "Immediate",
  );

  const middleware = resolveMiddlewareList(config.middleware);
  const metadata = normalizeCommandMetadata(config);
  const routeMeta = buildRouteMetaMap(config.routeMeta);
  const onErrorChain = toStoredErrorFormatterChain(config.onError);

  return buildCommandRoute<
    E | AckE,
    R,
    AckR,
    never,
    never,
    MwE,
    MwR,
    ErrR,
    "top-level",
    EmptyCommandOptions,
    readonly [Trigger]
  >(
    "top-level",
    config.name,
    "",
    triggers,
    emptyCompiledCommandOptions<EmptyCommandOptions>(),
    metadata,
    routeMeta,
    onErrorChain,
    resolveAckPolicy,
    middleware,
    ({ invocation }) => config.handler({ invocation }),
    Option.none(),
  );
};

function makeSlashCommand<
  const Name extends string | undefined = undefined,
  const Desc extends string = string,
  Opts extends CommandOptionsSchema = EmptyCommandOptions,
  Policy extends CommandAckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  AutoMap extends AutocompleteHandlersMap<Opts, unknown, unknown> = AutocompleteHandlersMap<
    Opts,
    never,
    never
  >,
  ErrR = never,
>(
  config: SlashCommandOptions<
    Name,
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
    ErrR
  > &
    AutocompletePresenceCheck<NoInfer<Opts>>,
): SlashCommandResult<
  Name,
  "top-level",
  E | AckE | AutocompleteMapError<AutoMap> | MiddlewareInputError<Mws>,
  | Exclude<
      Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
      CommandResponderRequirementsFor<Policy>
    >
  | NoInfer<ErrR>,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>> | MiddlewareInputPreAckRequirements<Mws>,
  | Exclude<AutocompleteMapRequirements<AutoMap>, MiddlewareInputAutoProvides<Mws>>
  | MiddlewareInputAutoRequirements<Mws>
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
  ErrR = never,
>(
  config: RawSlashConfig<Opts, Policy, AckE, AckR, MwE, MwR, E, R, AutoE, AutoR, ErrR>,
):
  | CommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR | ErrR, AckR, "top-level", AutoR | MwR>
  | UnboundCommandRouteDefinition<
      E | AckE | AutoE | MwE,
      R | MwR | ErrR,
      AckR,
      "top-level",
      AutoR | MwR
    > {
  return createSlashOrSubcommand("top-level", config);
}

function makeSubcommand<
  const Name extends string | undefined = undefined,
  const Desc extends string = string,
  Opts extends CommandOptionsSchema = EmptyCommandOptions,
  Policy extends CommandAckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  AutoMap extends AutocompleteHandlersMap<Opts, unknown, unknown> = AutocompleteHandlersMap<
    Opts,
    never,
    never
  >,
  ErrR = never,
>(
  config: SubcommandOptions<
    Name,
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
    ErrR
  > &
    AutocompletePresenceCheck<NoInfer<Opts>>,
): SlashCommandResult<
  Name,
  "leaf",
  E | AckE | AutocompleteMapError<AutoMap> | MiddlewareInputError<Mws>,
  | Exclude<
      Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
      CommandResponderRequirementsFor<Policy>
    >
  | NoInfer<ErrR>,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>> | MiddlewareInputPreAckRequirements<Mws>,
  | Exclude<AutocompleteMapRequirements<AutoMap>, MiddlewareInputAutoProvides<Mws>>
  | MiddlewareInputAutoRequirements<Mws>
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
  ErrR = never,
>(
  config: RawSlashConfig<Opts, Policy, AckE, AckR, MwE, MwR, E, R, AutoE, AutoR, ErrR>,
):
  | CommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR | ErrR, AckR, "leaf", AutoR | MwR>
  | UnboundCommandRouteDefinition<
      E | AckE | AutoE | MwE,
      R | MwR | ErrR,
      AckR,
      "leaf",
      AutoR | MwR
    > {
  return createSlashOrSubcommand("leaf", config);
}

function makeUserMenuCommand<
  const Name extends string,
  Policy extends CommandAckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  ErrR = never,
>(
  config: UserMenuOptions<Name, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): UserMenuCommandRouteDefinition<
  E | AckE | MiddlewareInputError<Mws>,
  | Exclude<
      Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
      CommandResponderRequirementsFor<Policy>
    >
  | NoInfer<ErrR>,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>> | MiddlewareInputPreAckRequirements<Mws>,
  never
>;
function makeUserMenuCommand<Policy extends AckPolicy, AckE, AckR, MwE, MwR, E, R, ErrR = never>(
  config: CommandMetadataInput & {
    readonly name: string;
    readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
    readonly middleware?: MiddlewareInput<MwE, MwR>;
    readonly routeMeta?: RouteMetaInput | undefined;
    readonly onError?: ErrorFormatter<E | AckE | MwE, ErrR> | undefined;
    readonly handler: (context: UserMenuHandlerContext) => Effect.Effect<void, E, R>;
  },
): UserMenuCommandRouteDefinition<E | AckE | MwE, R | MwR | ErrR, AckR, MwR> {
  return createContextMenuCommand(USER_MENU_TRIGGERS, config);
}

function makeMessageMenuCommand<
  const Name extends string,
  Policy extends CommandAckPolicy = "Immediate",
  AckE = never,
  AckR = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  ErrR = never,
>(
  config: MessageMenuOptions<Name, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): MessageMenuCommandRouteDefinition<
  E | AckE | MiddlewareInputError<Mws>,
  | Exclude<
      Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
      CommandResponderRequirementsFor<Policy>
    >
  | NoInfer<ErrR>,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>> | MiddlewareInputPreAckRequirements<Mws>,
  never
>;
function makeMessageMenuCommand<Policy extends AckPolicy, AckE, AckR, MwE, MwR, E, R, ErrR = never>(
  config: CommandMetadataInput & {
    readonly name: string;
    readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
    readonly middleware?: MiddlewareInput<MwE, MwR>;
    readonly routeMeta?: RouteMetaInput | undefined;
    readonly onError?: ErrorFormatter<E | AckE | MwE, ErrR> | undefined;
    readonly handler: (context: MessageMenuHandlerContext) => Effect.Effect<void, E, R>;
  },
): MessageMenuCommandRouteDefinition<E | AckE | MwE, R | MwR | ErrR, AckR, MwR> {
  return createContextMenuCommand(MESSAGE_MENU_TRIGGERS, config);
}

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

type AnyUserMenuCommand = UserMenuCommandRouteDefinition<unknown, unknown, unknown, unknown>;

type AnyMessageMenuCommand = MessageMenuCommandRouteDefinition<unknown, unknown, unknown, unknown>;

const isUnboundCommandRoute = (value: unknown): value is AnyUnboundCommand =>
  Predicate.isObject(value) &&
  Predicate.hasProperty(value, "kind") &&
  value.kind === "UnboundCommandRoute" &&
  Predicate.hasProperty(value, "bind") &&
  Predicate.isFunction(value.bind);

const isCommandRoute = (value: unknown): value is AnyBoundCommand =>
  Predicate.isObject(value) &&
  Predicate.hasProperty(value, "kind") &&
  value.kind === "CommandRoute" &&
  Predicate.hasProperty(value, "triggers") &&
  Array.isArray(value.triggers);

const isContextMenuCommandRoute = <Trigger extends "user-menu" | "message-menu">(
  value: unknown,
  expectedTrigger: Trigger,
): value is TopLevelCommandRouteDefinition<
  unknown,
  unknown,
  unknown,
  unknown,
  readonly [Trigger]
> =>
  isCommandRoute(value) &&
  value.scope === "top-level" &&
  value.triggers.length === 1 &&
  value.triggers[0] === expectedTrigger;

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
): CommandRouteDefinition<E, R, AckR, Scope, AutoR> => {
  const candidate: unknown = route;

  if (!isUnboundCommandRoute(candidate)) {
    throw new TypeError(
      `Command.bindName expected an unbound command route created with Command.slash or Command.subcommand without a name (target name: "${name}").`,
    );
  }

  return route.bind(name);
};

type ResolvedDefaultExport<T> =
  T extends UnboundCommandRouteDefinition<infer E, infer R, infer AckR, infer Scope, infer AutoR>
    ? CommandRouteDefinition<E, R, AckR, Scope, AutoR>
    : T extends CommandRouteDefinition<
          infer E,
          infer R,
          infer AckR,
          infer Scope,
          infer AutoR,
          infer Triggers
        >
      ? CommandRouteDefinition<E, R, AckR, Scope, AutoR, Triggers>
      : never;

type ResolvedUserMenuExport<T> =
  T extends UserMenuCommandRouteDefinition<infer E, infer R, infer AckR, infer AutoR>
    ? UserMenuCommandRouteDefinition<E, R, AckR, AutoR>
    : never;

type ResolvedMessageMenuExport<T> =
  T extends MessageMenuCommandRouteDefinition<infer E, infer R, infer AckR, infer AutoR>
    ? MessageMenuCommandRouteDefinition<E, R, AckR, AutoR>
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
    : [U] extends [AnyUserMenuCommand | undefined]
      ? unknown
      : ConducordTypeError<"Named 'userMenu' export must be created with Command.userMenu">
  : unknown;

type ValidateOptionalMessageMenuExport<Mod> = Mod extends { readonly messageMenu: infer M }
  ? [M] extends [undefined]
    ? unknown
    : [M] extends [AnyMessageMenuCommand | undefined]
      ? unknown
      : ConducordTypeError<"Named 'messageMenu' export must be created with Command.messageMenu">
  : unknown;

type RequireAtLeastOneRouteExport<Mod> = [
  | (Mod extends { readonly default: infer D } ? Exclude<D, undefined> : never)
  | (Mod extends { readonly userMenu: infer U } ? Exclude<U, undefined> : never)
  | (Mod extends { readonly messageMenu: infer M } ? Exclude<M, undefined> : never),
] extends [never]
  ? ConducordTypeError<"Command route module must export at least one of 'default', 'userMenu', or 'messageMenu'">
  : unknown;

export type CollectedCommandModuleEntry<Mod> =
  | (Mod extends { readonly default: infer D } ? ResolvedDefaultExport<D> : never)
  | (Mod extends { readonly userMenu: infer U } ? ResolvedUserMenuExport<U> : never)
  | (Mod extends { readonly messageMenu: infer M } ? ResolvedMessageMenuExport<M> : never);

export type CollectedContextMenuEntry<Mod> =
  | (Mod extends { readonly userMenu: infer U } ? ResolvedUserMenuExport<U> : never)
  | (Mod extends { readonly messageMenu: infer M } ? ResolvedMessageMenuExport<M> : never);

interface CollectibleRouteModule {
  readonly default?: unknown;
  readonly userMenu?: unknown;
  readonly messageMenu?: unknown;
}

const resolveDefaultExport = (
  mod: CollectibleRouteModule,
  name: string,
): Option.Option<AnyBoundCommand> => {
  if (!Object.hasOwn(mod, "default") || Predicate.isUndefined(mod.default)) {
    return Option.none();
  }

  if (isUnboundCommandRoute(mod.default)) {
    return Option.some(mod.default.bind(name));
  }

  if (isCommandRoute(mod.default)) {
    return Option.some(mod.default);
  }

  throw new TypeError(
    `Invalid "default" export in command route module for "${name}": expected a route created with Command.slash, Command.subcommand, Command.userMenu, or Command.messageMenu.`,
  );
};

const resolveUserMenuExport = (mod: CollectibleRouteModule): Option.Option<AnyBoundCommand> => {
  if (!Object.hasOwn(mod, "userMenu") || Predicate.isUndefined(mod.userMenu)) {
    return Option.none();
  }

  if (isContextMenuCommandRoute(mod.userMenu, "user-menu")) {
    return Option.some(mod.userMenu);
  }

  throw new TypeError(
    'Invalid "userMenu" export in command route module: expected a route created with Command.userMenu.',
  );
};

const resolveMessageMenuExport = (mod: CollectibleRouteModule): Option.Option<AnyBoundCommand> => {
  if (!Object.hasOwn(mod, "messageMenu") || Predicate.isUndefined(mod.messageMenu)) {
    return Option.none();
  }

  if (isContextMenuCommandRoute(mod.messageMenu, "message-menu")) {
    return Option.some(mod.messageMenu);
  }

  throw new TypeError(
    'Invalid "messageMenu" export in command route module: expected a route created with Command.messageMenu.',
  );
};

function collectRouteModule<const Mod extends object, const Name extends string>(
  mod: Mod &
    RequireAtLeastOneRouteExport<NoInfer<Mod>> &
    ValidateOptionalDefaultExport<NoInfer<Mod>> &
    ValidateOptionalUserMenuExport<NoInfer<Mod>> &
    ValidateOptionalMessageMenuExport<NoInfer<Mod>>,
  name: Name & ValidSlashName<NoInfer<Name>>,
): ReadonlyArray<CollectedCommandModuleEntry<Mod>>;
function collectRouteModule(
  mod: CollectibleRouteModule,
  name: string,
): ReadonlyArray<AnyBoundCommand> {
  const routes = Arr.getSomes([
    resolveDefaultExport(mod, name),
    resolveUserMenuExport(mod),
    resolveMessageMenuExport(mod),
  ]);

  if (routes.length === 0) {
    throw new TypeError(
      `Command route module for "${name}" must export at least one of "default", "userMenu", or "messageMenu".`,
    );
  }

  return routes;
}

function collectContextMenus<const Mod extends object>(
  mod: Mod &
    ValidateOptionalUserMenuExport<NoInfer<Mod>> &
    ValidateOptionalMessageMenuExport<NoInfer<Mod>>,
): ReadonlyArray<CollectedContextMenuEntry<Mod>>;
function collectContextMenus(mod: CollectibleRouteModule): ReadonlyArray<AnyBoundCommand> {
  return Arr.getSomes([resolveUserMenuExport(mod), resolveMessageMenuExport(mod)]);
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

export const buildDynamicSubcommandRoute = <E, R, AckR, AutoR, ErrR = never>(config: {
  readonly name: string;
  readonly description: string;
  readonly options: CommandOptionsSchema;
  readonly autocomplete?: Record<string, RawAutocompleteHandler<E, AutoR>>;
  readonly onErrorChain?: ReadonlyArray<StoredErrorFormatter<ErrR>>;
  readonly resolveAckPolicy: AckPolicyResolver<AckPolicy, E, AckR>;
  readonly handler: (
    context: SlashCommandHandlerContext<CommandOptionsSchema>,
  ) => Effect.Effect<void, E, R>;
}): CommandRouteDefinition<E, Exclude<R, AllResponders> | ErrR, AckR, "leaf", AutoR> => {
  const compiledOptions = compileOptionsSchema(Option.some(config.options));
  const metadata = normalizeCommandMetadata({});
  const autocompleteHandlers = normalizeAutocompleteHandlers(config.autocomplete);
  const emptyMiddleware: ReadonlyArray<AnyMiddleware<Invocation, never, never>> = [];

  return buildCommandRoute<
    E,
    R,
    AckR,
    E,
    AutoR,
    never,
    never,
    ErrR,
    "leaf",
    CommandOptionsSchema,
    readonly ["slash"]
  >(
    "leaf",
    config.name,
    config.description,
    DEFAULT_TRIGGERS,
    compiledOptions,
    metadata,
    EMPTY_ROUTE_META,
    config.onErrorChain ?? EMPTY_ERROR_FORMATTER_CHAIN,
    config.resolveAckPolicy,
    emptyMiddleware,
    config.handler,
    autocompleteHandlers,
  );
};
