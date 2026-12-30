import { Cause, Effect, Layer, Option, Predicate, Schema } from "effect";
import type { FollowupEditInput, FollowupSendInput } from "effecord/interactions";
import {
  ApplicationCommandAutocompleteInteraction as ApplicationCommandAutocompleteInteractionSchema,
  ApplicationCommandInteraction as ApplicationCommandInteractionSchema,
  ApplicationCommandOptionType,
  ApplicationCommandType,
  type ApplicationCommandAutocompleteInteraction,
  type ApplicationCommandInteraction,
  type ApplicationCommandOptionChoice,
  type Interaction,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
} from "effecord/model/interaction";
import { Message as MessageSchema, type Message, type MessageId } from "effecord/model/message";
import type { CreateInteractionResponseBody } from "effecord/rest";
import {
  ActionKind,
  selectKindComponentType,
  type ActionRouteDefinition,
  type ModalActionRouteDefinition,
} from "#bot/action";
import type {
  CommandGroupRouteDefinition,
  CommandRouteDefinition,
  UnboundCommandRouteDefinition,
} from "#bot/command";
import {
  InteractionDispatcher,
  type DispatcherOptions,
  type ErrorFormatter,
  type FollowupAdapter,
  type InitialResponsePayload,
  type LifecycleError,
} from "#bot/lifecycle";
import type {
  DisallowRespondersInMiddleware,
  MiddlewareInput,
  MiddlewareInputError,
  MiddlewareInputRequirements,
} from "#bot/middleware";
import type { ModalFieldsInput } from "#bot/modal-field";
import type { AckPolicy, AnyBotRouteElement } from "#bot/primitives";
import type { AllowedMentionsPolicy } from "#bot/responders";
import { encodeCustomId } from "#custom-id/codec";
import {
  TelemetrySink,
  type TelemetryBufferSlot,
  type TelemetryEvent,
  type TelemetryOutcome,
  type TelemetrySinkService,
} from "#observability";
import { RouteRegistry } from "#registry";
import {
  ContextMenuTarget,
  TestFixtures,
  TestInvocationBaseSchema,
  type TestInvocationBaseOptions,
} from "#testing/fixtures";
import type { TestSlashInvocationOptions } from "#testing/invocation";

export type CapturedInteractionOutcome = "succeeded" | "guard_denied" | "rate_limited" | "failed";

export type InteractionModalCallbackData = Extract<
  CreateInteractionResponseBody,
  { readonly type: 9 }
>["data"];

export interface CapturedInteractionResult {
  readonly ack: InitialResponsePayload;
  readonly ackPolicy: AckPolicy;
  readonly edits: ReadonlyArray<FollowupEditInput>;
  readonly followups: ReadonlyArray<FollowupSendInput>;
  readonly deletedReply: boolean;
  readonly modal: Option.Option<InteractionModalCallbackData>;
  readonly outcome: CapturedInteractionOutcome;
}

export type TestModalFieldsInput = Readonly<Record<string, string>>;

type SlashOptionEntry = {
  readonly name: string;
  readonly type: number;
  readonly value: string | number | boolean;
  readonly focused?: boolean;
};

type ExecutableCommandRoute<E, R, AckR, AutoR> =
  | CommandRouteDefinition<E, R, AckR, "leaf" | "top-level", AutoR>
  | CommandGroupRouteDefinition<E, R, AckR, AutoR>
  | UnboundCommandRouteDefinition<E, R, AckR, "leaf" | "top-level", AutoR>;

export interface TestCommandExecuteOptions<
  E,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Propagate extends boolean = false,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
> {
  readonly name?: string | undefined;
  readonly invocation?: TestSlashInvocationOptions | undefined;
  readonly subcommandGroup?: string | undefined;
  readonly subcommand?: string | undefined;
  readonly options?: Readonly<Record<string, string | number | boolean>> | undefined;
  readonly targetId?: string | undefined;
  readonly layer?: Layer.Layer<LayerOut, LayerE, never> | undefined;
  readonly middleware?: (Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>) | undefined;
  readonly onError?: ErrorFormatter<E | MiddlewareInputError<Mws>, ErrR> | undefined;
  readonly defaultAllowedMentions?: AllowedMentionsPolicy | undefined;
  readonly propagateErrors?: Propagate | undefined;
}

