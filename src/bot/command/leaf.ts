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
  LocalizationMap,
} from "effecord/model/interaction";
import type { PermissionFlags } from "effecord/model/permission";
import type { CreateApplicationCommandBody } from "effecord/rest";
import type { Invocation } from "#bot/invocation";
import type {
  IntegrationTypeInput,
  InteractionContextInput,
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
  type MiddlewareError,
  type MiddlewareProvides,
  type MiddlewareRequirements,
  type MiddlewareTuple,
  type PreAckMiddlewareProvides,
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
  deriveCommandRouteScope,
  hasTopLevelOnlyMetadata,
  normalizeCommandMetadata,
  type ValidRegistrationForIntegrationTypes,
} from "./metadata.ts";
import { DEFAULT_TRIGGERS, matchInvocationForTriggers, type TriggerTuple } from "./triggers.ts";
import type {
  AutocompleteHandlerContext,
  AutocompleteHandlersMap,
  AutocompleteInvocationValue,
  CommandDefaults,
  CommandHandlerContext,
  CommandLocalizationMetadata,
  CommandRegistration,
  CommandRouteDefinition,
  CommandRouteScope,
  LeafCommandRouteDefinition,
  NormalizedCommandMetadata,
  TopLevelCommandRouteDefinition,
  UnboundCommandRouteDefinition,
} from "./types.ts";

type EmptyCommandOptions = { readonly [K in never]: never };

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

type ValidCommandNameForTriggers<Name extends string | undefined, Triggers extends TriggerTuple> = [
  Name,
] extends [undefined]
  ? undefined
  : Name extends string
    ? "slash" extends Triggers[number]
      ? ValidSlashName<Name>
      : ValidContextMenuName<Name>
    : never;

type IsTopLevelOnlyMetadata<IntegrationTypes, Contexts, Perms, Nsfw, Registration> = [
  IntegrationTypes | Contexts | Perms | Nsfw | Registration,
] extends [undefined]
  ? false
  : true;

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

type CommandMakeResult<
  Name extends string | undefined,
  Triggers extends TriggerTuple,
  IntegrationTypes,
  Contexts,
  Perms,
  Nsfw,
  Registration,
  E,
  R,
  AckR,
  AutoR,
> = [Name] extends [undefined]
  ? UnboundCommandRouteDefinition<
      E,
      R,
      AckR,
      CommandScopeFor<readonly ["slash"], IntegrationTypes, Contexts, Perms, Nsfw, Registration>,
      AutoR
    >
  : CommandScopeFor<Triggers, IntegrationTypes, Contexts, Perms, Nsfw, Registration> extends "leaf"
    ? LeafCommandRouteDefinition<E, R, AckR, AutoR>
    : TopLevelCommandRouteDefinition<E, R, AckR, AutoR>;

interface CommandMakeOptions<
  Name extends string | undefined,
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
  IntegrationTypes extends ReadonlyArray<IntegrationTypeInput> | undefined,
  Contexts extends ReadonlyArray<InteractionContextInput> | undefined,
  Perms extends PermissionFlags | null | undefined,
  Nsfw extends boolean | undefined,
  Registration extends CommandRegistration | undefined,
> extends CommandLocalizationMetadata {
  readonly name?: Name & ValidCommandNameForTriggers<NoInfer<Name>, NoInfer<Triggers>>;
  readonly triggers?: [Name] extends [undefined] ? readonly ["slash"] : Triggers;
  readonly description: Desc & ValidCommandDescription<NoInfer<Desc>>;
  readonly options?: Opts & ValidOptionsMap<NoInfer<Opts>>;
  readonly autocomplete?: AutoMap;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly integrationTypes?: IntegrationTypes;
  readonly contexts?: Contexts;
  readonly defaultMemberPermissions?: Perms;
  readonly nsfw?: Nsfw;
  readonly registration?: Registration &
    ValidRegistrationForIntegrationTypes<NoInfer<IntegrationTypes>, NoInfer<Registration>>;
  readonly handler: (
    context: CommandHandlerContext<
      Opts,
      [Name] extends [undefined] ? readonly ["slash"] : Triggers
    >,
  ) => Effect.Effect<void, E, R>;
}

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
  Opts extends CommandOptionsSchema,
  Triggers extends TriggerTuple = TriggerTuple,
