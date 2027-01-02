import {
  Array as Arr,
  Cause,
  Clock,
  Context,
  Data,
  DateTime,
  Duration,
  Effect,
  Exit,
  HashMap,
  Layer,
  Metric,
  Option,
  Predicate,
  Record as EffectRecord,
  Result,
  type Struct,
  Tracer,
} from "effect";
import { isMessageBuilder } from "effecord/builders";
import {
  InteractionFollowup,
  MissingCommandTargetError,
  InteractionResponse,
  isMultipartInteractionResponse,
  type FollowupEditInput,
  type FollowupEditOptions,
  type FollowupSendInput,
  type FollowupSendOptions,
  type FollowupThreadOptions,
  type InteractionDispatcher as EffecordInteractionDispatcher,
  type InteractionDispatchResult,
  type InteractionResponseInput,
  type InteractionResponseMessageOptions,
  type InteractionResponseMessageOptionsWithoutFiles,
  type InteractionResponseUpdateOptions,
  type InteractionResponseUpdateOptionsWithoutFiles,
  type MultipartInteractionResponse,
} from "effecord/interactions";
import type { GatewayEvent } from "effecord/model/gateway";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  InteractionType,
  interactionGuildId,
  interactionUser,
  type ApplicationCommandAutocompleteInteraction,
  type ApplicationCommandInteraction,
  type ApplicationCommandInteractionDataOption,
  type ApplicationCommandOptionChoice,
  type Interaction,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
  type ResolvedData,
} from "effecord/model/interaction";
import type { Message, MessageId } from "effecord/model/message";
import { DiscordRest, type CreateInteractionResponseBody, type UploadFile } from "effecord/rest";
import { ActionKind, actionKindLabel, selectKindComponentType } from "#bot/action";
import {
  Invocation,
  invocationInstallMetadata,
  SlashOptionValue,
  type SlashOptionMap,
} from "#bot/invocation";
import { runMiddlewareChain, runPreAckRollbackHooks, type AnyMiddleware } from "#bot/middleware";
import {
  EMPTY_ERROR_FORMATTER_CHAIN,
  ERROR_FORMATTER_FALLBACK,
  isErrorFormatterFallback,
  type ErrorFormatter,
  type ErrorFormatterContext,
  type ErrorFormatterFallback,
  type ErrorFormatterResult,
  type LifecycleError,
  type StoredErrorFormatter,
} from "#bot/error-formatter";
import type { RouteMetaMap } from "#bot/route-meta";
import type { AutocompleteInvocationValue, CommandTrigger } from "#bot/command";
import type { AckPolicy, AllResponders } from "#bot/primitives";
import {
  AllowedMentionsPolicy,
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  UpdateResponder,
  ValidateUi,
  isUiSerializable,
  normalizeFollowupEditPayload,
  serializeUiMessageForResponder,
  normalizeFollowupSendPayload,
  normalizeResponsePayload,
  normalizeUpdatePayload,
  type DeferredResponderService,
  type FollowupResponderService,
  type InitialResponderService,
  type UpdateResponderService,
} from "#bot/responders";
import { decodeCustomIdSync } from "#custom-id/codec";
import {
  AckPolicyViolationError,
  type GuardError,
  ModalFieldDecodeError,
  ResponderError,
  RouteNotFoundError,
  StaleInteractionError,
  type UiValidationError,
} from "#errors";
import { isGuardError } from "#bot/guards";
import type { UiSerializable } from "#bot/ui-protocol";
import {
  CurrentTelemetryRun,
  currentTraceId,
  makeTelemetryRunHandle,
  TelemetryEvent,
  type TelemetryInvocationKind,
  type TelemetryOutcome,
  type TelemetryRunSnapshot,
  TelemetrySink,
  type TelemetrySinkService,
  withCorrelation,
  type CorrelationFields,
} from "#observability";
import type { RouteRegistry } from "#registry";

export {
  ERROR_FORMATTER_FALLBACK,
  ErrorFormatterFallbackSymbol,
  isErrorFormatterFallback,
} from "#bot/error-formatter";

export type {
  ErrorFormatter,
  ErrorFormatterContext,
  ErrorFormatterFallback,
  ErrorFormatterResult,
  LifecycleError,
};

export type InitialResponsePayload = CreateInteractionResponseBody | MultipartInteractionResponse;

export interface FollowupAdapter {
  readonly editReply: (
    payload: FollowupEditInput,
    options?: ReadonlyArray<UploadFile> | FollowupEditOptions,
  ) => Effect.Effect<Message, ResponderError>;
  readonly deleteReply?: Effect.Effect<void, ResponderError>;
  readonly getOriginal?: (
    options?: FollowupThreadOptions,
  ) => Effect.Effect<Message, ResponderError>;
  readonly followup: (
    payload: FollowupSendInput,
    options?: FollowupSendOptions,
  ) => Effect.Effect<Message, ResponderError>;
  readonly editFollowup?: (
    messageId: MessageId,
    payload: FollowupEditInput,
    options?: ReadonlyArray<UploadFile> | FollowupEditOptions,
  ) => Effect.Effect<Message, ResponderError>;
  readonly deleteFollowup?: (
    messageId: MessageId,
    options?: FollowupThreadOptions,
  ) => Effect.Effect<void, ResponderError>;
  readonly getFollowup?: (
    messageId: MessageId,
    options?: FollowupThreadOptions,
  ) => Effect.Effect<Message, ResponderError>;
}

const DEFAULT_AUTOCOMPLETE_TIMEOUT_MS = 2500;

const MAX_AUTOCOMPLETE_CHOICES = 25;

const MAX_AUTOCOMPLETE_TEXT_LENGTH = 100;

export type IngressLogAnnotationValue = string | number | boolean | null;

export type IngressLogAnnotations = EffectRecord.ReadonlyRecord<string, IngressLogAnnotationValue>;

export type IngressDenyResponse = Data.TaggedEnum<{
  readonly Default: {};
  readonly Ephemeral: {
    readonly input: FollowupEditInput;
  };
  readonly Raw: {
    readonly payload: InitialResponsePayload;
  };
}>;

const IngressDenyResponseEnum = Data.taggedEnum<IngressDenyResponse>();

export const IngressDenyResponse = {
  Default: IngressDenyResponseEnum.Default,
  Ephemeral: IngressDenyResponseEnum.Ephemeral,
  Raw: IngressDenyResponseEnum.Raw,
  $is: IngressDenyResponseEnum.$is,
  $match: IngressDenyResponseEnum.$match,
  toInitialPayload: (
    response: IngressDenyResponse,
    defaultAllowedMentions: AllowedMentionsPolicy,
  ): InitialResponsePayload =>
    IngressDenyResponseEnum.$match(response, {
      Default: () => InteractionResponse.ephemeral("This interaction is not permitted."),
      Ephemeral: ({ input }) => toEphemeralResponsePayload(input, defaultAllowedMentions),
      Raw: ({ payload }) => payload,
    }),
} as const;

export type IngressDecision = Data.TaggedEnum<{
  readonly Allow: {
    readonly annotations: IngressLogAnnotations;
  };
  readonly Deny: {
    readonly response: IngressDenyResponse;
  };
}>;

const IngressDecisionEnum = Data.taggedEnum<IngressDecision>();

export const IngressDecision = {
  Allow: IngressDecisionEnum.Allow,
  Deny: IngressDecisionEnum.Deny,
  $is: IngressDecisionEnum.$is,
  $match: IngressDecisionEnum.$match,
  allow: (annotations: IngressLogAnnotations = {}): IngressDecision =>
    IngressDecisionEnum.Allow({ annotations }),
  deny: (response: IngressDenyResponse = IngressDenyResponse.Default()): IngressDecision =>
    IngressDecisionEnum.Deny({ response }),
  denyEphemeral: (input: FollowupEditInput): IngressDecision =>
    IngressDecisionEnum.Deny({ response: IngressDenyResponse.Ephemeral({ input }) }),
  denyRaw: (payload: InitialResponsePayload): IngressDecision =>
    IngressDecisionEnum.Deny({ response: IngressDenyResponse.Raw({ payload }) }),
} as const;

export interface IngressInterceptor<R = never> {
  readonly name?: string;
  readonly onInteraction?: (interaction: Interaction) => Effect.Effect<IngressDecision, never, R>;
  readonly onGatewayEvent?: (event: GatewayEvent) => Effect.Effect<IngressDecision, never, R>;
}

const EMPTY_INGRESS_ANNOTATIONS: IngressLogAnnotations = {};

export const runInteractionIngress = <R>(
  interceptors: ReadonlyArray<IngressInterceptor<R>>,
  interaction: Interaction,
): Effect.Effect<IngressDecision, never, R> => {
  if (interceptors.length === 0) {
    return Effect.succeed(IngressDecision.allow());
  }

  return Effect.gen(function* () {
    const mergedAnnotations: Record<string, IngressLogAnnotationValue> = {};

    for (const interceptor of interceptors) {
      if (Predicate.isUndefined(interceptor.onInteraction)) {
        continue;
      }

      const decision = yield* interceptor.onInteraction(interaction);

      if (IngressDecision.$is("Deny")(decision)) {
        return decision;
      }

      if (!EffectRecord.isEmptyRecord(decision.annotations)) {
        Object.assign(mergedAnnotations, decision.annotations);
      }
    }

    return IngressDecision.allow(mergedAnnotations);
  });
};

export const runGatewayEventIngress = <R>(
  interceptors: ReadonlyArray<IngressInterceptor<R>>,
  event: GatewayEvent,
): Effect.Effect<IngressDecision, never, R> => {
  if (interceptors.length === 0) {
    return Effect.succeed(IngressDecision.allow());
  }

  return Effect.gen(function* () {
    const mergedAnnotations: Record<string, IngressLogAnnotationValue> = {};

    for (const interceptor of interceptors) {
      if (Predicate.isUndefined(interceptor.onGatewayEvent)) {
        continue;
      }

      const decision = yield* interceptor.onGatewayEvent(event);

      if (IngressDecision.$is("Deny")(decision)) {
        return decision;
      }

      if (!EffectRecord.isEmptyRecord(decision.annotations)) {
        Object.assign(mergedAnnotations, decision.annotations);
      }
    }

    return IngressDecision.allow(mergedAnnotations);
  });
};

export interface DispatcherOptions<E = never, R = never, IngressR = never> {
  readonly onError?: ErrorFormatter<E, R>;
  readonly followupAdapter?: (interaction: Interaction) => FollowupAdapter;
  readonly autocompleteTimeoutMs?: number;
  readonly defaultAllowedMentions?: AllowedMentionsPolicy;
  readonly validateUi?: boolean;
  readonly ingressInterceptors?: ReadonlyArray<IngressInterceptor<IngressR>>;
}

interface InitialResponderPair {
  readonly initial: InitialResponderService;
  readonly update: UpdateResponderService;
}

