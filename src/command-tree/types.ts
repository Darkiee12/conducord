import { type Effect, type Option } from "effect";
import type { InteractionResponseInput } from "effecord/interactions";
import type { LeafCommandRouteDefinition } from "#bot/command/types";
import {
  type ErrorFormatter,
  type StoredErrorFormatter,
  toStoredErrorFormatterChain,
} from "#bot/error-formatter";
import type { Invocation } from "#bot/invocation";
import type { ConducordTypeError } from "#bot/metadata";
import type {
  AnyMiddleware,
  DisallowRespondersInMiddleware,
  MiddlewareInput,
  MiddlewareInputAutoRequirements,
  MiddlewareInputError,
  MiddlewareInputPreAckProvides,
  MiddlewareInputPreAckRequirements,
  MiddlewareInputRequirements,
  resolveMiddlewareList,
} from "#bot/middleware";
import type { AckPolicy, AllResponders, ResponderRequirementsFor } from "#bot/primitives";
import type { UiNode, UiSerializable } from "#ui/nodes";
import type { CommandTreeDraftStore, DraftFieldValue } from "./draft/index.ts";
import type {
  AnyTreeParamDescriptor,
  AnyTreeSharedDescriptor,
  CompactSharedKind,
  HasDuplicateName,
  InferTreeParams,
  InferTreeShared,
  InlineCompatibleParamKind,
  TreeParamError,
  ValidCompactSharedCount,
  ValidDiscordChildCount,
  ValidInlineCount,
  ValidModalCount,
  ValidStatelessModalCount,
} from "./params/index.ts";

export type ParamMode = "positional" | "autocomplete" | "modal";

export type LeafStaticAckPolicy = AckPolicy;

export type FastPathSafeAckPolicy = Exclude<AckPolicy, "DeferUpdate">;

export type TreeErrorResponse = InteractionResponseInput | UiSerializable;

export type TreeValueRecord = Readonly<Record<string, DraftFieldValue>>;

export type OnParamErrorHandler<E = never, R = never> = (
  error: TreeParamError,
) => Effect.Effect<TreeErrorResponse, E, R>;

export interface RenderMenuContext {
  readonly breadcrumb: string;
  readonly select: UiNode;
  readonly pagination: Option.Option<UiNode>;
  readonly back: Option.Option<UiNode>;
  readonly missingSummary: Option.Option<string>;
}

export type RenderMenuHook = (ctx: RenderMenuContext) => UiNode;

export type VisibilityGuard<E = never, R = never> = (
  invocation: Invocation,
) => Effect.Effect<boolean, E, R>;

export interface TreeLeafHandlerContext<Parent extends object, Params extends object> {
  readonly invocation: Invocation;
  readonly parent: Parent;
  readonly params: Params;
}

export interface CommandTreeLeafNode<
  Name extends string = string,
  Params extends ReadonlyArray<AnyTreeParamDescriptor> = ReadonlyArray<AnyTreeParamDescriptor>,
  Policy extends LeafStaticAckPolicy = LeafStaticAckPolicy,
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
  Parent extends object = TreeValueRecord,
> {
  readonly kind: "CommandTreeLeaf";
  readonly name: Name;
  readonly description: string;
  readonly params: ReadonlyArray<AnyTreeParamDescriptor>;
  readonly ackPolicy: LeafStaticAckPolicy;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly visibilityGuard?: VisibilityGuard<E, R>;
  handler(
    ctx: TreeLeafHandlerContext<TreeValueRecord, InferTreeParams<EffectiveParams<Params>>>,
  ): Effect.Effect<void, E, R | AllResponders>;
  readonly _types?: {
    readonly params: () => Params;
    readonly policy: () => Policy;
    readonly ackR: () => AckR;
    readonly autoR: () => AutoR;
    readonly parent: (parent: Parent) => void;
  };
}

export type AnyCommandTreeLeafNode<
  E = unknown,
  R = unknown,
  AckR = unknown,
  AutoR = unknown,
  Parent extends object = never,
> = CommandTreeLeafNode<
  string,
  ReadonlyArray<AnyTreeParamDescriptor>,
  LeafStaticAckPolicy,
  E,
  R,
  AckR,
  AutoR,
  Parent
>;

export interface CommandTreeBranchNode<
  Name extends string = string,
  Mode extends ParamMode | undefined = ParamMode | undefined,
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor> = ReadonlyArray<AnyTreeSharedDescriptor>,
  Children extends ReadonlyArray<AnyCommandTreeBranchChild> =
    ReadonlyArray<AnyCommandTreeBranchChild>,
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
  Parent extends object = TreeValueRecord,
> {
  readonly kind: "CommandTreeBranch";
  readonly name: Name;
  readonly description: string;
  readonly paramMode: ParamMode | undefined;
  readonly sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>;
  readonly children: ReadonlyArray<AnyCommandTreeBranchChild<E, R, AckR, AutoR, Parent>>;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly fastPath: boolean;
  readonly ephemeral: boolean;
  readonly useDraftStore: boolean;
  readonly renderMenu?: RenderMenuHook;
  readonly onParamError?: OnParamErrorHandler<E, R | AllResponders>;
  readonly onErrorChain?: ReadonlyArray<StoredErrorFormatter<Exclude<R, AllResponders>>>;
  readonly _types?: {
    readonly mode: () => Mode;
    readonly shared: () => Shared;
    readonly children: () => Children;
    readonly e: () => E;
    readonly r: () => R;
    readonly ackR: () => AckR;
    readonly autoR: () => AutoR;
    readonly parent: (parent: Parent) => void;
  };
}

