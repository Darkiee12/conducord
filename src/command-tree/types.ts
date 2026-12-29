import { type Effect, type Option } from "effect";
import type { InteractionResponseInput } from "effecord/interactions";
import type { LeafCommandRouteDefinition } from "#bot/command/types";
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

type ExtractNodeE<N> =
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

type ExtractNodeR<N> =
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

type ExtractNodeAckR<N> =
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

type ExtractNodeAutoR<N> =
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
  ChildE,
  ChildR,
  ChildAckR,
  ChildAutoR,
  ChildParent extends object,
  Children extends ReadonlyArray<
    AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, ChildParent>
  >,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
  FastPath extends boolean,
  UseDraftStore extends boolean,
  ErrE,
  ErrR,
> {
  readonly description: string;
  readonly paramMode?: Mode;
  readonly sharedOptions?: Shared;
  readonly children: Children &
    ReadonlyArray<AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, ChildParent>> &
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
}

export interface CommandTreeGroupConfig<
  ChildE,
  ChildR,
  ChildAckR,
  ChildAutoR,
  Children extends ReadonlyArray<AnyCommandTreeGroupChild<ChildE, ChildR, ChildAckR, ChildAutoR>>,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
> {
  readonly description: string;
  readonly children: Children &
    ReadonlyArray<AnyCommandTreeGroupChild<ChildE, ChildR, ChildAckR, ChildAutoR>> &
    ValidateGroupChildren<NoInfer<Children>>;
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
}

export interface CommandTreeRootConfig<
  ChildE,
  ChildR,
  ChildAckR,
  ChildAutoR,
  Children extends ReadonlyArray<AnyCommandTreeRootChild<ChildE, ChildR, ChildAckR, ChildAutoR>>,
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
> {
  readonly description: string;
  readonly children: Children &
    ReadonlyArray<AnyCommandTreeRootChild<ChildE, ChildR, ChildAckR, ChildAutoR>> &
    ValidateRootChildren<NoInfer<Children>>;
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
}

type NormalizeMiddlewareList = typeof resolveMiddlewareList;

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
    NoInfer<HandlerE> | MiddlewareInputError<NoInfer<Mw>> | NoInfer<VisE>,
    | Exclude<NoInfer<HandlerR>, ResponderRequirementsFor<NoInfer<Policy>>>
    | MiddlewareInputRequirements<NoInfer<Mw>>
    | NoInfer<VisR>
    | LeafDraftStoreRequirement<NoInfer<Params>>,
    | Exclude<
        MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
        MiddlewareInputPreAckProvides<NoInfer<Mw>>
      >
    | NoInfer<VisR>,
    MiddlewareInputAutoRequirements<NoInfer<Mw>> | NoInfer<VisR>,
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
    NoInfer<HandlerE> | MiddlewareInputError<NoInfer<Mw>> | NoInfer<VisE>,
    | NoInfer<HandlerR>
    | MiddlewareInputRequirements<NoInfer<Mw>>
    | NoInfer<VisR>
    | LeafDraftStoreRequirement<NoInfer<Params>>,
    | Exclude<
        MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
        MiddlewareInputPreAckProvides<NoInfer<Mw>>
      >
    | NoInfer<VisR>,
    MiddlewareInputAutoRequirements<NoInfer<Mw>> | NoInfer<VisR>,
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
  return <
    const Name extends string,
    ChildE,
    ChildR,
    ChildAckR,
    ChildAutoR,
    ChildParent extends object = TreeValueRecord,
    const Children extends ReadonlyArray<
      AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, ChildParent>
    > = ReadonlyArray<
      AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, ChildParent>
    >,
    const Mode extends ParamMode | undefined = undefined,
    const Shared extends ReadonlyArray<AnyTreeSharedDescriptor> = readonly [],
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
    const FastPath extends boolean = true,
    const UseDraftStore extends boolean = false,
    ErrE = never,
    ErrR = never,
  >(
    name: Name,
    config: CommandTreeBranchConfig<
      Mode,
      Shared,
      ChildE,
      ChildR,
      ChildAckR,
      ChildAutoR,
      ChildParent,
      Children,
      MwE,
      MwR,
      Mw,
      FastPath,
      UseDraftStore,
      ErrE,
      ErrR
    >,
  ): CommandTreeBranchNode<
    Name,
    Mode,
    Shared,
    Children,
    ChildE | MiddlewareInputError<NoInfer<Mw>> | NoInfer<ErrE>,
    | ChildR
    | MiddlewareInputRequirements<NoInfer<Mw>>
    | NoInfer<ErrR>
    | (NoInfer<UseDraftStore> extends true ? CommandTreeDraftStore : never),
    ChildAckR | MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
    ChildAutoR | MiddlewareInputAutoRequirements<NoInfer<Mw>>,
    NoInfer<ChildParent>
  > => {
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

    if (config.renderMenu !== undefined && config.onParamError !== undefined) {
      return { ...base, renderMenu: config.renderMenu, onParamError: config.onParamError };
    }

    if (config.renderMenu !== undefined) {
      return { ...base, renderMenu: config.renderMenu };
    }

    if (config.onParamError !== undefined) {
      return { ...base, onParamError: config.onParamError };
    }

    return base;
  };
};

export const createGroupNode = (normalize: NormalizeMiddlewareList) => {
  return <
    const Name extends string,
    ChildE,
    ChildR,
    ChildAckR,
    ChildAutoR,
    const Children extends ReadonlyArray<
      AnyCommandTreeGroupChild<ChildE, ChildR, ChildAckR, ChildAutoR>
    >,
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
  >(
    name: Name,
    config: CommandTreeGroupConfig<ChildE, ChildR, ChildAckR, ChildAutoR, Children, MwE, MwR, Mw>,
  ): CommandTreeGroupNode<
    Name,
    Children,
    ChildE | MiddlewareInputError<NoInfer<Mw>>,
    ChildR | MiddlewareInputRequirements<NoInfer<Mw>>,
    ChildAckR | MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
    ChildAutoR | MiddlewareInputAutoRequirements<NoInfer<Mw>>
  > => {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    return {
      kind: "CommandTreeGroup",
      name,
      description: config.description,
      children: config.children,
      middleware,
    };
  };
};