interface DeferredResponderPair {
  readonly deferred: DeferredResponderService;
  readonly followup: FollowupResponderService;
}

export const ConducordMetrics = {
  interactionsTotal: Metric.counter("conducord_interactions_total", {
    description: "Total Discord interactions dispatched by conducord",
  }),
  interactionDurationMs: Metric.histogram("conducord_interaction_duration_ms", {
    description: "End-to-end Discord interaction handler duration in milliseconds",
    boundaries: [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
  }),
} as const;

const defaultErrorFormatter = (traceId: Option.Option<string>): FollowupEditInput =>
  Option.match(traceId, {
    onNone: () => "Something went wrong while handling this interaction.",
    onSome: (id) =>
      `Something went wrong while handling this interaction.\n-# Reference ID: \`${id}\``,
  });

const extractGuardError = <E>(cause: Cause.Cause<E>): Option.Option<GuardError> => {
  const errOption = Cause.findErrorOption(cause);

  return Option.filter(errOption, isGuardError);
};

const extractModalFieldDecodeError = <E>(
  cause: Cause.Cause<E>,
): Option.Option<ModalFieldDecodeError> => {
  const errOption = Cause.findErrorOption(cause);

  return Option.filter(errOption, ModalFieldDecodeError.is);
};

const formatModalFieldDecodeDefaultMessage = (error: ModalFieldDecodeError): string =>
  `Invalid value for "${error.field}": ${error.reason}`;

const formatGuardDefaultMessage = (error: GuardError): string =>
  Option.match(error.retryAfterMs, {
    onNone: () => error.message,
    onSome: (ms) => `${error.message} Try again in ${String(Math.ceil(ms / 1000))}s.`,
  });

const guardOutcomeFor = (error: GuardError): "rate_limited" | "guard_denied" =>
  error.code === "RATE_LIMITED" ? "rate_limited" : "guard_denied";

const builtInDefaultFallbackError = <E>(context: ErrorFormatterContext<E>): FollowupEditInput =>
  Option.match(extractGuardError(context.cause), {
    onSome: formatGuardDefaultMessage,
    onNone: () =>
      Option.match(extractModalFieldDecodeError(context.cause), {
        onSome: formatModalFieldDecodeDefaultMessage,
        onNone: () => defaultErrorFormatter(context.traceId),
      }),
  });

const resolveErrorFormatterOutput = (
  output: FollowupEditInput | UiSerializable,
): Effect.Effect<FollowupEditInput, UiValidationError> =>
  isUiSerializable(output)
    ? serializeUiMessageForResponder(output, "onError")
    : Effect.succeed(output);

const resolveErrorFormatterResult = (
  resolved: ErrorFormatterResult,
): Effect.Effect<FollowupEditInput | ErrorFormatterFallback, UiValidationError> =>
  isErrorFormatterFallback(resolved)
    ? Effect.succeed(resolved)
    : resolveErrorFormatterOutput(resolved);

const runSingleErrorFormatter = <E, R>(
  raw: ErrorFormatterResult | Effect.Effect<ErrorFormatterResult, UiValidationError, R>,
  context: ErrorFormatterContext<E>,
): Effect.Effect<FollowupEditInput | ErrorFormatterFallback, never, R> => {
  const effect = Effect.isEffect(raw)
    ? Effect.flatMap(raw, resolveErrorFormatterResult)
    : resolveErrorFormatterResult(raw);

  return Effect.catch(effect, (err) =>
    Effect.logWarning("ErrorFormatter failed to serialize UI payload", {
      error: err.message,
      code: err.code,
      routeKey: Option.getOrUndefined(context.routeKey),
    }).pipe(Effect.as(defaultErrorFormatter(context.traceId))),
  );
};

const formatFallbackError = <E, RouteR, ErrR>(
  routeChain: ReadonlyArray<StoredErrorFormatter<RouteR>>,
  onError: Option.Option<ErrorFormatter<E, ErrR>>,
  context: ErrorFormatterContext<E>,
): Effect.Effect<FollowupEditInput, never, RouteR | ErrR> =>
  Effect.gen(function* () {
    for (const formatter of routeChain) {
      const resolved = yield* runSingleErrorFormatter(formatter.format(context), context);

      if (!isErrorFormatterFallback(resolved)) {
        return resolved;
      }
    }

    if (Option.isSome(onError)) {
      const resolved = yield* runSingleErrorFormatter(onError.value(context), context);

      if (!isErrorFormatterFallback(resolved)) {
        return resolved;
      }
    }

    return builtInDefaultFallbackError(context);
  });

const toEphemeralResponsePayload = (
  rawInput: FollowupEditInput,
  defaultAllowedMentions: AllowedMentionsPolicy,
): InitialResponsePayload => {
  const input = normalizeFollowupEditPayload(rawInput, defaultAllowedMentions);

  if (Predicate.isString(input)) {
    return InteractionResponse.ephemeral(input);
  }

  if (isMessageBuilder(input)) {
    return InteractionResponse.ephemeralMessage(input);
  }

  const options: Struct.Mutable<InteractionResponseMessageOptionsWithoutFiles> = {};

  if (Predicate.isNotNullish(input.content)) {
    options.content = input.content;
  }

  if (Predicate.isNotNullish(input.embeds)) {
    options.embeds = input.embeds;
  }

  if (Predicate.isNotNullish(input.allowedMentions)) {
    options.allowedMentions = input.allowedMentions;
  }

  if (Predicate.isNotNullish(input.components)) {
    options.components = input.components;
  }

  if (Predicate.isNotNullish(input.flags)) {
    options.flags = input.flags;
  }

  if (Predicate.isNotUndefined(input.attachments)) {
    options.attachments = input.attachments;
  }

  if (Predicate.isNotUndefined(input.componentsV2)) {
    options.componentsV2 = input.componentsV2;
  }

  return InteractionResponse.ephemeral(options);
};

interface ExtractedSubcommandPath {
  readonly subcommandGroup: Option.Option<string>;
  readonly subcommand: Option.Option<string>;
  readonly leafOptions: Option.Option<ReadonlyArray<ApplicationCommandInteractionDataOption>>;
}

const extractSubcommandPath = (
  options: Option.Option<ReadonlyArray<ApplicationCommandInteractionDataOption>>,
): ExtractedSubcommandPath =>
  Option.match(options, {
    onNone: () => ({
      subcommandGroup: Option.none(),
      subcommand: Option.none(),
      leafOptions: Option.none(),
    }),
    onSome: (items) =>
      Option.match(Arr.get(items, 0), {
        onNone: () => ({
          subcommandGroup: Option.none(),
          subcommand: Option.none(),
          leafOptions: options,
        }),
        onSome: (first) => {
          if (first.type === ApplicationCommandOptionType.enums.SubCommandGroup) {
            const nested = Option.fromUndefinedOr(first.options);

            return Option.match(
              Option.flatMap(nested, (nestedItems) => Arr.get(nestedItems, 0)),
              {
                onNone: () => ({
                  subcommandGroup: Option.some(first.name),
                  subcommand: Option.none(),
                  leafOptions: Option.none(),
                }),
                onSome: (second) =>
                  second.type === ApplicationCommandOptionType.enums.SubCommand
                    ? {
                        subcommandGroup: Option.some(first.name),
                        subcommand: Option.some(second.name),
                        leafOptions: Option.fromUndefinedOr(second.options),
                      }
                    : {
                        subcommandGroup: Option.some(first.name),
                        subcommand: Option.none(),
                        leafOptions: nested,
                      },
              },
            );
          }

          if (first.type === ApplicationCommandOptionType.enums.SubCommand) {
            return {
              subcommandGroup: Option.none(),
              subcommand: Option.some(first.name),
              leafOptions: Option.fromUndefinedOr(first.options),
            };
          }

          return {
            subcommandGroup: Option.none(),
            subcommand: Option.none(),
            leafOptions: options,
          };
        },
      }),
  });

const lookupRecordOption = <A>(
  record: Readonly<Record<string, A>> | undefined,
  key: string,
): Option.Option<A> =>
  record !== undefined && Object.hasOwn(record, key)
    ? Option.fromUndefinedOr(record[key])
    : Option.none();

type ResolvedSlashOption = Extract<
  ApplicationCommandInteractionDataOption,
  {
    readonly type:
      | typeof ApplicationCommandOptionType.enums.User
      | typeof ApplicationCommandOptionType.enums.Channel
      | typeof ApplicationCommandOptionType.enums.Role
      | typeof ApplicationCommandOptionType.enums.Mentionable
      | typeof ApplicationCommandOptionType.enums.Attachment;
  }
>;

const appendResolvedSlashOption = (
  target: HashMap.HashMap<string, SlashOptionValue>,
  option: ResolvedSlashOption,
  resolvedData: ResolvedData | undefined,
): void => {
  switch (option.type) {
    case ApplicationCommandOptionType.enums.User: {
      const key = String(option.value);

      HashMap.set(
        target,
        option.name,
        SlashOptionValue.User({
          value: {
            id: option.value,
            user: lookupRecordOption(resolvedData?.users, key),
            member: lookupRecordOption(resolvedData?.members, key),
          },
        }),
      );
      break;
    }

    case ApplicationCommandOptionType.enums.Channel:
      HashMap.set(
        target,
        option.name,
        SlashOptionValue.Channel({
          value: {
            id: option.value,
            channel: lookupRecordOption(resolvedData?.channels, String(option.value)),
          },
        }),
      );
      break;

    case ApplicationCommandOptionType.enums.Role:
      HashMap.set(
        target,
        option.name,
        SlashOptionValue.Role({
          value: {
            id: option.value,
            role: lookupRecordOption(resolvedData?.roles, String(option.value)),
          },
        }),
      );
      break;

    case ApplicationCommandOptionType.enums.Mentionable: {
      const key = String(option.value);

      HashMap.set(
        target,
        option.name,
        SlashOptionValue.Mentionable({
          value: {
            id: option.value,
            user: lookupRecordOption(resolvedData?.users, key),
            member: lookupRecordOption(resolvedData?.members, key),
            role: lookupRecordOption(resolvedData?.roles, key),
          },
        }),
      );
      break;
    }

    case ApplicationCommandOptionType.enums.Attachment:
      HashMap.set(
        target,
        option.name,
        SlashOptionValue.Attachment({
          value: {
            id: option.value,
            attachment: lookupRecordOption(resolvedData?.attachments, String(option.value)),
          },
        }),
      );
      break;
  }
};

const appendSlashOptions = (
  target: HashMap.HashMap<string, SlashOptionValue>,
  items: ReadonlyArray<ApplicationCommandInteractionDataOption>,
  resolvedData: ResolvedData | undefined,
): void => {
  for (const option of items) {
    switch (option.type) {
      case ApplicationCommandOptionType.enums.String:
        HashMap.set(target, option.name, SlashOptionValue.String({ value: option.value }));
        break;
      case ApplicationCommandOptionType.enums.Integer:
        if (Predicate.isNumber(option.value)) {
          HashMap.set(target, option.name, SlashOptionValue.Integer({ value: option.value }));
        }

        break;
      case ApplicationCommandOptionType.enums.Number:
        if (Predicate.isNumber(option.value)) {
          HashMap.set(target, option.name, SlashOptionValue.Number({ value: option.value }));
        }

        break;
      case ApplicationCommandOptionType.enums.Boolean:
        HashMap.set(target, option.name, SlashOptionValue.Boolean({ value: option.value }));
        break;
      case ApplicationCommandOptionType.enums.SubCommand:
      case ApplicationCommandOptionType.enums.SubCommandGroup:
        if (Predicate.isNotUndefined(option.options)) {
          appendSlashOptions(target, option.options, resolvedData);
        }

        break;
      case ApplicationCommandOptionType.enums.User:
      case ApplicationCommandOptionType.enums.Channel:
      case ApplicationCommandOptionType.enums.Role:
      case ApplicationCommandOptionType.enums.Mentionable:
      case ApplicationCommandOptionType.enums.Attachment:
        appendResolvedSlashOption(target, option, resolvedData);
        break;
    }
  }
};

const flattenSlashOptions = (
  options: Option.Option<ReadonlyArray<ApplicationCommandInteractionDataOption>>,
  resolved: Option.Option<ResolvedData>,
): SlashOptionMap => {
  if (Option.isNone(options) || options.value.length === 0) {
    return HashMap.empty();
  }

  const items = options.value;
  const resolvedData = Option.getOrUndefined(resolved);

  return HashMap.mutate(HashMap.empty<string, SlashOptionValue>(), (mutable) => {
    appendSlashOptions(mutable, items, resolvedData);
  });
};

const COMMAND_TRIGGER_BY_TYPE: Record<ApplicationCommandType, Option.Option<CommandTrigger>> = {
  [ApplicationCommandType.enums.ChatInput]: Option.some("slash"),
  [ApplicationCommandType.enums.User]: Option.some("user-menu"),
  [ApplicationCommandType.enums.Message]: Option.some("message-menu"),
  [ApplicationCommandType.enums.PrimaryEntryPoint]: Option.none(),
};

const resolveCommandTrigger = (type: ApplicationCommandType): Option.Option<CommandTrigger> =>
  COMMAND_TRIGGER_BY_TYPE[type];

const buildCommandInvocation = (
  interaction: ApplicationCommandInteraction,
  routeKey: string,
  subcommandPath: ExtractedSubcommandPath,
  routeMeta?: RouteMetaMap,
): Effect.Effect<Invocation, MissingCommandTargetError> => {
  const data = interaction.data;
  const installMeta = invocationInstallMetadata(interaction, routeMeta);

  if (data.type === ApplicationCommandType.enums.User) {
    const key = String(data.targetId);
    const resolved = Option.fromUndefinedOr(data.resolved);

    const targetUser = Option.flatMap(resolved, (r) =>
      Option.flatMap(Option.fromUndefinedOr(r.users), (users) =>
        Option.fromUndefinedOr(users[key]),
      ),
    );

    if (Option.isNone(targetUser)) {
      return Effect.fail(
        new MissingCommandTargetError({
          commandName: data.name,
          commandType: data.type,
          targetId: data.targetId,
        }),
      );
    }

    const targetMember = Option.flatMap(resolved, (r) =>
      Option.flatMap(Option.fromUndefinedOr(r.members), (members) =>
        Option.fromUndefinedOr(members[key]),
      ),
    );

    return Effect.succeed(
      Invocation.UserMenuInvocation({
        interaction,
        commandName: data.name,
        routeKey,
        ...installMeta,
        targetId: data.targetId,
        targetUser: targetUser.value,
        targetMember,
      }),
    );
  }

  if (data.type === ApplicationCommandType.enums.Message) {
    const key = String(data.targetId);
    const resolved = Option.fromUndefinedOr(data.resolved);

    const targetMessage = Option.flatMap(resolved, (r) =>
      Option.flatMap(Option.fromUndefinedOr(r.messages), (messages) =>
        Option.fromUndefinedOr(messages[key]),
      ),
    );

    if (Option.isNone(targetMessage)) {
      return Effect.fail(
        new MissingCommandTargetError({
          commandName: data.name,
          commandType: data.type,
          targetId: data.targetId,
        }),
      );
    }

    return Effect.succeed(
      Invocation.MessageMenuInvocation({
        interaction,
        commandName: data.name,
        routeKey,
        ...installMeta,
        targetId: data.targetId,
        targetMessage: targetMessage.value,
      }),
    );
  }

  const slashOptions =
    data.type === ApplicationCommandType.enums.ChatInput
      ? flattenSlashOptions(subcommandPath.leafOptions, Option.fromUndefinedOr(data.resolved))
      : HashMap.empty<string, SlashOptionValue>();

  return Effect.succeed(
    Invocation.SlashInvocation({
      interaction,
      commandName: data.name,
      subcommandGroup: subcommandPath.subcommandGroup,
      subcommand: subcommandPath.subcommand,
      routeKey,
      ...installMeta,
      options: slashOptions,
    }),
  );
};

const DispatchResult = {
  immediate: (payload: InitialResponsePayload): InteractionDispatchResult<never, never> =>
    isMultipartInteractionResponse(payload)
      ? {
          body: payload.body,
          files: payload.files,
          followup: Option.none(),
        }
      : {
          body: payload,
          followup: Option.none(),
        },
} as const;

interface ResponseSlot {
  value: InitialResponsePayload | undefined;
}

const makeInitialResponders = (
  responseSlot: ResponseSlot,
  trigger: string,
  allowUpdate: boolean,
  defaultAllowedMentions: AllowedMentionsPolicy,
): InitialResponderPair => {
  const setOnce = (payload: InitialResponsePayload): Effect.Effect<void, AckPolicyViolationError> =>
    Effect.suspend(() => {
      if (responseSlot.value !== undefined) {
        return Effect.fail(
          new AckPolicyViolationError({
            trigger,
            policy: "Immediate",
            reason: "Initial interaction response was already sent.",
          }),
        );
      }

      responseSlot.value = payload;

      return Effect.void;
    });

  const hasNoReplyFiles = (
    input: InteractionResponseMessageOptions,
  ): input is InteractionResponseMessageOptionsWithoutFiles => input.files === undefined;

  const hasNoUpdateFiles = (
    input: InteractionResponseUpdateOptions,
  ): input is InteractionResponseUpdateOptionsWithoutFiles => input.files === undefined;

  const buildReplyResponse = (payload: InteractionResponseInput): InitialResponsePayload => {
    const normalized = normalizeResponsePayload(payload, defaultAllowedMentions);

    if (Predicate.isString(normalized)) {
      return InteractionResponse.reply(normalized);
    }

    if (isMessageBuilder(normalized)) {
      return InteractionResponse.replyMessage(normalized);
    }

    return hasNoReplyFiles(normalized)
      ? InteractionResponse.reply(normalized)
      : InteractionResponse.replyWithFiles(normalized);
  };

  const buildUpdateResponse = (payload: InteractionResponseInput): InitialResponsePayload => {
    const normalized = normalizeUpdatePayload(payload, defaultAllowedMentions, true);

    if (Predicate.isString(normalized)) {
      return InteractionResponse.update(normalized);
    }

    if (isMessageBuilder(normalized)) {
      return InteractionResponse.updateMessage(normalized);
    }

    return hasNoUpdateFiles(normalized)
      ? InteractionResponse.update(normalized)
      : InteractionResponse.updateWithFiles(normalized);
  };

  return {
    initial: {
      reply: (payload) => setOnce(buildReplyResponse(payload)),
      modal: (payload) => setOnce(InteractionResponse.modal(payload)),
    },
    update: {
      update: (payload) =>
        allowUpdate
          ? setOnce(buildUpdateResponse(payload))
          : Effect.fail(
              new AckPolicyViolationError({
                trigger,
                policy: "Immediate",
                reason: "Update response is only valid on message component interactions.",
              }),
            ),
    },
  };
};

const makeDeferredResponders = (
  interaction: Interaction,
  adapter: Option.Option<(interaction: Interaction) => FollowupAdapter>,
  defaultAllowedMentions: AllowedMentionsPolicy,
): DeferredResponderPair =>
  Option.match(adapter, {
    onSome: (resolveAdapter) => {
      let cached: Option.Option<FollowupAdapter> = Option.none();

      const getAdapter = (): FollowupAdapter =>
        Option.match(cached, {
          onSome: (resolved) => resolved,
          onNone: () => {
            const resolved = resolveAdapter(interaction);
            cached = Option.some(resolved);

            return resolved;
          },
        });

      return {
        deferred: {
          editReply: (payload, options) =>
            getAdapter().editReply(
              normalizeFollowupEditPayload(payload, defaultAllowedMentions),
              options,
            ),
          deleteReply: Effect.suspend(() =>
            Option.match(Option.fromUndefinedOr(getAdapter().deleteReply), {
              onSome: (effect) => effect,
              onNone: () =>
                Effect.fail(
                  new ResponderError({
                    operation: "deleteReply",
                    reason: "Configured followupAdapter does not implement deleteReply.",
                  }),
                ),
            }),
          ),
          getOriginal: (options) =>
            Option.match(Option.fromUndefinedOr(getAdapter().getOriginal), {
              onSome: (fn) => fn(options),
              onNone: () =>
                Effect.fail(
                  new ResponderError({
                    operation: "getOriginal",
                    reason: "Configured followupAdapter does not implement getOriginal.",
                  }),
                ),
            }),
        },
        followup: {
          followup: (payload, options) =>
            getAdapter().followup(
              normalizeFollowupSendPayload(payload, defaultAllowedMentions),
              options,
            ),
          editFollowup: (messageId, payload, options) =>
            Option.match(Option.fromUndefinedOr(getAdapter().editFollowup), {
              onSome: (fn) =>
                fn(
                  messageId,
                  normalizeFollowupEditPayload(payload, defaultAllowedMentions),
                  options,
                ),
              onNone: () =>
                Effect.fail(
                  new ResponderError({
                    operation: "editFollowup",
                    reason: "Configured followupAdapter does not implement editFollowup.",
                  }),
                ),
            }),
          deleteFollowup: (messageId, options) =>
            Option.match(Option.fromUndefinedOr(getAdapter().deleteFollowup), {
              onSome: (fn) => fn(messageId, options),
              onNone: () =>
                Effect.fail(
                  new ResponderError({
                    operation: "deleteFollowup",
                    reason: "Configured followupAdapter does not implement deleteFollowup.",
                  }),
                ),
            }),
          getFollowup: (messageId, options) =>
            Option.match(Option.fromUndefinedOr(getAdapter().getFollowup), {
              onSome: (fn) => fn(messageId, options),
              onNone: () =>
                Effect.fail(
                  new ResponderError({
                    operation: "getFollowup",
                    reason: "Configured followupAdapter does not implement getFollowup.",
                  }),
                ),
            }),
        },
      };
    },
    onNone: () => MISSING_ADAPTER_DEFERRED_RESPONDERS,
  });

const MISSING_ADAPTER_DEFERRED_RESPONDERS: DeferredResponderPair = {
  deferred: {
    editReply: () =>
      Effect.fail(
        new ResponderError({
          operation: "editReply",
          reason: "Deferred responder requires a DiscordRest-backed adapter.",
        }),
      ),
    deleteReply: Effect.fail(
      new ResponderError({
        operation: "deleteReply",
        reason: "Deferred responder requires a DiscordRest-backed adapter.",
      }),
    ),
    getOriginal: () =>
      Effect.fail(
        new ResponderError({
          operation: "getOriginal",
          reason: "Deferred responder requires a DiscordRest-backed adapter.",
        }),
      ),
  },
  followup: {
    followup: () =>
      Effect.fail(
        new ResponderError({
          operation: "followup",
          reason: "Followup responder requires a DiscordRest-backed adapter.",
        }),
      ),
    editFollowup: () =>
      Effect.fail(
        new ResponderError({
          operation: "editFollowup",
          reason: "Followup responder requires a DiscordRest-backed adapter.",
        }),
      ),
    deleteFollowup: () =>
      Effect.fail(
        new ResponderError({
          operation: "deleteFollowup",
          reason: "Followup responder requires a DiscordRest-backed adapter.",
        }),
      ),
    getFollowup: () =>
      Effect.fail(
        new ResponderError({
          operation: "getFollowup",
          reason: "Followup responder requires a DiscordRest-backed adapter.",
        }),
      ),
  },
};

const resolveDeferredResponders = (
  interaction: Interaction,
  configuredAdapter: Option.Option<(interaction: Interaction) => FollowupAdapter>,
  defaultAllowedMentions: AllowedMentionsPolicy,
): Effect.Effect<DeferredResponderPair> => {
  if (Option.isSome(configuredAdapter)) {
    return Effect.succeed(
      makeDeferredResponders(interaction, configuredAdapter, defaultAllowedMentions),
    );
  }

  return Effect.map(Effect.serviceOption(DiscordRest), (maybeRest) =>
    Option.isSome(maybeRest)
      ? makeDeferredResponders(
          interaction,
          Option.some((target: Interaction) => makeRestFollowupAdapter(target, maybeRest.value)),
          defaultAllowedMentions,
        )
      : MISSING_ADAPTER_DEFERRED_RESPONDERS,
  );
};

const makeLazyFollowupResponder = (
  interaction: Interaction,
  configuredAdapter: Option.Option<(interaction: Interaction) => FollowupAdapter>,
  defaultAllowedMentions: AllowedMentionsPolicy,
): FollowupResponderService => {
  let cached: FollowupResponderService | undefined;

  const getFollowup = (): Effect.Effect<FollowupResponderService> =>
    cached !== undefined
      ? Effect.succeed(cached)
      : Effect.map(
          resolveDeferredResponders(interaction, configuredAdapter, defaultAllowedMentions),
          (pair) => {
            cached = pair.followup;

            return pair.followup;
          },
        );

  return {
    followup: (payload, options) =>
      Effect.flatMap(getFollowup(), (service) => service.followup(payload, options)),
    editFollowup: (messageId, payload, options) =>
      Effect.flatMap(getFollowup(), (service) => service.editFollowup(messageId, payload, options)),
    deleteFollowup: (messageId, options) =>
      Effect.flatMap(getFollowup(), (service) => service.deleteFollowup(messageId, options)),
    getFollowup: (messageId, options) =>
      Effect.flatMap(getFollowup(), (service) => service.getFollowup(messageId, options)),
  };
};

const makeRespondersContext = (
  initial: InitialResponderService,
  update: UpdateResponderService,
  deferred: DeferredResponderService,
  followup: FollowupResponderService,
): Context.Context<AllResponders> =>
  Context.makeUnsafe<AllResponders>(
    new Map<string, unknown>([
      [InitialResponder.key, initial],
      [UpdateResponder.key, update],
      [DeferredResponder.key, deferred],
      [FollowupResponder.key, followup],
    ]),
  );

const makeRestFollowupAdapter = (
  interaction: Interaction,
  rest: Effect.Success<typeof DiscordRest>,
): FollowupAdapter => {
  const client = InteractionFollowup.for({
    applicationId: interaction.applicationId,
    token: interaction.token,
  });

  return {
    editReply: (payload, options) =>
      client.editOriginal(payload, options).pipe(
        Effect.provideService(DiscordRest, rest),
        Effect.mapError(
          (err) =>
            new ResponderError({
              operation: "editReply",
              reason: String(err),
            }),
        ),
      ),
    deleteReply: Effect.suspend(() => client.deleteOriginal()).pipe(
      Effect.provideService(DiscordRest, rest),
      Effect.mapError(
        (err) =>
          new ResponderError({
            operation: "deleteReply",
            reason: String(err),
          }),
      ),
    ),
    getOriginal: (options) =>
      client.getOriginal(options).pipe(
        Effect.provideService(DiscordRest, rest),
        Effect.mapError(
          (err) =>
            new ResponderError({
              operation: "getOriginal",
              reason: String(err),
            }),
        ),
      ),
    followup: (payload, options) =>
      client.send(payload, options).pipe(
        Effect.provideService(DiscordRest, rest),
        Effect.mapError(
          (err) =>
            new ResponderError({
              operation: "followup",
              reason: String(err),
            }),
        ),
      ),
    editFollowup: (messageId, payload, options) =>
      client.edit(messageId, payload, options).pipe(
        Effect.provideService(DiscordRest, rest),
        Effect.mapError(
          (err) =>
            new ResponderError({
              operation: "editFollowup",
              reason: String(err),
            }),
        ),
      ),
    deleteFollowup: (messageId, options) =>
      client.delete(messageId, options).pipe(
        Effect.provideService(DiscordRest, rest),
        Effect.mapError(
          (err) =>
            new ResponderError({
              operation: "deleteFollowup",
              reason: String(err),
            }),
        ),
      ),
    getFollowup: (messageId, options) =>
      client.get(messageId, options).pipe(
        Effect.provideService(DiscordRest, rest),
        Effect.mapError(
          (err) =>
            new ResponderError({
              operation: "getFollowup",
              reason: String(err),
            }),
        ),
      ),
  };
};

const unsupportedDeferredEditCache = new Map<string, DeferredResponderService>();

const unsupportedDeferredEdit = (trigger: string): DeferredResponderService => {
  const cached = unsupportedDeferredEditCache.get(trigger);

  if (cached !== undefined) {
    return cached;
  }

  const editReplyFailure = Effect.fail(
    new ResponderError({
      operation: "editReply",
      reason: `Deferred editReply is unavailable during Immediate ${trigger} handling.`,
    }),
  );

  const deleteReplyFailure = Effect.fail(
    new ResponderError({
      operation: "deleteReply",
      reason: `Deferred deleteReply is unavailable during Immediate ${trigger} handling.`,
    }),
  );

  const getOriginalFailure = Effect.fail(
    new ResponderError({
      operation: "getOriginal",
      reason: `Deferred getOriginal is unavailable during Immediate ${trigger} handling.`,
    }),
  );

  const service: DeferredResponderService = {
    editReply: () => editReplyFailure,
    deleteReply: deleteReplyFailure,
    getOriginal: () => getOriginalFailure,
  };

  unsupportedDeferredEditCache.set(trigger, service);

  return service;
};

const unsupportedInitialRespondersCache = new Map<string, InitialResponderPair>();

const unsupportedInitialResponders = (trigger: string, policy: AckPolicy): InitialResponderPair => {
  const cacheKey = `${trigger}:${policy}`;
  const cached = unsupportedInitialRespondersCache.get(cacheKey);

  if (cached !== undefined) {
    return cached;
  }

  const replyFailure = Effect.fail(
    new AckPolicyViolationError({
      trigger,
      policy,
      reason: `Initial reply is unavailable after ${policy} acknowledgement; use DeferredResponder.editReply.`,
    }),
  );

  const modalFailure = Effect.fail(
    new AckPolicyViolationError({
      trigger,
      policy,
      reason: `Modal response cannot be sent after ${policy} acknowledgement; use ackPolicy: "Immediate".`,
    }),
  );

  const updateFailure = Effect.fail(
    new AckPolicyViolationError({
      trigger,
      policy,
      reason: `Immediate update is unavailable after ${policy} acknowledgement; use DeferredResponder.editReply.`,
    }),
  );

  const pair: InitialResponderPair = {
    initial: {
      reply: () => replyFailure,
      modal: () => modalFailure,
    },
    update: {
      update: () => updateFailure,
    },
  };

  unsupportedInitialRespondersCache.set(cacheKey, pair);

  return pair;
};

const DEFER_ACK_BODY = InteractionResponse.defer();
const DEFER_EPHEMERAL_ACK_BODY = InteractionResponse.defer({ ephemeral: true });
const DEFER_UPDATE_ACK_BODY = InteractionResponse.deferUpdate();

const ackBodyForPolicy = (
  policy: Exclude<AckPolicy, "Immediate">,
  trigger: string,
  allowDeferUpdate: boolean,
): Effect.Effect<CreateInteractionResponseBody, AckPolicyViolationError> => {
  switch (policy) {
    case "Defer":
      return Effect.succeed(DEFER_ACK_BODY);
    case "DeferEphemeral":
      return Effect.succeed(DEFER_EPHEMERAL_ACK_BODY);
    case "DeferUpdate":
      return allowDeferUpdate
        ? Effect.succeed(DEFER_UPDATE_ACK_BODY)
        : Effect.fail(
            new AckPolicyViolationError({
              trigger,
              policy,
              reason: "DeferUpdate is only valid on message component or modal interactions.",
            }),
          );
  }
};

const correlationFieldsFor = (interaction: Interaction, routeKey: string): CorrelationFields => {
  const fields = EffectRecord.empty<string, string>();

  fields.interaction_id = String(interaction.id);
  fields.route_key = routeKey;

  if (
    interaction.type !== InteractionType.enums.Ping &&
    Predicate.isNotUndefined(interaction.guildId)
  ) {
    fields.guild_id = String(interaction.guildId);
  }

  const user = interactionUser(interaction);

  if (Option.isSome(user)) {
    fields.user_id = String(user.value.id);
  }

  return fields;
};

interface ResolvedRouteExecution<E, R> {
  readonly routeKey: string;
  readonly trigger: string;
  readonly allowUpdate: boolean;
  readonly invocation: Invocation;
  readonly onErrorChain: ReadonlyArray<StoredErrorFormatter<R>>;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly resolveAckPolicy: (invocation: Invocation) => Effect.Effect<AckPolicy, E, R>;
  readonly execute: (
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
  ) => Effect.Effect<void, E | LifecycleError, R>;
}

const isButtonActionKind = ActionKind.$is("Button");
const isMenuItemActionKind = ActionKind.$is("MenuItem");
const isModalActionKind = ActionKind.$is("Modal");

const verifyComponentActionKindSync = (
  routeKey: string,
  actionKind: ActionKind,
  componentType: number | "unknown",
): StaleInteractionError | undefined => {
  if (isButtonActionKind(actionKind)) {
    return componentType === 2
      ? undefined
      : new StaleInteractionError({
          routeKey,
          expected: "button",
          actual: `componentType:${String(componentType)}`,
          reason: `Route "${routeKey}" expects a button interaction, received componentType ${String(componentType)}.`,
        });
  }

  if (isMenuItemActionKind(actionKind)) {
    return componentType === 26
      ? undefined
      : new StaleInteractionError({
          routeKey,
          expected: "menu-item",
          actual: `componentType:${String(componentType)}`,
          reason: `Route "${routeKey}" expects a menu item interaction, received componentType ${String(componentType)}.`,
        });
  }

  if (isModalActionKind(actionKind)) {
    return new StaleInteractionError({
      routeKey,
      expected: "modal",
      actual: `componentType:${String(componentType)}`,
      reason: `Route "${routeKey}" expects a modal submission, received a message component interaction.`,
    });
  }

  const expectedComponentType = selectKindComponentType(actionKind.kind);

  return componentType === expectedComponentType
    ? undefined
    : new StaleInteractionError({
        routeKey,
        expected: actionKindLabel(actionKind),
        actual: `componentType:${String(componentType)}`,
        reason: `Route "${routeKey}" expects ${actionKindLabel(actionKind)}, received componentType ${String(componentType)}.`,
      });
};

const resolveInteractionRoute = <E, R>(
  registry: RouteRegistry<E, R>,
  interaction: Interaction,
): Effect.Effect<ResolvedRouteExecution<E, R>, LifecycleError> => {
  switch (interaction.type) {
    case InteractionType.enums.ApplicationCommand: {
      const cmdInteraction: ApplicationCommandInteraction = interaction;
      const triggerOption = resolveCommandTrigger(cmdInteraction.data.type);
      const name = cmdInteraction.data.name;

      if (Option.isNone(triggerOption)) {
        return Effect.fail(new RouteNotFoundError({ routeKey: `primary-entry-point:${name}` }));
      }

      const trigger = triggerOption.value;

      if (trigger === "slash") {
        const subcommandPath = extractSubcommandPath(
          cmdInteraction.data.type === ApplicationCommandType.enums.ChatInput
            ? Option.fromUndefinedOr(cmdInteraction.data.options)
            : Option.none(),
        );

        if (Option.isSome(subcommandPath.subcommand)) {
          const matchedLeaf = Option.flatMap(registry.findCommandGroup(name), (group) =>
            group.resolveSubcommand(subcommandPath.subcommandGroup, subcommandPath.subcommand),
          );

          if (Option.isSome(matchedLeaf)) {
            const leaf = matchedLeaf.value;

            return buildCommandInvocation(
              cmdInteraction,
              leaf.routeKey,
              subcommandPath,
              leaf.routeMeta,
            ).pipe(
              Effect.map((invocation) => ({
                routeKey: leaf.routeKey,
                trigger,
                allowUpdate: false,
                invocation,
                onErrorChain: leaf.onErrorChain,
                preAckMiddleware: leaf.preAckMiddleware,
                resolveAckPolicy: leaf.resolveAckPolicy,
                execute: (responders) => leaf.execute(invocation, responders),
              })),
            );
          }

          const subcommandName = subcommandPath.subcommand.value;

          const missingKey = Option.match(subcommandPath.subcommandGroup, {
            onNone: () => `slash:${name} ${subcommandName}`,
            onSome: (groupName) => `slash:${name} ${groupName} ${subcommandName}`,
          });

          return Effect.fail(new RouteNotFoundError({ routeKey: missingKey }));
        }

        const matched = registry.findCommand(trigger, name);

        if (Option.isNone(matched)) {
          return Effect.fail(new RouteNotFoundError({ routeKey: `${trigger}:${name}` }));
        }

        const route = matched.value;
        const routeKey = `${trigger}:${name}`;

        return buildCommandInvocation(
          cmdInteraction,
          routeKey,
          subcommandPath,
          route.routeMeta,
        ).pipe(
          Effect.map((invocation) => ({
            routeKey,
            trigger,
            allowUpdate: false,
            invocation,
            onErrorChain: route.onErrorChain,
            preAckMiddleware: route.preAckMiddleware,
            resolveAckPolicy: route.resolveAckPolicy,
            execute: (responders) => route.execute(invocation, responders),
          })),
        );
      }

      const matched = registry.findCommand(trigger, name);

      if (Option.isNone(matched)) {
        return Effect.fail(new RouteNotFoundError({ routeKey: `${trigger}:${name}` }));
      }

      const route = matched.value;
      const routeKey = `${trigger}:${name}`;

      return buildCommandInvocation(
        cmdInteraction,
        routeKey,
        {
          subcommandGroup: Option.none(),
          subcommand: Option.none(),
          leafOptions: Option.none(),
        },
        route.routeMeta,
      ).pipe(
        Effect.map((invocation) => ({
          routeKey,
          trigger,
          allowUpdate: false,
          invocation,
          onErrorChain: route.onErrorChain,
          preAckMiddleware: route.preAckMiddleware,
          resolveAckPolicy: route.resolveAckPolicy,
          execute: (responders) => route.execute(invocation, responders),
        })),
      );
    }

    case InteractionType.enums.MessageComponent: {
      const compInteraction: MessageComponentInteraction = interaction;
      const rawCustomId = compInteraction.data.customId;
      const decodedRes = decodeCustomIdSync(rawCustomId);

      if (Result.isFailure(decodedRes)) {
        return Effect.fail(decodedRes.failure);
      }

      const decoded = decodedRes.success;
      const matched = registry.findAction(decoded.routeKey);

      if (Option.isNone(matched)) {
        return Effect.fail(new RouteNotFoundError({ routeKey: decoded.routeKey }));
      }

      const route = matched.value;

      const kindErr = verifyComponentActionKindSync(
        decoded.routeKey,
        route.actionKind,
        compInteraction.data.componentType,
      );

      if (kindErr !== undefined) {
        return Effect.fail(kindErr);
      }

      const invocation = Invocation.ComponentInvocation({
        interaction: compInteraction,
        routeKey: decoded.routeKey,
        ...invocationInstallMetadata(compInteraction, route.routeMeta),
        customId: rawCustomId,
        rawParams: decoded.params,
      });

      return Effect.succeed({
        routeKey: decoded.routeKey,
        trigger: "component",
        allowUpdate: true,
        invocation,
        onErrorChain: route.onErrorChain,
        preAckMiddleware: route.preAckMiddleware,
        resolveAckPolicy: route.resolveAckPolicy,
        execute: (responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>) =>
          route.execute(invocation, decoded.params, responders),
      });
    }

    case InteractionType.enums.ModalSubmit: {
      const modalInteraction: ModalSubmitInteraction = interaction;
      const rawCustomId = modalInteraction.data.customId;
      const decodedRes = decodeCustomIdSync(rawCustomId);

      if (Result.isFailure(decodedRes)) {
        return Effect.fail(decodedRes.failure);
      }

      const decoded = decodedRes.success;
      const matched = registry.findAction(decoded.routeKey);

      if (Option.isNone(matched)) {
        return Effect.fail(new RouteNotFoundError({ routeKey: decoded.routeKey }));
      }

      const route = matched.value;

      if (!isModalActionKind(route.actionKind)) {
        return Effect.fail(
          new StaleInteractionError({
            routeKey: decoded.routeKey,
            expected: actionKindLabel(route.actionKind),
            actual: "modal",
            reason: `Route "${decoded.routeKey}" expects ${actionKindLabel(route.actionKind)}, received a modal submission.`,
          }),
        );
      }

      const invocation = Invocation.ModalInvocation({
        interaction: modalInteraction,
        routeKey: decoded.routeKey,
        ...invocationInstallMetadata(modalInteraction, route.routeMeta),
        customId: rawCustomId,
        rawParams: decoded.params,
      });

      return Effect.succeed({
        routeKey: decoded.routeKey,
        trigger: "modal",
        allowUpdate: Predicate.isNotUndefined(modalInteraction.message),
        invocation,
        onErrorChain: route.onErrorChain,
        preAckMiddleware: route.preAckMiddleware,
        resolveAckPolicy: route.resolveAckPolicy,
        execute: (responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>) =>
          route.execute(invocation, decoded.params, responders),
      });
    }

    case InteractionType.enums.Ping:
    case InteractionType.enums.ApplicationCommandAutocomplete:
      return Effect.fail(
        new RouteNotFoundError({ routeKey: `interaction:${String(interaction.type)}` }),
      );
  }
};

interface ExtractedFocusedOption {
  readonly name: string;
  readonly value: string | number;
}

const extractFocusedOption = (
  options: Option.Option<ReadonlyArray<ApplicationCommandInteractionDataOption>>,
): Option.Option<ExtractedFocusedOption> =>
  Option.flatMap(options, (items) =>
    Arr.findFirst(items, (option): Option.Option<ExtractedFocusedOption> =>
      (option.type === ApplicationCommandOptionType.enums.String ||
        option.type === ApplicationCommandOptionType.enums.Integer ||
        option.type === ApplicationCommandOptionType.enums.Number) &&
      option.focused === true
        ? Option.some({ name: option.name, value: option.value })
        : Option.none(),
    ),
  );

const sanitizeAutocompleteChoices = (
  choices: ReadonlyArray<ApplicationCommandOptionChoice>,
  routeKey: string,
): Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>> => {
  const valid = Arr.filterMap(
    choices,
    (choice): Result.Result<ApplicationCommandOptionChoice, void> => {
      if (choice.name.trim().length === 0) {
        return Result.failVoid;
      }

      if (Predicate.isNumber(choice.value) && !Number.isFinite(choice.value)) {
        return Result.failVoid;
      }

      const truncatedName = choice.name.slice(0, MAX_AUTOCOMPLETE_TEXT_LENGTH);

      const truncatedValue = Predicate.isString(choice.value)
        ? choice.value.slice(0, MAX_AUTOCOMPLETE_TEXT_LENGTH)
        : choice.value;

      return Result.succeed(
        Predicate.isNotNullish(choice.nameLocalizations)
          ? {
              name: truncatedName,
              nameLocalizations: choice.nameLocalizations,
              value: truncatedValue,
            }
          : { name: truncatedName, value: truncatedValue },
      );
    },
  );

  if (valid.length > MAX_AUTOCOMPLETE_CHOICES) {
    return Effect.logWarning(
      "Autocomplete handler returned more than 25 choices; clamping to 25",
    ).pipe(
      Effect.annotateLogs({
        route_key: routeKey,
        returned_count: valid.length,
      }),
      Effect.as(valid.slice(0, MAX_AUTOCOMPLETE_CHOICES)),
    );
  }

  return Effect.succeed(valid);
};

interface ResolvedAutocompleteRoute<E, R> {
  readonly routeKey: string;
  readonly routeMeta: RouteMetaMap;
  readonly autocompleteMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly executeAutocomplete: (
    invocation: AutocompleteInvocationValue,
  ) => Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>, E, R>;
}

const resolveAutocompleteRoute = <E, R>(
  registry: RouteRegistry<E, R>,
  commandName: string,
  subcommandPath: ExtractedSubcommandPath,
): Option.Option<ResolvedAutocompleteRoute<E, R>> => {
  if (Option.isSome(subcommandPath.subcommand)) {
    return Option.flatMap(registry.findCommandGroup(commandName), (group) =>
      Option.flatMap(
        group.resolveSubcommand(subcommandPath.subcommandGroup, subcommandPath.subcommand),
        (leaf) =>
          Option.map(leaf.executeAutocomplete, (executeAutocomplete) => ({
            routeKey: leaf.routeKey,
            routeMeta: leaf.routeMeta,
            autocompleteMiddleware: leaf.autocompleteMiddleware,
            executeAutocomplete,
          })),
      ),
    );
  }

  return Option.flatMap(registry.findCommand("slash", commandName), (route) =>
    Option.map(route.executeAutocomplete, (executeAutocomplete) => ({
      routeKey: `slash:${commandName}`,
      routeMeta: route.routeMeta,
      autocompleteMiddleware: route.autocompleteMiddleware,
      executeAutocomplete,
    })),
  );
};

const EMPTY_TELEMETRY_SNAPSHOT: TelemetryRunSnapshot = {
  metadata: {},
  rejectedReason: Option.none(),
  failedTag: Option.none(),
};

const readCurrentTelemetrySnapshot = (): Effect.Effect<TelemetryRunSnapshot> =>
  Effect.serviceOption(CurrentTelemetryRun).pipe(
    Effect.flatMap((outer) =>
      Option.match(Option.flatten(outer), {
        onNone: () => Effect.succeed(EMPTY_TELEMETRY_SNAPSHOT),
        onSome: (handle) => handle.snapshot,
      }),
    ),
  );

const telemetryKindForInteraction = (interaction: Interaction): TelemetryInvocationKind => {
  switch (interaction.type) {
    case InteractionType.enums.ApplicationCommandAutocomplete:
      return "autocomplete";
    case InteractionType.enums.MessageComponent:
      return "component";
    case InteractionType.enums.ModalSubmit:
      return "modal";
    case InteractionType.enums.ApplicationCommand: {
      const cmdInteraction: ApplicationCommandInteraction = interaction;

      switch (cmdInteraction.data.type) {
        case ApplicationCommandType.enums.User:
          return "user-menu";
        case ApplicationCommandType.enums.Message:
          return "message-menu";
        case ApplicationCommandType.enums.ChatInput:
        case ApplicationCommandType.enums.PrimaryEntryPoint:
          return "slash";
      }
    }

    case InteractionType.enums.Ping:
      return "slash";
  }
};

const telemetryCommandLabelForInteraction = (interaction: Interaction): Option.Option<string> => {
  if (interaction.type === InteractionType.enums.ApplicationCommand) {
    const cmdInteraction: ApplicationCommandInteraction = interaction;

    if (cmdInteraction.data.type !== ApplicationCommandType.enums.ChatInput) {
      return Option.some(cmdInteraction.data.name);
    }

    const subcommandPath = extractSubcommandPath(
      Option.fromUndefinedOr(cmdInteraction.data.options),
    );

    const parts: Array<string> = [cmdInteraction.data.name];

    if (Option.isSome(subcommandPath.subcommandGroup)) {
      parts.push(subcommandPath.subcommandGroup.value);
    }

    if (Option.isSome(subcommandPath.subcommand)) {
      parts.push(subcommandPath.subcommand.value);
    }

    return Option.some(parts.join(" "));
  }

  if (interaction.type === InteractionType.enums.ApplicationCommandAutocomplete) {
    const autoInteraction: ApplicationCommandAutocompleteInteraction = interaction;

    const subcommandPath = extractSubcommandPath(
      Option.fromUndefinedOr(autoInteraction.data.options),
    );

    const parts: Array<string> = [autoInteraction.data.name];

    if (Option.isSome(subcommandPath.subcommandGroup)) {
      parts.push(subcommandPath.subcommandGroup.value);
    }

    if (Option.isSome(subcommandPath.subcommand)) {
      parts.push(subcommandPath.subcommand.value);
    }

    return Option.some(parts.join(" "));
  }

  return Option.none();
};

const extractTelemetryErrorTag = <E>(cause: Cause.Cause<E>): string => {
  const errOption = Cause.findErrorOption(cause);

  if (Option.isSome(errOption)) {
    const err = errOption.value;

    if (Predicate.hasProperty(err, "_tag") && Predicate.isString(err._tag)) {
      return err._tag;
    }

    return "UnknownError";
  }

  return Cause.hasDies(cause) ? "Defect" : "UnknownError";
};

interface TelemetryClassification {
  readonly outcome: TelemetryOutcome;
  readonly guardCode: Option.Option<string>;
  readonly errorTag: Option.Option<string>;
}

interface CauseSlot<E> {
  value: Cause.Cause<E> | undefined;
}

const classifyTelemetryCause = <E>(
  cause: Cause.Cause<E>,
  snapshot: TelemetryRunSnapshot,
): TelemetryClassification => {
  if (Option.isSome(snapshot.rejectedReason)) {
    return {
      outcome: "rejected",
      guardCode: snapshot.rejectedReason,
      errorTag: Option.none(),
    };
  }

  if (Option.isSome(snapshot.failedTag)) {
    return {
      outcome: "failed",
      guardCode: Option.none(),
      errorTag: snapshot.failedTag,
    };
  }

  const guardError = extractGuardError(cause);

  if (Option.isSome(guardError)) {
    return {
      outcome: "rejected",
      guardCode: Option.some(guardError.value.code),
      errorTag: Option.none(),
    };
  }

  if (Cause.hasInterruptsOnly(cause)) {
    return {
      outcome: "interrupted",
      guardCode: Option.none(),
      errorTag: Option.none(),
    };
  }

  return {
    outcome: "failed",
    guardCode: Option.none(),
    errorTag: Option.some(extractTelemetryErrorTag(cause)),
  };
};

const classifyTelemetrySuccess = (snapshot: TelemetryRunSnapshot): TelemetryClassification => {
  if (Option.isSome(snapshot.rejectedReason)) {
    return {
      outcome: "rejected",
      guardCode: snapshot.rejectedReason,
      errorTag: Option.none(),
    };
  }

  if (Option.isSome(snapshot.failedTag)) {
    return {
      outcome: "failed",
      guardCode: Option.none(),
      errorTag: snapshot.failedTag,
    };
  }

  return {
    outcome: "succeeded",
    guardCode: Option.none(),
    errorTag: Option.none(),
  };
};

const emitInteractionTelemetry = (
  maybeSink: Option.Option<TelemetrySinkService>,
  options: {
    readonly interaction: Interaction;
    readonly startedAtNanos: bigint;
    readonly routeKey: Option.Option<string>;
    readonly outcome: TelemetryOutcome;
    readonly guardCode: Option.Option<string>;
    readonly errorTag: Option.Option<string>;
  },
): Effect.Effect<void> => {
  if (Option.isNone(maybeSink)) {
    return Effect.void;
  }

  const sink = maybeSink.value;

  return Effect.gen(function* () {
    const endedAtNanos = yield* Clock.currentTimeNanos;
    const timestamp = yield* DateTime.now;
    const durationMs = Math.max(0, Number(endedAtNanos - options.startedAtNanos) / 1_000_000);
    const { locale } = invocationInstallMetadata(options.interaction);
    const guildId = interactionGuildId(options.interaction);
    const userId = Option.map(interactionUser(options.interaction), (user) => user.id);

    yield* sink.emit(
      TelemetryEvent.InteractionCompleted({
        kind: telemetryKindForInteraction(options.interaction),
        routeKey: options.routeKey,
        commandLabel: telemetryCommandLabelForInteraction(options.interaction),
        outcome: options.outcome,
        durationMs,
        errorTag: options.errorTag,
        guardCode: options.guardCode,
        locale,
        guildId,
        userId,
        timestamp,
      }),
    );
  });
};

const dispatchAutocomplete = <E, R>(
  registry: RouteRegistry<E, R>,
  interaction: ApplicationCommandAutocompleteInteraction,
  timeoutMs: number,
  startedAtNanos: bigint,
  maybeSink: Option.Option<TelemetrySinkService>,
): Effect.Effect<InteractionDispatchResult<E | LifecycleError, R>, never, R> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const data = interaction.data;
    const subcommandPath = extractSubcommandPath(Option.fromUndefinedOr(data.options));
    const matched = resolveAutocompleteRoute(registry, data.name, subcommandPath);
    const focusedOption = extractFocusedOption(subcommandPath.leafOptions);

    if (Option.isNone(matched) || Option.isNone(focusedOption)) {
      yield* emitInteractionTelemetry(maybeSink, {
        interaction,
        startedAtNanos,
        routeKey: Option.none(),
        outcome: "failed",
        guardCode: Option.none(),
        errorTag: Option.some("RouteNotFoundError"),
      });

      return {
        body: InteractionResponse.autocomplete([]),
        followup: Option.none(),
      };
    }

    const route = matched.value;
    const focused = focusedOption.value;
    const correlation = correlationFieldsFor(interaction, route.routeKey);

    const slashOptions = flattenSlashOptions(
      subcommandPath.leafOptions,
      Option.fromUndefinedOr(data.resolved),
    );

    const invocation = Invocation.AutocompleteInvocation({
      interaction,
      commandName: data.name,
      subcommandGroup: subcommandPath.subcommandGroup,
      subcommand: subcommandPath.subcommand,
      routeKey: route.routeKey,
      focusedOptionName: focused.name,
      focusedOptionValue: focused.value,
      ...invocationInstallMetadata(interaction, route.routeMeta),
      options: slashOptions,
    });

    let capturedChoices: ReadonlyArray<ApplicationCommandOptionChoice> = [];

    const terminal: Effect.Effect<void, E, R> = route.executeAutocomplete(invocation).pipe(
      Effect.map((choices) => {
        capturedChoices = choices;
      }),
      Effect.withSpan("conducord.autocomplete.handler", {
        attributes: {
          route_key: route.routeKey,
          focused_option: focused.name,
        },
      }),
    );

    const execution: Effect.Effect<void, E, R> =
      route.autocompleteMiddleware.length === 0
        ? terminal
        : runMiddlewareChain<Invocation, E, R>(route.autocompleteMiddleware, invocation, terminal);

    const failedCauseSlot: CauseSlot<E> = { value: undefined };

    const completed = yield* execution.pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.tap((outcome) =>
        Option.isNone(outcome)
          ? Effect.logWarning("Autocomplete handler timed out").pipe(
              Effect.annotateLogs({
                route_key: route.routeKey,
                focused_option: focused.name,
                timeout_ms: timeoutMs,
              }),
            )
          : Effect.void,
      ),
      Effect.catchCause((cause) => {
        failedCauseSlot.value = cause;

        return Effect.logWarning("Autocomplete handler failed", cause).pipe(
          Effect.as(Option.none<void>()),
        );
      }),
      withCorrelation(correlation),
      Effect.withSpan("conducord.autocomplete", {
        attributes: {
          route_key: route.routeKey,
          focused_option: focused.name,
        },
      }),
    );

    const endedAt = yield* Clock.currentTimeMillis;

    yield* Metric.update(ConducordMetrics.interactionsTotal, 1);
    yield* Metric.update(ConducordMetrics.interactionDurationMs, endedAt - startedAt);

    if (Option.isNone(completed)) {
      if (Option.isSome(maybeSink)) {
        const snapshot = yield* readCurrentTelemetrySnapshot();

        const classified =
          failedCauseSlot.value !== undefined
            ? classifyTelemetryCause(failedCauseSlot.value, snapshot)
            : {
                outcome: "failed" as const,
                guardCode: Option.none(),
                errorTag: Option.some("AutocompleteTimeoutError"),
              };

        yield* emitInteractionTelemetry(maybeSink, {
          interaction,
          startedAtNanos,
          routeKey: Option.some(route.routeKey),
          ...classified,
        });
      }

      return {
        body: InteractionResponse.autocomplete([]),
        followup: Option.none(),
      };
    }

    const sanitized = yield* sanitizeAutocompleteChoices(capturedChoices, route.routeKey);

    if (Option.isSome(maybeSink)) {
      const snapshot = yield* readCurrentTelemetrySnapshot();

      yield* emitInteractionTelemetry(maybeSink, {
        interaction,
        startedAtNanos,
        routeKey: Option.some(route.routeKey),
        ...classifyTelemetrySuccess(snapshot),
      });
    }

    return {
      body: InteractionResponse.autocomplete(sanitized),
      followup: Option.none(),
    };
  });