export interface TestCommandAutocompleteOptions<
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
> {
  readonly name?: string | undefined;
  readonly invocation?: TestInvocationBaseOptions | undefined;
  readonly subcommandGroup?: string | undefined;
  readonly subcommand?: string | undefined;
  readonly focusedOptionName: string;
  readonly focusedOptionValue?: string | number | undefined;
  readonly options?: Readonly<Record<string, string | number | boolean>> | undefined;
  readonly layer?: Layer.Layer<LayerOut, LayerE, never> | undefined;
  readonly middleware?: (Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>) | undefined;
}

export interface TestActionExecuteOptions<
  E,
  Params extends readonly unknown[],
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Propagate extends boolean = false,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
> {
  readonly params?: Params | undefined;
  readonly invocation?: TestInvocationBaseOptions | undefined;
  readonly values?: ReadonlyArray<string> | undefined;
  readonly fields?: TestModalFieldsInput | undefined;
  readonly layer?: Layer.Layer<LayerOut, LayerE, never> | undefined;
  readonly middleware?: (Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>) | undefined;
  readonly onError?: ErrorFormatter<E | MiddlewareInputError<Mws>, ErrR> | undefined;
  readonly defaultAllowedMentions?: AllowedMentionsPolicy | undefined;
  readonly propagateErrors?: Propagate | undefined;
}

const decodeBase = Schema.decodeUnknownSync(TestInvocationBaseSchema);
const decodeMessage = Schema.decodeUnknownSync(MessageSchema);
const decodeSlashInteraction = Schema.decodeUnknownSync(ApplicationCommandInteractionSchema);
const encodeSlashInteraction = Schema.encodeSync(ApplicationCommandInteractionSchema);

const decodeAutoInteraction = Schema.decodeUnknownSync(
  ApplicationCommandAutocompleteInteractionSchema,
);

const encodeAutoInteraction = Schema.encodeSync(ApplicationCommandAutocompleteInteractionSchema);

const syntheticMessage = (index: number): Message =>
  decodeMessage({
    id: String(900000000000000000n + BigInt(index)),
    channel_id: "300000000000000001",
    author: {
      id: "100000000000000001",
      username: "conducord-test",
      discriminator: "0",
      global_name: null,
      avatar: null,
    },
    content: "",
    timestamp: "2026-01-01T00:00:00.000Z",
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: 0,
  });

const makeRecordingFollowupAdapter = () => {
  const edits: Array<FollowupEditInput> = [];
  const followups: Array<FollowupSendInput> = [];
  let deletedReply = false;
  let counter = 1;

  const adapter: FollowupAdapter = {
    editReply: (payload) =>
      Effect.sync(() => {
        edits.push(payload);

        return syntheticMessage(counter++);
      }),
    deleteReply: Effect.sync(() => {
      deletedReply = true;
    }),
    getOriginal: () => Effect.sync(() => syntheticMessage(0)),
    followup: (payload) =>
      Effect.sync(() => {
        followups.push(payload);

        return syntheticMessage(counter++);
      }),
    editFollowup: (_messageId: MessageId, payload) =>
      Effect.sync(() => {
        edits.push(payload);

        return syntheticMessage(counter++);
      }),
    deleteFollowup: () => Effect.void,
    getFollowup: () => Effect.sync(() => syntheticMessage(0)),
  };

  return {
    adapter,
    snapshot: () => ({
      edits,
      followups,
      deletedReply,
    }),
  };
};

const mapTelemetryOutcome = (
  outcome: TelemetryOutcome,
  guardCode: Option.Option<string>,
): CapturedInteractionOutcome => {
  switch (outcome) {
    case "succeeded":
      return "succeeded";
    case "rejected":
      return Option.exists(guardCode, (code) => code === "RATE_LIMITED")
        ? "rate_limited"
        : "guard_denied";
    case "failed":
    case "interrupted":
      return "failed";
  }
};

