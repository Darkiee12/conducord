import {
  Context,
  Array as Arr,
  Brand,
  Data,
  Effect,
  type Layer,
  Match,
  Option,
  Schema,
} from "effect";
import { ModalFields } from "effecord/interactions";
import type { ChannelId } from "effecord/model/channel";
import type {
  MessageComponentInteraction,
  ModalSubmitInteraction,
} from "effecord/model/interaction";
import type { RoleId } from "effecord/model/role";
import type { Snowflake as SnowflakeSchema } from "effecord/model/snowflake";
import type { UserId } from "effecord/model/user";
import {
  toStoredErrorFormatterChain,
  type ErrorFormatter,
  type StoredErrorFormatter,
} from "#bot/error-formatter";
import { Invocation } from "#bot/invocation";
import type { ConducordTypeError } from "#bot/metadata";
import {
  partitionMiddlewareByPhase,
  resolveMiddlewareList,
  runMiddlewareChain,
  type AnyMiddleware,
  type MiddlewareInput,
  type MiddlewareInputError,
  type MiddlewareInputPreAckProvides,
  type MiddlewareInputPreAckRequirements,
  type MiddlewareInputProvides,
  type MiddlewareInputRequirements,
} from "#bot/middleware";
import {
  toAckPolicyResolver,
  type AckPolicy,
  type AckPolicyConfig,
  type AllResponders,
  type ResponderRequirementsFor,
} from "#bot/primitives";
import { buildRouteMetaMap, type RouteMetaInput, type RouteMetaMap } from "#bot/route-meta";
import {
  CustomId,
  encodeCustomId,
  hashRoutePathSync,
  type ButtonCustomId,
  type MenuItemCustomId,
  type ModalCustomId,
  type SelectCustomId,
  type SelectKind,
} from "#custom-id/codec";
import {
  ModalField,
  buildModalFieldHandles,
  extractDeclaredModalFields,
  type AnyModalFieldDescriptor,
  type ModalFieldDescriptor,
  type ModalFieldHandles,
  type ModalFieldOptions,
  type ModalFieldValueFor,
  type ModalFieldValues,
  type ModalFieldsInput,
  type ModalFieldsRecord,
} from "#bot/modal-field";
import type { ModalFieldHandle, ModalFieldKind } from "#bot/ui-protocol";
import {
  CustomIdDecodeError,
  StaleInteractionError,
  type CustomIdOverflowError,
  type ModalFieldDecodeError,
} from "#errors";

export type ActionParamValue = string | number | boolean;

export type ActionParamCodec<A extends ActionParamValue> = Schema.Codec<A, string, never, never>;

export type InferActionParams<Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>> = {
  readonly [K in keyof Params]: Params[K] extends ActionParamCodec<infer A> ? A : never;
};

export type ActionKind = Data.TaggedEnum<{
  readonly Button: {};
  readonly MenuItem: {};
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

export {
  ModalField,
  type AnyModalFieldDescriptor,
  type ModalFieldDescriptor,
  type ModalFieldHandle,
  type ModalFieldHandles,
  type ModalFieldKind,
  type ModalFieldOptions,
  type ModalFieldValueFor,
  type ModalFieldValues,
  type ModalFieldsInput,
  type ModalFieldsRecord,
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
  readonly customId: (
    params: InferActionParams<Params>,
  ) => Effect.Effect<ButtonCustomId, CustomIdOverflowError | CustomIdDecodeError>;
}

export interface MenuItemActionHandlerContext<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
> {
  readonly interaction: MessageComponentInteraction;
  readonly invocation: ComponentInvocationValue;
  readonly params: InferActionParams<Params>;
  readonly customId: (
    params: InferActionParams<Params>,
  ) => Effect.Effect<MenuItemCustomId, CustomIdOverflowError | CustomIdDecodeError>;
}

export interface SelectActionHandlerContext<
  Kind extends SelectKind,
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
> {
  readonly interaction: MessageComponentInteraction;
  readonly invocation: ComponentInvocationValue;
  readonly params: InferActionParams<Params>;
  readonly values: SelectValuesFor<Kind>;
  readonly customId: (
    params: InferActionParams<Params>,
  ) => Effect.Effect<SelectCustomId<Kind>, CustomIdOverflowError | CustomIdDecodeError>;
}

export interface ModalActionHandlerContext<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  Fields extends ModalFieldsInput = readonly [],
> {
  readonly interaction: ModalSubmitInteraction;
  readonly invocation: ModalInvocationValue;
  readonly params: InferActionParams<Params>;
  readonly modalFields: ModalFields;
  readonly fields: ModalFieldValues<Fields>;
  readonly customId: (
    params: InferActionParams<Params>,
  ) => Effect.Effect<ModalCustomId, CustomIdOverflowError | CustomIdDecodeError>;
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
  readonly routeMeta: RouteMetaMap;
  readonly onErrorChain: ReadonlyArray<StoredErrorFormatter<R>>;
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
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
  ) => Effect.Effect<
    void,
    E | CustomIdDecodeError | StaleInteractionError | ModalFieldDecodeError,
    R
  >;
}

