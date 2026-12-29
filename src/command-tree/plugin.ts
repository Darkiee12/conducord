import type { ActionRouteDefinition } from "#bot/action";
import { CommandGroup, SubcommandGroup } from "#bot/command";
import type { LeafCommandRouteDefinition, SubcommandGroupDefinition } from "#bot/command/types";
import type { StoredErrorFormatter } from "#bot/error-formatter";
import type { Invocation } from "#bot/invocation";
import type { AnyMiddleware } from "#bot/middleware";
import { Plugin, type PluginDefinition } from "#bot/plugin";
import type { AllResponders, AnyBotRoute } from "#bot/primitives";
import { compileInlineBranch } from "./compile/inline.ts";
import { compileModalBranch, type ModalBranchError } from "./compile/modal.ts";
import { toCommandDescription, toSlashCommandName } from "./compile/shared.ts";
import type {
  AnyCommandTreeBranchNode,
  AnyCommandTreeRootNode,
  RootAckRequirementsOf,
  RootAutoRequirementsOf,
  RootErrorOf,
  RootRequirementsOf,
} from "./types.ts";

export interface CommandTreePluginConfig<
  TreeE = never,
  TreeR = never,
  TreeAckR = never,
  TreeAutoR = never,
  Trees extends ReadonlyArray<AnyCommandTreeRootNode<TreeE, TreeR, TreeAckR, TreeAutoR>> =
    ReadonlyArray<AnyCommandTreeRootNode<TreeE, TreeR, TreeAckR, TreeAutoR>>,
> {
  readonly name?: string;
  readonly trees: Trees;
}

export interface CompiledBranchResult<E, R, AckR, AutoR, ErrR = never> {
  readonly subcommand: LeafCommandRouteDefinition<
    ModalBranchError<E>,
    Exclude<R, AllResponders>,
    AckR,
    AutoR | R
  >;
  readonly actions: ReadonlyArray<
    ActionRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders> | ErrR, never, AckR>
  >;
}

export const extractGroupMetaMiddleware = <MwE, MwR>(meta: {
  readonly preAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
  readonly postAckMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>>;
}): ReadonlyArray<AnyMiddleware<Invocation, MwE, MwR>> => [
  ...meta.preAckMiddleware,
  ...meta.postAckMiddleware,
];

export const extractGroupMetaErrorFormatters = <ErrR>(meta: {
  readonly onErrorChain: ReadonlyArray<StoredErrorFormatter<ErrR>>;
}): ReadonlyArray<StoredErrorFormatter<ErrR>> => meta.onErrorChain;

export const compileCommandTreeBranch = <
  E,
  R,
  AckR,
  AutoR,
  MetaE = never,
  MetaR = never,
  ErrR = never,
>(
  rootName: string,
  branchPath: string,
  branch: AnyCommandTreeBranchNode<E, R, AckR, AutoR, never>,
  actionInheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, MetaE, MetaR>> = [],
  actionInheritedOnErrorChain: ReadonlyArray<StoredErrorFormatter<ErrR>> = [],
): CompiledBranchResult<E | MetaE, R | MetaR, AckR, AutoR, ErrR> => {
  if (branch.paramMode === "modal") {
    return compileModalBranch<E | MetaE, R | MetaR, AckR, AutoR, ErrR>(
      rootName,
      branchPath,
      branch,
      {
        slashInheritedMiddleware: [],
        actionInheritedMiddleware,
        actionInheritedOnErrorChain,
      },
    );
  }

  return {
    subcommand: compileInlineBranch<E | MetaE, R | MetaR, AckR, AutoR>(branch, []),
    actions: [],
  };
};

const compileBranchNode = <E, R, AckR, AutoR>(
  rootName: string,
  branchPath: string,
  branch: AnyCommandTreeBranchNode<E, R, AckR, AutoR>,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>,
): CompiledBranchResult<E, R, AckR, AutoR> => {
  if (branch.paramMode === "modal") {
    return compileModalBranch(rootName, branchPath, branch, {
      slashInheritedMiddleware: inheritedMiddleware,
      actionInheritedMiddleware: inheritedMiddleware,
    });
  }

  return {
    subcommand: compileInlineBranch(branch, inheritedMiddleware),
    actions: [],
  };
};

