import { Array as Arr, Data, Effect, type Layer, Match, Option, Schema } from "effect";
import { ModalFields } from "effecord/interactions";
import type { ChannelId } from "effecord/model/channel";
import type {
  MessageComponentInteraction,
  ModalSubmitInteraction,
} from "effecord/model/interaction";
import type { RoleId } from "effecord/model/role";
import type { Snowflake as SnowflakeSchema } from "effecord/model/snowflake";
import type { UserId } from "effecord/model/user";
import { Invocation } from "#bot/invocation";
import {
  partitionMiddlewareByPhase,
  runMiddlewareChain,
  type AnyMiddleware,
  type MiddlewareError,
  type MiddlewareProvides,
  type MiddlewareRequirements,
  type MiddlewareTuple,
  type PreAckMiddlewareProvides,
} from "#bot/middleware";
import {
  toAckPolicyResolver,
  type AckPolicy,
  type AckPolicyConfig,
  type AllResponders,
  type ResponderRequirementsFor,
} from "#bot/primitives";
import {
  CustomId,
  encodeCustomId,
  hashRoutePath,
  type ButtonCustomId,
  type ModalCustomId,
  type SelectCustomId,
  type SelectKind,
} from "#custom-id/codec";
import { CustomIdDecodeError, StaleInteractionError, type CustomIdOverflowError } from "#errors";

export type ActionParamValue = string | number | boolean;

export type ActionParamCodec<A extends ActionParamValue> = Schema.Codec<A, string, never, never>;

export type InferActionParams<Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>> = {
  readonly [K in keyof Params]: Params[K] extends ActionParamCodec<infer A> ? A : never;
};

export type ActionKind = Data.TaggedEnum<{
  readonly Button: {};
  readonly Modal: {};
  readonly Select: { readonly kind: SelectKind };
}>;

export const ActionKind = Data.taggedEnum<ActionKind>();

export type SelectValuesFor<Kind extends SelectKind> = Kind extends "string"
  ? ReadonlyArray<string>
  : Kind extends "user"
    ? ReadonlyArray<UserId>
    : Kind extends "role"
      ? ReadonlyArray<RoleId>
      : Kind extends "channel"
        ? ReadonlyArray<ChannelId>
        : Kind extends "mentionable"
          ? ReadonlyArray<typeof SnowflakeSchema.Type>
          : never;

export type ModalFieldHandles<Fields extends ReadonlyArray<string>> = {
  readonly [K in Fields[number]]: K;
};

export type ModalFieldValues<Fields extends ReadonlyArray<string>> = {
  readonly [K in Fields[number]]: string;
};

export type ComponentInvocationValue = Extract<
  Invocation,
  { readonly _tag: "ComponentInvocation" }
>;

export type ModalInvocationValue = Extract<Invocation, { readonly _tag: "ModalInvocation" }>;

export interface ButtonActionHandlerContext<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
> {
  readonly interaction: MessageComponentInteraction;
  readonly invocation: ComponentInvocationValue;
  readonly params: InferActionParams<Params>;
}

export interface SelectActionHandlerContext<
  Kind extends SelectKind,
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
> {
  readonly interaction: MessageComponentInteraction;
  readonly invocation: ComponentInvocationValue;
  readonly params: InferActionParams<Params>;
  readonly values: SelectValuesFor<Kind>;
}

export interface ModalActionHandlerContext<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  Fields extends ReadonlyArray<string> = readonly [],
> {
  readonly interaction: ModalSubmitInteraction;
  readonly invocation: ModalInvocationValue;
  readonly params: InferActionParams<Params>;
  readonly modalFields: ModalFields;
  readonly fields: ModalFieldValues<Fields>;
}

export interface ActionRouteDefinition<
  E = never,
  R = never,
  Params = never,
  AckR = never,
  Id extends string = string,
> {
  readonly kind: "ActionRoute";
  readonly actionKind: ActionKind;
  readonly id: Option.Option<string>;
  readonly routePath: string;
  readonly resolveAckPolicy: (invocation: Invocation) => Effect.Effect<AckPolicy, E, AckR>;
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R | AckR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly routeKey: Effect.Effect<string>;
  readonly customId: (
    params: Params,
  ) => Effect.Effect<Id, CustomIdOverflowError | CustomIdDecodeError>;
  readonly execute: (
    invocation: Invocation,
    rawParams: ReadonlyArray<string>,
    responders: Layer.Layer<AllResponders>,
  ) => Effect.Effect<void, E | CustomIdDecodeError | StaleInteractionError, R>;
}

