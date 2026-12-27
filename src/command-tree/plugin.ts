import type { ActionRouteDefinition } from "#bot/action";
import { CommandGroup, SubcommandGroup } from "#bot/command";
import type { LeafCommandRouteDefinition, SubcommandGroupDefinition } from "#bot/command/types";
import type { Invocation } from "#bot/invocation";
import type { CommandDescription, SlashCommandName } from "#bot/metadata";
import type { AnyMiddleware } from "#bot/middleware";
import { Plugin, type EmptyPluginSpec, type PluginDefinition } from "#bot/plugin";
import type { AnyBotRoute } from "#bot/primitives";
import { compileInlineBranch } from "./compile-inline.ts";
import { compileModalBranch } from "./compile-modal.ts";
import type {
  AnyCommandTreeBranchNode,
  AnyCommandTreeRootNode,
  RootAckRequirementsOf,
  RootAutoRequirementsOf,
  RootErrorOf,
  RootRequirementsOf,
} from "./types.ts";

export interface CommandTreePluginConfig<Trees extends ReadonlyArray<AnyCommandTreeRootNode>> {
  readonly name?: string;
  readonly trees: Trees;
}

export interface CommandTreePluginSpec<
  Trees extends ReadonlyArray<AnyCommandTreeRootNode>,
> extends Omit<EmptyPluginSpec, "routeE" | "routeR" | "routeAckR" | "routeAutoR"> {
  readonly routeE: RootErrorOf<Trees[number]>;
  readonly routeR: RootRequirementsOf<Trees[number]>;
  readonly routeAckR: RootAckRequirementsOf<Trees[number]>;
  readonly routeAutoR: RootAutoRequirementsOf<Trees[number]>;
}

const compileBranchNode = (
  rootName: string,
  branchPath: string,
  branch: AnyCommandTreeBranchNode,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>>,
): {
  readonly subcommand: LeafCommandRouteDefinition<any, any, any, any>;
  readonly actions: ReadonlyArray<ActionRouteDefinition<any, any, any, any, any>>;
} => {
  if (branch.paramMode === "modal") {
    return compileModalBranch(rootName, branchPath, branch, inheritedMiddleware);
  }

  return {
    subcommand: compileInlineBranch(branch, inheritedMiddleware),
    actions: [],
  };
};

const compileRootTree = (
  root: AnyCommandTreeRootNode,
): ReadonlyArray<AnyBotRoute<any, any, any, any>> => {
  const actions: Array<ActionRouteDefinition<any, any, any, any, any>> = [];
  const children: Array<
    LeafCommandRouteDefinition<any, any, any, any> | SubcommandGroupDefinition<any, any, any, any>
  > = [];

  for (const child of root.children) {
    if ("kind" in child) {
      children.push(child);
      continue;
    }

    if (child._tag === "CommandTreeBranch") {
      const compiled = compileBranchNode(root.name, child.name, child, root.middleware);
      children.push(compiled.subcommand);
      actions.push(...compiled.actions);
      continue;
    }

    const groupSubcommands: Array<LeafCommandRouteDefinition<any, any, any, any>> = [];
    const groupMiddleware = [...root.middleware, ...child.middleware];

    for (const groupChild of child.children) {
      if ("kind" in groupChild) {
        groupSubcommands.push(groupChild);
        continue;
      }

      const compiled = compileBranchNode(
        root.name,
        `${child.name}/${groupChild.name}`,
        groupChild,
        groupMiddleware,
      );
      groupSubcommands.push(compiled.subcommand);
      actions.push(...compiled.actions);
    }

    if (groupSubcommands.length > 0) {
      const subGroup = SubcommandGroup.make({
        name: child.name as SlashCommandName,
        description: child.description as CommandDescription,
        subcommands: groupSubcommands as unknown as readonly [
          LeafCommandRouteDefinition<any, any, any, any>,
          ...ReadonlyArray<LeafCommandRouteDefinition<any, any, any, any>>,
        ],
      });
      children.push(subGroup);
    }
  }

  const groupRoute = CommandGroup.make({
    name: root.name as SlashCommandName,
    description: root.description as CommandDescription,
    subcommands: children as unknown as readonly [
      LeafCommandRouteDefinition<any, any, any, any>,
      ...ReadonlyArray<LeafCommandRouteDefinition<any, any, any, any>>,
    ],
  });

  return [
    groupRoute as unknown as AnyBotRoute<any, any, any, any>,
    ...(actions as unknown as ReadonlyArray<AnyBotRoute<any, any, any, any>>),
  ];
};

export const CommandTreePlugin = {
  make: <const Trees extends ReadonlyArray<AnyCommandTreeRootNode>>(
    config: CommandTreePluginConfig<Trees>,
  ): PluginDefinition<string, CommandTreePluginSpec<Trees>, never> => {
    const routes: Array<
      AnyBotRoute<
        RootErrorOf<Trees[number]>,
        RootRequirementsOf<Trees[number]>,
        RootAckRequirementsOf<Trees[number]>,
        RootAutoRequirementsOf<Trees[number]>
      >
    > = [];

    for (const tree of config.trees) {
      routes.push(...compileRootTree(tree));
    }

    return Plugin.make({
      name: config.name ?? "conducord/command-tree",
      routes,
    }) as unknown as PluginDefinition<string, CommandTreePluginSpec<Trees>, never>;
  },
} as const;