export interface ModalActionRouteDefinition<
  E = never,
  R = never,
  Params = never,
  AckR = never,
  Fields extends ModalFieldsInput = readonly [],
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
    MenuItem: () => "menu-item",
    Modal: () => "modal",
    Select: ({ kind }) => `select:${kind}`,
  });

type ActionParamEncoder = (
  params: ReadonlyArray<ActionParamValue>,
) => Effect.Effect<ReadonlyArray<string>, CustomIdDecodeError>;

const encodeRawActionParams = (
  paramCodecs: Option.Option<ReadonlyArray<ActionParamCodec<ActionParamValue>>>,
  params: ReadonlyArray<ActionParamValue>,
): Effect.Effect<ReadonlyArray<string>, CustomIdDecodeError> =>
  Option.match(paramCodecs, {
    onNone: () => Effect.succeed([]),
    onSome: (codecs) =>
      Effect.forEach(codecs, (codec, index) => {
        const valueOption = Arr.get(params, index);

        if (Option.isNone(valueOption)) {
          return Effect.succeed("");
        }

        const value = valueOption.value;

        return Schema.encodeEffect(codec)(value).pipe(
          Effect.mapError(
            (err) =>
              new CustomIdDecodeError({
                raw: String(value),
                reason: String(err),
              }),
          ),
        );
      }),
  });

const encodeActionParams = <const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>>(
  paramCodecs: Option.Option<Params>,
  params: InferActionParams<Params>,
): Effect.Effect<ReadonlyArray<string>, CustomIdDecodeError> =>
  encodeRawActionParams(paramCodecs, params);

