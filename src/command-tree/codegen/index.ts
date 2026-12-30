import { Effect, Option, Predicate, Schema } from "effect";
import { SlashCommandName } from "#bot/metadata";
import {
  defineCodegenPlugin,
  type BotRouteContribution,
  type ClaimedSubtree,
  type ClaimedTreeNode,
  type CodegenImportSpec,
  type CodegenPlugin,
  type VirtualDirEntry,
  type VirtualFs,
} from "#cli/codegen-plugin";
import { CommandHierarchyError } from "#errors";
import { MAX_AUTOCOMPLETE_LENGTH } from "#command-tree/compile/shared";
import { MENU_DRAFT_LEAF_PATH } from "#command-tree/wire/model";

const BRANCH_META_FILENAMES = ["_branch.ts", "_branch.tsx"] as const;
const GROUP_META_FILENAMES = ["_group.ts", "_group.tsx"] as const;
const ALLOWED_EXTENSIONS = [".ts", ".tsx"] as const;

const IGNORED_FILE_SUFFIXES = [
  ".d.ts",
  ".gen.ts",
  ".test.ts",
  ".test.tsx",
  ".spec.ts",
  ".spec.tsx",
] as const;

const isValidSlashCommandName = Schema.is(SlashCommandName);

interface CommandTreeLeafPayload {
  readonly kind: "Leaf";
  readonly slug: string;
  readonly absolutePath: string;
  readonly leafPath: string;
}

interface CommandTreeFolderPayload {
  readonly kind: "Folder";
  readonly slug: string;
  readonly metaAbsolutePath: Option.Option<string>;
  readonly children: ReadonlyArray<CommandTreePayloadNode>;
}

type CommandTreePayloadNode = CommandTreeLeafPayload | CommandTreeFolderPayload;

export interface CommandTreeClaimPayload {
  readonly rootBranchMetaAbsolutePath: string;
  readonly children: ReadonlyArray<CommandTreePayloadNode>;
}

const isIgnoredFile = (name: string): boolean =>
  IGNORED_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix));

const stripAllowedExtension = (name: string): Option.Option<string> => {
  for (const ext of ALLOWED_EXTENSIONS) {
    if (name.endsWith(ext)) {
      return Option.some(name.slice(0, -ext.length));
    }
  }

  return Option.none();
};

const findMetaFiles = (
  entries: ReadonlyArray<VirtualDirEntry>,
  filenames: ReadonlyArray<string>,
): ReadonlyArray<VirtualDirEntry> =>
  entries.filter((entry) => entry.isFile && filenames.includes(entry.name));

const scanSubfolderEntry = (
  fs: VirtualFs,
  entry: VirtualDirEntry,
  relDirPath: string,
  pathPrefix: string,
  seenSlugs: Set<string>,
  leafFiles: Array<string>,
  metaFiles: Array<string>,
): Effect.Effect<
  Option.Option<{
    readonly folder: CommandTreeFolderPayload;
    readonly treeNode: ClaimedTreeNode;
    readonly leafCount: number;
  }>,
  CommandHierarchyError | import("#cli/codegen-plugin").CodegenIoError
> =>
  Effect.gen(function* () {
    if (entry.name.startsWith("_")) {
      return Option.none();
    }

    if (seenSlugs.has(entry.name)) {
      return yield* new CommandHierarchyError({
        path: entry.relPath,
        reason: `Duplicate slug "${entry.name}" in command-tree branch directory "${relDirPath}".`,
      });
    }

    seenSlugs.add(entry.name);

    const subEntries = yield* fs.readDir(entry.absolutePath);
    const subGroupMetas = findMetaFiles(subEntries, GROUP_META_FILENAMES);
    const firstSubGroupMeta = subGroupMetas[0];

    if (firstSubGroupMeta !== undefined) {
      return yield* new CommandHierarchyError({
        path: firstSubGroupMeta.relPath,
        reason: `"${firstSubGroupMeta.name}" is not allowed inside a command-tree branch. Use "_branch.ts" with CommandTree.defineSubBranch(...) instead.`,
      });
    }

    const subBranchMetas = findMetaFiles(subEntries, BRANCH_META_FILENAMES);

    if (subBranchMetas.length > 1) {
      return yield* new CommandHierarchyError({
        path: entry.relPath,
        reason: `Duplicate branch metadata files "_branch.ts" and "_branch.tsx" in "${entry.relPath}".`,
      });
    }

    const metaAbsolutePath =
      subBranchMetas[0] !== undefined
        ? Option.some(subBranchMetas[0].absolutePath)
        : Option.none<string>();

    const nextPrefix = pathPrefix.length > 0 ? `${pathPrefix}/${entry.name}` : entry.name;

    const subResult = yield* scanBranchFolder(
      fs,
      subEntries,
      entry.relPath,
      nextPrefix,
      leafFiles,
      metaFiles,
    );

    if (subResult.leafCount === 0) {
      return Option.none();
    }

    if (Option.isSome(metaAbsolutePath)) {
      metaFiles.push(metaAbsolutePath.value);
    }

    return Option.some({
      folder: {
        kind: "Folder",
        slug: entry.name,
        metaAbsolutePath,
        children: subResult.nodes,
      },
      treeNode: {
        label: `${entry.name}/`,
        children: subResult.treeChildren,
      },
      leafCount: subResult.leafCount,
    });
  });