export type AnyCommandTreeBranchNode<
  E = unknown,
  R = unknown,
  AckR = unknown,
  AutoR = unknown,
  Parent extends object = never,
> = CommandTreeBranchNode<
  string,
  ParamMode | undefined,
  ReadonlyArray<AnyTreeSharedDescriptor>,
  ReadonlyArray<AnyCommandTreeBranchChild>,
  E,
  R,
  AckR,
  AutoR,
  Parent
>;

export type AnyCommandTreeBranchChild<
  E = unknown,
  R = unknown,
  AckR = unknown,
  AutoR = unknown,
  Parent extends object = never,
> =
  | AnyCommandTreeLeafNode<E, R, AckR, AutoR, Parent>
  | AnyCommandTreeBranchNode<E, R, AckR, AutoR, Parent>;

export interface CommandTreeGroupNode<
  Name extends string = string,
  Children extends ReadonlyArray<AnyCommandTreeGroupChild> =
    ReadonlyArray<AnyCommandTreeGroupChild>,
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
> {
  readonly kind: "CommandTreeGroup";
  readonly name: Name;
  readonly description: string;
  readonly children: ReadonlyArray<AnyCommandTreeGroupChild<E, R, AckR, AutoR>>;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly _types?: {
    readonly children: () => Children;
    readonly e: () => E;
    readonly r: () => R;
    readonly ackR: () => AckR;
    readonly autoR: () => AutoR;
  };
}

export type AnyCommandTreeGroupChild<E = unknown, R = unknown, AckR = unknown, AutoR = unknown> =
  | AnyCommandTreeBranchNode<E, R, AckR, AutoR>
  | LeafCommandRouteDefinition<E, Exclude<R, AllResponders>, AckR, AutoR>;

export type AnyCommandTreeGroupNode<
  E = unknown,
  R = unknown,
  AckR = unknown,
  AutoR = unknown,
> = CommandTreeGroupNode<string, ReadonlyArray<AnyCommandTreeGroupChild>, E, R, AckR, AutoR>;

export type AnyCommandTreeRootChild<E = unknown, R = unknown, AckR = unknown, AutoR = unknown> =
  | AnyCommandTreeGroupNode<E, R, AckR, AutoR>
  | AnyCommandTreeBranchNode<E, R, AckR, AutoR>
  | LeafCommandRouteDefinition<E, Exclude<R, AllResponders>, AckR, AutoR>;

export interface CommandTreeRootNode<
  Name extends string = string,
  Children extends ReadonlyArray<AnyCommandTreeRootChild> = ReadonlyArray<AnyCommandTreeRootChild>,
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
> {
  readonly kind: "CommandTreeRoot";
  readonly name: Name;
  readonly description: string;
  readonly children: ReadonlyArray<AnyCommandTreeRootChild<E, R, AckR, AutoR>>;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly _types?: {
    readonly children: () => Children;
    readonly e: () => E;
    readonly r: () => R;
    readonly ackR: () => AckR;
    readonly autoR: () => AutoR;
  };
}

export type AnyCommandTreeRootNode<
  E = unknown,
  R = unknown,
  AckR = unknown,
  AutoR = unknown,
> = CommandTreeRootNode<string, ReadonlyArray<AnyCommandTreeRootChild>, E, R, AckR, AutoR>;

export type ExtractNodeE<N> =
  N extends CommandTreeLeafNode<
    infer _Name,
    infer _Params,
    infer _Policy,
    infer E,
    infer _R,
    infer _AckR,
    infer _AutoR
  >
    ? E
    : N extends CommandTreeBranchNode<
          infer _Name,
          infer _Mode,
          infer _Shared,
          infer _Children,
          infer E,
          infer _R,
          infer _AckR,
          infer _AutoR
        >
      ? E
      : N extends CommandTreeGroupNode<
            infer _Name,
            infer _Children,
            infer E,
            infer _R,
            infer _AckR,
            infer _AutoR
          >
        ? E
        : N extends CommandTreeRootNode<
              infer _Name,
              infer _Children,
              infer E,
              infer _R,
              infer _AckR,
              infer _AutoR
            >
          ? E
          : N extends LeafCommandRouteDefinition<infer E, infer _R, infer _AckR, infer _AutoR>
            ? E
            : never;

export type ExtractNodeR<N> =
  N extends CommandTreeLeafNode<
    infer _Name,
    infer _Params,
    infer _Policy,
    infer _E,
    infer R,
    infer _AckR,
    infer _AutoR
  >
    ? R
    : N extends CommandTreeBranchNode<
          infer _Name,
          infer _Mode,
          infer _Shared,
          infer _Children,
          infer _E,
          infer R,
          infer _AckR,
          infer _AutoR
        >
      ? R
      : N extends CommandTreeGroupNode<
            infer _Name,
            infer _Children,
            infer _E,
            infer R,
            infer _AckR,
            infer _AutoR
          >
        ? R
        : N extends CommandTreeRootNode<
              infer _Name,
              infer _Children,
              infer _E,
              infer R,
              infer _AckR,
              infer _AutoR
            >
          ? R
          : N extends LeafCommandRouteDefinition<infer _E, infer R, infer _AckR, infer _AutoR>
            ? R
            : never;