const makeRecordingTelemetrySink = () => {
  let lastOutcome: CapturedInteractionOutcome = "succeeded";

  const sink: TelemetrySinkService = {
    emit: (event: TelemetryEvent) =>
      Effect.sync(() => {
        if (Predicate.isTagged(event, "InteractionCompleted")) {
          lastOutcome = mapTelemetryOutcome(event.outcome, event.guardCode);
        }
      }),
    withInvocationBuffer: (run) => {
      const slot: TelemetryBufferSlot = {
        flush: Effect.void,
        hasPendingFlush: false,
      };

      return run(slot);
    },
  };

  return {
    layer: Layer.succeed(TelemetrySink, sink),
    getOutcome: () => lastOutcome,
  };
};

const extractResponseBody = (ack: InitialResponsePayload): CreateInteractionResponseBody =>
  "body" in ack ? ack.body : ack;

const deriveAckPolicy = (ack: InitialResponsePayload): AckPolicy => {
  const body = extractResponseBody(ack);

  if (body.type === 5) {
    const flags = Number(body.data?.flags ?? 0);

    return (flags & 64) !== 0 ? "DeferEphemeral" : "Defer";
  }

  if (body.type === 6) {
    return "DeferUpdate";
  }

  return "Immediate";
};

const deriveModalData = (
  ack: InitialResponsePayload,
): Option.Option<InteractionModalCallbackData> => {
  const body = extractResponseBody(ack);

  return body.type === 9 ? Option.some(body.data) : Option.none();
};

const optionValueEntry = (
  name: string,
  value: string | number | boolean,
  focused?: boolean,
): SlashOptionEntry => {
  const baseEntry: SlashOptionEntry = Predicate.isBoolean(value)
    ? {
        name,
        type: ApplicationCommandOptionType.enums.Boolean,
        value,
      }
    : Predicate.isNumber(value)
      ? {
          name,
          type: Number.isInteger(value)
            ? ApplicationCommandOptionType.enums.Integer
            : ApplicationCommandOptionType.enums.Number,
          value,
        }
      : {
          name,
          type: ApplicationCommandOptionType.enums.String,
          value,
        };

  if (focused === true) {
    return {
      ...baseEntry,
      focused: true,
    };
  }

  return baseEntry;
};

const wrapNestedOptions = (
  subcommandGroup: string | undefined,
  subcommand: string | undefined,
  leafOptions: ReadonlyArray<SlashOptionEntry>,
): ReadonlyArray<unknown> => {
  if (Predicate.isNotUndefined(subcommandGroup) && Predicate.isNotUndefined(subcommand)) {
    return [
      {
        name: subcommandGroup,
        type: ApplicationCommandOptionType.enums.SubCommandGroup,
        options: [
          {
            name: subcommand,
            type: ApplicationCommandOptionType.enums.SubCommand,
            options: leafOptions,
          },
        ],
      },
    ];
  }

  if (Predicate.isNotUndefined(subcommand)) {
    return [
      {
        name: subcommand,
        type: ApplicationCommandOptionType.enums.SubCommand,
        options: leafOptions,
      },
    ];
  }

  return leafOptions;
};