function decodeActionParams<const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>>(
  paramCodecs: Option.Option<Params>,
  rawParams: ReadonlyArray<string>,
): Effect.Effect<InferActionParams<Params>, CustomIdDecodeError>;
function decodeActionParams(
  paramCodecs: Option.Option<ReadonlyArray<ActionParamCodec<ActionParamValue>>>,
  rawParams: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<ActionParamValue>, CustomIdDecodeError> {
  return Option.match(paramCodecs, {
    onNone: () => Effect.succeed([]),
    onSome: (codecs) =>
      Effect.forEach(codecs, (codec, index) => {
        const raw = Option.getOrElse(Arr.get(rawParams, index), () => "");

        return Schema.decodeEffect(codec)(raw).pipe(
          Effect.mapError(
            (err) =>
              new CustomIdDecodeError({
                raw,
                reason: String(err),
              }),
          ),
        );
      }),
  });
}

const staleSelectError = (
  kind: SelectKind,
  componentType: string | number,
  routeKey: string,
): StaleInteractionError =>
  new StaleInteractionError({
    routeKey,
    expected: `select:${kind}`,
    actual: `componentType:${String(componentType)}`,
    reason: `Expected ${kind} select component interaction, received componentType ${String(componentType)}.`,
  });

type SelectValueExtractors = {
  readonly [K in SelectKind]: (
    interaction: MessageComponentInteraction,
    routeKey: string,
  ) => Effect.Effect<SelectValuesFor<K>, StaleInteractionError>;
};

const SELECT_VALUE_EXTRACTORS: SelectValueExtractors = {
  string: (interaction, routeKey) =>
    interaction.data.componentType === 3
      ? Effect.succeed(interaction.data.values)
      : Effect.fail(staleSelectError("string", interaction.data.componentType, routeKey)),
  user: (interaction, routeKey) =>
    interaction.data.componentType === 5
      ? Effect.succeed(interaction.data.values)
      : Effect.fail(staleSelectError("user", interaction.data.componentType, routeKey)),
  role: (interaction, routeKey) =>
    interaction.data.componentType === 6
      ? Effect.succeed(interaction.data.values)
      : Effect.fail(staleSelectError("role", interaction.data.componentType, routeKey)),
  mentionable: (interaction, routeKey) =>
    interaction.data.componentType === 7
      ? Effect.succeed(interaction.data.values)
      : Effect.fail(staleSelectError("mentionable", interaction.data.componentType, routeKey)),
  channel: (interaction, routeKey) =>
    interaction.data.componentType === 8
      ? Effect.succeed(interaction.data.values)
      : Effect.fail(staleSelectError("channel", interaction.data.componentType, routeKey)),
};

const extractSelectValues = <Kind extends SelectKind>(
  kind: Kind,
  interaction: MessageComponentInteraction,
  routeKey: string,
): Effect.Effect<SelectValuesFor<Kind>, StaleInteractionError> =>
  SELECT_VALUE_EXTRACTORS[kind](interaction, routeKey);

export interface BaseActionMakeOptions<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  ErrR = never,
> {
  readonly id?: string;
  readonly routePath?: string;
  readonly params?: Params;
  readonly ackPolicy?: AckPolicyConfig<Policy, AckE, AckR>;
  readonly middleware?: Mws;
  readonly routeMeta?: RouteMetaInput | undefined;
  readonly onError?: ErrorFormatter<unknown, ErrR> | undefined;
}

export interface ButtonActionMakeOptions<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
> extends BaseActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, ErrR> {
  readonly handler: (
    context: ButtonActionHandlerContext<NoInfer<Params>>,
  ) => Effect.Effect<void, E, R>;
}

export interface MenuItemActionMakeOptions<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
> extends BaseActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, ErrR> {
  readonly handler: (
    context: MenuItemActionHandlerContext<NoInfer<Params>>,
  ) => Effect.Effect<void, E, R>;
}

export interface SelectActionMakeOptions<
  Kind extends SelectKind,
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
> extends BaseActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, ErrR> {
  readonly kind: Kind;
  readonly handler: (
    context: SelectActionHandlerContext<NoInfer<Kind>, NoInfer<Params>>,
  ) => Effect.Effect<void, E, R>;
}

export interface ModalActionMakeOptions<
  Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Fields extends ModalFieldsInput,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
> extends BaseActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, ErrR> {
  readonly fields?: Fields;
  readonly handler: (
    context: ModalActionHandlerContext<NoInfer<Params>, NoInfer<Fields>>,
  ) => Effect.Effect<void, E, R>;
}

interface ActionPathState {
  current: string;
  cachedPath: string | undefined;
  cachedKey: string | undefined;
  readonly isExplicit: boolean;
  readonly explicitId: Option.Option<string>;
  readonly encodeParams: ActionParamEncoder;
}

const provideResponders = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
): Effect.Effect<A, E, Exclude<R, AllResponders>> =>
  Context.isContext(responders)
    ? Effect.provideContext(effect, responders)
    : Effect.provide(effect, responders);

const actionPathStates = new WeakMap<object, ActionPathState>();
const explicitActionRouteKeys = new Map<string, string>();
const boundActionParamEncoders = new Map<string, ActionParamEncoder>();

