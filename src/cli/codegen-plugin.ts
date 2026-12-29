import { Data, Predicate, type Effect, type Option } from "effect";
import type { CommandHierarchyError } from "#errors";

export const CodegenPluginTypeId: unique symbol = Symbol.for("conducord/CodegenPlugin");

export type CodegenPluginTypeId = typeof CodegenPluginTypeId;

export class CodegenIoError extends Data.TaggedError("CodegenIoError")<{
  readonly path: string;
  readonly reason: string;
}> {}

export class CodegenPluginError extends Data.TaggedError("CodegenPluginError")<{
  readonly plugin: string;
  readonly path: string;
  readonly reason: string;
}> {}

export interface VirtualDirEntry {
  readonly name: string;
  readonly absolutePath: string;
  readonly relPath: string;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
}

export interface VirtualFs {
  readonly readDir: (
    absoluteDir: string,
  ) => Effect.Effect<ReadonlyArray<VirtualDirEntry>, CodegenIoError>;
}

export type ClaimScope = "commands";

export interface DirectoryClaimContext {
  readonly scope: ClaimScope;
  readonly depth: 1 | 2 | 3;
  readonly rootSlug: string;
  readonly groupSlug: Option.Option<string>;
  readonly slug: string;
  readonly relPath: string;
  readonly absoluteDir: string;
  readonly entries: ReadonlyArray<VirtualDirEntry>;
  readonly fs: VirtualFs;
}

export interface ClaimedTreeNode {
  readonly label: string;
  readonly children: ReadonlyArray<ClaimedTreeNode>;
}

export interface MountedPluginTreeNode {
  readonly rootSlug: string;
  readonly groupSlug: Option.Option<string>;
  readonly node: ClaimedTreeNode;
}

export interface ClaimedSubtree<Payload = unknown> {
  readonly kind: "CommandSubtree";
  readonly rootSlug: string;
  readonly groupSlug: Option.Option<string>;
  readonly branchSlug: string;
  readonly claimedRelPath: string;
  readonly claimedAbsoluteDir: string;
  readonly leafFiles: ReadonlyArray<string>;
  readonly metaFiles: ReadonlyArray<string>;
  readonly treeNode: ClaimedTreeNode;
  readonly payload: Payload;
}

export interface CodegenImportSpec {
  readonly from: string;
  readonly named?: ReadonlyArray<string>;
  readonly defaultAs?: string;
}

export interface EnclosingGroupMetaIdents {
  readonly rootMetaIdent: Option.Option<string>;
  readonly subgroupMetaIdent: Option.Option<string>;
}

export interface BotRouteContribution {
  readonly imports: ReadonlyArray<CodegenImportSpec>;
  readonly declarations: ReadonlyArray<string>;
  readonly rootSlug: string;
  readonly groupSlug: Option.Option<string>;
  readonly branchSlug: string;
  readonly subcommandExpr: string;
  readonly spreadActionExprs: ReadonlyArray<string>;
  readonly treeNode: ClaimedTreeNode;
}

export interface CodegenEmitContext<Payload = unknown> {
  readonly outDir: string;
  readonly toRelativeImport: (targetAbsolutePath: string) => string;
  readonly allocIdent: (prefix: string) => string;
  readonly getGroupMetaIdents: (
    rootSlug: string,
    groupSlug: Option.Option<string>,
  ) => EnclosingGroupMetaIdents;
  readonly claimed: ReadonlyArray<ClaimedSubtree<Payload>>;
}

export interface CodegenPluginConfig<Payload = unknown> {
  readonly name: string;
  readonly claimDirectory: (
    ctx: DirectoryClaimContext,
  ) => Effect.Effect<
    Option.Option<ClaimedSubtree<Payload>>,
    CodegenPluginError | CodegenIoError | CommandHierarchyError
  >;
  readonly emitBotContributions: (
    ctx: CodegenEmitContext<Payload>,
  ) => Effect.Effect<ReadonlyArray<BotRouteContribution>, CodegenPluginError>;
}

export interface CodegenPlugin<Payload = unknown> extends CodegenPluginConfig<Payload> {
  readonly [CodegenPluginTypeId]: CodegenPluginTypeId;
}

export const defineCodegenPlugin = <Payload = unknown>(
  config: CodegenPluginConfig<Payload>,
): CodegenPlugin<Payload> => ({
  [CodegenPluginTypeId]: CodegenPluginTypeId,
  ...config,
});

export const isCodegenPlugin = (value: unknown): value is CodegenPlugin =>
  Predicate.hasProperty(value, CodegenPluginTypeId) &&
  value[CodegenPluginTypeId] === CodegenPluginTypeId;