export type ExtractNodeAckR<N> =
  N extends CommandTreeLeafNode<
    infer _Name,
    infer _Params,
    infer _Policy,
    infer _E,
    infer _R,
    infer AckR,
    infer _AutoR
  >
    ? AckR
    : N extends CommandTreeBranchNode<
          infer _Name,
          infer _Mode,
          infer _Shared,
          infer _Children,
          infer _E,
          infer _R,
          infer AckR,
          infer _AutoR
        >
      ? AckR
      : N extends CommandTreeGroupNode<
            infer _Name,
            infer _Children,
            infer _E,
            infer _R,
            infer AckR,
            infer _AutoR
          >
        ? AckR
        : N extends CommandTreeRootNode<
              infer _Name,
              infer _Children,
              infer _E,
              infer _R,
              infer AckR,
              infer _AutoR
            >
          ? AckR
          : N extends LeafCommandRouteDefinition<infer _E, infer _R, infer AckR, infer _AutoR>
            ? AckR
            : never;

export type ExtractNodeAutoR<N> =
  N extends CommandTreeLeafNode<
    infer _Name,
    infer _Params,
    infer _Policy,
    infer _E,
    infer _R,
    infer _AckR,
    infer AutoR
  >
    ? AutoR
    : N extends CommandTreeBranchNode<
          infer _Name,
          infer _Mode,
          infer _Shared,
          infer _Children,
          infer _E,
          infer _R,
          infer _AckR,
          infer AutoR
        >
      ? AutoR
      : N extends CommandTreeGroupNode<
            infer _Name,
            infer _Children,
            infer _E,
            infer _R,
            infer _AckR,
            infer AutoR
          >
        ? AutoR
        : N extends CommandTreeRootNode<
              infer _Name,
              infer _Children,
              infer _E,
              infer _R,
              infer _AckR,
              infer AutoR
            >
          ? AutoR
          : N extends LeafCommandRouteDefinition<infer _E, infer _R, infer _AckR, infer AutoR>
            ? AutoR
            : never;

export type RootErrorOf<N> = ExtractNodeE<N>;

export type RootRequirementsOf<N> = ExtractNodeR<N>;

export type RootAckRequirementsOf<N> = ExtractNodeAckR<N>;

export type RootAutoRequirementsOf<N> = ExtractNodeAutoR<N>;

type EffectiveParams<Params extends ReadonlyArray<AnyTreeParamDescriptor>> =
  number extends Params["length"] ? readonly [] : Params;

type LeafDraftStoreRequirement<Params extends ReadonlyArray<AnyTreeParamDescriptor>> =
  EffectiveParams<Params>["length"] extends ValidStatelessModalCount
    ? never
    : CommandTreeDraftStore;

type CollectLeaves<
  Children extends ReadonlyArray<AnyCommandTreeBranchChild>,
  Depth extends ReadonlyArray<unknown> = readonly [],
> = Depth["length"] extends 8
  ? never
  : Children[number] extends infer Child
    ? Child extends AnyCommandTreeLeafNode
      ? Child
      : Child extends CommandTreeBranchNode<
            infer _Name,
            infer _Mode,
            infer _Shared,
            infer SubChildren,
            infer _E,
            infer _R,
            infer _AckR,
            infer _AutoR
          >
        ? CollectLeaves<SubChildren, readonly [...Depth, unknown]>
        : never
    : never;

type EffectiveShared<Shared extends ReadonlyArray<AnyTreeSharedDescriptor>> =
  number extends Shared["length"] ? readonly [] : Shared;

type ValidateInlineLeaf<
  Leaf extends AnyCommandTreeLeafNode,
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor>,
> =
  Leaf extends CommandTreeLeafNode<
    infer _Name,
    infer Params,
    infer _Policy,
    infer _E,
    infer _R,
    infer _AckR,
    infer _AutoR
  >
    ? Exclude<EffectiveParams<Params>[number]["kind"], InlineCompatibleParamKind> extends never
      ? [...EffectiveParams<Params>, ...EffectiveShared<Shared>]["length"] extends ValidInlineCount
        ? true
        : ConducordTypeError<"Inline branch exceeds Discord's 25-option cap ([...params, ...sharedOptions].length must be <= 24)">
      : ConducordTypeError<"TreeParam.attachment, TreeParam.color, and TreeParam.multiChoice are only supported in paramMode: 'modal'">
    : true;

type ValidateModalLeaf<Leaf extends AnyCommandTreeLeafNode, FastPath extends boolean> =
  Leaf extends CommandTreeLeafNode<
    infer _Name,
    infer Params,
    infer Policy,
    infer _E,
    infer _R,
    infer _AckR,
    infer _AutoR
  >
    ? EffectiveParams<Params>["length"] extends ValidModalCount
      ? FastPath extends true
        ? EffectiveParams<Params>["length"] extends 0
          ? [Policy] extends ["DeferUpdate"]
            ? ConducordTypeError<"0-param modal leaf cannot use ackPolicy: 'DeferUpdate' while fastPath is enabled">
            : true
          : true
        : true
      : ConducordTypeError<"Modal leaf supports at most 25 parameters (5 modals x 5 fields)">
    : true;

type ValidateModalSharedOptions<
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor>,
  UseDraftStore extends boolean,
> = UseDraftStore extends true
  ? true
  : EffectiveShared<Shared>["length"] extends ValidCompactSharedCount
    ? Exclude<EffectiveShared<Shared>[number]["kind"], CompactSharedKind> extends never
      ? true
      : ConducordTypeError<"Modal sharedOptions without CommandTreeDraftStore only allow compact types (user, role, channel, mentionable, boolean, integer, choices); enable useDraftStore: true for string or number">
    : ConducordTypeError<"Modal sharedOptions without CommandTreeDraftStore support at most 6 compact options; enable useDraftStore: true">;