const buildCommandInteraction = (
  command: {
    readonly kind: string;
    readonly name: string;
    readonly triggers?: ReadonlyArray<string>;
  },
  options: {
    readonly invocation?: TestSlashInvocationOptions | undefined;
    readonly subcommandGroup?: string | undefined;
    readonly subcommand?: string | undefined;
    readonly options?: Readonly<Record<string, string | number | boolean>> | undefined;
    readonly targetId?: string | undefined;
  },
): ApplicationCommandInteraction => {
  const base = decodeBase(options.invocation ?? {});
  const triggers = command.triggers ?? [];

  if (triggers.includes("user-menu") && !triggers.includes("slash")) {
    return TestFixtures.buildContextMenuInteraction(
      command.name,
      ContextMenuTarget.User({ targetId: options.targetId ?? "700000000000000001" }),
      base,
    );
  }

  if (triggers.includes("message-menu") && !triggers.includes("slash")) {
    return TestFixtures.buildContextMenuInteraction(
      command.name,
      ContextMenuTarget.Message({ targetId: options.targetId ?? "700000000000000001" }),
      base,
    );
  }

  const baseInteraction = TestFixtures.buildSlashInteraction(command.name, base);
  const subcommandGroup = options.subcommandGroup ?? options.invocation?.subcommandGroup;
  const subcommand = options.subcommand ?? options.invocation?.subcommand;
  const leafOptions: Array<SlashOptionEntry> = [];

  if (Predicate.isNotUndefined(options.options)) {
    for (const [key, value] of Object.entries(options.options)) {
      leafOptions.push(optionValueEntry(key, value));
    }
  }

  const nestedOptions = wrapNestedOptions(subcommandGroup, subcommand, leafOptions);

  if (nestedOptions.length === 0) {
    return baseInteraction;
  }

  const encoded = encodeSlashInteraction(baseInteraction);

  return decodeSlashInteraction({
    ...encoded,
    data: {
      ...encoded.data,
      name: command.name,
      type: ApplicationCommandType.enums.ChatInput,
      options: nestedOptions,
    },
  });
};

const buildAutocompleteInteraction = (
  commandName: string,
  options: {
    readonly invocation?: TestInvocationBaseOptions | undefined;
    readonly subcommandGroup?: string | undefined;
    readonly subcommand?: string | undefined;
    readonly focusedOptionName: string;
    readonly focusedOptionValue?: string | number | undefined;
    readonly options?: Readonly<Record<string, string | number | boolean>> | undefined;
  },
): ApplicationCommandAutocompleteInteraction => {
  const base = decodeBase(options.invocation ?? {});
  const baseInteraction = TestFixtures.buildAutocompleteInteraction(commandName, base);
  const leafOptions: Array<SlashOptionEntry> = [];

  if (Predicate.isNotUndefined(options.options)) {
    for (const [key, value] of Object.entries(options.options)) {
      if (key !== options.focusedOptionName) {
        leafOptions.push(optionValueEntry(key, value));
      }
    }
  }

  leafOptions.push(
    optionValueEntry(options.focusedOptionName, options.focusedOptionValue ?? "", true),
  );

  const nestedOptions = wrapNestedOptions(options.subcommandGroup, options.subcommand, leafOptions);
  const encoded = encodeAutoInteraction(baseInteraction);

  return decodeAutoInteraction({
    ...encoded,
    data: {
      ...encoded.data,
      name: commandName,
      type: ApplicationCommandType.enums.ChatInput,
      options: nestedOptions,
    },
  });
};

const normalizeCommand = <E, R, AckR, AutoR>(
  command: ExecutableCommandRoute<E, R, AckR, AutoR>,
  fallbackName: string,
):
  | CommandRouteDefinition<E, R, AckR, "leaf" | "top-level", AutoR>
  | CommandGroupRouteDefinition<E, R, AckR, AutoR> => {
  if (command.kind === "UnboundCommandRoute") {
    return command.bind(fallbackName);
  }

  return command;
};

const buildDispatcherOptions = <E, ErrR>(
  followupAdapter: () => FollowupAdapter,
  onError: ErrorFormatter<E, ErrR> | undefined,
  defaultAllowedMentions: AllowedMentionsPolicy | undefined,
): DispatcherOptions<E, ErrR> => {
  if (Predicate.isNotUndefined(onError) && Predicate.isNotUndefined(defaultAllowedMentions)) {
    return {
      followupAdapter,
      onError,
      defaultAllowedMentions,
    };
  }

  if (Predicate.isNotUndefined(onError)) {
    return {
      followupAdapter,
      onError,
    };
  }

  if (Predicate.isNotUndefined(defaultAllowedMentions)) {
    return {
      followupAdapter,
      defaultAllowedMentions,
    };
  }

  return {
    followupAdapter,
  };
};

const buildSingleRouteRegistry = <
  Route extends AnyBotRouteElement,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
>(
  route: Route,
  middleware: (Mws & DisallowRespondersInMiddleware<NoInfer<Mws>>) | undefined,
) =>
  (Predicate.isNotUndefined(middleware)
    ? RouteRegistry.make<readonly [Route], MwE, MwR, Mws>([route], { middleware })
    : RouteRegistry.make<readonly [Route], MwE, MwR, Mws>([route])
  ).pipe(Effect.orDie);

