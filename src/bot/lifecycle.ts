import {
  Array as Arr,
  Cause,
  Clock,
  type Context,
  Duration,
  Effect,
  HashMap,
  Layer,
  Metric,
  Option,
  Predicate,
  Record,
  Ref,
  type Struct,
} from "effect";
import { isMessageBuilder } from "effecord/builders";
import {
  InteractionFollowup,
  InteractionResponse,
  isMultipartInteractionResponse,
  type FollowupEditInput,
  type FollowupEditOptions,
  type FollowupSendInput,
  type FollowupSendOptions,
  type InteractionDispatcher as EffecordInteractionDispatcher,
  type InteractionDispatchResult,
  type InteractionResponseMessageOptions,
  type MultipartInteractionResponse,
} from "effecord/interactions";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  InteractionType,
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
import { DiscordRest, type CreateInteractionResponseBody, type UploadFile } from "effecord/rest";
import {
  Invocation,
  invocationInstallMetadata,
  SlashOptionValue,
  type SlashOptionMap,
} from "#bot/invocation";
import { runMiddlewareChain, type AnyMiddleware } from "#bot/middleware";
import type { SlashOptionError } from "#bot/options";
import type {
  AckPolicy,
  AllResponders,
  AutocompleteInvocationValue,
  CommandTrigger,
} from "#bot/primitives";
import {
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  UpdateResponder,
  type DeferredResponderService,
  type FollowupResponderService,
  type InitialResponderService,
  type RenderableMessagePayload,
  type UpdateResponderService,
} from "#bot/responders";
import { decodeCustomId } from "#custom-id/codec";
import {
  AckPolicyViolationError,
  ResponderError,
  RouteNotFoundError,
  type CustomIdDecodeError,
} from "#errors";
import { currentTraceId, withCorrelation, type CorrelationFields } from "#observability";
import type { RouteRegistry } from "#registry";

export type LifecycleError =
  | RouteNotFoundError
  | CustomIdDecodeError
  | AckPolicyViolationError
  | ResponderError
  | SlashOptionError;

export interface ErrorFormatterContext<E = never> {
  readonly cause: Cause.Cause<E | LifecycleError>;
  readonly traceId: Option.Option<string>;
  readonly interaction: Interaction;
  readonly routeKey: Option.Option<string>;
  readonly invocation: Option.Option<Invocation>;
}

export type ErrorFormatter<E = never> = (context: ErrorFormatterContext<E>) => FollowupEditInput;

export type InitialResponsePayload = CreateInteractionResponseBody | MultipartInteractionResponse;

export interface FollowupAdapter {
  readonly editReply: (
    payload: FollowupEditInput,
    options?: ReadonlyArray<UploadFile> | FollowupEditOptions,
  ) => Effect.Effect<void, ResponderError>;
  readonly followup: (
    payload: FollowupSendInput,
    options?: FollowupSendOptions,
  ) => Effect.Effect<void, ResponderError>;
}

const DEFAULT_AUTOCOMPLETE_TIMEOUT_MS = 2500;

const MAX_AUTOCOMPLETE_CHOICES = 25;

const MAX_AUTOCOMPLETE_TEXT_LENGTH = 100;