type AnyActionCustomIdBrand = ButtonCustomId &
  MenuItemCustomId &
  ModalCustomId &
  SelectCustomId<"string"> &
  SelectCustomId<"user"> &
  SelectCustomId<"role"> &
  SelectCustomId<"channel"> &
  SelectCustomId<"mentionable">;

const brandAnyActionCustomId = Brand.nominal<AnyActionCustomIdBrand>();

export type ActionLinkFn<T> = T extends {
  readonly customId: (params: infer Params) => Effect.Effect<infer Id, infer _E>;
}
  ? Params extends ReadonlyArray<ActionParamValue>
    ? (...params: Params) => Id
    : ConducordTypeError<"Action.link<T> requires T to be an ActionRouteDefinition with valid ActionParamValue params">
  : ConducordTypeError<"Action.link<T> requires T to be an ActionRouteDefinition">;

function makeActionLink<T>(normalizedPath: string, hashedKey: string): ActionLinkFn<T>;
function makeActionLink(
  normalizedPath: string,
  hashedKey: string,
):
  | ((...params: ReadonlyArray<ActionParamValue>) => AnyActionCustomIdBrand)
  | ConducordTypeError<string> {
  return (...params) => {
    const resolvedKey = explicitActionRouteKeys.get(normalizedPath) ?? hashedKey;
    const encodeParams = boundActionParamEncoders.get(normalizedPath);

    return brandAnyActionCustomId(
      Effect.runSync(
        Effect.gen(function* () {
          const encodedParams =
            encodeParams !== undefined
              ? yield* encodeParams(params)
              : params.map((param) => String(param));

          return yield* encodeCustomId(resolvedKey, encodedParams);
        }),
      ),
    );
  };
}

const resolveHashedRouteKeySync = (pathState: ActionPathState): string => {
  if (pathState.cachedPath === pathState.current && pathState.cachedKey !== undefined) {
    return pathState.cachedKey;
  }

  const hashed = hashRoutePathSync(pathState.current);
  pathState.cachedPath = pathState.current;
  pathState.cachedKey = hashed;

  return hashed;
};

const makeActionRouteKey = (
  id: Option.Option<string>,
  pathState: ActionPathState,
): Effect.Effect<string> =>
  Option.isSome(id)
    ? Effect.succeed(id.value)
    : Effect.sync(() => resolveHashedRouteKeySync(pathState));

const bindActionPath = <const T extends { readonly kind: string }>(route: T, path: string): T => {
  const state = actionPathStates.get(route);

  if (state === undefined) {
    return route;
  }

  if (Option.isSome(state.explicitId)) {
    explicitActionRouteKeys.set(path, state.explicitId.value);
  }

  boundActionParamEncoders.set(path, state.encodeParams);

  if (state.isExplicit) {
    return route;
  }

  state.current = path;
  const bound = { ...route, routePath: path };
  actionPathStates.set(bound, state);

  return bound;
};

function makeButtonAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  Policy extends AckPolicy = "DeferUpdate",
  AckE = never,
  AckR = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  ErrR = never,
>(
  config: ButtonActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): ActionRouteDefinition<
  E | AckE | MiddlewareInputError<Mws>,
  | Exclude<
      Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
      ResponderRequirementsFor<Policy>
    >
  | NoInfer<ErrR>,
  InferActionParams<Params>,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>> | MiddlewareInputPreAckRequirements<Mws>,
  ButtonCustomId
>;
function makeButtonAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  const Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
>(
  config: ButtonActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): ActionRouteDefinition<
  E | AckE | MwE,
  Exclude<R | MwR, AllResponders> | ErrR,
  InferActionParams<Params>,
  AckR,
  ButtonCustomId