export interface ModalActionRouteDefinition<
  E = never,
  R = never,
  Params = never,
  AckR = never,
  Fields extends ReadonlyArray<string> = readonly [],
> extends ActionRouteDefinition<E, R, Params, AckR, ModalCustomId> {
  readonly fields: ModalFieldHandles<Fields>;
}

const SELECT_COMPONENT_TYPES: Record<SelectKind, 3 | 5 | 6 | 7 | 8> = {
  string: 3,
  user: 5,
  role: 6,
  mentionable: 7,
  channel: 8,
};

export const selectKindComponentType = (kind: SelectKind): 3 | 5 | 6 | 7 | 8 =>
  SELECT_COMPONENT_TYPES[kind];

export const actionKindLabel = (actionKind: ActionKind): string =>
  Match.valueTags(actionKind, {
    Button: () => "button",
    Modal: () => "modal",
    Select: ({ kind }) => `select:${kind}`,
  });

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

function extractSelectValues<Kind extends SelectKind>(
  kind: Kind,
  interaction: MessageComponentInteraction,
  routeKey: string,
): Effect.Effect<SelectValuesFor<Kind>, StaleInteractionError>;
function extractSelectValues(
  kind: SelectKind,
  interaction: MessageComponentInteraction,
  routeKey: string,
): Effect.Effect<SelectValuesFor<SelectKind>, StaleInteractionError> {
  const data = interaction.data;

  if (kind === "string" && data.componentType === 3) {
    return Effect.succeed(data.values);
  }

  if (kind === "user" && data.componentType === 5) {
    return Effect.succeed(data.values);
  }

  if (kind === "role" && data.componentType === 6) {
    return Effect.succeed(data.values);
  }

  if (kind === "mentionable" && data.componentType === 7) {
    return Effect.succeed(data.values);
  }

  if (kind === "channel" && data.componentType === 8) {
    return Effect.succeed(data.values);
  }

  return Effect.fail(
    new StaleInteractionError({
      routeKey,
      expected: `select:${kind}`,
      actual: `componentType:${String(data.componentType)}`,
      reason: `Expected ${kind} select component interaction, received componentType ${String(data.componentType)}.`,
    }),
  );
}

function buildModalFieldHandles<const Fields extends ReadonlyArray<string>>(
  fields: Option.Option<Fields>,
): ModalFieldHandles<Fields>;
function buildModalFieldHandles(
  fields: Option.Option<ReadonlyArray<string>>,
): ModalFieldHandles<ReadonlyArray<string>> {
  const entries = Option.match(fields, {
    onNone: (): ReadonlyArray<readonly [string, string]> => [],
    onSome: (keys) => keys.map((key) => [key, key] as const),
  });

  return Object.fromEntries(entries);
}

function extractDeclaredModalFields<const Fields extends ReadonlyArray<string>>(
  declared: Option.Option<Fields>,
  modalFields: ModalFields,
  routeKey: string,
): Effect.Effect<ModalFieldValues<Fields>, StaleInteractionError>;
function extractDeclaredModalFields(
  declared: Option.Option<ReadonlyArray<string>>,
  modalFields: ModalFields,
  routeKey: string,
): Effect.Effect<Record<string, string>, StaleInteractionError> {
  return Effect.suspend(() => {
    const result: Record<string, string> = {};

    if (Option.isSome(declared)) {
      for (const key of declared.value) {
        const value = modalFields.getText(key);

        if (Option.isNone(value)) {
          return Effect.fail(
            new StaleInteractionError({
              routeKey,
              expected: `modal:field:${key}`,
              actual: "missing_or_non_text_field",
              reason: `Expected text input field "${key}" in modal submission.`,
            }),
          );
        }

        result[key] = value.value;
      }
    }

    return Effect.succeed(result);
  });
}

export interface ButtonActionMakeOptions<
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
  readonly handler: (context: ButtonActionHandlerContext<Params>) => Effect.Effect<void, E, R>;
}

export interface SelectActionMakeOptions<
  Kind extends SelectKind,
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
  readonly kind: Kind;
  readonly params?: Params;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly handler: (
    context: SelectActionHandlerContext<Kind, Params>,
  ) => Effect.Effect<void, E, R>;
}

export interface ModalActionMakeOptions<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Fields extends ReadonlyArray<string>,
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
  readonly fields?: Fields;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly handler: (
    context: ModalActionHandlerContext<Params, Fields>,
  ) => Effect.Effect<void, E, R>;
}

function makeButtonAction<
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
  config: ButtonActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): ActionRouteDefinition<
  E | AckE | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >,
  InferActionParams<Params>,
  Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>,
  ButtonCustomId