export interface DispatcherOptions<E = never> {
  readonly onError?: ErrorFormatter<E>;
  readonly followupAdapter?: (interaction: Interaction) => FollowupAdapter;
  readonly autocompleteTimeoutMs?: number;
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

const formatFallbackError = <E>(
  onError: Option.Option<ErrorFormatter<E>>,
  context: ErrorFormatterContext<E>,
): FollowupEditInput =>
  Option.match(onError, {
    onNone: () => defaultErrorFormatter(context.traceId),
    onSome: (formatter) => formatter(context),
  });

const toEphemeralResponsePayload = (input: FollowupEditInput): InitialResponsePayload => {
  if (Predicate.isString(input)) {
    return InteractionResponse.ephemeral(input);
  }

  if (isMessageBuilder(input)) {
    return InteractionResponse.ephemeral(input);
  }

  const options: Struct.Mutable<InteractionResponseMessageOptions> = {};

  Option.match(Option.fromNullishOr(input.content), {
    onNone: () => {},
    onSome: (content) => {
      options.content = content;
    },
  });

  Option.match(Option.fromNullishOr(input.embeds), {
    onNone: () => {},
    onSome: (embeds) => {
      options.embeds = embeds;
    },
  });

  Option.match(Option.fromNullishOr(input.allowedMentions), {
    onNone: () => {},
    onSome: (allowedMentions) => {
      options.allowedMentions = allowedMentions;
    },
  });

  Option.match(Option.fromNullishOr(input.components), {
    onNone: () => {},
    onSome: (components) => {
      options.components = components;
    },
  });

  Option.match(Option.fromNullishOr(input.flags), {
    onNone: () => {},
    onSome: (flags) => {
      options.flags = flags;
    },
  });

  Option.match(Option.fromUndefinedOr(input.attachments), {
    onNone: () => {},
    onSome: (attachments) => {
      options.attachments = attachments;
    },
  });

  Option.match(Option.fromUndefinedOr(input.componentsV2), {
    onNone: () => {},
    onSome: (componentsV2) => {
      options.componentsV2 = componentsV2;
    },
  });

  return InteractionResponse.ephemeral(options);
};

const lookupResolved = <A>(
  entries: Option.Option<Record.ReadonlyRecord<string, A>>,
  id: bigint,
): Option.Option<A> => Option.flatMap(entries, (record) => Record.get(record, String(id)));

const resolveUserParts = (resolved: Option.Option<ResolvedData>, id: bigint) => ({
  user: lookupResolved(
    Option.flatMap(resolved, (data) => Option.fromUndefinedOr(data.users)),
    id,
  ),
  member: lookupResolved(
    Option.flatMap(resolved, (data) => Option.fromUndefinedOr(data.members)),
    id,
  ),
});

const resolveRolePart = (resolved: Option.Option<ResolvedData>, id: bigint) =>
  lookupResolved(
    Option.flatMap(resolved, (data) => Option.fromUndefinedOr(data.roles)),
    id,
  );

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

const appendSlashOptions = (
  target: HashMap.HashMap<string, SlashOptionValue>,
  items: ReadonlyArray<ApplicationCommandInteractionDataOption>,
  resolved: Option.Option<ResolvedData>,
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
      case ApplicationCommandOptionType.enums.User:
        HashMap.set(
          target,
          option.name,
          SlashOptionValue.User({
            value: {
              id: option.value,
              ...resolveUserParts(resolved, option.value),
            },
          }),
        );
        break;
      case ApplicationCommandOptionType.enums.Channel:
        HashMap.set(
          target,
          option.name,
          SlashOptionValue.Channel({
            value: {
              id: option.value,
              channel: lookupResolved(
                Option.flatMap(resolved, (data) => Option.fromUndefinedOr(data.channels)),
                option.value,
              ),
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
              role: resolveRolePart(resolved, option.value),
            },
          }),
        );
        break;
      case ApplicationCommandOptionType.enums.Mentionable:
        HashMap.set(
          target,
          option.name,
          SlashOptionValue.Mentionable({
            value: {
              id: option.value,
              ...resolveUserParts(resolved, option.value),
              role: resolveRolePart(resolved, option.value),
            },
          }),
        );
        break;
      case ApplicationCommandOptionType.enums.Attachment:
        HashMap.set(
          target,
          option.name,
          SlashOptionValue.Attachment({
            value: {
              id: option.value,
              attachment: lookupResolved(
                Option.flatMap(resolved, (data) => Option.fromUndefinedOr(data.attachments)),
                option.value,
              ),
            },
          }),
        );
        break;
      case ApplicationCommandOptionType.enums.SubCommand:
      case ApplicationCommandOptionType.enums.SubCommandGroup:
        Option.match(Option.fromUndefinedOr(option.options), {
          onNone: () => {},
          onSome: (nested) => {
            appendSlashOptions(target, nested, resolved);
          },
        });
        break;
    }
  }
};