type ValidateSubBranchNoConflictingMode<Children extends ReadonlyArray<AnyCommandTreeBranchChild>> =
  Children[number] extends infer Child
    ? Child extends CommandTreeBranchNode<
        infer _Name,
        ParamMode,
        infer _Shared,
        infer _SubChildren,
        infer _E,
        infer _R,
        infer _AckR,
        infer _AutoR
      >
      ? ConducordTypeError<"Nested depth-4+ CommandTree.branch inherits paramMode from its depth-3 ancestor and must omit paramMode">
      : true
    : true;

type ValidateBranchChildren<
  Mode extends ParamMode | undefined,
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor>,
  Children extends ReadonlyArray<AnyCommandTreeBranchChild>,
  FastPath extends boolean,
  UseDraftStore extends boolean,
> =
  HasDuplicateName<Children> extends true
    ? ConducordTypeError<"Duplicate child name in CommandTree.branch">
    : HasDuplicateName<Shared> extends true
      ? ConducordTypeError<"Duplicate name in CommandTree.branch sharedOptions">
      : Extract<
            ValidateSubBranchNoConflictingMode<Children>,
            ConducordTypeError<string>
          > extends never
        ? Mode extends "modal"
          ? ValidateModalSharedOptions<Shared, UseDraftStore> extends ConducordTypeError<infer Msg>
            ? ConducordTypeError<Msg>
            : Extract<
                  ValidateModalLeaf<CollectLeaves<Children>, FastPath>,
                  ConducordTypeError<string>
                > extends never
              ? unknown
              : Extract<
                  ValidateModalLeaf<CollectLeaves<Children>, FastPath>,
                  ConducordTypeError<string>
                >
          : Mode extends "positional" | "autocomplete"
            ? Extract<
                ValidateInlineLeaf<CollectLeaves<Children>, Shared>,
                ConducordTypeError<string>
              > extends never
              ? unknown
              : Extract<
                  ValidateInlineLeaf<CollectLeaves<Children>, Shared>,
                  ConducordTypeError<string>
                >
            : unknown
        : Extract<ValidateSubBranchNoConflictingMode<Children>, ConducordTypeError<string>>;

type HasMissingParamMode<Children extends ReadonlyArray<AnyCommandTreeGroupChild>> =
  Children[number] extends infer Child
    ? Child extends CommandTreeBranchNode<
        infer _Name,
        infer Mode,
        infer _Shared,
        infer _SubChildren,
        infer _E,
        infer _R,
        infer _AckR,
        infer _AutoR
      >
      ? undefined extends Mode
        ? true
        : never
      : never
    : never;

type ValidateGroupChildren<Children extends ReadonlyArray<AnyCommandTreeGroupChild>> =
  HasDuplicateName<Children> extends true
    ? ConducordTypeError<"Duplicate child name in CommandTree.group">
    : Children["length"] extends ValidDiscordChildCount
      ? HasMissingParamMode<Children> extends never
        ? unknown
        : ConducordTypeError<"Depth-3 CommandTree.branch must specify paramMode ('positional' | 'autocomplete' | 'modal')">
      : ConducordTypeError<"CommandTree.group exceeds Discord's 25-subcommand limit">;

type ValidateRootChildren<Children extends ReadonlyArray<AnyCommandTreeRootChild>> =
  HasDuplicateName<Children> extends true
    ? ConducordTypeError<"Duplicate child name in CommandTree.root">
    : Children["length"] extends ValidDiscordChildCount
      ? unknown
      : ConducordTypeError<"CommandTree.root exceeds Discord's 25-child limit">;

export interface CommandTreeLeafConfig<
  Params extends ReadonlyArray<AnyTreeParamDescriptor>,
  Policy extends LeafStaticAckPolicy,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
  HandlerE,
  HandlerR,
  VisE,
  VisR,
  Parent extends object,
> {
  readonly description: string;
  readonly params?: Params &
    (HasDuplicateName<NoInfer<Params>> extends true
      ? ConducordTypeError<"Duplicate parameter name in CommandTree.leaf">
      : unknown);
  readonly ackPolicy?: Policy;
  readonly middleware?: Mw;
  readonly visibilityGuard?: VisibilityGuard<VisE, VisR>;
  readonly handler: (
    ctx: TreeLeafHandlerContext<Parent, InferTreeParams<EffectiveParams<Params>>>,
  ) => Effect.Effect<void, HandlerE, HandlerR | ResponderRequirementsFor<NoInfer<Policy>>>;
}

export interface CommandTreeBranchConfig<
  Mode extends ParamMode | undefined,
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor>,
  ChildParent extends object,
  Children extends ReadonlyArray<
    AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, ChildParent>
  >,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
  FastPath extends boolean,
  UseDraftStore extends boolean,
  ErrE,
  ErrR,
  DomErrR = never,
> {
  readonly description: string;
  readonly paramMode?: Mode;
  readonly sharedOptions?: Shared;
  readonly children: Children &
    ValidateBranchChildren<
      NoInfer<Mode>,
      Shared,
      NoInfer<Children>,
      NoInfer<FastPath>,
      NoInfer<UseDraftStore>
    >;
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
  readonly fastPath?: FastPath;
  readonly ephemeral?: boolean;
  readonly useDraftStore?: UseDraftStore;
  readonly renderMenu?: RenderMenuHook;
  readonly onParamError?: OnParamErrorHandler<ErrE, ErrR>;
  readonly onError?: ErrorFormatter<unknown, DomErrR>;
}

