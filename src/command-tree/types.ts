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
  MiddlewareInputProvides,
  MiddlewareInputRequirements,
  resolveMiddlewareList,
} from "#bot/middleware";
import type { AckPolicy, AllResponders, ResponderRequirementsFor } from "#bot/primitives";
import type { UiNode, UiSerializable } from "#ui/nodes";
import type { CommandTreeDraftStore } from "./draft-store.ts";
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
} from "./params.ts";

export type ParamMode = "positional" | "autocomplete" | "modal";

export type LeafStaticAckPolicy = AckPolicy;

export type FastPathSafeAckPolicy = Exclude<AckPolicy, "DeferUpdate">;

export type TreeErrorResponse = InteractionResponseInput | UiSerializable;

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

export interface TreeLeafHandlerContext<
  Parent extends Readonly<Record<string, unknown>>,
  Params extends Readonly<Record<string, unknown>>,
> {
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
> {
  readonly _tag: "CommandTreeLeaf";
  readonly name: Name;
  readonly description: string;
  readonly params: Params;
  readonly ackPolicy: Policy;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>>;
  readonly visibilityGuard?: VisibilityGuard<any, any>;
  readonly handler: (
    ctx: TreeLeafHandlerContext<
      Readonly<Record<string, unknown>>,
      Readonly<Record<string, unknown>>
    >,
  ) => Effect.Effect<void, E, R>;
  readonly _types?: {
    readonly ackR: () => AckR;
    readonly autoR: () => AutoR;
  };
}

export type AnyCommandTreeLeafNode = CommandTreeLeafNode<
  string,
  ReadonlyArray<AnyTreeParamDescriptor>,
  LeafStaticAckPolicy,
  unknown,
  unknown,
  unknown,
  unknown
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
> {
  readonly _tag: "CommandTreeBranch";
  readonly name: Name;
  readonly description: string;
  readonly paramMode: Mode;
  readonly sharedOptions: Shared;
  readonly children: Children;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>>;
  readonly fastPath: boolean;
  readonly ephemeral: boolean;
  readonly useDraftStore: boolean;
  readonly renderMenu?: RenderMenuHook;
  readonly onParamError?: OnParamErrorHandler<any, any>;
  readonly _types?: {
    readonly e: () => E;
    readonly r: () => R;
    readonly ackR: () => AckR;
    readonly autoR: () => AutoR;
  };
}

export type AnyCommandTreeBranchNode = CommandTreeBranchNode<
  string,
  ParamMode | undefined,
  ReadonlyArray<AnyTreeSharedDescriptor>,
  ReadonlyArray<AnyCommandTreeBranchChild>,
  unknown,
  unknown,
  unknown,
  unknown
>;

export type AnyCommandTreeBranchChild = AnyCommandTreeLeafNode | AnyCommandTreeBranchNode;

export interface CommandTreeGroupNode<
  Name extends string = string,
  Children extends ReadonlyArray<AnyCommandTreeGroupChild> =
    ReadonlyArray<AnyCommandTreeGroupChild>,
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
> {
  readonly _tag: "CommandTreeGroup";
  readonly name: Name;
  readonly description: string;
  readonly children: Children;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>>;
  readonly _types?: {
    readonly e: () => E;
    readonly r: () => R;
    readonly ackR: () => AckR;
    readonly autoR: () => AutoR;
  };
}

export type AnyCommandTreeGroupChild =
  | AnyCommandTreeBranchNode
  | LeafCommandRouteDefinition<unknown, unknown, unknown, unknown>;

export type AnyCommandTreeGroupNode = CommandTreeGroupNode<
  string,
  ReadonlyArray<AnyCommandTreeGroupChild>,
  unknown,
  unknown,
  unknown,
  unknown
>;

export type AnyCommandTreeRootChild =
  | AnyCommandTreeGroupNode
  | AnyCommandTreeBranchNode
  | LeafCommandRouteDefinition<unknown, unknown, unknown, unknown>;

export interface CommandTreeRootNode<
  Name extends string = string,
  Children extends ReadonlyArray<AnyCommandTreeRootChild> = ReadonlyArray<AnyCommandTreeRootChild>,
  E = never,
  R = never,
  AckR = never,
  AutoR = never,
> {
  readonly _tag: "CommandTreeRoot";
  readonly name: Name;
  readonly description: string;
  readonly children: Children;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>>;
  readonly _types?: {
    readonly e: () => E;
    readonly r: () => R;
    readonly ackR: () => AckR;
    readonly autoR: () => AutoR;
  };
}

export type AnyCommandTreeRootNode = CommandTreeRootNode<
  string,
  ReadonlyArray<AnyCommandTreeRootChild>,
  unknown,
  unknown,
  unknown,
  unknown
>;

type ExtractNodeE<N> =
  N extends CommandTreeLeafNode<any, any, any, infer E, any, any, any>
    ? E
    : N extends CommandTreeBranchNode<any, any, any, any, infer E, any, any, any>
      ? E
      : N extends CommandTreeGroupNode<any, any, infer E, any, any, any>
        ? E
        : N extends CommandTreeRootNode<any, any, infer E, any, any, any>
          ? E
          : N extends LeafCommandRouteDefinition<infer E, any, any, any>
            ? E
            : never;

type ExtractNodeR<N> =
  N extends CommandTreeLeafNode<any, any, any, any, infer R, any, any>
    ? R
    : N extends CommandTreeBranchNode<any, any, any, any, any, infer R, any, any>
      ? R
      : N extends CommandTreeGroupNode<any, any, any, infer R, any, any>
        ? R
        : N extends CommandTreeRootNode<any, any, any, infer R, any, any>
          ? R
          : N extends LeafCommandRouteDefinition<any, infer R, any, any>
            ? R
            : never;

type ExtractNodeAckR<N> =
  N extends CommandTreeLeafNode<any, any, any, any, any, infer AckR, any>
    ? AckR
    : N extends CommandTreeBranchNode<any, any, any, any, any, any, infer AckR, any>
      ? AckR
      : N extends CommandTreeGroupNode<any, any, any, any, infer AckR, any>
        ? AckR
        : N extends CommandTreeRootNode<any, any, any, any, infer AckR, any>
          ? AckR
          : N extends LeafCommandRouteDefinition<any, any, infer AckR, any>
            ? AckR
            : never;

type ExtractNodeAutoR<N> =
  N extends CommandTreeLeafNode<any, any, any, any, any, any, infer AutoR>
    ? AutoR
    : N extends CommandTreeBranchNode<any, any, any, any, any, any, any, infer AutoR>
      ? AutoR
      : N extends CommandTreeGroupNode<any, any, any, any, any, infer AutoR>
        ? AutoR
        : N extends CommandTreeRootNode<any, any, any, any, any, infer AutoR>
          ? AutoR
          : N extends LeafCommandRouteDefinition<any, any, any, infer AutoR>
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
      : Child extends CommandTreeBranchNode<any, any, any, infer SubChildren, any, any, any, any>
        ? CollectLeaves<SubChildren, readonly [...Depth, unknown]>
        : never
    : never;

type EffectiveShared<Shared extends ReadonlyArray<AnyTreeSharedDescriptor>> =
  number extends Shared["length"] ? readonly [] : Shared;

type ValidateInlineLeaf<
  Leaf extends AnyCommandTreeLeafNode,
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor>,
> =
  Leaf extends CommandTreeLeafNode<any, infer Params, any, any, any, any, any>
    ? Exclude<EffectiveParams<Params>[number]["kind"], InlineCompatibleParamKind> extends never
      ? [...EffectiveParams<Params>, ...EffectiveShared<Shared>]["length"] extends ValidInlineCount
        ? true
        : ConducordTypeError<"Inline branch exceeds Discord's 25-option cap ([...params, ...sharedOptions].length must be <= 24)">
      : ConducordTypeError<"TreeParam.attachment, TreeParam.color, and TreeParam.multiChoice are only supported in paramMode: 'modal'">
    : true;

type ValidateModalLeaf<Leaf extends AnyCommandTreeLeafNode, FastPath extends boolean> =
  Leaf extends CommandTreeLeafNode<any, infer Params, infer Policy, any, any, any, any>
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
  Extract<
    Children[number],
    CommandTreeBranchNode<any, ParamMode, any, any, any, any, any, any>
  > extends never
    ? true
    : ConducordTypeError<"Nested depth-4+ CommandTree.branch inherits paramMode from its depth-3 ancestor and must omit paramMode">;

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
      : ValidateSubBranchNoConflictingMode<Children> extends ConducordTypeError<infer Msg>
        ? ConducordTypeError<Msg>
        : Mode extends "modal"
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
            : unknown;

type ValidateGroupChildren<Children extends ReadonlyArray<AnyCommandTreeGroupChild>> =
  HasDuplicateName<Children> extends true
    ? ConducordTypeError<"Duplicate child name in CommandTree.group">
    : Children["length"] extends ValidDiscordChildCount
      ? Extract<
          Children[number],
          CommandTreeBranchNode<any, undefined, any, any, any, any, any, any>
        > extends never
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
  Mw extends MiddlewareInput<unknown, unknown>,
  HandlerE,
  HandlerR,
  VisE,
  VisR,
  Parent extends Readonly<Record<string, unknown>>,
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
  ) => Effect.Effect<
    void,
    HandlerE,
    HandlerR | ResponderRequirementsFor<NoInfer<Policy>> | MiddlewareInputProvides<NoInfer<Mw>>
  >;
}

