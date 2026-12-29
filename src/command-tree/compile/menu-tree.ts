import { Data, Option } from "effect";
import type { AnyCommandTreeBranchChild, AnyCommandTreeBranchNode } from "#command-tree/types";
import { LeafIndex, MenuNodeIndex } from "#command-tree/wire/index";
import { truncateSurrogateSafe, truncateTailPreserving } from "./shared.ts";

const MAX_BREADCRUMB_LENGTH = 120;

export type MenuChildEntry = Data.TaggedEnum<{
  readonly Folder: {
    readonly nodeIdx: MenuNodeIndex;
    readonly name: string;
    readonly description: string;
    readonly descendantLeafIndices: ReadonlyArray<LeafIndex>;
  };
  readonly Leaf: {
    readonly leafIdx: LeafIndex;
    readonly name: string;
    readonly description: string;
  };
}>;

export const MenuChildEntry = Data.taggedEnum<MenuChildEntry>();

export interface MenuFolderNode {
  readonly nodeIdx: MenuNodeIndex;
  readonly parentNodeIdx: Option.Option<MenuNodeIndex>;
  readonly name: string;
  readonly description: string;
  readonly breadcrumb: string;
  readonly children: ReadonlyArray<MenuChildEntry>;
  readonly descendantLeafIndices: ReadonlyArray<LeafIndex>;
}

export interface CompiledMenuTree {
  readonly nodes: ReadonlyArray<MenuFolderNode>;
  readonly nodeByIdx: ReadonlyMap<MenuNodeIndex, MenuFolderNode>;
}

const formatBreadcrumb = (rootBreadcrumb: string, segments: ReadonlyArray<string>): string => {
  if (segments.length === 0) {
    return truncateSurrogateSafe(rootBreadcrumb, MAX_BREADCRUMB_LENGTH);
  }

  const raw = `${rootBreadcrumb} › ${segments.join(" › ")}`;

  return truncateTailPreserving(raw, MAX_BREADCRUMB_LENGTH);
};

export const buildMenuTree = <E, R, AckR, AutoR>(
  rootName: string,
  branchPath: string,
  branch: AnyCommandTreeBranchNode<E, R, AckR, AutoR>,
  leafIdxByPath: ReadonlyMap<string, LeafIndex>,
): CompiledMenuTree => {
  const rootBreadcrumb = `/${rootName} ${branchPath}`;
  const nodes: Array<MenuFolderNode> = [];
  const nodeByIdx = new Map<MenuNodeIndex, MenuFolderNode>();

  const buildFolder = (
    name: string,
    description: string,
    children: ReadonlyArray<AnyCommandTreeBranchChild<E, R, AckR, AutoR>>,
    parentNodeIdx: Option.Option<MenuNodeIndex>,
    pathPrefix: string,
    segments: ReadonlyArray<string>,
  ): MenuFolderNode => {
    const nodeIdx = MenuNodeIndex.make(nodes.length);
    const placeholderIndex = nodes.length;
    nodes.push({
      nodeIdx,
      parentNodeIdx,
      name,
      description,
      breadcrumb: formatBreadcrumb(rootBreadcrumb, segments),
      children: [],
      descendantLeafIndices: [],
    });

    const folderChildren: Array<AnyCommandTreeBranchNode<E, R, AckR, AutoR>> = [];

    const leafChildren: Array<
      Extract<AnyCommandTreeBranchChild<E, R, AckR, AutoR>, { readonly kind: "CommandTreeLeaf" }>
    > = [];

    for (const child of children) {
      if (child.kind === "CommandTreeBranch") {
        folderChildren.push(child);
      } else {
        leafChildren.push(child);
      }
    }

    folderChildren.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    leafChildren.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const entries: Array<MenuChildEntry> = [];
    const descendantLeafIndices: Array<LeafIndex> = [];

    for (const subBranch of folderChildren) {
      const subPath = pathPrefix.length > 0 ? `${pathPrefix}/${subBranch.name}` : subBranch.name;

      const subNode = buildFolder(
        subBranch.name,
        subBranch.description,
        subBranch.children,
        Option.some(nodeIdx),
        subPath,
        [...segments, subBranch.name],
      );

      entries.push(
        MenuChildEntry.Folder({
          nodeIdx: subNode.nodeIdx,
          name: subBranch.name,
          description: subBranch.description,
          descendantLeafIndices: subNode.descendantLeafIndices,
        }),
      );
      descendantLeafIndices.push(...subNode.descendantLeafIndices);
    }

    for (const leaf of leafChildren) {
      const leafPath = pathPrefix.length > 0 ? `${pathPrefix}/${leaf.name}` : leaf.name;
      const leafIdx = leafIdxByPath.get(leafPath);

      if (leafIdx !== undefined) {
        entries.push(
          MenuChildEntry.Leaf({
            leafIdx,
            name: leaf.name,
            description: leaf.description,
          }),
        );
        descendantLeafIndices.push(leafIdx);
      }
    }

    const completed: MenuFolderNode = {
      nodeIdx,
      parentNodeIdx,
      name,
      description,
      breadcrumb: formatBreadcrumb(rootBreadcrumb, segments),
      children: entries,
      descendantLeafIndices,
    };

    nodes[placeholderIndex] = completed;
    nodeByIdx.set(nodeIdx, completed);

    return completed;
  };

  buildFolder(branch.name, branch.description, branch.children, Option.none(), "", []);

  return { nodes, nodeByIdx };
};