export interface CommandTreeGroupConfig<
  Children extends ReadonlyArray<AnyCommandTreeGroupChild<unknown, unknown, unknown, unknown>>,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
> {
  readonly description: string;
  readonly children: Children & ValidateGroupChildren<NoInfer<Children>>;
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
}

export interface CommandTreeRootConfig<
  Children extends ReadonlyArray<AnyCommandTreeRootChild<unknown, unknown, unknown, unknown>>,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
> {
  readonly description: string;
  readonly children: Children & ValidateRootChildren<NoInfer<Children>>;
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
}

type NormalizeMiddlewareList = typeof resolveMiddlewareList;

export type PreserveChildren<T, Base> = [T] extends [infer U extends Base] ? U : never;

export type PreserveReturnType<T> = [T] extends [infer U] ? U : never;

export const createLeafNode = (normalize: NormalizeMiddlewareList) => {
  function leafNode<
    const Name extends string,
    const Params extends ReadonlyArray<AnyTreeParamDescriptor> = readonly [],
    const Policy extends LeafStaticAckPolicy = "Immediate",
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
    HandlerE = never,
    HandlerR = never,
    VisE = never,
    VisR = never,
    Parent extends object = TreeValueRecord,
  >(
    name: Name,
    config: CommandTreeLeafConfig<
      Params,
      Policy,
      MwE,
      MwR,
      Mw,
      HandlerE,
      HandlerR,
      VisE,
      VisR,
      Parent
    >,
  ): CommandTreeLeafNode<
    Name,
    Params,
    Policy,
    HandlerE | MiddlewareInputError<Mw> | PreserveReturnType<VisE>,
    | Exclude<HandlerR, ResponderRequirementsFor<Policy>>
    | MiddlewareInputRequirements<Mw>
    | PreserveReturnType<VisR>
    | LeafDraftStoreRequirement<Params>,
    | Exclude<MiddlewareInputPreAckRequirements<Mw>, MiddlewareInputPreAckProvides<Mw>>
    | PreserveReturnType<VisR>,
    MiddlewareInputAutoRequirements<Mw> | PreserveReturnType<VisR>,
    Parent
  >;
  function leafNode<
    const Name extends string,
    const Params extends ReadonlyArray<AnyTreeParamDescriptor> = readonly [],
    const Policy extends LeafStaticAckPolicy = "Immediate",
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
    HandlerE = never,
    HandlerR = never,
    VisE = never,
    VisR = never,
  >(
    name: Name,
    config: CommandTreeLeafConfig<
      Params,
      Policy,
      MwE,
      MwR,
      Mw,
      HandlerE,
      HandlerR,
      VisE,
      VisR,
      TreeValueRecord
    >,
  ): CommandTreeLeafNode<
    Name,
    Params,
    Policy,
    HandlerE | MiddlewareInputError<Mw> | VisE,
    HandlerR | MiddlewareInputRequirements<Mw> | VisR | LeafDraftStoreRequirement<Params>,
    Exclude<MiddlewareInputPreAckRequirements<Mw>, MiddlewareInputPreAckProvides<Mw>> | VisR,
    MiddlewareInputAutoRequirements<Mw> | VisR,
    TreeValueRecord
  > {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    if (config.visibilityGuard !== undefined) {
      return {
        kind: "CommandTreeLeaf",
        name,
        description: config.description,
        params: config.params ?? [],
        ackPolicy: config.ackPolicy ?? "Immediate",
        middleware,
        visibilityGuard: config.visibilityGuard,
        handler: config.handler,
      };
    }

    return {
      kind: "CommandTreeLeaf",
      name,
      description: config.description,
      params: config.params ?? [],
      ackPolicy: config.ackPolicy ?? "Immediate",
      middleware,
      handler: config.handler,
    };
  }

  return leafNode;
};