interface PreAckOutcome {
  readonly policy: AckPolicy;
  readonly capturedContext: Context.Context<never> | undefined;
}

interface PreAckOutcomeSlot {
  value: PreAckOutcome | undefined;
}

const recordInteractionMetrics = (startedAt: number): Effect.Effect<void> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((endedAt) =>
      Metric.update(ConducordMetrics.interactionsTotal, 1).pipe(
        Effect.andThen(Metric.update(ConducordMetrics.interactionDurationMs, endedAt - startedAt)),
      ),
    ),
  );

export const InteractionDispatcher = {
  make: <E = never, R = never, ErrR = never, IngressR = never>(
    registry: RouteRegistry<E, R>,
    options: DispatcherOptions<E, ErrR, IngressR> = {},
  ): EffecordInteractionDispatcher<E | LifecycleError, R | ErrR | IngressR> => {
    const onError = Option.fromUndefinedOr(options.onError);
    const configuredAdapter = Option.fromUndefinedOr(options.followupAdapter);

    const defaultAllowedMentions =
      options.defaultAllowedMentions ?? AllowedMentionsPolicy.Unrestricted();

    const autocompleteTimeoutMs = options.autocompleteTimeoutMs ?? DEFAULT_AUTOCOMPLETE_TIMEOUT_MS;
    const validateUi = options.validateUi ?? true;
    const ingressInterceptors = options.ingressInterceptors ?? [];

    const dispatchAllowed = (
      interaction: Interaction,
      ingressAnnotations: IngressLogAnnotations,
      startedAtNanos: bigint,
      maybeSink: Option.Option<TelemetrySinkService>,
    ): Effect.Effect<
      InteractionDispatchResult<E | LifecycleError, R | ErrR>,
      E | LifecycleError,
      R | ErrR
    > => {
      if (interaction.type === InteractionType.enums.ApplicationCommandAutocomplete) {
        const autoEffect = dispatchAutocomplete(
          registry,
          interaction,
          autocompleteTimeoutMs,
          startedAtNanos,
          maybeSink,
        );

        return !EffectRecord.isEmptyRecord(ingressAnnotations)
          ? autoEffect.pipe(Effect.annotateLogs(ingressAnnotations))
          : autoEffect;
      }

      const mainEffect = Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;

        const resolvedOrFallback = yield* resolveInteractionRoute(registry, interaction).pipe(
          Effect.catchTag(["StaleInteractionError", "MissingCommandTargetError"], (err) =>
            Effect.gen(function* () {
              const traceId = yield* currentTraceId;
              const cause = Cause.fail(err);

              yield* Effect.logWarning("Interaction route resolution failed", cause);

              const { locale, guildLocale } = invocationInstallMetadata(interaction);

              const fallbackMessage = yield* formatFallbackError(
                EMPTY_ERROR_FORMATTER_CHAIN,
                onError,
                {
                  cause,
                  traceId,
                  interaction,
                  routeKey: Option.none(),
                  invocation: Option.none(),
                  locale,
                  guildLocale,
                  fallback: () => ERROR_FORMATTER_FALLBACK,
                },
              );

              return {
                _tag: "Fallback" as const,
                errorTag: err._tag,
                payload: toEphemeralResponsePayload(fallbackMessage, defaultAllowedMentions),
              };
            }),
          ),
          Effect.onError((cause) => {
            if (Option.isNone(maybeSink)) {
              return Effect.void;
            }

            const errOption = Cause.findErrorOption(cause);

            const routeKey =
              Option.isSome(errOption) && Predicate.isTagged(errOption.value, "RouteNotFoundError")
                ? Option.some(errOption.value.routeKey)
                : Option.none();

            return emitInteractionTelemetry(maybeSink, {
              interaction,
              startedAtNanos,
              routeKey,
              outcome: "failed",
              guardCode: Option.none(),
              errorTag: Option.some(extractTelemetryErrorTag(cause)),
            });
          }),
        );

        if (Predicate.isTagged(resolvedOrFallback, "Fallback")) {
          yield* emitInteractionTelemetry(maybeSink, {
            interaction,
            startedAtNanos,
            routeKey: Option.none(),
            outcome: "failed",
            guardCode: Option.none(),
            errorTag: Option.some(resolvedOrFallback.errorTag),
          });

          return DispatchResult.immediate(resolvedOrFallback.payload);
        }

        const resolved = resolvedOrFallback;
        const correlation = correlationFieldsFor(interaction, resolved.routeKey);
        const responseSlot: ResponseSlot = { value: undefined };
        const preAckOutcomeSlot: PreAckOutcomeSlot = { value: undefined };

        const phase1Terminal: Effect.Effect<void, E | LifecycleError, R> = Effect.gen(function* () {
          const policy = yield* resolved.resolveAckPolicy(resolved.invocation);

          if (policy === "Immediate") {
            preAckOutcomeSlot.value = { policy, capturedContext: undefined };

            const initialResponders = makeInitialResponders(
              responseSlot,
              resolved.trigger,
              resolved.allowUpdate,
              defaultAllowedMentions,
            );

            const respondersContext = makeRespondersContext(
              initialResponders.initial,
              initialResponders.update,
              unsupportedDeferredEdit(resolved.trigger),
              makeLazyFollowupResponder(interaction, configuredAdapter, defaultAllowedMentions),
            );

            const immediateExec = resolved.execute(respondersContext).pipe(
              Effect.withSpan("conducord.handler", {
                attributes: { route_key: resolved.routeKey },
              }),
            );

            yield* validateUi
              ? immediateExec
              : Effect.provideService(immediateExec, ValidateUi, false);
          } else {
            const capturedContext = yield* Effect.context<never>();
            preAckOutcomeSlot.value = { policy, capturedContext };
          }
        });

        const preAckExecution: Effect.Effect<void, E | LifecycleError, R> =
          resolved.preAckMiddleware.length === 0
            ? phase1Terminal
            : runMiddlewareChain<Invocation, E | LifecycleError, R>(
                resolved.preAckMiddleware,
                resolved.invocation,
                phase1Terminal,
              );

        const preAckCauseSlot: CauseSlot<E | LifecycleError> = { value: undefined };

        const fallbackResponse = yield* preAckExecution.pipe(
          Effect.as<Option.Option<InitialResponsePayload>>(Option.none()),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              preAckCauseSlot.value = cause;
              const traceId = yield* currentTraceId;

              const guardError = extractGuardError(cause);

              if (Option.isSome(guardError)) {
                yield* Effect.logDebug("Interaction guard denied", guardError.value.message).pipe(
                  Effect.annotateLogs({
                    outcome: guardOutcomeFor(guardError.value),
                    guard_code: guardError.value.code,
                  }),
                );
              } else {
                yield* Effect.logError("Immediate interaction handler failed", cause);
              }

              const fallbackMessage = yield* formatFallbackError(resolved.onErrorChain, onError, {
                cause,
                traceId,
                interaction,
                routeKey: Option.some(resolved.routeKey),
                invocation: Option.some(resolved.invocation),
                locale: resolved.invocation.locale,
                guildLocale: resolved.invocation.guildLocale,
                fallback: () => ERROR_FORMATTER_FALLBACK,
              });

              return Option.some(
                toEphemeralResponsePayload(fallbackMessage, defaultAllowedMentions),
              );
            }),
          ),
          withCorrelation(correlation),
          Effect.withSpan("conducord.interaction", {
            attributes: {
              route_key: resolved.routeKey,
            },
          }),
        );

        if (Option.isSome(fallbackResponse)) {
          yield* recordInteractionMetrics(startedAt);

          if (Option.isSome(maybeSink)) {
            const snapshot = yield* readCurrentTelemetrySnapshot();

            const classified =
              preAckCauseSlot.value !== undefined
                ? classifyTelemetryCause(preAckCauseSlot.value, snapshot)
                : classifyTelemetrySuccess(snapshot);

            yield* emitInteractionTelemetry(maybeSink, {
              interaction,
              startedAtNanos,
              routeKey: Option.some(resolved.routeKey),
              ...classified,
            });
          }

          return DispatchResult.immediate(fallbackResponse.value);
        }

        const preAckOutcome = preAckOutcomeSlot.value;

        if (preAckOutcome === undefined) {
          yield* emitInteractionTelemetry(maybeSink, {
            interaction,
            startedAtNanos,
            routeKey: Option.some(resolved.routeKey),
            outcome: "failed",
            guardCode: Option.none(),
            errorTag: Option.some("AckPolicyViolationError"),
          });

          return yield* new AckPolicyViolationError({
            trigger: resolved.trigger,
            policy: "Immediate",
            reason:
              "Pre-ACK middleware completed without calling next or failing with a typed error.",
          });
        }

        const { policy, capturedContext } = preAckOutcome;

        if (policy === "Immediate") {
          yield* recordInteractionMetrics(startedAt);

          if (responseSlot.value === undefined) {
            yield* emitInteractionTelemetry(maybeSink, {
              interaction,
              startedAtNanos,
              routeKey: Option.some(resolved.routeKey),
              outcome: "failed",
              guardCode: Option.none(),
              errorTag: Option.some("AckPolicyViolationError"),
            });

            return yield* new AckPolicyViolationError({
              trigger: resolved.trigger,
              policy: "Immediate",
              reason: "Immediate handler completed without sending a reply, update, or modal.",
            });
          }

          if (Option.isSome(maybeSink)) {
            const snapshot = yield* readCurrentTelemetrySnapshot();

            yield* emitInteractionTelemetry(maybeSink, {
              interaction,
              startedAtNanos,
              routeKey: Option.some(resolved.routeKey),
              ...classifyTelemetrySuccess(snapshot),
            });
          }

          return DispatchResult.immediate(responseSlot.value);
        }

        const resolvedCapturedContext = capturedContext ?? Context.empty();

        const ackBody = yield* ackBodyForPolicy(
          policy,
          resolved.trigger,
          resolved.allowUpdate,
        ).pipe(
          Effect.onError((cause) =>
            runPreAckRollbackHooks(resolvedCapturedContext, Exit.failCause(cause)),
          ),
        );

        const deferredResponders = yield* resolveDeferredResponders(
          interaction,
          configuredAdapter,
          defaultAllowedMentions,
        );

        const blockedInitial = unsupportedInitialResponders(resolved.trigger, policy);

        const phase2RespondersContext = makeRespondersContext(
          blockedInitial.initial,
          blockedInitial.update,
          deferredResponders.deferred,
          deferredResponders.followup,
        );

        const phase2Context = Context.omit(Tracer.ParentSpan)(resolvedCapturedContext);

        const phase2Terminal = (): Effect.Effect<void, E | LifecycleError, R> => {
          const exec = resolved.execute(phase2RespondersContext).pipe(
            Effect.withSpan("conducord.handler", {
              attributes: { route_key: resolved.routeKey },
            }),
          );

          return validateUi ? exec : Effect.provideService(exec, ValidateUi, false);
        };

        const phase2Effect: Effect.Effect<void, never, R | ErrR> = Effect.gen(function* () {
          const phase2Start = yield* Clock.currentTimeMillis;
          const phase2CauseSlot: CauseSlot<E | LifecycleError> = { value: undefined };

          yield* phase2Terminal().pipe(
            Effect.onExit((exit) => runPreAckRollbackHooks(phase2Context, exit)),
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                phase2CauseSlot.value = cause;
                const traceId = yield* currentTraceId;

                const guardError = extractGuardError(cause);

                if (Option.isSome(guardError)) {
                  yield* Effect.logDebug(
                    "Deferred interaction guard denied",
                    guardError.value.message,
                  ).pipe(
                    Effect.annotateLogs({
                      outcome: guardOutcomeFor(guardError.value),
                      guard_code: guardError.value.code,
                    }),
                  );
                } else {
                  yield* Effect.logError("Deferred interaction handler failed", cause);
                }

                const fallbackMessage = yield* formatFallbackError(resolved.onErrorChain, onError, {
                  cause,
                  traceId,
                  interaction,
                  routeKey: Option.some(resolved.routeKey),
                  invocation: Option.some(resolved.invocation),
                  locale: resolved.invocation.locale,
                  guildLocale: resolved.invocation.guildLocale,
                  fallback: () => ERROR_FORMATTER_FALLBACK,
                });

                yield* deferredResponders.deferred
                  .editReply(fallbackMessage)
                  .pipe(
                    Effect.catchCause((editCause) =>
                      Effect.logError("Fallback error edit failed", editCause),
                    ),
                  );
              }),
            ),
          );

          const elapsed = (yield* Clock.currentTimeMillis) - phase2Start;

          yield* Metric.update(ConducordMetrics.interactionsTotal, 1);
          yield* Metric.update(ConducordMetrics.interactionDurationMs, elapsed);

          if (Option.isSome(maybeSink)) {
            const snapshot = yield* readCurrentTelemetrySnapshot();

            const classified =
              phase2CauseSlot.value !== undefined
                ? classifyTelemetryCause(phase2CauseSlot.value, snapshot)
                : classifyTelemetrySuccess(snapshot);

            yield* emitInteractionTelemetry(maybeSink, {
              interaction,
              startedAtNanos,
              routeKey: Option.some(resolved.routeKey),
              ...classified,
            });
          }
        }).pipe(
          withCorrelation(correlation),
          Effect.withSpan("conducord.interaction", {
            attributes: {
              route_key: resolved.routeKey,
              ack_policy: policy,
            },
          }),
          Effect.provide(phase2Context),
        );

        const annotatedPhase2 = EffectRecord.isEmptyRecord(ingressAnnotations)
          ? phase2Effect
          : phase2Effect.pipe(Effect.annotateLogs(ingressAnnotations));

        return {
          body: ackBody,
          followup: Option.some(annotatedPhase2),
        };
      });

      return EffectRecord.isEmptyRecord(ingressAnnotations)
        ? mainEffect
        : mainEffect.pipe(Effect.annotateLogs(ingressAnnotations));
    };

    const dispatchCore = (
      interaction: Interaction,
      startedAtNanos: bigint,
      maybeSink: Option.Option<TelemetrySinkService>,
    ): Effect.Effect<
      InteractionDispatchResult<E | LifecycleError, R | ErrR | IngressR>,
      E | LifecycleError,
      R | ErrR | IngressR
    > => {
      if (ingressInterceptors.length === 0) {
        return dispatchAllowed(interaction, EMPTY_INGRESS_ANNOTATIONS, startedAtNanos, maybeSink);
      }

      return Effect.gen(function* () {
        const ingressCorrelation = correlationFieldsFor(interaction, "ingress");

        const ingressOutcome = yield* runInteractionIngress(ingressInterceptors, interaction).pipe(
          Effect.map((decision) => ({ _tag: "Decision" as const, decision })),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.gen(function* () {
                const traceId = yield* currentTraceId;
                const { locale, guildLocale } = invocationInstallMetadata(interaction);

                yield* Effect.logError("Interaction ingress interceptor failed", cause);
                yield* emitInteractionTelemetry(maybeSink, {
                  interaction,
                  startedAtNanos,
                  routeKey: Option.none(),
                  outcome: "failed",
                  guardCode: Option.none(),
                  errorTag: Option.some("IngressDefect"),
                });

                if (interaction.type === InteractionType.enums.ApplicationCommandAutocomplete) {
                  return {
                    _tag: "DefectFallback" as const,
                    autocomplete: true as const,
                  };
                }

                const fallbackMessage = yield* formatFallbackError(
                  EMPTY_ERROR_FORMATTER_CHAIN,
                  onError,
                  {
                    cause,
                    traceId,
                    interaction,
                    routeKey: Option.none(),
                    invocation: Option.none(),
                    locale,
                    guildLocale,
                    fallback: () => ERROR_FORMATTER_FALLBACK,
                  },
                );

                return {
                  _tag: "DefectFallback" as const,
                  autocomplete: false as const,
                  payload: toEphemeralResponsePayload(fallbackMessage, defaultAllowedMentions),
                };
              }),
          ),
          withCorrelation(ingressCorrelation),
          Effect.withSpan("conducord.ingress"),
        );

        if (Predicate.isTagged(ingressOutcome, "DefectFallback")) {
          if (ingressOutcome.autocomplete) {
            return {
              body: InteractionResponse.autocomplete([]),
              followup: Option.none(),
            };
          }

          return DispatchResult.immediate(ingressOutcome.payload);
        }

        const decision = ingressOutcome.decision;

        if (IngressDecision.$is("Allow")(decision)) {
          return yield* dispatchAllowed(
            interaction,
            decision.annotations,
            startedAtNanos,
            maybeSink,
          );
        }

        yield* emitInteractionTelemetry(maybeSink, {
          interaction,
          startedAtNanos,
          routeKey: Option.none(),
          outcome: "rejected",
          guardCode: Option.some("ingress_denied"),
          errorTag: Option.none(),
        });

        if (interaction.type === InteractionType.enums.ApplicationCommandAutocomplete) {
          return {
            body: InteractionResponse.autocomplete([]),
            followup: Option.none(),
          };
        }

        return DispatchResult.immediate(
          IngressDenyResponse.toInitialPayload(decision.response, defaultAllowedMentions),
        );
      });
    };

    const dispatchWithFollowup = (
      interaction: Interaction,
    ): Effect.Effect<
      InteractionDispatchResult<E | LifecycleError, R | ErrR | IngressR>,
      E | LifecycleError,
      R | ErrR | IngressR
    > =>
      Effect.flatMap(Effect.serviceOption(TelemetrySink), (maybeSink) => {
        if (Option.isNone(maybeSink)) {
          return dispatchCore(interaction, 0n, maybeSink);
        }

        return Effect.gen(function* () {
          const startedAtNanos = yield* Clock.currentTimeNanos;
          const runHandle = yield* makeTelemetryRunHandle;

          const coreEffect = dispatchCore(interaction, startedAtNanos, maybeSink).pipe(
            Effect.provideService(CurrentTelemetryRun, Option.some(runHandle)),
          );

          return yield* maybeSink.value.withInvocationBuffer((slot) =>
            coreEffect.pipe(
              Effect.map((result) => {
                if (!slot.hasPendingFlush) {
                  return result;
                }

                return {
                  ...result,
                  followup: Option.match(result.followup, {
                    onNone: () => Option.some(slot.flush),
                    onSome: (followup) => Option.some(followup.pipe(Effect.ensuring(slot.flush))),
                  }),
                };
              }),
            ),
          );
        });
      });

    return {
      dispatch: (interaction) =>
        dispatchWithFollowup(interaction).pipe(Effect.map((result) => result.body)),
      dispatchWithFollowup,
    };
  },
} as const;