> {
  const id = Option.fromUndefinedOr(config.id);
  const routePath = config.routePath ?? config.id ?? "action/button/anonymous";

  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "DeferUpdate",
  );

  const paramCodecs = Option.fromUndefinedOr(config.params);

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = resolveMiddlewareList(
    config.middleware,
  );

  const partitioned = partitionMiddlewareByPhase(middleware);

  const pathState: ActionPathState = {
    current: routePath,
    cachedPath: undefined,
    cachedKey: undefined,
    isExplicit: config.routePath !== undefined || config.id !== undefined,
    explicitId: id,
    encodeParams: (params) => encodeRawActionParams(paramCodecs, params),
  };

  const routeKey = makeActionRouteKey(id, pathState);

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
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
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
        customId,
      });
    });

    if (partitioned.postAck.length === 0) {
      return provideResponders(terminal, responders);
    }

    return provideResponders(
      runMiddlewareChain<
        Invocation,
        E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
        R | MwR
      >(partitioned.postAck, invocation, terminal),
      responders,
    );
  };

  const route: ActionRouteDefinition<
    E | AckE | MwE,
    Exclude<R | MwR, AllResponders> | ErrR,
    InferActionParams<Params>,
    AckR,
    ButtonCustomId
  > = {
    kind: "ActionRoute",
    actionKind: ActionKind.Button(),
    id,
    routePath,
    routeMeta: buildRouteMetaMap(config.routeMeta),
    onErrorChain: toStoredErrorFormatterChain(config.onError),
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    routeKey,
    customId,
    execute,
  };

  actionPathStates.set(route, pathState);

  return route;
}

const isComponentType = (componentType: number | "unknown", expected: number): boolean =>
  componentType === expected;

function makeMenuItemAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  Policy extends AckPolicy = "DeferUpdate",
  AckE = never,
  AckR = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  ErrR = never,
>(
  config: MenuItemActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): ActionRouteDefinition<
  E | AckE | MiddlewareInputError<Mws>,
  | Exclude<
      Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
      ResponderRequirementsFor<Policy>
    >
  | NoInfer<ErrR>,
  InferActionParams<Params>,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>> | MiddlewareInputPreAckRequirements<Mws>,
  MenuItemCustomId
>;
function makeMenuItemAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  const Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
>(
  config: MenuItemActionMakeOptions<Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): ActionRouteDefinition<
  E | AckE | MwE,
  Exclude<R | MwR, AllResponders> | ErrR,
  InferActionParams<Params>,
  AckR,
  MenuItemCustomId
> {
  const id = Option.fromUndefinedOr(config.id);
  const routePath = config.routePath ?? config.id ?? "action/menu-item/anonymous";

  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "DeferUpdate",
  );

  const paramCodecs = Option.fromUndefinedOr(config.params);

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = resolveMiddlewareList(
    config.middleware,
  );

  const partitioned = partitionMiddlewareByPhase(middleware);

  const pathState: ActionPathState = {
    current: routePath,
    cachedPath: undefined,
    cachedKey: undefined,
    isExplicit: config.routePath !== undefined || config.id !== undefined,
    explicitId: id,
    encodeParams: (params) => encodeRawActionParams(paramCodecs, params),
  };

  const routeKey = makeActionRouteKey(id, pathState);

  const customId = (
    params: InferActionParams<Params>,
  ): Effect.Effect<MenuItemCustomId, CustomIdOverflowError | CustomIdDecodeError> =>
    Effect.gen(function* () {
      const resolvedKey = yield* routeKey;
      const encodedParams = yield* encodeActionParams<Params>(paramCodecs, params);
      const raw = yield* encodeCustomId(resolvedKey, encodedParams);

      return CustomId.unsafeMenuItem(raw);
    });

  const execute = (
    invocation: Invocation,
    rawParams: ReadonlyArray<string>,
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
  ): Effect.Effect<
    void,
    E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
    Exclude<R | MwR, AllResponders>
  > => {
    const terminal = Effect.gen(function* () {
      if (
        !Invocation.$is("ComponentInvocation")(invocation) ||
        !isComponentType(invocation.interaction.data.componentType, 26)
      ) {
        return yield* new StaleInteractionError({
          routeKey: invocation.routeKey,
          expected: "menu-item",
          actual: invocation._tag,
          reason: "Expected menu action item component interaction.",
        });
      }

      const decoded = yield* decodeActionParams<Params>(paramCodecs, rawParams);

      return yield* config.handler({
        interaction: invocation.interaction,
        invocation,
        params: decoded,
        customId,
      });
    });

    if (partitioned.postAck.length === 0) {
      return provideResponders(terminal, responders);
    }

    return provideResponders(
      runMiddlewareChain<
        Invocation,
        E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
        R | MwR
      >(partitioned.postAck, invocation, terminal),
      responders,
    );
  };

  const route: ActionRouteDefinition<
    E | AckE | MwE,
    Exclude<R | MwR, AllResponders> | ErrR,
    InferActionParams<Params>,
    AckR,
    MenuItemCustomId
  > = {
    kind: "ActionRoute",
    actionKind: ActionKind.MenuItem(),
    id,
    routePath,
    routeMeta: buildRouteMetaMap(config.routeMeta),
    onErrorChain: toStoredErrorFormatterChain(config.onError),
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    routeKey,
    customId,
    execute,
  };

  actionPathStates.set(route, pathState);

  return route;
}