const flattenSlashOptions = (
  options: Option.Option<ReadonlyArray<ApplicationCommandInteractionDataOption>>,
  resolved: Option.Option<ResolvedData>,
): SlashOptionMap =>
  Option.match(options, {
    onNone: () => HashMap.empty(),
    onSome: (items) => {
      const mutable = HashMap.beginMutation(HashMap.empty<string, SlashOptionValue>());

      appendSlashOptions(mutable, items, resolved);

      return HashMap.endMutation(mutable);
    },
  });

const resolveCommandTrigger = (type: ApplicationCommandType): Option.Option<CommandTrigger> => {
  switch (type) {
    case ApplicationCommandType.enums.ChatInput:
      return Option.some("slash");
    case ApplicationCommandType.enums.User:
      return Option.some("user-menu");
    case ApplicationCommandType.enums.Message:
      return Option.some("message-menu");
    case ApplicationCommandType.enums.PrimaryEntryPoint:
      return Option.none();
  }
};

const buildCommandInvocation = (
  interaction: ApplicationCommandInteraction,
  routeKey: string,
  subcommandPath: ExtractedSubcommandPath,
): Invocation => {
  const data = interaction.data;
  const installMeta = invocationInstallMetadata(interaction);

  if (data.type === ApplicationCommandType.enums.User) {
    return Invocation.UserMenuInvocation({
      interaction,
      commandName: data.name,
      routeKey,
      ...installMeta,
      targetId: data.targetId,
    });
  }

  if (data.type === ApplicationCommandType.enums.Message) {
    return Invocation.MessageMenuInvocation({
      interaction,
      commandName: data.name,
      routeKey,
      ...installMeta,
      targetId: data.targetId,
    });
  }

  const slashOptions =
    data.type === ApplicationCommandType.enums.ChatInput
      ? flattenSlashOptions(subcommandPath.leafOptions, Option.fromUndefinedOr(data.resolved))
      : HashMap.empty<string, SlashOptionValue>();

  return Invocation.SlashInvocation({
    interaction,
    commandName: data.name,
    subcommandGroup: subcommandPath.subcommandGroup,
    subcommand: subcommandPath.subcommand,
    routeKey,
    ...installMeta,
    options: slashOptions,
  });
};

const toInitialReplyPayload = (payload: RenderableMessagePayload): InitialResponsePayload => {
  if (Predicate.isString(payload)) {
    return InteractionResponse.reply(payload);
  }

  if (isMessageBuilder(payload)) {
    return InteractionResponse.reply(payload);
  }

  const { files, ...messageOptions } = payload;
  const body = InteractionResponse.reply(messageOptions);

  return Option.match(Option.fromUndefinedOr(files), {
    onNone: () => body,
    onSome: (uploadFiles) =>
      uploadFiles.length > 0 ? InteractionResponse.withFiles(body, uploadFiles) : body,
  });
};

const toInitialUpdatePayload = (payload: RenderableMessagePayload): InitialResponsePayload => {
  if (Predicate.isString(payload)) {
    return InteractionResponse.update(payload);
  }

  if (isMessageBuilder(payload)) {
    return InteractionResponse.update(payload);
  }

  const { files, ...messageOptions } = payload;
  const body = InteractionResponse.update(messageOptions);

  return Option.match(Option.fromUndefinedOr(files), {
    onNone: () => body,
    onSome: (uploadFiles) =>
      uploadFiles.length > 0 ? InteractionResponse.withFiles(body, uploadFiles) : body,
  });
};

const toImmediateDispatchResult = (
  payload: InitialResponsePayload,
): InteractionDispatchResult<never, never> =>
  isMultipartInteractionResponse(payload)
    ? {
        body: payload.body,
        files: payload.files,
        followup: Option.none(),
      }
    : {
        body: payload,
        followup: Option.none(),
      };