const compileRootTree = <E, R, AckR, AutoR>(
  root: AnyCommandTreeRootNode<E, R, AckR, AutoR>,
): ReadonlyArray<AnyBotRoute<ModalBranchError<E>, Exclude<R, AllResponders>, AckR, AutoR | R>> => {
  const actions: Array<
    ActionRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders>, never, AckR>
  > = [];

  const children: Array<
    | LeafCommandRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders>, AckR, AutoR | R>
    | SubcommandGroupDefinition<ModalBranchError<E>, Exclude<R, AllResponders>, AckR, AutoR | R>
  > = [];

  for (const child of root.children) {
    if (child.kind === "CommandRoute") {
      children.push(child);
      continue;
    }

    if (child.kind === "CommandTreeBranch") {
      const compiled = compileBranchNode(root.name, child.name, child, root.middleware);
      children.push(compiled.subcommand);
      actions.push(...compiled.actions);
      continue;
    }

    const groupSubcommands: Array<
      LeafCommandRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders>, AckR, AutoR | R>
    > = [];

    const groupMiddleware = [...root.middleware, ...child.middleware];

    for (const groupChild of child.children) {
      if (groupChild.kind === "CommandRoute") {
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

    const firstGroupSub = groupSubcommands[0];

    if (firstGroupSub !== undefined) {
      const subGroup = SubcommandGroup.make({
        name: toSlashCommandName(child.name),
        description: toCommandDescription(child.description),
        subcommands: [firstGroupSub, ...groupSubcommands.slice(1)],
      });

      children.push(subGroup);
    }
  }

  const firstChild = children[0];

  if (firstChild === undefined) {
    return actions;
  }

  const groupRoute = CommandGroup.make({
    name: toSlashCommandName(root.name),
    description: toCommandDescription(root.description),
    subcommands: [firstChild, ...children.slice(1)],
  });

  return [groupRoute, ...actions];
};

function makeCommandTreePlugin<
  const Trees extends ReadonlyArray<AnyCommandTreeRootNode<unknown, unknown, unknown, unknown>>,
>(config: {
  readonly name?: string;
  readonly trees: Trees;
}): PluginDefinition<
  string,
  {
    readonly routeE: ModalBranchError<RootErrorOf<Trees[number]>>;
    readonly routeR: Exclude<RootRequirementsOf<Trees[number]>, AllResponders>;
    readonly routeAckR: RootAckRequirementsOf<Trees[number]>;
    readonly routeAutoR: RootAutoRequirementsOf<Trees[number]> | RootRequirementsOf<Trees[number]>;
    readonly layerE: never;
    readonly layerR: never;
    readonly mwE: never;
    readonly mwR: never;
    readonly mwProvides: never;
    readonly preMwProvides: never;
    readonly autoMwProvides: never;
    readonly httpE: never;
    readonly httpR: never;
    readonly daemonE: never;
    readonly daemonR: never;
    readonly ingressR: never;
  }
>;
function makeCommandTreePlugin(config: {
  readonly name?: string;
  readonly trees: ReadonlyArray<AnyCommandTreeRootNode<unknown, unknown, unknown, unknown>>;
}): PluginDefinition<
  string,
  {
    readonly routeE: unknown;
    readonly routeR: unknown;
    readonly routeAckR: unknown;
    readonly routeAutoR: unknown;
    readonly layerE: never;
    readonly layerR: never;
    readonly mwE: never;
    readonly mwR: never;
    readonly mwProvides: never;
    readonly preMwProvides: never;
    readonly autoMwProvides: never;
    readonly httpE: never;
    readonly httpR: never;
    readonly daemonE: never;
    readonly daemonR: never;
    readonly ingressR: never;
  }
> {
  const routes: Array<AnyBotRoute<unknown, unknown, unknown, unknown>> = [];

  for (const tree of config.trees) {
    routes.push(...compileRootTree(tree));
  }

  return Plugin.make({
    name: config.name ?? "conducord/command-tree",
    routes,
  });
}

export const CommandTreePlugin = {
  make: makeCommandTreePlugin,
} as const;