const scanLeafEntry = (
  entry: VirtualDirEntry,
  relDirPath: string,
  pathPrefix: string,
  seenSlugs: Set<string>,
): Effect.Effect<
  Option.Option<{
    readonly leaf: CommandTreeLeafPayload;
    readonly treeNode: ClaimedTreeNode;
  }>,
  CommandHierarchyError
> =>
  Effect.gen(function* () {
    if (
      entry.isFile &&
      (entry.name === `${MENU_DRAFT_LEAF_PATH}.ts` || entry.name === `${MENU_DRAFT_LEAF_PATH}.tsx`)
    ) {
      return yield* new CommandHierarchyError({
        path: entry.relPath,
        reason: `Invalid command-tree leaf filename "${entry.name}": stem must not equal reserved "${MENU_DRAFT_LEAF_PATH}".`,
      });
    }

    if (!entry.isFile || entry.name.startsWith("_") || isIgnoredFile(entry.name)) {
      return Option.none();
    }

    const maybeStem = stripAllowedExtension(entry.name);

    if (Option.isNone(maybeStem)) {
      return Option.none();
    }

    const stem = maybeStem.value;

    if (
      stem.length === 0 ||
      stem.includes("/") ||
      stem.includes(":") ||
      stem === MENU_DRAFT_LEAF_PATH
    ) {
      return yield* new CommandHierarchyError({
        path: entry.relPath,
        reason: `Invalid command-tree leaf filename "${entry.name}": stem must be non-empty, contain no "/" or ":", and not equal reserved "${MENU_DRAFT_LEAF_PATH}".`,
      });
    }

    if (seenSlugs.has(stem)) {
      return yield* new CommandHierarchyError({
        path: entry.relPath,
        reason: `Duplicate leaf or folder slug "${stem}" in "${relDirPath}".`,
      });
    }

    seenSlugs.add(stem);

    const leafPath = pathPrefix.length > 0 ? `${pathPrefix}/${stem}` : stem;

    if (leafPath.length > MAX_AUTOCOMPLETE_LENGTH) {
      return yield* new CommandHierarchyError({
        path: entry.relPath,
        reason: `Command-tree leaf path "${leafPath}" exceeds Discord's ${String(MAX_AUTOCOMPLETE_LENGTH)}-character choice value limit.`,
      });
    }

    return Option.some({
      leaf: {
        kind: "Leaf",
        slug: stem,
        absolutePath: entry.absolutePath,
        leafPath,
      },
      treeNode: {
        label: stem,
        children: [],
      },
    });
  });

const scanBranchFolder = (
  fs: VirtualFs,
  entries: ReadonlyArray<VirtualDirEntry>,
  relDirPath: string,
  pathPrefix: string,
  leafFiles: Array<string>,
  metaFiles: Array<string>,
): Effect.Effect<
  {
    readonly nodes: ReadonlyArray<CommandTreePayloadNode>;
    readonly treeChildren: ReadonlyArray<ClaimedTreeNode>;
    readonly leafCount: number;
  },
  CommandHierarchyError | import("#cli/codegen-plugin").CodegenIoError