export const createBranchNode = (normalize: NormalizeMiddlewareList) => {
  function branchNode<
    const Name extends string,
    ChildParent extends object = TreeValueRecord,
    const Children extends ReadonlyArray<
      AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, ChildParent>
    > = ReadonlyArray<AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, ChildParent>>,
    const Mode extends ParamMode | undefined = undefined,
    const Shared extends ReadonlyArray<AnyTreeSharedDescriptor> = readonly [],
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
    const FastPath extends boolean = true,
    const UseDraftStore extends boolean = false,
    ErrE = never,
    ErrR = never,
    DomErrR = never,
  >(
    name: Name,
    config: CommandTreeBranchConfig<
      Mode,
      Shared,
      ChildParent,
      Children,
      MwE,
      MwR,
      Mw,
      FastPath,
      UseDraftStore,
      ErrE,
      ErrR,
      DomErrR
    >,
  ): CommandTreeBranchNode<
    Name,
    Mode,
    Shared,
    PreserveChildren<Children, ReadonlyArray<AnyCommandTreeBranchChild>>,
    ExtractNodeE<Children[number]> | MiddlewareInputError<Mw> | PreserveReturnType<ErrE>,
    | ExtractNodeR<Children[number]>
    | MiddlewareInputRequirements<Mw>
    | PreserveReturnType<ErrR>
    | PreserveReturnType<DomErrR>
    | (UseDraftStore extends true ? CommandTreeDraftStore : never),
    ExtractNodeAckR<Children[number]> | MiddlewareInputPreAckRequirements<Mw>,
    ExtractNodeAutoR<Children[number]> | MiddlewareInputAutoRequirements<Mw>,
    PreserveChildren<ChildParent, object>
  >;
  function branchNode<
    const Name extends string,
    ChildParent extends object = TreeValueRecord,
    const Children extends ReadonlyArray<
      AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, ChildParent>
    > = ReadonlyArray<AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, ChildParent>>,
    const Mode extends ParamMode | undefined = undefined,
    const Shared extends ReadonlyArray<AnyTreeSharedDescriptor> = readonly [],
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
    const FastPath extends boolean = true,
    const UseDraftStore extends boolean = false,
    ErrE = never,
    ErrR = never,
    DomErrR = never,
  >(
    name: Name,
    config: CommandTreeBranchConfig<
      Mode,
      Shared,
      ChildParent,
      Children,
      MwE,
      MwR,
      Mw,
      FastPath,
      UseDraftStore,
      ErrE,
      ErrR,
      DomErrR
    >,
  ): CommandTreeBranchNode<
    Name,
    Mode,
    Shared,
    Children,
    unknown,
    unknown,
    unknown,
    unknown,
    NoInfer<ChildParent>
  > {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    const base = {
      kind: "CommandTreeBranch" as const,
      name,
      description: config.description,
      paramMode: config.paramMode,
      sharedOptions: config.sharedOptions ?? [],
      children: config.children,
      middleware,
      fastPath: config.fastPath ?? true,
      ephemeral: config.ephemeral ?? true,
      useDraftStore: config.useDraftStore ?? false,
    };

    let node: CommandTreeBranchNode<
      Name,
      Mode,
      Shared,
      Children,
      unknown,
      unknown,
      unknown,
      unknown,
      NoInfer<ChildParent>
    > = base;

    if (config.renderMenu !== undefined) {
      node = { ...node, renderMenu: config.renderMenu };
    }

    if (config.onParamError !== undefined) {
      node = { ...node, onParamError: config.onParamError };
    }

    if (config.onError !== undefined) {
      node = { ...node, onErrorChain: toStoredErrorFormatterChain(config.onError) };
    }

    return node;
  }

  return branchNode;
};

export const createGroupNode = (normalize: NormalizeMiddlewareList) => {
  function groupNode<
    const Name extends string,
    const Children extends ReadonlyArray<
      AnyCommandTreeGroupChild<unknown, unknown, unknown, unknown>
    >,
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
  >(
    name: Name,
    config: CommandTreeGroupConfig<Children, MwE, MwR, Mw>,
  ): CommandTreeGroupNode<
    Name,
    PreserveChildren<Children, ReadonlyArray<AnyCommandTreeGroupChild>>,
    ExtractNodeE<Children[number]> | MiddlewareInputError<Mw>,
    ExtractNodeR<Children[number]> | MiddlewareInputRequirements<Mw>,
    ExtractNodeAckR<Children[number]> | MiddlewareInputPreAckRequirements<Mw>,
    ExtractNodeAutoR<Children[number]> | MiddlewareInputAutoRequirements<Mw>
  >;
  function groupNode<
    const Name extends string,
    const Children extends ReadonlyArray<
      AnyCommandTreeGroupChild<unknown, unknown, unknown, unknown>
    >,
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
  >(
    name: Name,
    config: CommandTreeGroupConfig<Children, MwE, MwR, Mw>,
  ): CommandTreeGroupNode<Name, Children, unknown, unknown, unknown, unknown> {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    return {
      kind: "CommandTreeGroup",
      name,
      description: config.description,
      children: config.children,
      middleware,
    };
  }

  return groupNode;
};

export const createRootNode = (normalize: NormalizeMiddlewareList) => {
  function rootNode<
    const Name extends string,
    const Children extends ReadonlyArray<
      AnyCommandTreeRootChild<unknown, unknown, unknown, unknown>
    >,
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
  >(
    name: Name,
    config: CommandTreeRootConfig<Children, MwE, MwR, Mw>,
  ): CommandTreeRootNode<
    Name,
    PreserveChildren<Children, ReadonlyArray<AnyCommandTreeRootChild>>,
    ExtractNodeE<Children[number]> | MiddlewareInputError<Mw>,
    ExtractNodeR<Children[number]> | MiddlewareInputRequirements<Mw>,
    ExtractNodeAckR<Children[number]> | MiddlewareInputPreAckRequirements<Mw>,
    ExtractNodeAutoR<Children[number]> | MiddlewareInputAutoRequirements<Mw>
  >;
  function rootNode<
    const Name extends string,
    const Children extends ReadonlyArray<
      AnyCommandTreeRootChild<unknown, unknown, unknown, unknown>
    >,
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
  >(
    name: Name,
    config: CommandTreeRootConfig<Children, MwE, MwR, Mw>,
  ): CommandTreeRootNode<Name, Children, unknown, unknown, unknown, unknown> {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    return {
      kind: "CommandTreeRoot",
      name,
      description: config.description,
      children: config.children,
      middleware,
    };
  }

  return rootNode;
};

export type InferBranchSharedRecord<B> =
  B extends CommandTreeBranchNode<
    infer _Name,
    infer _Mode,
    infer Shared,
    infer _Children,
    infer _E,
    infer _R,
    infer _AckR,
    infer _AutoR
  >
    ? InferTreeShared<Shared>
    : TreeValueRecord;

export interface UnboundCommandTreeLeaf<
  Params extends ReadonlyArray<AnyTreeParamDescriptor> = ReadonlyArray<AnyTreeParamDescriptor>,
  Policy extends LeafStaticAckPolicy = LeafStaticAckPolicy,
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
  Parent extends object = TreeValueRecord,