const runDispatchedCore = <E, R, ErrR>(
  interactionEffect: Effect.Effect<Interaction>,
  registryEffect: Effect.Effect<RouteRegistry<E, R>>,
  options: {
    readonly onError?: ErrorFormatter<E, ErrR> | undefined;
    readonly defaultAllowedMentions?: AllowedMentionsPolicy | undefined;
    readonly propagateErrors?: boolean | undefined;
  },
  recorder: ReturnType<typeof makeRecordingFollowupAdapter>,
  telemetry: ReturnType<typeof makeRecordingTelemetrySink>,
): Effect.Effect<CapturedInteractionResult, E | LifecycleError, R | ErrR> =>
  Effect.gen(function* () {
    const interaction = yield* interactionEffect;
    const registry = yield* registryEffect;

    let capturedCause: Cause.Cause<E | LifecycleError> | undefined;
    const baseOnError = options.onError;

    const wrappedOnError: ErrorFormatter<E, ErrR> | undefined =
      options.propagateErrors === true
        ? (ctx) => {
            capturedCause = ctx.cause;

            return Predicate.isNotUndefined(baseOnError) ? baseOnError(ctx) : ctx.fallback();
          }
        : baseOnError;

    const dispatcherOptions = buildDispatcherOptions(
      () => recorder.adapter,
      wrappedOnError,
      options.defaultAllowedMentions,
    );

    const dispatcher = InteractionDispatcher.make(registry, dispatcherOptions);
    const dispatchFn = dispatcher.dispatchWithFollowup;

    const dispatched = Predicate.isNotUndefined(dispatchFn)
      ? yield* dispatchFn(interaction)
      : { body: yield* dispatcher.dispatch(interaction), followup: Option.none() };

    if (Option.isSome(dispatched.followup)) {
      const followupEffect = dispatched.followup.value;

      if (Predicate.isNotUndefined(followupEffect)) {
        yield* followupEffect;
      }
    }

    if (options.propagateErrors === true && Predicate.isNotUndefined(capturedCause)) {
      return yield* Effect.failCause(capturedCause);
    }

    const snap = recorder.snapshot();

    return {
      ack: dispatched.body,
      ackPolicy: deriveAckPolicy(dispatched.body),
      edits: snap.edits,
      followups: snap.followups,
      deletedReply: snap.deletedReply,
      modal: deriveModalData(dispatched.body),
      outcome: telemetry.getOutcome(),
    } satisfies CapturedInteractionResult;
  });

const runDispatchedInteraction = <E, R, ErrR, LayerOut, LayerE>(
  interactionEffect: Effect.Effect<Interaction>,
  registryEffect: Effect.Effect<RouteRegistry<E, R>>,
  options: {
    readonly layer?: Layer.Layer<LayerOut, LayerE, never> | undefined;
    readonly onError?: ErrorFormatter<E, ErrR> | undefined;
    readonly defaultAllowedMentions?: AllowedMentionsPolicy | undefined;
    readonly propagateErrors?: boolean | undefined;
  },
) => {
  const recorder = makeRecordingFollowupAdapter();
  const telemetry = makeRecordingTelemetrySink();

  const program = runDispatchedCore(
    interactionEffect,
    registryEffect,
    options,
    recorder,
    telemetry,
  );

  if (Predicate.isNotUndefined(options.layer)) {
    const mergedLayer = Layer.merge(telemetry.layer, options.layer);

    if (options.propagateErrors === true) {
      return program.pipe(Effect.provide(mergedLayer));
    }

    return program.pipe(Effect.orDie, Effect.provide(mergedLayer));
  }

  if (options.propagateErrors === true) {
    return program.pipe(Effect.provide(telemetry.layer));
  }

  return program.pipe(Effect.orDie, Effect.provide(telemetry.layer));
};