> =>
  Effect.gen(function* () {
    const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const seenSlugs = new Set<string>();
    const folders: Array<CommandTreeFolderPayload> = [];
    const leaves: Array<CommandTreeLeafPayload> = [];
    const folderTreeNodes: Array<ClaimedTreeNode> = [];
    const leafTreeNodes: Array<ClaimedTreeNode> = [];
    let leafCount = 0;

    for (const entry of sorted) {
      if (entry.isDirectory) {
        const scannedFolder = yield* scanSubfolderEntry(
          fs,
          entry,
          relDirPath,
          pathPrefix,
          seenSlugs,
          leafFiles,
          metaFiles,
        );

        if (Option.isSome(scannedFolder)) {
          folders.push(scannedFolder.value.folder);
          folderTreeNodes.push(scannedFolder.value.treeNode);
          leafCount += scannedFolder.value.leafCount;
        }

        continue;
      }

      const scannedLeaf = yield* scanLeafEntry(entry, relDirPath, pathPrefix, seenSlugs);

      if (Option.isSome(scannedLeaf)) {
        leafFiles.push(scannedLeaf.value.leaf.absolutePath);
        leaves.push(scannedLeaf.value.leaf);
        leafTreeNodes.push(scannedLeaf.value.treeNode);
        leafCount += 1;
      }
    }

    return {
      nodes: [...folders, ...leaves],
      treeChildren: [...folderTreeNodes, ...leafTreeNodes],
      leafCount,
    };
  });

const claimPayloads = new WeakMap<object, CommandTreeClaimPayload>();