> {
  readonly kind: "UnboundCommandTreeLeaf";
  bind<const Name extends string>(
    name: Name,
  ): CommandTreeLeafNode<Name, Params, Policy, E, R, AckR, AutoR, Parent>;
}

export interface UnboundCommandTreeSubBranch<E = never, R = never, AckR = never, AutoR = never> {
  readonly kind: "UnboundCommandTreeSubBranch";
  bind<
    const Name extends string,
    Parent extends object = TreeValueRecord,
    const Children extends ReadonlyArray<
      AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, Parent>
    > = ReadonlyArray<AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, Parent>>,
  >(
    name: Name,
    children: Children &
      ValidateBranchChildren<undefined, readonly [], NoInfer<Children>, false, false>,
  ): CommandTreeBranchNode<
    Name,
    undefined,
    readonly [],
    Children,
    E | ExtractNodeE<Children[number]>,
    R | ExtractNodeR<Children[number]>,
    AckR | ExtractNodeAckR<Children[number]>,
    AutoR | ExtractNodeAutoR<Children[number]>,
    Parent
  >;
}

export interface CommandTreeDefineBranchConfig<
  Mode extends ParamMode,
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor>,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
  FastPath extends boolean,
  UseDraftStore extends boolean,
  ErrE,
  ErrR,
  DomErrR = never,
> {
  readonly description: string;
  readonly paramMode: Mode;
  readonly sharedOptions?: Shared &
    (HasDuplicateName<NoInfer<Shared>> extends true
      ? ConducordTypeError<"Duplicate name in CommandTree.defineBranch sharedOptions">
      : unknown);
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
  readonly fastPath?: FastPath;
  readonly ephemeral?: boolean;
  readonly useDraftStore?: UseDraftStore;
  readonly renderMenu?: RenderMenuHook;
  readonly onParamError?: OnParamErrorHandler<ErrE, ErrR>;
  readonly onError?: ErrorFormatter<unknown, DomErrR>;
}

export interface CommandTreeDefineSubBranchConfig<MwE, MwR, Mw extends MiddlewareInput<MwE, MwR>> {
  readonly description: string;
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
}

export interface BranchDefinitionHandle<
  Mode extends ParamMode,
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor>,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
  FastPath extends boolean,
  UseDraftStore extends boolean,
  ErrE,
  ErrR,
  DomErrR = never,
> {
  readonly kind: "CommandTreeBranchHandle";
  leaf<
    const Params extends ReadonlyArray<AnyTreeParamDescriptor> = readonly [],
    const Policy extends LeafStaticAckPolicy = "Immediate",
    LeafMwE = never,
    LeafMwR = never,
    const LeafMw extends MiddlewareInput<LeafMwE, LeafMwR> = readonly [],
    HandlerE = never,
    HandlerR = never,
    VisE = never,
    VisR = never,
  >(
    config: CommandTreeLeafConfig<
      Params,
      Policy,
      LeafMwE,
      LeafMwR,
      LeafMw,
      HandlerE,
      HandlerR,
      VisE,
      VisR,
      InferTreeShared<Shared>
    >,
  ): UnboundCommandTreeLeaf<
    Params,
    Policy,
    HandlerE | MiddlewareInputError<LeafMw> | PreserveReturnType<VisE>,
    | Exclude<HandlerR, ResponderRequirementsFor<Policy>>
    | MiddlewareInputRequirements<LeafMw>
    | PreserveReturnType<VisR>
    | LeafDraftStoreRequirement<Params>,
    | Exclude<MiddlewareInputPreAckRequirements<LeafMw>, MiddlewareInputPreAckProvides<LeafMw>>
    | PreserveReturnType<VisR>,
    MiddlewareInputAutoRequirements<LeafMw> | PreserveReturnType<VisR>,
    InferTreeShared<Shared>
  >;
  bind<
    const Name extends string,
    const Children extends ReadonlyArray<
      AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, InferTreeShared<Shared>>
    >,
  >(
    name: Name,
    children: Children &
      ValidateBranchChildren<
        NoInfer<Mode>,
        Shared,
        NoInfer<Children>,
        NoInfer<FastPath>,
        NoInfer<UseDraftStore>
      >,
  ): CommandTreeBranchNode<
    Name,
    Mode,
    Shared,
    PreserveChildren<Children, ReadonlyArray<AnyCommandTreeBranchChild>>,
    ExtractNodeE<Children[number]> | MiddlewareInputError<Mw> | PreserveReturnType<ErrE>,
    | ExtractNodeR<Children[number]>
    | MiddlewareInputRequirements<Mw>
    | PreserveReturnType<ErrR>
    | PreserveReturnType<DomErrR>
    | (UseDraftStore extends true ? CommandTreeDraftStore : never),
    ExtractNodeAckR<Children[number]> | MiddlewareInputPreAckRequirements<Mw>,
    ExtractNodeAutoR<Children[number]> | MiddlewareInputAutoRequirements<Mw>,
    InferTreeShared<Shared>
  >;
}