export interface CommandTreeBranchConfig<
  Mode extends ParamMode | undefined,
  Shared extends ReadonlyArray<AnyTreeSharedDescriptor>,
  Children extends ReadonlyArray<AnyCommandTreeBranchChild>,
  Mw extends MiddlewareInput<unknown, unknown>,
  FastPath extends boolean,
  UseDraftStore extends boolean,
  ErrE,
  ErrR,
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
}

export interface CommandTreeGroupConfig<
  Children extends ReadonlyArray<AnyCommandTreeGroupChild>,
  Mw extends MiddlewareInput<unknown, unknown>,
> {
  readonly description: string;
  readonly children: Children & ValidateGroupChildren<NoInfer<Children>>;
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
}

export interface CommandTreeRootConfig<
  Children extends ReadonlyArray<AnyCommandTreeRootChild>,
  Mw extends MiddlewareInput<unknown, unknown>,
> {
  readonly description: string;
  readonly children: Children & ValidateRootChildren<NoInfer<Children>>;
  readonly middleware?: Mw & DisallowRespondersInMiddleware<NoInfer<Mw>>;
}

type NormalizeMiddlewareList = typeof resolveMiddlewareList;

export const createLeafNode = (normalize: NormalizeMiddlewareList) => {
  return <
    const Name extends string,
    const Params extends ReadonlyArray<AnyTreeParamDescriptor> = readonly [],
    const Policy extends LeafStaticAckPolicy = "Immediate",
    const Mw extends MiddlewareInput<unknown, unknown> = readonly [],
    HandlerE = never,
    HandlerR = never,
    VisE = never,
    VisR = never,
    Parent extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>,
  >(
    name: Name,
    config: CommandTreeLeafConfig<Params, Policy, Mw, HandlerE, HandlerR, VisE, VisR, Parent>,
  ): CommandTreeLeafNode<
    Name,
    Params,
    Policy,
    NoInfer<HandlerE> | MiddlewareInputError<NoInfer<Mw>> | NoInfer<VisE>,
    | Exclude<
        NoInfer<HandlerR>,
        ResponderRequirementsFor<NoInfer<Policy>> | MiddlewareInputProvides<NoInfer<Mw>>
      >
    | MiddlewareInputRequirements<NoInfer<Mw>>
    | NoInfer<VisR>
    | LeafDraftStoreRequirement<NoInfer<Params>>,
    | Exclude<
        MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
        MiddlewareInputPreAckProvides<NoInfer<Mw>>
      >
    | NoInfer<VisR>,
    MiddlewareInputAutoRequirements<NoInfer<Mw>> | NoInfer<VisR>
  > => ({
    _tag: "CommandTreeLeaf",
    name,
    description: config.description,
    params: (config.params ?? []) as Params,
    ackPolicy: (config.ackPolicy ?? "Immediate") as Policy,
    middleware: normalize(config.middleware as MiddlewareInput<any, any> | undefined),
    ...(config.visibilityGuard !== undefined ? { visibilityGuard: config.visibilityGuard } : {}),
    handler: config.handler as CommandTreeLeafNode["handler"],
  });
};