export const commandTreeCodegen = (): CodegenPlugin =>
  defineCodegenPlugin({
    name: "conducord/command-tree",
    claimDirectory: (ctx) =>
      Effect.gen(function* () {
        const branchMetas = findMetaFiles(ctx.entries, BRANCH_META_FILENAMES);
        const rootBranchMeta = branchMetas[0];

        if (rootBranchMeta === undefined) {
          return Option.none();
        }

        if (branchMetas.length > 1) {
          return yield* new CommandHierarchyError({
            path: ctx.relPath,
            reason: `Duplicate branch metadata files "_branch.ts" and "_branch.tsx" in "${ctx.relPath}".`,
          });
        }

        if (ctx.depth === 1) {
          return yield* new CommandHierarchyError({
            path: rootBranchMeta.relPath,
            reason: `"${rootBranchMeta.name}" is only valid at depth 2 (commands/<root>/<branch>/) or depth 3 (commands/<root>/<group>/<branch>/), not at depth 1.`,
          });
        }

        const groupMetas = findMetaFiles(ctx.entries, GROUP_META_FILENAMES);
        const firstGroupMeta = groupMetas[0];

        if (firstGroupMeta !== undefined) {
          return yield* new CommandHierarchyError({
            path: ctx.relPath,
            reason: `Directory "${ctx.relPath}" cannot contain both "${firstGroupMeta.name}" and "${rootBranchMeta.name}".`,
          });
        }

        if (!isValidSlashCommandName(ctx.slug)) {
          return yield* new CommandHierarchyError({
            path: ctx.relPath,
            reason: `Invalid command-tree branch directory name "${ctx.slug}". Expected a valid Discord slash command name.`,
          });
        }

        const leafFiles: Array<string> = [];
        const metaFiles: Array<string> = [rootBranchMeta.absolutePath];

        const scanned = yield* scanBranchFolder(
          ctx.fs,
          ctx.entries,
          ctx.relPath,
          "",
          leafFiles,
          metaFiles,
        );

        if (scanned.leafCount === 0) {
          return yield* new CommandHierarchyError({
            path: ctx.relPath,
            reason: `Command-tree branch directory "${ctx.relPath}" must contain at least one leaf command file.`,
          });
        }

        const payloadToken = {};
        claimPayloads.set(payloadToken, {
          rootBranchMetaAbsolutePath: rootBranchMeta.absolutePath,
          children: scanned.nodes,
        });

        const claimed: ClaimedSubtree = {
          kind: "CommandSubtree",
          rootSlug: ctx.rootSlug,
          groupSlug: ctx.groupSlug,
          branchSlug: ctx.slug,
          claimedRelPath: ctx.relPath,
          claimedAbsoluteDir: ctx.absoluteDir,
          leafFiles,
          metaFiles,
          treeNode: {
            label: `${ctx.slug} (command-tree)`,
            children: scanned.treeChildren,
          },
          payload: payloadToken,
        };

        return Option.some(claimed);
      }),

    emitBotContributions: (ctx) =>
      Effect.gen(function* () {
        const sortedClaimed = [...ctx.claimed].sort((a, b) =>
          a.claimedRelPath < b.claimedRelPath ? -1 : a.claimedRelPath > b.claimedRelPath ? 1 : 0,
        );

        const contributions: Array<BotRouteContribution> = [];

        for (const claimed of sortedClaimed) {
          const payload = Predicate.isObject(claimed.payload)
            ? claimPayloads.get(claimed.payload)
            : undefined;

          if (payload === undefined) {
            return yield* Effect.die(
              `Missing internal command-tree claim payload for "${claimed.claimedRelPath}".`,
            );
          }

          const imports: Array<CodegenImportSpec> = [];
          const namedFromCommandTree = new Set<string>(["compileCommandTreeBranch"]);

          const branchIdent = ctx.allocIdent("ctBranch");
          imports.push({
            from: ctx.toRelativeImport(payload.rootBranchMetaAbsolutePath),
            defaultAs: branchIdent,
          });

          const renderChildNode = (node: CommandTreePayloadNode, indent: string): string => {
            if (node.kind === "Leaf") {
              const leafIdent = ctx.allocIdent("ctLeaf");
              imports.push({
                from: ctx.toRelativeImport(node.absolutePath),
                defaultAs: leafIdent,
              });

              return `${indent}${leafIdent}.bind(${JSON.stringify(node.slug)}),`;
            }

            const innerIndent = `${indent}  `;

            if (Option.isSome(node.metaAbsolutePath)) {
              const subIdent = ctx.allocIdent("ctSub");
              imports.push({
                from: ctx.toRelativeImport(node.metaAbsolutePath.value),
                defaultAs: subIdent,
              });

              const renderedChildren = node.children
                .map((child) => renderChildNode(child, innerIndent))
                .join("\n");

              return `${indent}${subIdent}.bind(${JSON.stringify(node.slug)}, [\n${renderedChildren}\n${indent}]),`;
            }

            namedFromCommandTree.add("CommandTree");

            const renderedSyntheticChildren = node.children
              .map((child) => renderChildNode(child, `${innerIndent}  `))
              .join("\n");

            return [
              `${indent}CommandTree.branch(${JSON.stringify(node.slug)}, {`,
              `${innerIndent}description: ${JSON.stringify(node.slug)},`,
              `${innerIndent}children: [`,
              renderedSyntheticChildren,
              `${innerIndent}],`,
              `${indent}}),`,
            ].join("\n");
          };

          const renderedChildren = payload.children
            .map((child) => renderChildNode(child, "    "))
            .join("\n");

          const metaIdents = ctx.getGroupMetaIdents(claimed.rootSlug, claimed.groupSlug);
          const mwSpreads: Array<string> = [];
          const errSpreads: Array<string> = [];

          if (Option.isSome(metaIdents.rootMetaIdent)) {
            namedFromCommandTree.add("extractGroupMetaMiddleware");
            mwSpreads.push(`...extractGroupMetaMiddleware(${metaIdents.rootMetaIdent.value})`);
          }

          if (Option.isSome(metaIdents.subgroupMetaIdent)) {
            namedFromCommandTree.add("extractGroupMetaMiddleware");
            namedFromCommandTree.add("extractGroupMetaErrorFormatters");
            mwSpreads.push(`...extractGroupMetaMiddleware(${metaIdents.subgroupMetaIdent.value})`);
            errSpreads.push(
              `...extractGroupMetaErrorFormatters(${metaIdents.subgroupMetaIdent.value})`,
            );
          }

          if (Option.isSome(metaIdents.rootMetaIdent)) {
            namedFromCommandTree.add("extractGroupMetaErrorFormatters");
            errSpreads.push(
              `...extractGroupMetaErrorFormatters(${metaIdents.rootMetaIdent.value})`,
            );
          }

          const branchPath = Option.isSome(claimed.groupSlug)
            ? `${claimed.groupSlug.value}/${claimed.branchSlug}`
            : claimed.branchSlug;

          const compiledIdent = ctx.allocIdent("ctCompiled");

          const mwArg =
            mwSpreads.length > 0 || errSpreads.length > 0 ? `,\n  [${mwSpreads.join(", ")}]` : "";

          const errArg = errSpreads.length > 0 ? `,\n  [${errSpreads.join(", ")}]` : "";

          const declaration = [
            `const ${compiledIdent} = compileCommandTreeBranch(`,
            `  ${JSON.stringify(claimed.rootSlug)},`,
            `  ${JSON.stringify(branchPath)},`,
            `  ${branchIdent}.bind(${JSON.stringify(claimed.branchSlug)}, [`,
            renderedChildren,
            `  ])${mwArg}${errArg}`,
            `);`,
          ].join("\n");

          imports.unshift({
            from: "conducord/command-tree",
            named: [...namedFromCommandTree].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
          });

          contributions.push({
            imports,
            declarations: [declaration],
            rootSlug: claimed.rootSlug,
            groupSlug: claimed.groupSlug,
            branchSlug: claimed.branchSlug,
            subcommandExpr: `${compiledIdent}.subcommand`,
            spreadActionExprs: [`...${compiledIdent}.actions`],
            treeNode: claimed.treeNode,
          });
        }

        return contributions;
      }),
  });