export const createDefineBranch = (normalize: NormalizeMiddlewareList) => {
  const leafFactory = createLeafNode(normalize);

  return <
    const Mode extends ParamMode,
    const Shared extends ReadonlyArray<AnyTreeSharedDescriptor> = readonly [],
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
    const FastPath extends boolean = true,
    const UseDraftStore extends boolean = false,
    ErrE = never,
    ErrR = never,
    DomErrR = never,
  >(
    config: CommandTreeDefineBranchConfig<
      Mode,
      Shared,
      MwE,
      MwR,
      Mw,
      FastPath,
      UseDraftStore,
      ErrE,
      ErrR,
      DomErrR
    >,
  ): BranchDefinitionHandle<
    Mode,
    Shared,
    MwE,
    MwR,
    Mw,
    FastPath,
    UseDraftStore,
    ErrE,
    ErrR,
    DomErrR
  > => {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    function bindBranch<
      const Name extends string,
      const Children extends ReadonlyArray<
        AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, InferTreeShared<Shared>>
      >,
    >(
      name: Name,
      children: Children &
        ValidateBranchChildren<
          NoInfer<Mode>,
          Shared,
          NoInfer<Children>,
          NoInfer<FastPath>,
          NoInfer<UseDraftStore>
        >,
    ): CommandTreeBranchNode<
      Name,
      Mode,
      Shared,
      PreserveChildren<Children, ReadonlyArray<AnyCommandTreeBranchChild>>,
      ExtractNodeE<Children[number]> | MiddlewareInputError<Mw> | PreserveReturnType<ErrE>,
      | ExtractNodeR<Children[number]>
      | MiddlewareInputRequirements<Mw>
      | PreserveReturnType<ErrR>
      | PreserveReturnType<DomErrR>
      | (UseDraftStore extends true ? CommandTreeDraftStore : never),
      ExtractNodeAckR<Children[number]> | MiddlewareInputPreAckRequirements<Mw>,
      ExtractNodeAutoR<Children[number]> | MiddlewareInputAutoRequirements<Mw>,
      InferTreeShared<Shared>
    >;
    function bindBranch<
      const Name extends string,
      const Children extends ReadonlyArray<
        AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, InferTreeShared<Shared>>
      >,
    >(
      name: Name,
      children: Children,
    ): CommandTreeBranchNode<
      Name,
      Mode,
      Shared,
      Children,
      unknown,
      unknown,
      unknown,
      unknown,
      InferTreeShared<Shared>
    > {
      const base = {
        kind: "CommandTreeBranch" as const,
        name,
        description: config.description,
        paramMode: config.paramMode,
        sharedOptions: config.sharedOptions ?? [],
        children,
        middleware,
        fastPath: config.fastPath ?? true,
        ephemeral: config.ephemeral ?? true,
        useDraftStore: config.useDraftStore ?? false,
      };

      let node: CommandTreeBranchNode<
        Name,
        Mode,
        Shared,
        Children,
        unknown,
        unknown,
        unknown,
        unknown,
        InferTreeShared<Shared>
      > = base;

      if (config.renderMenu !== undefined) {
        node = { ...node, renderMenu: config.renderMenu };
      }

      if (config.onParamError !== undefined) {
        node = { ...node, onParamError: config.onParamError };
      }

      if (config.onError !== undefined) {
        node = { ...node, onErrorChain: toStoredErrorFormatterChain(config.onError) };
      }

      return node;
    }

    return {
      kind: "CommandTreeBranchHandle",
      leaf: (leafConfig) => ({
        kind: "UnboundCommandTreeLeaf",
        bind: (name) => leafFactory(name, leafConfig),
      }),
      bind: bindBranch,
    };
  };
};

export const createDefineSubBranch = (normalize: NormalizeMiddlewareList) => {
  return <MwE = never, MwR = never, const Mw extends MiddlewareInput<MwE, MwR> = readonly []>(
    config: CommandTreeDefineSubBranchConfig<MwE, MwR, Mw>,
  ): UnboundCommandTreeSubBranch<
    MiddlewareInputError<Mw>,
    MiddlewareInputRequirements<Mw>,
    MiddlewareInputPreAckRequirements<Mw>,
    MiddlewareInputAutoRequirements<Mw>
  > => {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    function bindSubBranch<
      const Name extends string,
      Parent extends object = TreeValueRecord,
      const Children extends ReadonlyArray<
        AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, Parent>
      > = ReadonlyArray<AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, Parent>>,
    >(
      name: Name,
      children: Children &
        ValidateBranchChildren<undefined, readonly [], NoInfer<Children>, false, false>,
    ): CommandTreeBranchNode<
      Name,
      undefined,
      readonly [],
      Children,
      MiddlewareInputError<Mw> | ExtractNodeE<Children[number]>,
      MiddlewareInputRequirements<Mw> | ExtractNodeR<Children[number]>,
      MiddlewareInputPreAckRequirements<Mw> | ExtractNodeAckR<Children[number]>,
      MiddlewareInputAutoRequirements<Mw> | ExtractNodeAutoR<Children[number]>,
      Parent
    >;
    function bindSubBranch<
      const Name extends string,
      Parent extends object = TreeValueRecord,
      const Children extends ReadonlyArray<
        AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, Parent>
      > = ReadonlyArray<AnyCommandTreeBranchChild<unknown, unknown, unknown, unknown, Parent>>,
    >(
      name: Name,
      children: Children,
    ): CommandTreeBranchNode<
      Name,
      undefined,
      readonly [],
      Children,
      unknown,
      unknown,
      unknown,
      unknown,
      Parent
    > {
      return {
        kind: "CommandTreeBranch",
        name,
        description: config.description,
        paramMode: undefined,
        sharedOptions: [],
        children,
        middleware,
        fastPath: false,
        ephemeral: true,
        useDraftStore: false,
      };
    }

    return {
      kind: "UnboundCommandTreeSubBranch",
      bind: bindSubBranch,
    };
  };
};