export const createRootNode = (normalize: NormalizeMiddlewareList) => {
  return <
    const Name extends string,
    ChildE,
    ChildR,
    ChildAckR,
    ChildAutoR,
    const Children extends ReadonlyArray<
      AnyCommandTreeRootChild<ChildE, ChildR, ChildAckR, ChildAutoR>
    >,
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
  >(
    name: Name,
    config: CommandTreeRootConfig<ChildE, ChildR, ChildAckR, ChildAutoR, Children, MwE, MwR, Mw>,
  ): CommandTreeRootNode<
    Name,
    Children,
    ChildE | MiddlewareInputError<NoInfer<Mw>>,
    ChildR | MiddlewareInputRequirements<NoInfer<Mw>>,
    ChildAckR | MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
    ChildAutoR | MiddlewareInputAutoRequirements<NoInfer<Mw>>
  > => {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    return {
      kind: "CommandTreeRoot",
      name,
      description: config.description,
      children: config.children,
      middleware,
    };
  };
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

export interface UnboundCommandTreeSubBranch<
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
> {
  readonly kind: "UnboundCommandTreeSubBranch";
  bind<
    const Name extends string,
    ChildE,
    ChildR,
    ChildAckR,
    ChildAutoR,
    Parent extends object = TreeValueRecord,
    const Children extends ReadonlyArray<
      AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, Parent>
    > = ReadonlyArray<AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, Parent>>,
  >(
    name: Name,
    children: Children &
      ReadonlyArray<AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, Parent>> &
      ValidateBranchChildren<undefined, readonly [], NoInfer<Children>, false, false>,
  ): CommandTreeBranchNode<
    Name,
    undefined,
    readonly [],
    Children,
    E | ChildE,
    R | ChildR,
    AckR | ChildAckR,
    AutoR | ChildAutoR,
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
}

export interface CommandTreeDefineSubBranchConfig<
  MwE,
  MwR,
  Mw extends MiddlewareInput<MwE, MwR>,
> {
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
    NoInfer<HandlerE> | MiddlewareInputError<NoInfer<LeafMw>> | NoInfer<VisE>,
    | Exclude<NoInfer<HandlerR>, ResponderRequirementsFor<NoInfer<Policy>>>
    | MiddlewareInputRequirements<NoInfer<LeafMw>>
    | NoInfer<VisR>
    | LeafDraftStoreRequirement<NoInfer<Params>>,
    | Exclude<
        MiddlewareInputPreAckRequirements<NoInfer<LeafMw>>,
        MiddlewareInputPreAckProvides<NoInfer<LeafMw>>
      >
    | NoInfer<VisR>,
    MiddlewareInputAutoRequirements<NoInfer<LeafMw>> | NoInfer<VisR>,
    InferTreeShared<Shared>
  >;
  bind<
    const Name extends string,
    ChildE,
    ChildR,
    ChildAckR,
    ChildAutoR,
    const Children extends ReadonlyArray<
      AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, InferTreeShared<Shared>>
    >,
  >(
    name: Name,
    children: Children &
      ReadonlyArray<
        AnyCommandTreeBranchChild<ChildE, ChildR, ChildAckR, ChildAutoR, InferTreeShared<Shared>>
      > &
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
    Children,
    ChildE | MiddlewareInputError<NoInfer<Mw>> | NoInfer<ErrE>,
    | ChildR
    | MiddlewareInputRequirements<NoInfer<Mw>>
    | NoInfer<ErrR>
    | (NoInfer<UseDraftStore> extends true ? CommandTreeDraftStore : never),
    ChildAckR | MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
    ChildAutoR | MiddlewareInputAutoRequirements<NoInfer<Mw>>,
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
      ErrR
    >,
  ): BranchDefinitionHandle<Mode, Shared, MwE, MwR, Mw, FastPath, UseDraftStore, ErrE, ErrR> => {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    return {
      kind: "CommandTreeBranchHandle",
      leaf: (leafConfig) => ({
        kind: "UnboundCommandTreeLeaf",
        bind: (name) => leafFactory(name, leafConfig),
      }),
      bind: (name, children) => {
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

        if (config.renderMenu !== undefined && config.onParamError !== undefined) {
          return { ...base, renderMenu: config.renderMenu, onParamError: config.onParamError };
        }

        if (config.renderMenu !== undefined) {
          return { ...base, renderMenu: config.renderMenu };
        }

        if (config.onParamError !== undefined) {
          return { ...base, onParamError: config.onParamError };
        }

        return base;
      },
    };
  };
};

export const createDefineSubBranch = (normalize: NormalizeMiddlewareList) => {
  return <
    MwE = never,
    MwR = never,
    const Mw extends MiddlewareInput<MwE, MwR> = readonly [],
  >(
    config: CommandTreeDefineSubBranchConfig<MwE, MwR, Mw>,
  ): UnboundCommandTreeSubBranch<
    MiddlewareInputError<NoInfer<Mw>>,
    MiddlewareInputRequirements<NoInfer<Mw>>,
    MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
    MiddlewareInputAutoRequirements<NoInfer<Mw>>
  > => {
    const middleware = normalize<Invocation, MwE, MwR>(config.middleware);

    return {
      kind: "UnboundCommandTreeSubBranch",
      bind: (name, children) => ({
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
      }),
    };
  };
};
