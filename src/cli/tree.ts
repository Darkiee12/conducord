import { Option } from "effect";
import type { ClaimedTreeNode, MountedPluginTreeNode } from "./codegen-plugin.ts";
import type { DiscoveredRoute } from "./generate.ts";

interface TreeNode {
  readonly label: string;
  readonly children: Map<string, TreeNode>;
}

const makeNode = (label: string): TreeNode => ({
  label,
  children: new Map<string, TreeNode>(),
});

const insertPath = (
  root: TreeNode,
  segments: ReadonlyArray<string>,
  prefixFirst?: string,
): TreeNode => {
  let cursor = root;

  for (const [index, segment] of segments.entries()) {
    const label = index === 0 && prefixFirst !== undefined ? `${prefixFirst}${segment}` : segment;
    const existing = cursor.children.get(label);

    if (existing !== undefined) {
      cursor = existing;
    } else {
      const next = makeNode(label);
      cursor.children.set(label, next);
      cursor = next;
    }
  }

  return cursor;
};

const insertClaimedNode = (parent: TreeNode, claimed: ClaimedTreeNode): void => {
  const existing = parent.children.get(claimed.label);
  const target = existing ?? makeNode(claimed.label);

  if (existing === undefined) {
    parent.children.set(claimed.label, target);
  }

  for (const child of claimed.children) {
    insertClaimedNode(target, child);
  }
};

const renderChildren = (node: TreeNode, indent: string, lines: Array<string>): void => {
  const entries = [...node.children.values()].sort((left, right) =>
    left.label.localeCompare(right.label),
  );

  for (const [index, child] of entries.entries()) {
    const isLast = index === entries.length - 1;
    const branch = isLast ? "└── " : "├── ";
    const nextIndent = `${indent}${isLast ? "    " : "│   "}`;

    lines.push(`${indent}${branch}${child.label}`);
    renderChildren(child, nextIndent, lines);
  }
};

export interface RouteTreeInput {
  readonly botRoutes: ReadonlyArray<Pick<DiscoveredRoute, "normalizedPath">>;
  readonly apiRoutes: ReadonlyArray<Pick<DiscoveredRoute, "normalizedPath">>;
  readonly pluginNodes?: ReadonlyArray<MountedPluginTreeNode>;
}

export const formatRouteTree = (input: RouteTreeInput): string => {
  const commandsRoot = makeNode("Commands");
  const actionsRoot = makeNode("Actions");
  const eventsRoot = makeNode("Events");
  const otherBotRoot = makeNode("Other");
  const apiRoot = makeNode("API");

  let commandCount = 0;
  let actionCount = 0;
  let eventCount = 0;
  let otherBotCount = 0;

  for (const route of input.botRoutes) {
    const parts = route.normalizedPath.split("/").filter((part) => part.length > 0);
    const [section, ...rest] = parts;

    if (section === "commands" && rest.length > 0) {
      commandCount += 1;
      insertPath(commandsRoot, rest, "/");
    } else if (section === "actions" && rest.length > 0) {
      actionCount += 1;
      insertPath(actionsRoot, rest);
    } else if (section === "events" && rest.length > 0) {
      eventCount += 1;
      insertPath(eventsRoot, rest);
    } else if (parts.length > 0) {
      otherBotCount += 1;
      insertPath(otherBotRoot, parts);
    }
  }

  const pluginNodes = input.pluginNodes ?? [];

  for (const mounted of pluginNodes) {
    commandCount += 1;

    const mountSegments = Option.isSome(mounted.groupSlug)
      ? [mounted.rootSlug, mounted.groupSlug.value]
      : [mounted.rootSlug];

    const mountPoint = insertPath(commandsRoot, mountSegments, "/");
    insertClaimedNode(mountPoint, mounted.node);
  }

  for (const route of input.apiRoutes) {
    const parts = route.normalizedPath.split("/").filter((part) => part.length > 0);

    if (parts.length > 0) {
      insertPath(apiRoot, parts, "/");
    }
  }

  const totalBotCount = input.botRoutes.length + pluginNodes.length;

  const root = makeNode(
    `Conducord Routes (${String(totalBotCount)} bot, ${String(input.apiRoutes.length)} api)`,
  );

  const sections: Array<{ readonly count: number; readonly node: TreeNode }> = [
    { count: commandCount, node: commandsRoot },
    { count: actionCount, node: actionsRoot },
    { count: eventCount, node: eventsRoot },
    { count: otherBotCount, node: otherBotRoot },
    { count: input.apiRoutes.length, node: apiRoot },
  ];

  const nonEmptySections = sections.filter((entry) => entry.count > 0);
  const lines: Array<string> = [root.label];

  if (nonEmptySections.length === 0) {
    lines.push(
      "└── No routes found. Add files under src/routes/bot/{commands,actions,events} or src/routes/api.",
    );

    return lines.join("\n");
  }

  for (const [index, entry] of nonEmptySections.entries()) {
    const isLast = index === nonEmptySections.length - 1;
    const branch = isLast ? "└── " : "├── ";
    const nextIndent = isLast ? "    " : "│   ";

    lines.push(`${branch}${entry.node.label} (${String(entry.count)})`);
    renderChildren(entry.node, nextIndent, lines);
  }

  return lines.join("\n");
};