const makeInitialResponders = (
  responseRef: Ref.Ref<Option.Option<InitialResponsePayload>>,
  trigger: string,
  allowUpdate: boolean,
): InitialResponderPair => {
  const setOnce = (payload: InitialResponsePayload): Effect.Effect<void, AckPolicyViolationError> =>
    Ref.modify(responseRef, (current) =>
      Option.isSome(current) ? [false, current] : [true, Option.some(payload)],
    ).pipe(
      Effect.flatMap((written) =>
        written
          ? Effect.void
          : Effect.fail(
              new AckPolicyViolationError({
                trigger,
                policy: "Immediate",
                reason: "Initial interaction response was already sent.",
              }),
            ),
      ),
    );

  return {
    initial: {
      reply: (payload) => setOnce(toInitialReplyPayload(payload)),
      modal: (payload) => setOnce(InteractionResponse.modal(payload)),
    },
    update: {
      update: (payload) =>
        allowUpdate
          ? setOnce(toInitialUpdatePayload(payload))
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
): DeferredResponderPair =>
  Option.match(adapter, {
    onSome: (resolveAdapter) => {
      const resolved = resolveAdapter(interaction);

      return {
        deferred: {
          editReply: resolved.editReply,
        },
        followup: {
          followup: resolved.followup,
        },
      };
    },
    onNone: () => ({
      deferred: {
        editReply: () =>
          Effect.fail(
            new ResponderError({
              operation: "editReply",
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
      },
    }),
  });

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
        Effect.asVoid,
        Effect.mapError(
          (err) =>
            new ResponderError({
              operation: "editReply",
              reason: String(err),
            }),
        ),
      ),
    followup: (payload, options) =>
      client.send(payload, options).pipe(
        Effect.provideService(DiscordRest, rest),
        Effect.asVoid,
        Effect.mapError(
          (err) =>
            new ResponderError({
              operation: "followup",
              reason: String(err),
            }),
        ),
      ),
  };
};

const unsupportedDeferredEdit = (trigger: string): DeferredResponderService => ({
  editReply: () =>
    Effect.fail(
      new ResponderError({
        operation: "editReply",
        reason: `Deferred editReply is unavailable during Immediate ${trigger} handling.`,
      }),
    ),
});

const unsupportedInitialResponders = (
  trigger: string,
  policy: AckPolicy,
): InitialResponderPair => ({
  initial: {
    reply: () =>
      Effect.fail(
        new AckPolicyViolationError({
          trigger,
          policy,
          reason: `Initial reply is unavailable after ${policy} acknowledgement; use DeferredResponder.editReply.`,
        }),
      ),
    modal: () =>
      Effect.fail(
        new AckPolicyViolationError({
          trigger,
          policy,
          reason: `Modal response cannot be sent after ${policy} acknowledgement; use ackPolicy: "Immediate".`,
        }),
      ),
  },
  update: {
    update: () =>
      Effect.fail(
        new AckPolicyViolationError({
          trigger,
          policy,
          reason: `Immediate update is unavailable after ${policy} acknowledgement; use DeferredResponder.editReply.`,
        }),
      ),
  },
});

const ackBodyForPolicy = (
  policy: Exclude<AckPolicy, "Immediate">,
  trigger: string,
  allowDeferUpdate: boolean,
): Effect.Effect<CreateInteractionResponseBody, AckPolicyViolationError> => {
  switch (policy) {
    case "Defer":
      return Effect.succeed(InteractionResponse.defer());
    case "DeferEphemeral":
      return Effect.succeed(InteractionResponse.defer({ ephemeral: true }));
    case "DeferUpdate":
      return allowDeferUpdate
        ? Effect.succeed(InteractionResponse.deferUpdate())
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
  let fields: CorrelationFields = HashMap.make(
    ["interaction_id", String(interaction.id)],
    ["route_key", routeKey],
  );

  if ("guildId" in interaction) {
    Option.match(Option.fromUndefinedOr(interaction.guildId), {
      onNone: () => {},
      onSome: (guildId) => {
        fields = HashMap.set(fields, "guild_id", String(guildId));
      },
    });
  }

  Option.match(interactionUser(interaction), {
    onNone: () => {},
    onSome: (user) => {
      fields = HashMap.set(fields, "user_id", String(user.id));
    },
  });

  return fields;
};

interface ResolvedRouteExecution<E, R> {
  readonly routeKey: string;
  readonly trigger: string;
  readonly allowUpdate: boolean;
  readonly invocation: Invocation;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly resolveAckPolicy: (invocation: Invocation) => Effect.Effect<AckPolicy, E, R>;
  readonly execute: (
    responders: Layer.Layer<AllResponders>,
  ) => Effect.Effect<void, E | LifecycleError, R>;
}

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

            const invocation = buildCommandInvocation(
              cmdInteraction,
              leaf.routeKey,
              subcommandPath,
            );

            return Effect.succeed({
              routeKey: leaf.routeKey,
              trigger,
              allowUpdate: false,
              invocation,
              preAckMiddleware: leaf.preAckMiddleware,
              resolveAckPolicy: leaf.resolveAckPolicy,
              execute: (responders) => leaf.execute(invocation, responders),
            });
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
        const invocation = buildCommandInvocation(cmdInteraction, routeKey, subcommandPath);

        return Effect.succeed({
          routeKey,
          trigger,
          allowUpdate: false,
          invocation,
          preAckMiddleware: route.preAckMiddleware,
          resolveAckPolicy: route.resolveAckPolicy,
          execute: (responders) => route.execute(invocation, responders),
        });
      }

      const matched = registry.findCommand(trigger, name);

      if (Option.isNone(matched)) {
        return Effect.fail(new RouteNotFoundError({ routeKey: `${trigger}:${name}` }));
      }

      const route = matched.value;
      const routeKey = `${trigger}:${name}`;

      const invocation = buildCommandInvocation(cmdInteraction, routeKey, {
        subcommandGroup: Option.none(),
        subcommand: Option.none(),
        leafOptions: Option.none(),
      });

      return Effect.succeed({
        routeKey,
        trigger,
        allowUpdate: false,
        invocation,
        preAckMiddleware: route.preAckMiddleware,
        resolveAckPolicy: route.resolveAckPolicy,
        execute: (responders) => route.execute(invocation, responders),
      });
    }

    case InteractionType.enums.MessageComponent: {
      const compInteraction: MessageComponentInteraction = interaction;
      const rawCustomId = compInteraction.data.customId;

      return decodeCustomId(rawCustomId).pipe(
        Effect.flatMap((decoded) => {
          const matched = registry.findAction(decoded.routeKey);

          if (Option.isNone(matched)) {
            return Effect.fail(new RouteNotFoundError({ routeKey: decoded.routeKey }));
          }

          const route = matched.value;

          const invocation = Invocation.ComponentInvocation({
            interaction: compInteraction,
            routeKey: decoded.routeKey,
            ...invocationInstallMetadata(compInteraction),
            customId: rawCustomId,
            rawParams: decoded.params,
          });

          return Effect.succeed({
            routeKey: decoded.routeKey,
            trigger: "component",
            allowUpdate: true,
            invocation,
            preAckMiddleware: route.preAckMiddleware,
            resolveAckPolicy: route.resolveAckPolicy,
            execute: (responders) => route.execute(invocation, decoded.params, responders),
          });
        }),
      );
    }

    case InteractionType.enums.ModalSubmit: {
      const modalInteraction: ModalSubmitInteraction = interaction;
      const rawCustomId = modalInteraction.data.customId;

      return decodeCustomId(rawCustomId).pipe(
        Effect.flatMap((decoded) => {
          const matched = registry.findAction(decoded.routeKey);

          if (Option.isNone(matched)) {
            return Effect.fail(new RouteNotFoundError({ routeKey: decoded.routeKey }));
          }

          const route = matched.value;

          const invocation = Invocation.ModalInvocation({
            interaction: modalInteraction,
            routeKey: decoded.routeKey,
            ...invocationInstallMetadata(modalInteraction),
            customId: rawCustomId,
            rawParams: decoded.params,
          });

          return Effect.succeed({
            routeKey: decoded.routeKey,
            trigger: "modal",
            allowUpdate: Option.isSome(Option.fromUndefinedOr(modalInteraction.message)),
            invocation,
            preAckMiddleware: route.preAckMiddleware,
            resolveAckPolicy: route.resolveAckPolicy,
            execute: (responders) => route.execute(invocation, decoded.params, responders),
          });
        }),
      );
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
  Option.flatMap(options, (items) => {
    for (const option of items) {
      if (
        (option.type === ApplicationCommandOptionType.enums.String ||
          option.type === ApplicationCommandOptionType.enums.Integer ||
          option.type === ApplicationCommandOptionType.enums.Number) &&
        option.focused === true
      ) {
        return Option.some({ name: option.name, value: option.value });
      }
    }

    return Option.none();
  });

const sanitizeAutocompleteChoices = (
  choices: ReadonlyArray<ApplicationCommandOptionChoice>,
  routeKey: string,
): Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>> => {
  const valid: Array<ApplicationCommandOptionChoice> = [];

  for (const choice of choices) {
    if (choice.name.trim().length === 0) {
      continue;
    }

    if (Predicate.isNumber(choice.value) && !Number.isFinite(choice.value)) {
      continue;
    }

    const truncatedName = choice.name.slice(0, MAX_AUTOCOMPLETE_TEXT_LENGTH);

    const truncatedValue = Predicate.isString(choice.value)
      ? choice.value.slice(0, MAX_AUTOCOMPLETE_TEXT_LENGTH)
      : choice.value;

    valid.push(
      Option.match(Option.fromNullishOr(choice.nameLocalizations), {
        onNone: () => ({ name: truncatedName, value: truncatedValue }),
        onSome: (nameLocalizations) => ({
          name: truncatedName,
          nameLocalizations,
          value: truncatedValue,
        }),
      }),
    );
  }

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
            autocompleteMiddleware: leaf.autocompleteMiddleware,
            executeAutocomplete,
          })),
      ),
    );
  }

  return Option.flatMap(registry.findCommand("slash", commandName), (route) =>
    Option.map(route.executeAutocomplete, (executeAutocomplete) => ({
      routeKey: `slash:${commandName}`,
      autocompleteMiddleware: route.autocompleteMiddleware,
      executeAutocomplete,
    })),
  );
};