>(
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

function makeCommand<
  const Name extends string | undefined = undefined,
  const Desc extends string = string,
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
  IntegrationTypes extends ReadonlyArray<IntegrationTypeInput> | undefined = undefined,
  Contexts extends ReadonlyArray<InteractionContextInput> | undefined = undefined,
  Perms extends PermissionFlags | null | undefined = undefined,
  Nsfw extends boolean | undefined = undefined,
  Registration extends CommandRegistration | undefined = undefined,
>(
  config: CommandMakeOptions<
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
): CommandMakeResult<
  Name,
  Triggers,
  IntegrationTypes,
  Contexts,
  Perms,
  Nsfw,
  Registration,
  E | AckE | AutocompleteMapError<AutoMap> | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >,
  Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>,
  Exclude<AutocompleteMapRequirements<AutoMap>, AutocompleteMiddlewareProvides<Mws[number]>>
>;
function makeCommand<
  Triggers extends TriggerTuple,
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
  config: {
    readonly name?: string;
    readonly description: string;
    readonly options?: Opts;
    readonly autocomplete?: Record<string, RawAutocompleteHandler<AutoE, AutoR>>;
    readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
    readonly middleware?: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
    readonly integrationTypes?: ReadonlyArray<IntegrationTypeInput>;
    readonly contexts?: ReadonlyArray<InteractionContextInput>;
    readonly defaultMemberPermissions?: PermissionFlags | null;
    readonly nsfw?: boolean;
    readonly registration?: CommandRegistration;
    readonly nameLocalizations?: LocalizationMap;
    readonly descriptionLocalizations?: LocalizationMap;
  } & (
    | {
        readonly triggers: Triggers;
        readonly handler: (
          context: CommandHandlerContext<Opts, Triggers>,
        ) => Effect.Effect<void, E, R>;
      }
    | {
        readonly triggers?: undefined;
        readonly handler: (
          context: CommandHandlerContext<Opts, readonly ["slash"]>,
        ) => Effect.Effect<void, E, R>;
      }
  ),
):
  | CommandRouteDefinition<E | AckE | AutoE | MwE, R | MwR, AckR, CommandRouteScope, AutoR | MwR>
  | UnboundCommandRouteDefinition<
      E | AckE | AutoE | MwE,
      R | MwR,
      AckR,
      CommandRouteScope,
      AutoR | MwR
    > {
  const triggers: TriggerTuple = config.triggers ?? DEFAULT_TRIGGERS;

  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "Immediate",
  );

  const compiledOptions = compileOptionsSchema(Option.fromUndefinedOr(config.options));

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = config.middleware ?? [];

  const autocompleteHandlers = normalizeAutocompleteHandlers<AutoE, AutoR>(config.autocomplete);

  const metadata = normalizeCommandMetadata(config);

  const hasExplicitTriggers = (
    candidate: typeof config,
  ): candidate is typeof config & {
    readonly triggers: Triggers;
    readonly handler: (context: CommandHandlerContext<Opts, Triggers>) => Effect.Effect<void, E, R>;
  } => Predicate.isNotUndefined(candidate.triggers);

  const createInvokeHandler =
    (boundName: string) =>
    (context: CommandHandlerContext<Opts, TriggerTuple>): Effect.Effect<void, E, R> => {
      const unexpectedInvocation = () =>
        Effect.die(
          new Error(
            `Command "${boundName}" received unexpected invocation kind for triggers [${triggers.join(", ")}]`,
          ),
        );

      if (hasExplicitTriggers(config)) {
        return Option.match(matchInvocationForTriggers(config.triggers, context.invocation), {
          onNone: unexpectedInvocation,
          onSome: (narrowed) =>
            config.handler({
              invocation: narrowed,
              options: context.options,
            }),
        });
      }

      return Option.match(matchInvocationForTriggers(DEFAULT_TRIGGERS, context.invocation), {
        onNone: unexpectedInvocation,
        onSome: (narrowed) =>
          config.handler({
            invocation: narrowed,
            options: context.options,
          }),
      });
    };

  if (Predicate.isString(config.name)) {
    return buildCommandRoute<E | AckE, R, AckR, AutoE, AutoR, MwE, MwR, Opts, TriggerTuple>(
      config.name,
      config.description,
      triggers,
      compiledOptions,
      metadata,
      resolveAckPolicy,
      middleware,
      createInvokeHandler(config.name),
      autocompleteHandlers,
    );
  }

  const scope = deriveCommandRouteScope(triggers, metadata);

  return {
    kind: "UnboundCommandRoute",
    scope,
    description: config.description,
    bind: (name: string) =>
      buildCommandRoute<E | AckE, R, AckR, AutoE, AutoR, MwE, MwR, Opts>(
        name,
        config.description,
        DEFAULT_TRIGGERS,
        compiledOptions,
        metadata,
        resolveAckPolicy,
        middleware,
        createInvokeHandler(name),
        autocompleteHandlers,
      ),
  };
}

const bindCommandName = <
  const Name extends string,
  E,
  R,
  AckR,
  Scope extends CommandRouteScope,
  AutoR = never,
>(
  route:
    | UnboundCommandRouteDefinition<E, R, AckR, Scope, AutoR>
    | CommandRouteDefinition<E, R, AckR, Scope, AutoR>,
  name: Name & ValidSlashName<NoInfer<Name>>,
): CommandRouteDefinition<E, R, AckR, Scope, AutoR> => {
  if (route.kind === "UnboundCommandRoute") {
    return route.bind(name);
  }

  return route;
};

export const Command = {
  make: makeCommand,
  bindName: bindCommandName,
} as const;