function executeCommand<
  E,
  R,
  AckR = never,
  AutoR = never,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  command: ExecutableCommandRoute<E, R, AckR, AutoR>,
  options: TestCommandExecuteOptions<E, LayerOut, LayerE, MwE, MwR, ErrR, true, Mws>,
): Effect.Effect<
  CapturedInteractionResult,
  E | MiddlewareInputError<Mws> | LifecycleError | LayerE,
  Exclude<R | AckR | AutoR | MiddlewareInputRequirements<Mws> | ErrR, LayerOut>
>;
function executeCommand<
  E,
  R,
  AckR = never,
  AutoR = never,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  command: ExecutableCommandRoute<E, R, AckR, AutoR>,
  options?: TestCommandExecuteOptions<E, LayerOut, LayerE, MwE, MwR, ErrR, false, Mws>,
): Effect.Effect<
  CapturedInteractionResult,
  LayerE,
  Exclude<R | AckR | AutoR | MiddlewareInputRequirements<Mws> | ErrR, LayerOut>
>;
function executeCommand<
  E,
  R,
  AckR = never,
  AutoR = never,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Propagate extends boolean = false,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  command: ExecutableCommandRoute<E, R, AckR, AutoR>,
  options?: TestCommandExecuteOptions<E, LayerOut, LayerE, MwE, MwR, ErrR, Propagate, Mws>,
) {
  const normalized = normalizeCommand(
    command,
    options?.name ?? options?.invocation?.commandName ?? "test",
  );

  const commandDescriptor =
    normalized.kind === "CommandRoute"
      ? {
          kind: normalized.kind,
          name: normalized.name,
          triggers: normalized.triggers,
        }
      : {
          kind: normalized.kind,
          name: normalized.name,
        };

  const interaction = buildCommandInteraction(commandDescriptor, options ?? {});

  const registryEffect = buildSingleRouteRegistry<typeof normalized, MwE, MwR, Mws>(
    normalized,
    options?.middleware,
  );

  return runDispatchedInteraction(Effect.succeed(interaction), registryEffect, {
    layer: options?.layer,
    onError: options?.onError,
    defaultAllowedMentions: options?.defaultAllowedMentions,
    propagateErrors: options?.propagateErrors,
  });
}

function executeAutocomplete<
  E,
  R,
  AckR = never,
  AutoR = never,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  command: ExecutableCommandRoute<E, R, AckR, AutoR>,
  options: TestCommandAutocompleteOptions<LayerOut, LayerE, MwE, MwR, Mws>,
): Effect.Effect<
  ReadonlyArray<ApplicationCommandOptionChoice>,
  LayerE,
  Exclude<R | AckR | AutoR | MiddlewareInputRequirements<Mws>, LayerOut>
>;
function executeAutocomplete<
  E,
  R,
  AckR = never,
  AutoR = never,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  command: ExecutableCommandRoute<E, R, AckR, AutoR>,
  options: TestCommandAutocompleteOptions<LayerOut, LayerE, MwE, MwR, Mws>,
) {
  const normalized = normalizeCommand(command, options.name ?? "test");
  const interaction = buildAutocompleteInteraction(normalized.name, options);

  const registryEffect = buildSingleRouteRegistry<typeof normalized, MwE, MwR, Mws>(
    normalized,
    options.middleware,
  );

  const program = Effect.gen(function* () {
    const registry = yield* registryEffect;
    const dispatcher = InteractionDispatcher.make(registry);
    const response = yield* dispatcher.dispatch(interaction).pipe(Effect.orDie);
    const body = extractResponseBody(response);

    if (body.type === 8) {
      return body.data.choices;
    }

    const emptyChoices: ReadonlyArray<ApplicationCommandOptionChoice> = [];

    return emptyChoices;
  });

  if (Predicate.isNotUndefined(options.layer)) {
    return program.pipe(Effect.provide(options.layer));
  }

  return program;
}

function executeAction<
  E,
  R,
  Params extends readonly unknown[],
  AckR = never,
  Fields extends ModalFieldsInput = ModalFieldsInput,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  action: ModalActionRouteDefinition<E, R, Params, AckR, Fields>,
  options: TestActionExecuteOptions<E, Params, LayerOut, LayerE, MwE, MwR, ErrR, true, Mws>,
): Effect.Effect<
  CapturedInteractionResult,
  E | MiddlewareInputError<Mws> | LifecycleError | LayerE,
  Exclude<R | AckR | MiddlewareInputRequirements<Mws> | ErrR, LayerOut>