const dispatchAutocomplete = <E, R>(
  registry: RouteRegistry<E, R>,
  interaction: ApplicationCommandAutocompleteInteraction,
  timeoutMs: number,
): Effect.Effect<InteractionDispatchResult<E | LifecycleError, R>, never, R> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const data = interaction.data;
    const subcommandPath = extractSubcommandPath(Option.fromUndefinedOr(data.options));
    const matched = resolveAutocompleteRoute(registry, data.name, subcommandPath);
    const focusedOption = extractFocusedOption(subcommandPath.leafOptions);

    if (Option.isNone(matched) || Option.isNone(focusedOption)) {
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
      ...invocationInstallMetadata(interaction),
      options: slashOptions,
    });

    const choicesRef = yield* Ref.make<ReadonlyArray<ApplicationCommandOptionChoice>>([]);

    const terminal: Effect.Effect<void, E, R> = route.executeAutocomplete(invocation).pipe(
      Effect.flatMap((choices) => Ref.set(choicesRef, choices)),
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
      Effect.catchCause((cause) =>
        Effect.logWarning("Autocomplete handler failed", cause).pipe(
          Effect.as(Option.none<void>()),
        ),
      ),
      withCorrelation(correlation),
      Effect.withSpan("conducord.autocomplete", {
        attributes: {
          route_key: route.routeKey,
          focused_option: focused.name,
        },
      }),
    );

    const endedAt = yield* Clock.currentTimeMillis;

    yield* Effect.all([
      Metric.update(ConducordMetrics.interactionsTotal, 1),
      Metric.update(ConducordMetrics.interactionDurationMs, endedAt - startedAt),
    ]).pipe(Effect.asVoid);

    if (Option.isNone(completed)) {
      return {
        body: InteractionResponse.autocomplete([]),
        followup: Option.none(),
      };
    }

    const rawChoices = yield* Ref.get(choicesRef);
    const sanitized = yield* sanitizeAutocompleteChoices(rawChoices, route.routeKey);

    return {
      body: InteractionResponse.autocomplete(sanitized),
      followup: Option.none(),
    };
  });