function makeSelectAction<
  const Kind extends SelectKind,
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  Policy extends AckPolicy = "DeferUpdate",
  AckE = never,
  AckR = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  ErrR = never,
>(
  config: SelectActionMakeOptions<Kind, Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): ActionRouteDefinition<
  E | AckE | MiddlewareInputError<Mws>,
  | Exclude<
      Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
      ResponderRequirementsFor<Policy>
    >
  | NoInfer<ErrR>,
  InferActionParams<Params>,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>> | MiddlewareInputPreAckRequirements<Mws>,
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
  const Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
>(
  config: SelectActionMakeOptions<Kind, Params, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): ActionRouteDefinition<
  E | AckE | MwE,
  Exclude<R | MwR, AllResponders> | ErrR,
  InferActionParams<Params>,
  AckR,
  SelectCustomId<Kind>
> {
  const id = Option.fromUndefinedOr(config.id);
  const routePath = config.routePath ?? config.id ?? `action/select/${config.kind}/anonymous`;

  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "DeferUpdate",
  );

  const paramCodecs = Option.fromUndefinedOr(config.params);

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = resolveMiddlewareList(
    config.middleware,
  );

  const partitioned = partitionMiddlewareByPhase(middleware);

  const pathState: ActionPathState = {
    current: routePath,
    cachedPath: undefined,
    cachedKey: undefined,
    isExplicit: config.routePath !== undefined || config.id !== undefined,
    explicitId: id,
    encodeParams: (params) => encodeRawActionParams(paramCodecs, params),
  };

  const routeKey = makeActionRouteKey(id, pathState);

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
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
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
        customId,
      });
    });

    if (partitioned.postAck.length === 0) {
      return provideResponders(terminal, responders);
    }

    return provideResponders(
      runMiddlewareChain<
        Invocation,
        E | AckE | MwE | CustomIdDecodeError | StaleInteractionError,
        R | MwR
      >(partitioned.postAck, invocation, terminal),
      responders,
    );
  };

  const route: ActionRouteDefinition<
    E | AckE | MwE,
    Exclude<R | MwR, AllResponders> | ErrR,
    InferActionParams<Params>,
    AckR,
    SelectCustomId<Kind>
  > = {
    kind: "ActionRoute",
    actionKind: ActionKind.Select({ kind: config.kind }),
    id,
    routePath,
    routeMeta: buildRouteMetaMap(config.routeMeta),
    onErrorChain: toStoredErrorFormatterChain(config.onError),
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    routeKey,
    customId,
    execute,
  };

  actionPathStates.set(route, pathState);

  return route;
}

function makeModalAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>> = readonly [],
  const Fields extends ModalFieldsInput = readonly [],
  Policy extends AckPolicy = "DeferEphemeral",
  AckE = never,
  AckR = never,
  MwE = unknown,
  MwR = unknown,
  const Mws extends MiddlewareInput<MwE, MwR> = readonly [],
  E = never,
  R = never,
  ErrR = never,