export const createBranchNode = (normalize: NormalizeMiddlewareList) => {
  return <
    const Name extends string,
    const Mode extends ParamMode | undefined = undefined,
    const Shared extends ReadonlyArray<AnyTreeSharedDescriptor> = readonly [],
    const Children extends ReadonlyArray<AnyCommandTreeBranchChild> = readonly [],
    const Mw extends MiddlewareInput<unknown, unknown> = readonly [],
    const FastPath extends boolean = true,
    const UseDraftStore extends boolean = false,
    ErrE = never,
    ErrR = never,
  >(
    name: Name,
    config: CommandTreeBranchConfig<
      Mode,
      Shared,
      Children,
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
    ExtractNodeE<NoInfer<Children>[number]> | MiddlewareInputError<NoInfer<Mw>> | NoInfer<ErrE>,
    | ExtractNodeR<NoInfer<Children>[number]>
    | MiddlewareInputRequirements<NoInfer<Mw>>
    | Exclude<NoInfer<ErrR>, AllResponders>
    | (NoInfer<UseDraftStore> extends true ? CommandTreeDraftStore : never),
    ExtractNodeAckR<NoInfer<Children>[number]> | MiddlewareInputPreAckRequirements<NoInfer<Mw>>,
    ExtractNodeAutoR<NoInfer<Children>[number]> | MiddlewareInputAutoRequirements<NoInfer<Mw>>
  > => ({
    _tag: "CommandTreeBranch",
    name,
    description: config.description,
    paramMode: config.paramMode as Mode,
    sharedOptions: (config.sharedOptions ?? []) as Shared,
    children: config.children as Children,
    middleware: normalize(config.middleware as MiddlewareInput<any, any> | undefined),
    fastPath: config.fastPath ?? true,
    ephemeral: config.ephemeral ?? true,
    useDraftStore: config.useDraftStore ?? false,
    ...(config.renderMenu !== undefined ? { renderMenu: config.renderMenu } : {}),
    ...(config.onParamError !== undefined ? { onParamError: config.onParamError } : {}),
  });
};

export const createGroupNode = (normalize: NormalizeMiddlewareList) => {
  return <
    const Name extends string,
    const Children extends ReadonlyArray<AnyCommandTreeGroupChild> = readonly [],
    const Mw extends MiddlewareInput<unknown, unknown> = readonly [],
  >(
    name: Name,
    config: CommandTreeGroupConfig<Children, Mw>,
  ): CommandTreeGroupNode<
    Name,
    Children,
    ExtractNodeE<Children[number]> | MiddlewareInputError<Mw>,
    ExtractNodeR<Children[number]> | MiddlewareInputRequirements<Mw>,
    ExtractNodeAckR<Children[number]> | MiddlewareInputPreAckRequirements<Mw>,
    ExtractNodeAutoR<Children[number]> | MiddlewareInputAutoRequirements<Mw>
  > => ({
    _tag: "CommandTreeGroup",
    name,
    description: config.description,
    children: config.children as Children,
    middleware: normalize(config.middleware as MiddlewareInput<any, any> | undefined),
  });
};

export const createRootNode = (normalize: NormalizeMiddlewareList) => {
  return <
    const Name extends string,
    const Children extends ReadonlyArray<AnyCommandTreeRootChild> = readonly [],
    const Mw extends MiddlewareInput<unknown, unknown> = readonly [],
  >(
    name: Name,
    config: CommandTreeRootConfig<Children, Mw>,
  ): CommandTreeRootNode<
    Name,
    Children,
    ExtractNodeE<Children[number]> | MiddlewareInputError<Mw>,
    ExtractNodeR<Children[number]> | MiddlewareInputRequirements<Mw>,
    ExtractNodeAckR<Children[number]> | MiddlewareInputPreAckRequirements<Mw>,
    ExtractNodeAutoR<Children[number]> | MiddlewareInputAutoRequirements<Mw>
  > => ({
    _tag: "CommandTreeRoot",
    name,
    description: config.description,
    children: config.children as Children,
    middleware: normalize(config.middleware as MiddlewareInput<any, any> | undefined),
  });
};

export type InferBranchSharedRecord<B> =
  B extends CommandTreeBranchNode<any, any, infer Shared, any, any, any, any, any>
    ? InferTreeShared<Shared>
    : Readonly<Record<string, unknown>>;