>;
function executeAction<
  E,
  R,
  Params extends readonly unknown[],
  AckR = never,
  Fields extends ModalFieldsInput = ModalFieldsInput,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  action: ModalActionRouteDefinition<E, R, Params, AckR, Fields>,
  options?: TestActionExecuteOptions<E, Params, LayerOut, LayerE, MwE, MwR, ErrR, false, Mws>,
): Effect.Effect<
  CapturedInteractionResult,
  LayerE,
  Exclude<R | AckR | MiddlewareInputRequirements<Mws> | ErrR, LayerOut>
>;
function executeAction<
  E,
  R,
  Params extends readonly unknown[],
  AckR = never,
  Id extends string = string,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  action: ActionRouteDefinition<E, R, Params, AckR, Id>,
  options: TestActionExecuteOptions<E, Params, LayerOut, LayerE, MwE, MwR, ErrR, true, Mws>,
): Effect.Effect<
  CapturedInteractionResult,
  E | MiddlewareInputError<Mws> | LifecycleError | LayerE,
  Exclude<R | AckR | MiddlewareInputRequirements<Mws> | ErrR, LayerOut>
>;
function executeAction<
  E,
  R,
  Params extends readonly unknown[],
  AckR = never,
  Id extends string = string,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  action: ActionRouteDefinition<E, R, Params, AckR, Id>,
  options?: TestActionExecuteOptions<E, Params, LayerOut, LayerE, MwE, MwR, ErrR, false, Mws>,
): Effect.Effect<
  CapturedInteractionResult,
  LayerE,
  Exclude<R | AckR | MiddlewareInputRequirements<Mws> | ErrR, LayerOut>
>;
function executeAction<
  E,
  R,
  Params extends readonly unknown[],
  AckR = never,
  LayerOut = never,
  LayerE = never,
  MwE = never,
  MwR = never,
  ErrR = never,
  Propagate extends boolean = false,
  Mws extends MiddlewareInput<MwE, MwR> = readonly [],
>(
  action: ActionRouteDefinition<E, R, Params, AckR, string>,
  options?: TestActionExecuteOptions<E, Params, LayerOut, LayerE, MwE, MwR, ErrR, Propagate, Mws>,
) {
  const interactionEffect: Effect.Effect<MessageComponentInteraction | ModalSubmitInteraction> =
    Effect.gen(function* () {
      const base = decodeBase(options?.invocation ?? {});

      const customId = Predicate.isNotUndefined(options?.params)
        ? yield* action.customId(options.params)
        : yield* action.routeKey.pipe(Effect.flatMap((routeKey) => encodeCustomId(routeKey, [])));

      return ActionKind.$match(action.actionKind, {
        Button: () => TestFixtures.buildComponentInteraction(customId, 2, Option.none(), base),
        MenuItem: () => TestFixtures.buildComponentInteraction(customId, 26, Option.none(), base),
        Select: ({ kind }) =>
          TestFixtures.buildComponentInteraction(
            customId,
            selectKindComponentType(kind),
            Option.fromUndefinedOr(options?.values),
            base,
          ),
        Modal: () =>
          TestFixtures.buildModalInteraction(
            customId,
            Option.fromUndefinedOr(options?.fields),
            base,
          ),
      });
    }).pipe(Effect.orDie);

  const registryEffect = buildSingleRouteRegistry<typeof action, MwE, MwR, Mws>(
    action,
    options?.middleware,
  );

  return runDispatchedInteraction(interactionEffect, registryEffect, {
    layer: options?.layer,
    onError: options?.onError,
    defaultAllowedMentions: options?.defaultAllowedMentions,
    propagateErrors: options?.propagateErrors,
  });
}

export const TestCommand = {
  execute: executeCommand,
  autocomplete: executeAutocomplete,
} as const;

export const TestAction = {
  execute: executeAction,
} as const;