>;
function makeButtonAction<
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
  config: ButtonActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): ActionRouteDefinition<
  E | AckE | MwE,
  Exclude<R | MwR, AllResponders>,
  InferActionParams<Params>,
  AckR,
  ButtonCustomId
> {
  const id = Option.fromUndefinedOr(config.id);

  const routePath = Option.getOrElse(
    Option.orElse(Option.fromUndefinedOr(config.routePath), () => id),
    () => "action/button/anonymous",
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

  const customId = (
    params: InferActionParams<Params>,
  ): Effect.Effect<ButtonCustomId, CustomIdOverflowError | CustomIdDecodeError> =>
    Effect.gen(function* () {
      const resolvedKey = yield* routeKey;
      const encodedParams = yield* encodeActionParams<Params>(paramCodecs, params);
      const raw = yield* encodeCustomId(resolvedKey, encodedParams);

      return CustomId.unsafeButton(raw);
    });

  const execute = (
    invocation: Invocation,
    rawParams: ReadonlyArray<string>,
    responders: Layer.Layer<AllResponders>,
  ): Effect.Effect<
    void,
    E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
    Exclude<R | MwR, AllResponders>
  > => {
    const terminal = Effect.gen(function* () {
      if (
        !Invocation.$is("ComponentInvocation")(invocation) ||
        invocation.interaction.data.componentType !== 2
      ) {
        return yield* new StaleInteractionError({
          routeKey: invocation.routeKey,
          expected: "button",
          actual: invocation._tag,
          reason: "Expected button component interaction.",
        });
      }

      const decoded = yield* decodeActionParams<Params>(paramCodecs, rawParams);

      return yield* config.handler({
        interaction: invocation.interaction,
        invocation,
        params: decoded,
      });
    });

    if (partitioned.postAck.length === 0) {
      return Effect.provide(terminal, responders);
    }

    return Effect.provide(
      runMiddlewareChain<
        Invocation,
        E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
        R | MwR
      >(partitioned.postAck, invocation, terminal),
      responders,
    );
  };

  return {
    kind: "ActionRoute",
    actionKind: ActionKind.Button(),
    id,
    routePath,
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    routeKey,
    customId,
    execute,
  };
}

function makeSelectAction<
  const Kind extends SelectKind,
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
  config: SelectActionMakeOptions<Kind, Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): ActionRouteDefinition<
  E | AckE | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >,
  InferActionParams<Params>,
  Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>,
  SelectCustomId<Kind>
>;
function makeSelectAction<
  const Kind extends SelectKind,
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
  config: SelectActionMakeOptions<Kind, Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): ActionRouteDefinition<
  E | AckE | MwE,
  Exclude<R | MwR, AllResponders>,
  InferActionParams<Params>,
  AckR,
  SelectCustomId<Kind>
