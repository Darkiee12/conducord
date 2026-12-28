import { resolveMiddlewareList } from "#bot/middleware";
import { createBranchNode, createGroupNode, createLeafNode, createRootNode } from "./types.ts";

export const CommandTree = {
  root: createRootNode(resolveMiddlewareList),
  group: createGroupNode(resolveMiddlewareList),
  branch: createBranchNode(resolveMiddlewareList),
  leaf: createLeafNode(resolveMiddlewareList),
} as const;

export { CommandTreePlugin, type CommandTreePluginConfig } from "./plugin.ts";

export {
  COMMAND_TREE_DRAFT_TTL_MS,
  CommandTreeDraftStore,
  CommandTreeDraftStoreFromCacheLayer,
  toSavedDraftAttachment,
  type CommandTreeDraftRecord,
  type DraftFieldValue,
  type CommandTreeDraftStoreService,
  type DraftStatus,
  type SavedDraftAttachment,
} from "./draft/index.ts";

export {
  TreeParam,
  TreeParamError,
  TreeShared,
  decodeCompactSharedValue,
  decodeInlineParamValue,
  decodeZigzagBase62,
  encodeCompactSharedValue,
  encodeZigzagBase62,
  expectedLabelForParam,
  type AnyTreeParamDescriptor,
  type AnyTreeSharedDescriptor,
  type CompactSharedKind,
  type HasDuplicateName,
  type InferTreeParams,
  type InferTreeShared,
  type InlineCompatibleParamKind,
  type TreeChoiceOption,
  type TreeParamDescriptor,
  type TreeParamKind,
  type TreeSharedDescriptor,
  type TreeSharedKind,
  type ValidCompactSharedCount,
  type ValidDiscordChildCount,
  type ValidInlineCount,
  type ValidModalCount,
  type ValidStatelessModalCount,
} from "./params/index.ts";

export type {
  AnyCommandTreeBranchChild,
  AnyCommandTreeBranchNode,
  AnyCommandTreeGroupChild,
  AnyCommandTreeGroupNode,
  AnyCommandTreeLeafNode,
  AnyCommandTreeRootChild,
  AnyCommandTreeRootNode,
  CommandTreeBranchConfig,
  CommandTreeBranchNode,
  CommandTreeGroupConfig,
  CommandTreeGroupNode,
  CommandTreeLeafConfig,
  CommandTreeLeafNode,
  CommandTreeRootConfig,
  CommandTreeRootNode,
  FastPathSafeAckPolicy,
  InferBranchSharedRecord,
  LeafStaticAckPolicy,
  OnParamErrorHandler,
  ParamMode,
  RenderMenuContext,
  RenderMenuHook,
  RootAckRequirementsOf,
  RootAutoRequirementsOf,
  RootErrorOf,
  RootRequirementsOf,
  TreeErrorResponse,
  TreeLeafHandlerContext,
  VisibilityGuard,
} from "./types.ts";