interface PreAckOutcome {
  readonly policy: AckPolicy;
  readonly capturedContext: Context.Context<never>;
}

export const InteractionDispatcher = {
  make: <E = never, R = never>(
    registry: RouteRegistry<E, R>,
    options: DispatcherOptions<E> = {},
  ): EffecordInteractionDispatcher<E | LifecycleError, R> => {
    const onError = Option.fromUndefinedOr(options.onError);
    const configuredAdapter = Option.fromUndefinedOr(options.followupAdapter);

    const autocompleteTimeoutMs = Option.getOrElse(
      Option.fromUndefinedOr(options.autocompleteTimeoutMs),
      () => DEFAULT_AUTOCOMPLETE_TIMEOUT_MS,
    );

    const dispatchWithFollowup = (
      interaction: Interaction,
    ): Effect.Effect<InteractionDispatchResult<E | LifecycleError, R>, E | LifecycleError, R> => {
      if (interaction.type === InteractionType.enums.ApplicationCommandAutocomplete) {
        return dispatchAutocomplete(registry, interaction, autocompleteTimeoutMs);
      }

      return Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;
        const resolved = yield* resolveInteractionRoute(registry, interaction);
        const correlation = correlationFieldsFor(interaction, resolved.routeKey);
        const maybeRest = yield* Effect.serviceOption(DiscordRest);

        const effectiveAdapter = Option.orElse(configuredAdapter, () =>
          Option.map(
            maybeRest,
            (rest) => (target: Interaction) => makeRestFollowupAdapter(target, rest),
          ),
        );

        const deferredResponders = makeDeferredResponders(interaction, effectiveAdapter);
        const responseRef = yield* Ref.make<Option.Option<InitialResponsePayload>>(Option.none());
        const preAckOutcomeRef = yield* Ref.make<Option.Option<PreAckOutcome>>(Option.none());

        const phase1Terminal: Effect.Effect<void, E | LifecycleError, R> = Effect.gen(function* () {
          const capturedContext = yield* Effect.context<never>();
          const policy = yield* resolved.resolveAckPolicy(resolved.invocation);

          yield* Ref.set(preAckOutcomeRef, Option.some({ policy, capturedContext }));

          if (policy === "Immediate") {
            const initialResponders = makeInitialResponders(
              responseRef,
              resolved.trigger,
              resolved.allowUpdate,
            );

            const respondersLayer = Layer.mergeAll(
              Layer.succeed(InitialResponder, initialResponders.initial),
              Layer.succeed(UpdateResponder, initialResponders.update),
              Layer.succeed(DeferredResponder, unsupportedDeferredEdit(resolved.trigger)),
              Layer.succeed(FollowupResponder, deferredResponders.followup),
            );

            yield* resolved.execute(respondersLayer).pipe(
              Effect.withSpan("conducord.handler", {
                attributes: { route_key: resolved.routeKey },
              }),
            );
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

        const fallbackResponse = yield* preAckExecution.pipe(
          Effect.as<Option.Option<InitialResponsePayload>>(Option.none()),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              const traceId = yield* currentTraceId;

              yield* Effect.logError("Immediate interaction handler failed", cause);

              const fallbackMessage = formatFallbackError(onError, {
                cause,
                traceId,
                interaction,
                routeKey: Option.some(resolved.routeKey),
                invocation: Option.some(resolved.invocation),
              });

              return Option.some(toEphemeralResponsePayload(fallbackMessage));
            }),
          ),
          withCorrelation(correlation),
          Effect.withSpan("conducord.interaction", {
            attributes: {
              route_key: resolved.routeKey,
            },
          }),
        );

        const recordImmediateMetrics = Clock.currentTimeMillis.pipe(
          Effect.flatMap((endedAt) =>
            Effect.all([
              Metric.update(ConducordMetrics.interactionsTotal, 1),
              Metric.update(ConducordMetrics.interactionDurationMs, endedAt - startedAt),
            ]).pipe(Effect.asVoid),
          ),
        );

        if (Option.isSome(fallbackResponse)) {
          yield* recordImmediateMetrics;

          return toImmediateDispatchResult(fallbackResponse.value);
        }

        const outcome = yield* Ref.get(preAckOutcomeRef);

        if (Option.isNone(outcome)) {
          return yield* new AckPolicyViolationError({
            trigger: resolved.trigger,
            policy: "Immediate",
            reason:
              "Pre-ACK middleware completed without calling next or failing with a typed error.",
          });
        }

        const { policy, capturedContext } = outcome.value;

        if (policy === "Immediate") {
          yield* recordImmediateMetrics;

          const captured = yield* Ref.get(responseRef);

          if (Option.isNone(captured)) {
            return yield* new AckPolicyViolationError({
              trigger: resolved.trigger,
              policy: "Immediate",
              reason: "Immediate handler completed without sending a reply, update, or modal.",
            });
          }

          return toImmediateDispatchResult(captured.value);
        }

        const ackBody = yield* ackBodyForPolicy(policy, resolved.trigger, resolved.allowUpdate);
        const blockedInitial = unsupportedInitialResponders(resolved.trigger, policy);

        const phase2RespondersLayer = Layer.mergeAll(
          Layer.succeed(InitialResponder, blockedInitial.initial),
          Layer.succeed(UpdateResponder, blockedInitial.update),
          Layer.succeed(DeferredResponder, deferredResponders.deferred),
          Layer.succeed(FollowupResponder, deferredResponders.followup),
        );

        const phase2ContextLayer = Layer.succeedContext(capturedContext);

        const phase2Terminal = (): Effect.Effect<void, E | LifecycleError, R> =>
          resolved.execute(phase2RespondersLayer).pipe(
            Effect.provide(phase2ContextLayer),
            Effect.withSpan("conducord.handler", {
              attributes: { route_key: resolved.routeKey },
            }),
          );

        const phase2Effect: Effect.Effect<void, never, R> = Effect.gen(function* () {
          const phase2Start = yield* Clock.currentTimeMillis;

          yield* phase2Terminal().pipe(
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                const traceId = yield* currentTraceId;

                yield* Effect.logError("Deferred interaction handler failed", cause);

                const fallbackMessage = formatFallbackError(onError, {
                  cause,
                  traceId,
                  interaction,
                  routeKey: Option.some(resolved.routeKey),
                  invocation: Option.some(resolved.invocation),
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
        }).pipe(
          withCorrelation(correlation),
          Effect.withSpan("conducord.interaction", {
            attributes: {
              route_key: resolved.routeKey,
              ack_policy: policy,
            },
          }),
        );

        return {
          body: ackBody,
          followup: Option.some(phase2Effect),
        };
      });
    };

    return {
      dispatch: (interaction) =>
        dispatchWithFollowup(interaction).pipe(Effect.map((result) => result.body)),
      dispatchWithFollowup,
    };
  },
} as const;