> {
  const id = Option.fromUndefinedOr(config.id);

  const routePath = Option.getOrElse(
    Option.orElse(Option.fromUndefinedOr(config.routePath), () => id),
    () => `action/select/${config.kind}/anonymous`,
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

  const customId = (
    params: InferActionParams<Params>,
  ): Effect.Effect<SelectCustomId<Kind>, CustomIdOverflowError | CustomIdDecodeError> =>
    Effect.gen(function* () {
      const resolvedKey = yield* routeKey;
      const encodedParams = yield* encodeActionParams<Params>(paramCodecs, params);
      const raw = yield* encodeCustomId(resolvedKey, encodedParams);

      return CustomId.unsafeSelect<Kind>(raw);
    });

  const execute = (
    invocation: Invocation,
    rawParams: ReadonlyArray<string>,
    responders: Layer.Layer<AllResponders>,
  ): Effect.Effect<
    void,
    E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
    Exclude<R | MwR, AllResponders>
  > => {
    const terminal = Effect.gen(function* () {
      if (!Invocation.$is("ComponentInvocation")(invocation)) {
        return yield* new StaleInteractionError({
          routeKey: invocation.routeKey,
          expected: `select:${config.kind}`,
          actual: invocation._tag,
          reason: `Expected ${config.kind} select component interaction.`,
        });
      }

      const values = yield* extractSelectValues(
        config.kind,
        invocation.interaction,
        invocation.routeKey,
      );

      const decoded = yield* decodeActionParams<Params>(paramCodecs, rawParams);

      return yield* config.handler({
        interaction: invocation.interaction,
        invocation,
        params: decoded,
        values,
      });
    });

    if (partitioned.postAck.length === 0) {
      return Effect.provide(terminal, responders);
    }

    return Effect.provide(
      runMiddlewareChain<
        Invocation,
        E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
        R | MwR
      >(partitioned.postAck, invocation, terminal),
      responders,
    );
  };

  return {
    kind: "ActionRoute",
    actionKind: ActionKind.Select({ kind: config.kind }),
    id,
    routePath,
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    routeKey,
    customId,
    execute,
  };
}

function makeModalAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  const Fields extends ReadonlyArray<string> = readonly [],
  Policy extends AckPolicy = "DeferEphemeral",
  AckE = never,
  AckR = never,
  MwE = never,
  MwR = never,
  const Mws extends MiddlewareTuple<MwE, MwR> = readonly [],
  E = never,
  R = never,
>(
  config: ModalActionMakeOptions<Params, Fields, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): ModalActionRouteDefinition<
  E | AckE | MiddlewareError<Mws[number]>,
  Exclude<
    Exclude<R, MiddlewareProvides<Mws[number]>> | MiddlewareRequirements<Mws[number]>,
    ResponderRequirementsFor<Policy>
  >,
  InferActionParams<Params>,
  Exclude<AckR, PreAckMiddlewareProvides<Mws[number]>>,
  Fields
>;
function makeModalAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  const Fields extends ReadonlyArray<string>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  const Mws extends MiddlewareTuple<MwE, MwR>,
  E,
  R,
>(
  config: ModalActionMakeOptions<Params, Fields, Policy, AckE, AckR, MwE, MwR, Mws, E, R>,
): ModalActionRouteDefinition<
  E | AckE | MwE,
  Exclude<R | MwR, AllResponders>,
  InferActionParams<Params>,
  AckR,
  Fields
> {
  const id = Option.fromUndefinedOr(config.id);

  const routePath = Option.getOrElse(
    Option.orElse(Option.fromUndefinedOr(config.routePath), () => id),
    () => "action/modal/anonymous",
  );

  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "DeferEphemeral",
  );

  const paramCodecs = Option.fromUndefinedOr(config.params);
  const declaredFields = Option.fromUndefinedOr(config.fields);
  const fieldHandles = buildModalFieldHandles(declaredFields);

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = Option.getOrElse(
    Option.fromUndefinedOr(config.middleware),
    () => [],
  );

  const partitioned = partitionMiddlewareByPhase(middleware);

  const routeKey: Effect.Effect<string> = Option.match(id, {
    onNone: () => hashRoutePath(routePath),
    onSome: (explicitId) => Effect.succeed(explicitId),
  });

  const customId = (
    params: InferActionParams<Params>,
  ): Effect.Effect<ModalCustomId, CustomIdOverflowError | CustomIdDecodeError> =>
    Effect.gen(function* () {
      const resolvedKey = yield* routeKey;
      const encodedParams = yield* encodeActionParams<Params>(paramCodecs, params);
      const raw = yield* encodeCustomId(resolvedKey, encodedParams);

      return CustomId.unsafeModal(raw);
    });

  const execute = (
    invocation: Invocation,
    rawParams: ReadonlyArray<string>,
    responders: Layer.Layer<AllResponders>,
  ): Effect.Effect<
    void,
    E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
    Exclude<R | MwR, AllResponders>
  > => {
    const terminal = Effect.gen(function* () {
      if (!Invocation.$is("ModalInvocation")(invocation)) {
        return yield* new StaleInteractionError({
          routeKey: invocation.routeKey,
          expected: "modal",
          actual: invocation._tag,
          reason: "Expected modal submit interaction.",
        });
      }

      const modalFields = ModalFields.from(invocation.interaction);

      const fields = yield* extractDeclaredModalFields(
        declaredFields,
        modalFields,
        invocation.routeKey,
      );

      const decoded = yield* decodeActionParams<Params>(paramCodecs, rawParams);

      return yield* config.handler({
        interaction: invocation.interaction,
        invocation,
        params: decoded,
        modalFields,
        fields,
      });
    });

    if (partitioned.postAck.length === 0) {
      return Effect.provide(terminal, responders);
    }

    return Effect.provide(
      runMiddlewareChain<
        Invocation,
        E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
        R | MwR
      >(partitioned.postAck, invocation, terminal),
      responders,
    );
  };

  return {
    kind: "ActionRoute",
    actionKind: ActionKind.Modal(),
    id,
    routePath,
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    routeKey,
    customId,
    fields: fieldHandles,
    execute,
  };
}

export const Action = {
  button: makeButtonAction,
  select: makeSelectAction,
  modal: makeModalAction,
} as const;