>(
  config: ModalActionMakeOptions<Params, Fields, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): ModalActionRouteDefinition<
  E | AckE | MiddlewareInputError<Mws>,
  | Exclude<
      Exclude<R, MiddlewareInputProvides<Mws>> | MiddlewareInputRequirements<Mws>,
      ResponderRequirementsFor<Policy>
    >
  | NoInfer<ErrR>,
  InferActionParams<Params>,
  Exclude<AckR, MiddlewareInputPreAckProvides<Mws>> | MiddlewareInputPreAckRequirements<Mws>,
  Fields
>;
function makeModalAction<
  const Params extends ReadonlyArray<ActionParamCodec<ActionParamValue>>,
  const Fields extends ModalFieldsInput,
  Policy extends AckPolicy,
  AckE,
  AckR,
  MwE,
  MwR,
  const Mws extends MiddlewareInput<MwE, MwR>,
  E,
  R,
  ErrR = never,
>(
  config: ModalActionMakeOptions<Params, Fields, Policy, AckE, AckR, MwE, MwR, Mws, E, R, ErrR>,
): ModalActionRouteDefinition<
  E | AckE | MwE,
  Exclude<R | MwR, AllResponders> | ErrR,
  InferActionParams<Params>,
  AckR,
  Fields
> {
  const id = Option.fromUndefinedOr(config.id);
  const routePath = config.routePath ?? config.id ?? "action/modal/anonymous";

  const resolveAckPolicy = toAckPolicyResolver<AckPolicy, AckE, AckR>(
    Option.fromUndefinedOr(config.ackPolicy),
    "DeferEphemeral",
  );

  const paramCodecs = Option.fromUndefinedOr(config.params);
  const declaredFields = Option.fromUndefinedOr(config.fields);
  const fieldHandles = buildModalFieldHandles(declaredFields);

  const middleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> = resolveMiddlewareList(
    config.middleware,
  );

  const partitioned = partitionMiddlewareByPhase(middleware);

  const pathState: ActionPathState = {
    current: routePath,
    cachedPath: undefined,
    cachedKey: undefined,
    isExplicit: config.routePath !== undefined || config.id !== undefined,
    explicitId: id,
    encodeParams: (params) => encodeRawActionParams(paramCodecs, params),
  };

  const routeKey = makeActionRouteKey(id, pathState);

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
    responders: Layer.Layer<AllResponders> | Context.Context<AllResponders>,
  ): Effect.Effect<
    void,
    E | AckE | MwE | CustomIdDecodeError | StaleInteractionError | ModalFieldDecodeError,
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
        customId,
      });
    });

    if (partitioned.postAck.length === 0) {
      return provideResponders(terminal, responders);
    }

    return provideResponders(
      runMiddlewareChain<
        Invocation,
        E | AckE | MwE | CustomIdDecodeError | StaleInteractionError | ModalFieldDecodeError,
        R | MwR
      >(partitioned.postAck, invocation, terminal),
      responders,
    );
  };

  const route: ModalActionRouteDefinition<
    E | AckE | MwE,
    Exclude<R | MwR, AllResponders> | ErrR,
    InferActionParams<Params>,
    AckR,
    Fields
  > = {
    kind: "ActionRoute",
    actionKind: ActionKind.Modal(),
    id,
    routePath,
    routeMeta: buildRouteMetaMap(config.routeMeta),
    onErrorChain: toStoredErrorFormatterChain(config.onError),
    resolveAckPolicy,
    preAckMiddleware: partitioned.preAck,
    postAckMiddleware: partitioned.postAck,
    routeKey,
    customId,
    fields: fieldHandles,
    execute,
  };

  actionPathStates.set(route, pathState);

  return route;
}

export const Action = {
  button: makeButtonAction,
  menuItem: makeMenuItemAction,
  select: makeSelectAction,
  modal: makeModalAction,
  bindPath: bindActionPath,
  link: makeActionLink,
} as const;
