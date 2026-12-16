import { watch, type FSWatcher } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { posix, relative, resolve, sep } from "node:path";
import { Cause, Data, Effect, Fiber, HashMap, HashSet, Option, Schema, type Scope } from "effect";
import { CustomId } from "#custom-id/codec";
import { SlashCommandName } from "#bot/metadata";
import { CommandHierarchyError, RouteCollisionError } from "#errors";

export class CodegenIoError extends Data.TaggedError("CodegenIoError")<{
  readonly path: string;
  readonly reason: string;
}> {}

export type RouteCodegenError = CodegenIoError | RouteCollisionError | CommandHierarchyError;

export interface DiscoveredRoute {
  readonly absolutePath: string;
  readonly normalizedPath: string;
  readonly importSpecifier: string;
  readonly identifier: string;
}

export interface ApiContractTree {
  readonly children: Map<string, ApiContractTree>;
  readonly identifier: Option.Option<string>;
  readonly routePath: Option.Option<string>;
}

export interface RouteCodegenOptions {
  readonly routesDir: string;
  readonly outDir: string;
}

export interface RouteCodegenResult {
  readonly botRoutes: ReadonlyArray<DiscoveredRoute>;
  readonly apiRoutes: ReadonlyArray<DiscoveredRoute>;
  readonly botManifestPath: string;
  readonly apiManifestPath: string;
  readonly actionsManifestPath: string;
  readonly botManifestContent: string;
  readonly apiManifestContent: string;
  readonly actionsManifestContent: string;
}

export interface RouteCodegenEmitResult extends RouteCodegenResult {
  readonly botChanged: boolean;
  readonly apiChanged: boolean;
  readonly actionsChanged: boolean;
}

export interface RouteCodegenWatchOptions extends RouteCodegenOptions {
  readonly debounceMs?: number;
  readonly onGenerated?: (result: RouteCodegenEmitResult) => Effect.Effect<void>;
  readonly onError?: (cause: Cause.Cause<RouteCodegenError>) => Effect.Effect<void>;
}

const DEFAULT_WATCH_DEBOUNCE_MS = 100;

const isValidSlashCommandName = Schema.is(SlashCommandName);

const MAX_CHILDREN_PER_GROUP = 25;

const IGNORED_FILE_SUFFIXES = [
  ".d.ts",
  ".gen.ts",
  ".test.ts",
  ".test.tsx",
  ".spec.ts",
  ".spec.tsx",
];

const ALLOWED_EXTENSIONS = [".ts", ".tsx"];

const GROUP_META_FILENAMES = ["_group.ts", "_group.tsx"] as const;

const RecursiveUnsupportedError = Schema.Struct({
  code: Schema.Literal("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM"),
});

const isRecursiveUnsupportedError = Schema.is(RecursiveUnsupportedError);

interface RawDirEntry {
  readonly name: string;
  readonly absolutePath: string;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
}

interface RawCommandLeaf {
  readonly slug: string;
  readonly absolutePath: string;
}

interface RawSubgroupNode {
  readonly kind: "SubcommandGroup";
  readonly slug: string;
  readonly metaPath: Option.Option<string>;
  readonly subcommands: ReadonlyArray<RawCommandLeaf>;
}

interface RawCommandGroupNode {
  readonly kind: "CommandGroup";
  readonly slug: string;
  readonly metaPath: Option.Option<string>;
  readonly children: ReadonlyArray<
    { readonly kind: "Leaf"; readonly leaf: RawCommandLeaf } | RawSubgroupNode
  >;
}

type RawCommandTreeEntry =
  | { readonly kind: "Leaf"; readonly leaf: RawCommandLeaf }
  | RawCommandGroupNode;

interface ScannedDirParts {
  readonly groupMeta: Option.Option<string>;
  readonly leaves: ReadonlyArray<RawCommandLeaf>;
  readonly subdirs: ReadonlyArray<RawDirEntry>;
}

interface DiscoveredCommandTree {
  readonly entries: ReadonlyArray<RawCommandTreeEntry>;
  readonly leafPaths: ReadonlyArray<string>;
  readonly metaPaths: ReadonlyArray<string>;
}

const toPosixPath = (filePath: string): string => filePath.split(sep).join(posix.sep);

const stripExtension = (filePath: string): string => {
  for (const ext of ALLOWED_EXTENSIONS) {
    if (filePath.endsWith(ext)) {
      return filePath.slice(0, -ext.length);
    }
  }

  return filePath;
};

const isGroupMetaFile = (name: string): boolean =>
  GROUP_META_FILENAMES.some((metaName) => metaName === name);

const isRouteFile = (name: string): boolean => {
  if (name.startsWith("_") || name.startsWith(".")) {
    return false;
  }

  for (const suffix of IGNORED_FILE_SUFFIXES) {
    if (name.endsWith(suffix)) {
      return false;
    }
  }

  return ALLOWED_EXTENSIONS.some((ext) => name.endsWith(ext));
};

const kebabToCamel = (segment: string): string =>
  segment.replace(/-([a-zA-Z0-9])/g, (_match, next: string) => next.toUpperCase());

const toRelativeImport = (outDir: string, targetAbsolutePath: string): string => {
  const rel = toPosixPath(relative(outDir, stripExtension(targetAbsolutePath)));

  return rel.startsWith(".") ? rel : `./${rel}`;
};

const ErrnoCodeSchema = Schema.Struct({ code: Schema.String });
const decodeErrnoCode = Schema.decodeUnknownOption(ErrnoCodeSchema);

const readDirEntries = (dir: string): Effect.Effect<ReadonlyArray<RawDirEntry>, CodegenIoError> =>
  Effect.tryPromise({
    try: async () => {
      const entries = await readdir(dir, { withFileTypes: true }).catch((err) => {
        const parsed = decodeErrnoCode(err);

        if (Option.isSome(parsed) && parsed.value.code === "ENOENT") {
          return [];
        }

        throw err;
      });

      return entries
        .map((entry) => ({
          name: entry.name,
          absolutePath: resolve(dir, entry.name),
          isDirectory: entry.isDirectory(),
          isFile: entry.isFile(),
        }))
        .sort((left, right) => left.name.localeCompare(right.name));
    },
    catch: (err) =>
      new CodegenIoError({
        path: dir,
        reason: err instanceof Error ? err.message : String(err),
      }),
  });

const walkDirAsync = async (dir: string): Promise<Array<string>> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch((err) => {
    const parsed = decodeErrnoCode(err);

    if (Option.isSome(parsed) && parsed.value.code === "ENOENT") {
      return [];
    }

    throw err;
  });

  const files: Array<string> = [];
  const subDirPromises: Array<Promise<Array<string>>> = [];

  for (const entry of entries) {
    const fullPath = resolve(dir, entry.name);

    if (entry.isDirectory()) {
      if (!entry.name.startsWith("_") && !entry.name.startsWith(".")) {
        subDirPromises.push(walkDirAsync(fullPath));
      }
    } else if (entry.isFile() && isRouteFile(entry.name)) {
      files.push(fullPath);
    }
  }

  const nestedGroups = await Promise.all(subDirPromises);

  for (const group of nestedGroups) {
    files.push(...group);
  }

  files.sort();

  return files;
};

const walkDirectory = (dir: string): Effect.Effect<ReadonlyArray<string>, CodegenIoError> =>
  Effect.tryPromise({
    try: () => walkDirAsync(dir),
    catch: (err) =>
      new CodegenIoError({
        path: dir,
        reason: err instanceof Error ? err.message : String(err),
      }),
  });

const hasAnyCommandContent = (dir: string): Effect.Effect<boolean, CodegenIoError> =>
  Effect.gen(function* () {
    const entries = yield* readDirEntries(dir);

    for (const entry of entries) {
      if (entry.isFile && (isRouteFile(entry.name) || isGroupMetaFile(entry.name))) {
        return true;
      }

      if (entry.isDirectory && !entry.name.startsWith("_") && !entry.name.startsWith(".")) {
        if (yield* hasAnyCommandContent(entry.absolutePath)) {
          return true;
        }
      }
    }

    return false;
  });

const validateCommandSlug = (
  slug: string,
  relPath: string,
): Effect.Effect<void, CommandHierarchyError> =>
  isValidSlashCommandName(slug)
    ? Effect.void
    : Effect.fail(
        new CommandHierarchyError({
          path: relPath,
          reason: `Command segment "${slug}" must be a valid Discord SlashCommandName (1-32 lowercase characters).`,
        }),
      );

const scanCommandDir = (
  dir: string,
  relDir: string,
): Effect.Effect<ScannedDirParts, CodegenIoError | CommandHierarchyError> =>
  Effect.gen(function* () {
    const entries = yield* readDirEntries(dir);
    let groupMeta: Option.Option<string> = Option.none();
    let seenSlugs = HashSet.empty<string>();
    const leaves: Array<RawCommandLeaf> = [];
    const subdirs: Array<RawDirEntry> = [];

    for (const entry of entries) {
      if (entry.isDirectory) {
        if (!entry.name.startsWith("_") && !entry.name.startsWith(".")) {
          subdirs.push(entry);
        }

        continue;
      }

      if (!entry.isFile) {
        continue;
      }

      if (isGroupMetaFile(entry.name)) {
        if (Option.isSome(groupMeta)) {
          return yield* new CommandHierarchyError({
            path: relDir.length > 0 ? `${relDir}/${entry.name}` : entry.name,
            reason: `Duplicate _group metadata files (.ts and .tsx) in "${relDir || "commands"}".`,
          });
        }

        groupMeta = Option.some(entry.absolutePath);
        continue;
      }

      if (!isRouteFile(entry.name)) {
        continue;
      }

      const slug = stripExtension(entry.name);
      const leafPath = relDir.length > 0 ? `${relDir}/${slug}` : slug;

      if (HashSet.has(seenSlugs, slug)) {
        return yield* new CommandHierarchyError({
          path: leafPath,
          reason: `Duplicate command file stem "${slug}" (.ts and .tsx) in "${relDir || "commands"}".`,
        });
      }

      yield* validateCommandSlug(slug, leafPath);
      seenSlugs = HashSet.add(seenSlugs, slug);
      leaves.push({ slug, absolutePath: entry.absolutePath });
    }

    return { groupMeta, leaves, subdirs };
  });

const scanSubcommandGroupDir = (
  dir: string,
  relPath: string,
  slug: string,
): Effect.Effect<Option.Option<RawSubgroupNode>, CodegenIoError | CommandHierarchyError> =>
  Effect.gen(function* () {
    const parts = yield* scanCommandDir(dir, relPath);

    for (const nestedDir of parts.subdirs) {
      if (yield* hasAnyCommandContent(nestedDir.absolutePath)) {
        return yield* new CommandHierarchyError({
          path: `${relPath}/${nestedDir.name}`,
          reason: `Command hierarchy at "${relPath}/${nestedDir.name}" exceeds Discord's maximum depth of 3.`,
        });
      }
    }

    if (parts.leaves.length === 0) {
      if (Option.isSome(parts.groupMeta)) {
        return yield* new CommandHierarchyError({
          path: relPath,
          reason: `Subcommand group "${relPath}" defines _group metadata but contains no subcommand files.`,
        });
      }

      return Option.none();
    }

    yield* validateCommandSlug(slug, relPath);

    if (parts.leaves.length > MAX_CHILDREN_PER_GROUP) {
      return yield* new CommandHierarchyError({
        path: relPath,
        reason: `Subcommand group "${relPath}" contains ${String(parts.leaves.length)} subcommands, exceeding Discord's limit of ${String(MAX_CHILDREN_PER_GROUP)}.`,
      });
    }

    return Option.some({
      kind: "SubcommandGroup",
      slug,
      metaPath: parts.groupMeta,
      subcommands: parts.leaves,
    });
  });

const scanCommandGroupDir = (
  dir: string,
  slug: string,
): Effect.Effect<Option.Option<RawCommandGroupNode>, CodegenIoError | CommandHierarchyError> =>
  Effect.gen(function* () {
    const parts = yield* scanCommandDir(dir, slug);

    let leafSlugs = HashSet.empty<string>();

    for (const leaf of parts.leaves) {
      leafSlugs = HashSet.add(leafSlugs, leaf.slug);
    }

    const children: Array<
      { readonly kind: "Leaf"; readonly leaf: RawCommandLeaf } | RawSubgroupNode
    > = parts.leaves.map((leaf) => ({ kind: "Leaf" as const, leaf }));

    for (const subDir of parts.subdirs) {
      const subPath = `${slug}/${subDir.name}`;

      const maybeSubgroup = yield* scanSubcommandGroupDir(
        subDir.absolutePath,
        subPath,
        subDir.name,
      );

      if (Option.isNone(maybeSubgroup)) {
        continue;
      }

      if (HashSet.has(leafSlugs, subDir.name)) {
        return yield* new CommandHierarchyError({
          path: subPath,
          reason: `Subcommand "${subPath}" collides with subcommand group folder "${subPath}/".`,
        });
      }

      children.push(maybeSubgroup.value);
    }

    if (children.length === 0) {
      if (Option.isSome(parts.groupMeta)) {
        return yield* new CommandHierarchyError({
          path: slug,
          reason: `Command group "${slug}" defines _group metadata but contains no subcommand files.`,
        });
      }

      return Option.none();
    }

    yield* validateCommandSlug(slug, slug);

    if (children.length > MAX_CHILDREN_PER_GROUP) {
      return yield* new CommandHierarchyError({
        path: slug,
        reason: `Command group "${slug}" contains ${String(children.length)} children, exceeding Discord's limit of ${String(MAX_CHILDREN_PER_GROUP)}.`,
      });
    }

    children.sort((left, right) => {
      const leftSlug = left.kind === "Leaf" ? left.leaf.slug : left.slug;
      const rightSlug = right.kind === "Leaf" ? right.leaf.slug : right.slug;

      return leftSlug.localeCompare(rightSlug);
    });

    return Option.some({
      kind: "CommandGroup",
      slug,
      metaPath: parts.groupMeta,
      children,
    });
  });

interface CollectedCommandPaths {
  readonly leafPaths: ReadonlyArray<string>;
  readonly metaPaths: ReadonlyArray<string>;
}

const collectCommandPaths = (
  entries: ReadonlyArray<RawCommandTreeEntry>,
): CollectedCommandPaths => {
  const leafPaths: Array<string> = [];
  const metaPaths: Array<string> = [];

  for (const entry of entries) {
    if (entry.kind === "Leaf") {
      leafPaths.push(entry.leaf.absolutePath);
      continue;
    }

    if (Option.isSome(entry.metaPath)) {
      metaPaths.push(entry.metaPath.value);
    }

    for (const child of entry.children) {
      if (child.kind === "Leaf") {
        leafPaths.push(child.leaf.absolutePath);
        continue;
      }

      if (Option.isSome(child.metaPath)) {
        metaPaths.push(child.metaPath.value);
      }

      for (const leaf of child.subcommands) {
        leafPaths.push(leaf.absolutePath);
      }
    }
  }

  return { leafPaths, metaPaths };
};

const discoverCommandTree = (
  commandsDir: string,
): Effect.Effect<DiscoveredCommandTree, CodegenIoError | CommandHierarchyError> =>
  Effect.gen(function* () {
    const parts = yield* scanCommandDir(commandsDir, "");

    if (Option.isSome(parts.groupMeta)) {
      return yield* new CommandHierarchyError({
        path: "commands/_group",
        reason: "_group metadata file is not allowed directly at routes/bot/commands/.",
      });
    }

    let rootLeafSlugs = HashSet.empty<string>();

    for (const leaf of parts.leaves) {
      rootLeafSlugs = HashSet.add(rootLeafSlugs, leaf.slug);
    }

    const entries: Array<RawCommandTreeEntry> = parts.leaves.map((leaf) => ({
      kind: "Leaf" as const,
      leaf,
    }));

    for (const groupDir of parts.subdirs) {
      const maybeGroup = yield* scanCommandGroupDir(groupDir.absolutePath, groupDir.name);

      if (Option.isNone(maybeGroup)) {
        continue;
      }

      if (HashSet.has(rootLeafSlugs, groupDir.name)) {
        return yield* new CommandHierarchyError({
          path: groupDir.name,
          reason: `Top-level command "${groupDir.name}" collides with command group folder "${groupDir.name}/".`,
        });
      }

      entries.push(maybeGroup.value);
    }

    entries.sort((left, right) => {
      const leftSlug = left.kind === "Leaf" ? left.leaf.slug : left.slug;
      const rightSlug = right.kind === "Leaf" ? right.leaf.slug : right.slug;

      return leftSlug.localeCompare(rightSlug);
    });

    const { leafPaths, metaPaths } = collectCommandPaths(entries);

    return { entries, leafPaths, metaPaths };
  });

const discoverNonCommandBotFiles = (
  botDir: string,
): Effect.Effect<ReadonlyArray<string>, CodegenIoError> =>
  Effect.gen(function* () {
    const topEntries = yield* readDirEntries(botDir);
    const files: Array<string> = [];

    for (const entry of topEntries) {
      if (entry.isDirectory) {
        if (entry.name === "commands" || entry.name.startsWith("_") || entry.name.startsWith(".")) {
          continue;
        }

        const nested = yield* walkDirectory(entry.absolutePath);

        files.push(...nested);
      } else if (entry.isFile && isRouteFile(entry.name)) {
        files.push(entry.absolutePath);
      }
    }

    files.sort();

    return files;
  });

const discoverSection = (
  sectionDir: string,
  outDir: string,
  prefix: string,
): Effect.Effect<ReadonlyArray<DiscoveredRoute>, CodegenIoError> =>
  walkDirectory(sectionDir).pipe(
    Effect.map((files) =>
      files.map((absolutePath, index) => {
        const normalizedPath = stripExtension(toPosixPath(relative(sectionDir, absolutePath)));

        return {
          absolutePath,
          normalizedPath,
          importSpecifier: toRelativeImport(outDir, absolutePath),
          identifier: `${prefix}${String(index)}`,
        };
      }),
    ),
  );

const validateActionRouteHashes = (
  routes: ReadonlyArray<DiscoveredRoute>,
): Effect.Effect<void, RouteCollisionError> =>
  Effect.gen(function* () {
    let seen = HashMap.empty<string, string>();

    for (const route of routes) {
      if (!route.normalizedPath.startsWith("actions/")) {
        continue;
      }

      const key = yield* CustomId.hashRoutePath(route.normalizedPath);
      const existing = HashMap.get(seen, key);

      if (Option.isSome(existing)) {
        return yield* new RouteCollisionError({
          routeKey: key,
          paths: [existing.value, route.normalizedPath],
        });
      }

      seen = HashMap.set(seen, key, route.normalizedPath);
    }
  });

const firstLeafPath = (node: ApiContractTree): string => {
  if (Option.isSome(node.routePath)) {
    return node.routePath.value;
  }

  for (const child of node.children.values()) {
    const found = firstLeafPath(child);

    if (found.length > 0) {
      return found;
    }
  }

  return "";
};

const insertApiRoute = (
  root: ApiContractTree,
  route: DiscoveredRoute,
  segments: ReadonlyArray<string>,
  methodKey: string,
): Effect.Effect<void, RouteCollisionError> =>
  Effect.gen(function* () {
    let cursor = root;

    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];

      if (segment === undefined) {
        continue;
      }

      const isLeaf = index === segments.length - 1;
      const existing = cursor.children.get(segment);

      if (existing === undefined) {
        const nextNode: ApiContractTree = {
          children: new Map<string, ApiContractTree>(),
          identifier: isLeaf ? Option.some(route.identifier) : Option.none(),
          routePath: isLeaf ? Option.some(route.normalizedPath) : Option.none(),
        };

        cursor.children.set(segment, nextNode);
        cursor = nextNode;
      } else {
        if (Option.isSome(existing.identifier) || (isLeaf && existing.children.size > 0)) {
          return yield* new RouteCollisionError({
            routeKey: methodKey,
            paths: [firstLeafPath(existing), route.normalizedPath],
          });
        }

        cursor = existing;
      }
    }
  });

const buildApiContractTree = (
  routes: ReadonlyArray<DiscoveredRoute>,
): Effect.Effect<ApiContractTree, RouteCollisionError> =>
  Effect.gen(function* () {
    const root: ApiContractTree = {
      children: new Map<string, ApiContractTree>(),
      identifier: Option.none(),
      routePath: Option.none(),
    };

    let seenMethods = HashMap.empty<string, string>();

    for (const route of routes) {
      const segments = route.normalizedPath.split("/").map(kebabToCamel);
      const methodKey = segments.join(".");
      const existing = HashMap.get(seenMethods, methodKey);

      if (Option.isSome(existing)) {
        return yield* new RouteCollisionError({
          routeKey: methodKey,
          paths: [existing.value, route.normalizedPath],
        });
      }

      seenMethods = HashMap.set(seenMethods, methodKey, route.normalizedPath);
      yield* insertApiRoute(root, route, segments, methodKey);
    }

    return root;
  });

const renderContractTree = (node: ApiContractTree, indent: string): string => {
  const lines: Array<string> = [];

  for (const [key, child] of node.children) {
    if (Option.isSome(child.identifier)) {
      lines.push(`${indent}readonly ${key}: RpcContractEntry<typeof ${child.identifier.value}>;`);
    } else {
      lines.push(`${indent}readonly ${key}: {`);
      lines.push(renderContractTree(child, `${indent}  `));
      lines.push(`${indent}};`);
    }
  }

  return lines.join("\n");
};

const lookupIdentifier = (
  map: ReadonlyMap<string, DiscoveredRoute>,
  absolutePath: string,
): string => map.get(absolutePath)?.identifier ?? "";

const PRINT_WIDTH = 100;

interface FormattedArrayItem {
  readonly singleLine: Option.Option<string>;
  readonly renderMultiline: (itemIndent: string) => string;
}

const formatTwoArgCall = (
  indent: string,
  callee: string,
  firstArg: string,
  secondArg: string,
  suffix: string,
): string => {
  const singleLine = `${indent}${callee}(${firstArg}, ${secondArg})${suffix}`;

  if (singleLine.length <= PRINT_WIDTH) {
    return singleLine;
  }

  return [
    `${indent}${callee}(`,
    `${indent}  ${firstArg},`,
    `${indent}  ${secondArg},`,
    `${indent})${suffix}`,
  ].join("\n");
};

const formatArray = (
  prefix: string,
  suffix: string,
  indent: string,
  items: ReadonlyArray<FormattedArrayItem>,
): string => {
  if (items.length === 0) {
    return `${prefix}[]${suffix}`;
  }

  const singleLineParts: Array<string> = [];
  let canInline = true;

  for (const item of items) {
    if (Option.isNone(item.singleLine)) {
      canInline = false;
      break;
    }

    singleLineParts.push(item.singleLine.value);
  }

  if (canInline) {
    const inline = `${prefix}[${singleLineParts.join(", ")}]${suffix}`;

    if (inline.length <= PRINT_WIDTH) {
      return inline;
    }
  }

  const itemIndent = `${indent}  `;
  const body = items.map((item) => item.renderMultiline(itemIndent)).join("\n");

  return `${prefix}[\n${body}\n${indent}]${suffix}`;
};

const makeBindSubcommandItem = (identifier: string, slug: string): FormattedArrayItem => {
  const slugLiteral = JSON.stringify(slug);
  const defaultRef = `${identifier}.default`;

  return {
    singleLine: Option.some(`Command.bindName(${defaultRef}, ${slugLiteral})`),
    renderMultiline: (itemIndent) =>
      formatTwoArgCall(itemIndent, "Command.bindName", defaultRef, slugLiteral, ","),
  };
};

const makeCollectRouteModuleItem = (identifier: string, slug: string): FormattedArrayItem => {
  const slugLiteral = JSON.stringify(slug);

  return {
    singleLine: Option.some(`...Command.collectRouteModule(${identifier}, ${slugLiteral})`),
    renderMultiline: (itemIndent) =>
      formatTwoArgCall(itemIndent, "...Command.collectRouteModule", identifier, slugLiteral, ","),
  };
};

const makeCollectContextMenusItem = (identifier: string): FormattedArrayItem => ({
  singleLine: Option.some(`...Command.collectContextMenus(${identifier})`),
  renderMultiline: (itemIndent) => `${itemIndent}...Command.collectContextMenus(${identifier}),`,
});

const renderSubgroupExpr = (
  subgroup: RawSubgroupNode,
  routeByPath: ReadonlyMap<string, DiscoveredRoute>,
  metaByPath: ReadonlyMap<string, DiscoveredRoute>,
): string => {
  const metaLine = Option.match(subgroup.metaPath, {
    onNone: () => `        description: ${JSON.stringify(`${subgroup.slug} commands`)},`,
    onSome: (metaPath) => `        meta: ${lookupIdentifier(metaByPath, metaPath)},`,
  });

  const leaves = subgroup.subcommands.map((leaf) =>
    makeBindSubcommandItem(lookupIdentifier(routeByPath, leaf.absolutePath), leaf.slug),
  );

  const subcommandsBlock = formatArray("        subcommands: ", ",", "        ", leaves);

  return [
    "      SubcommandGroup.make({",
    `        name: ${JSON.stringify(subgroup.slug)},`,
    metaLine,
    subcommandsBlock,
    "      }),",
  ].join("\n");
};

const collectGroupLeafPaths = (group: RawCommandGroupNode): ReadonlyArray<string> => {
  const paths: Array<string> = [];

  for (const child of group.children) {
    if (child.kind === "Leaf") {
      paths.push(child.leaf.absolutePath);
    } else {
      for (const leaf of child.subcommands) {
        paths.push(leaf.absolutePath);
      }
    }
  }

  return paths;
};

const renderCommandEntryItems = (
  entry: RawCommandTreeEntry,
  routeByPath: ReadonlyMap<string, DiscoveredRoute>,
  metaByPath: ReadonlyMap<string, DiscoveredRoute>,
): ReadonlyArray<FormattedArrayItem> => {
  if (entry.kind === "Leaf") {
    return [
      makeCollectRouteModuleItem(
        lookupIdentifier(routeByPath, entry.leaf.absolutePath),
        entry.leaf.slug,
      ),
    ];
  }

  const metaLine = Option.match(entry.metaPath, {
    onNone: () => `    description: ${JSON.stringify(`${entry.slug} commands`)},`,
    onSome: (metaPath) => `    meta: ${lookupIdentifier(metaByPath, metaPath)},`,
  });

  const children: ReadonlyArray<FormattedArrayItem> = entry.children.map((child) =>
    child.kind === "Leaf"
      ? makeBindSubcommandItem(
          lookupIdentifier(routeByPath, child.leaf.absolutePath),
          child.leaf.slug,
        )
      : {
          singleLine: Option.none(),
          renderMultiline: () => renderSubgroupExpr(child, routeByPath, metaByPath),
        },
  );

  const subcommandsBlock = formatArray("    subcommands: ", ",", "    ", children);

  const rendered = [
    "  CommandGroup.make({",
    `    name: ${JSON.stringify(entry.slug)},`,
    metaLine,
    subcommandsBlock,
    "  }),",
  ].join("\n");

  const contextMenuLifts = collectGroupLeafPaths(entry).map((leafPath) =>
    makeCollectContextMenusItem(lookupIdentifier(routeByPath, leafPath)),
  );

  return [
    {
      singleLine: Option.none(),
      renderMultiline: () => rendered,
    },
    ...contextMenuLifts,
  ];
};

const renderBotManifest = (
  allBotRoutes: ReadonlyArray<DiscoveredRoute>,
  nonCommandPaths: ReadonlySet<string>,
  commandEntries: ReadonlyArray<RawCommandTreeEntry>,
  metaRoutes: ReadonlyArray<DiscoveredRoute>,
): string => {
  const routeByPath = new Map<string, DiscoveredRoute>();

  for (const route of allBotRoutes) {
    routeByPath.set(route.absolutePath, route);
  }

  const metaByPath = new Map<string, DiscoveredRoute>();

  for (const meta of metaRoutes) {
    metaByPath.set(meta.absolutePath, meta);
  }

  const usesAction = allBotRoutes.some(
    (route) =>
      nonCommandPaths.has(route.absolutePath) && route.normalizedPath.startsWith("actions/"),
  );

  const usesCommand = commandEntries.length > 0;
  const usesCommandGroup = commandEntries.some((entry) => entry.kind === "CommandGroup");

  const usesSubcommandGroup = commandEntries.some(
    (entry) =>
      entry.kind === "CommandGroup" &&
      entry.children.some((child) => child.kind === "SubcommandGroup"),
  );

  const helperImports: Array<string> = [];

  if (usesAction) {
    helperImports.push("Action");
  }

  if (usesCommand) {
    helperImports.push("Command");
  }

  if (usesCommandGroup) {
    helperImports.push("CommandGroup");
  }

  if (usesSubcommandGroup) {
    helperImports.push("SubcommandGroup");
  }

  const importLines: Array<string> = [];

  if (helperImports.length > 0) {
    importLines.push(`import { ${helperImports.join(", ")} } from "conducord";`);
  }

  for (const route of allBotRoutes) {
    if (nonCommandPaths.has(route.absolutePath)) {
      importLines.push(`import ${route.identifier} from "${route.importSpecifier}";`);
    } else {
      importLines.push(`import * as ${route.identifier} from "${route.importSpecifier}";`);
    }
  }

  for (const meta of metaRoutes) {
    importLines.push(`import ${meta.identifier} from "${meta.importSpecifier}";`);
  }

  const manifestEntries: Array<FormattedArrayItem> = [];

  for (const route of allBotRoutes) {
    if (nonCommandPaths.has(route.absolutePath)) {
      if (route.normalizedPath.startsWith("actions/")) {
        const pathLiteral = JSON.stringify(route.normalizedPath);

        manifestEntries.push({
          singleLine: Option.some(`Action.bindPath(${route.identifier}, ${pathLiteral})`),
          renderMultiline: (itemIndent) =>
            formatTwoArgCall(itemIndent, "Action.bindPath", route.identifier, pathLiteral, ","),
        });
      } else {
        manifestEntries.push({
          singleLine: Option.some(route.identifier),
          renderMultiline: (itemIndent) => `${itemIndent}${route.identifier},`,
        });
      }
    }
  }

  for (const entry of commandEntries) {
    manifestEntries.push(...renderCommandEntryItems(entry, routeByPath, metaByPath));
  }

  const header = importLines.length > 0 ? `${importLines.join("\n")}\n\n` : "";
  const routesBlock = formatArray("export const botRoutes = ", " as const;", "", manifestEntries);

  return `${header}${routesBlock}\n`;
};

const buildActionLinksTree = (
  routes: ReadonlyArray<DiscoveredRoute>,
): Effect.Effect<ApiContractTree, RouteCollisionError> =>
  Effect.gen(function* () {
    const root: ApiContractTree = {
      children: new Map<string, ApiContractTree>(),
      identifier: Option.none(),
      routePath: Option.none(),
    };

    let seenKeys = HashMap.empty<string, string>();

    for (const route of routes) {
      const stripped = route.normalizedPath.slice("actions/".length);
      const segments = stripped.split("/").map(kebabToCamel);
      const linkKey = segments.join(".");
      const existing = HashMap.get(seenKeys, linkKey);

      if (Option.isSome(existing)) {
        return yield* new RouteCollisionError({
          routeKey: linkKey,
          paths: [existing.value, route.normalizedPath],
        });
      }

      seenKeys = HashMap.set(seenKeys, linkKey, route.normalizedPath);
      yield* insertApiRoute(root, route, segments, linkKey);
    }

    return root;
  });

const renderActionLinksTree = (
  node: ApiContractTree,
  hashes: ReadonlyMap<string, string>,
  indent: string,
): string => {
  const lines: Array<string> = [];

  for (const [key, child] of node.children) {
    if (Option.isSome(child.identifier) && Option.isSome(child.routePath)) {
      const hash = hashes.get(child.routePath.value) ?? "";

      lines.push(
        formatTwoArgCall(
          indent,
          `${key}: Action.link<typeof ${child.identifier.value}>`,
          JSON.stringify(child.routePath.value),
          JSON.stringify(hash),
          ",",
        ),
      );
    } else {
      lines.push(`${indent}${key}: {`);
      lines.push(renderActionLinksTree(child, hashes, `${indent}  `));
      lines.push(`${indent}},`);
    }
  }

  return lines.join("\n");
};

const renderActionLinksTypeTree = (node: ApiContractTree, indent: string): string => {
  const lines: Array<string> = [];

  for (const [key, child] of node.children) {
    if (Option.isSome(child.identifier) && Option.isSome(child.routePath)) {
      lines.push(`${indent}readonly ${key}: ActionLinkFn<typeof ${child.identifier.value}>;`);
    } else {
      lines.push(`${indent}readonly ${key}: {`);
      lines.push(renderActionLinksTypeTree(child, `${indent}  `));
      lines.push(`${indent}};`);
    }
  }

  return lines.join("\n");
};

const renderActionsManifest = (
  routes: ReadonlyArray<DiscoveredRoute>,
  tree: ApiContractTree,
  hashes: ReadonlyMap<string, string>,
): string => {
  if (routes.length === 0) {
    return "export const ActionLinks = {} as const;\n";
  }

  const imports = [
    'import { Action, type ActionLinkFn } from "conducord";',
    ...routes.map((route) => `import type ${route.identifier} from "${route.importSpecifier}";`),
  ];

  const typeBody = renderActionLinksTypeTree(tree, "  ");
  const body = renderActionLinksTree(tree, hashes, "  ");

  return `${imports.join("\n")}\n\nexport interface ActionLinks {\n${typeBody}\n}\n\nexport const ActionLinks: ActionLinks = {\n${body}\n};\n`;
};

const renderApiManifest = (
  routes: ReadonlyArray<DiscoveredRoute>,
  tree: ApiContractTree,
): string => {
  const typeImport =
    routes.length > 0 ? `import type { RpcContractEntry } from "conducord/http";\n` : "";

  const imports = routes.map(
    (route) => `import ${route.identifier} from "${route.importSpecifier}";`,
  );

  const apiItems: ReadonlyArray<FormattedArrayItem> = routes.map((route) => ({
    singleLine: Option.some(route.identifier),
    renderMultiline: (itemIndent) => `${itemIndent}${route.identifier},`,
  }));

  const contractBody = renderContractTree(tree, "  ");
  const importBlock = imports.length > 0 ? `${imports.join("\n")}\n\n` : "";

  const contractBlock =
    contractBody.length > 0
      ? `export interface RpcContract {\n${contractBody}\n}\n`
      : `export interface RpcContract {}\n`;

  const routesBlock = formatArray("export const apiRoutes = ", " as const;", "", apiItems);

  return `${typeImport}${importBlock}${routesBlock}\n\n${contractBlock}`;
};

const writeFileIfChanged = async (filePath: string, content: string): Promise<boolean> => {
  const nextBytes = Buffer.from(content, "utf8");
  const existingBytes = await readFile(filePath).then(Option.some, () => Option.none<Buffer>());

  if (Option.isSome(existingBytes) && existingBytes.value.equals(nextBytes)) {
    return false;
  }

  await writeFile(filePath, nextBytes);

  return true;
};

const openFsWatcher = (
  directory: string,
  listener: (eventType: string, filename: string | null) => void,
): Effect.Effect<FSWatcher, CodegenIoError> =>
  Effect.try({
    try: () => watch(directory, { recursive: true }, listener),
    catch: (err) => ({
      recursiveUnsupported: isRecursiveUnsupportedError(err),
      error: new CodegenIoError({
        path: directory,
        reason: err instanceof Error ? err.message : String(err),
      }),
    }),
  }).pipe(
    Effect.catchIf(
      (failure) => failure.recursiveUnsupported,
      () =>
        Effect.try({
          try: () => watch(directory, listener),
          catch: (err) =>
            new CodegenIoError({
              path: directory,
              reason: err instanceof Error ? err.message : String(err),
            }),
        }),
    ),
    Effect.mapError((failure) => (failure instanceof CodegenIoError ? failure : failure.error)),
  );

const isIgnoredWatchFilename = (filename: Option.Option<string>): boolean =>
  Option.exists(filename, (name) => name.endsWith(".gen.ts"));

export const RouteCodegen = {
  generate: (options: RouteCodegenOptions): Effect.Effect<RouteCodegenResult, RouteCodegenError> =>
    Effect.gen(function* () {
      const resolvedRoutesDir = resolve(options.routesDir);
      const resolvedOutDir = resolve(options.outDir);
      const botDir = resolve(resolvedRoutesDir, "bot");
      const commandsDir = resolve(botDir, "commands");

      const nonCommandFiles = yield* discoverNonCommandBotFiles(botDir);
      const commandTree = yield* discoverCommandTree(commandsDir);
      const nonCommandPathSet = new Set<string>(nonCommandFiles);

      const allBotAbsolutePaths = [...nonCommandFiles, ...commandTree.leafPaths].sort();

      const botRoutes: ReadonlyArray<DiscoveredRoute> = allBotAbsolutePaths.map(
        (absolutePath, index) => ({
          absolutePath,
          normalizedPath: stripExtension(toPosixPath(relative(botDir, absolutePath))),
          importSpecifier: toRelativeImport(resolvedOutDir, absolutePath),
          identifier: `botRoute${String(index)}`,
        }),
      );

      const sortedMetaPaths = [...commandTree.metaPaths].sort();

      const metaRoutes: ReadonlyArray<DiscoveredRoute> = sortedMetaPaths.map(
        (absolutePath, index) => ({
          absolutePath,
          normalizedPath: stripExtension(toPosixPath(relative(botDir, absolutePath))),
          importSpecifier: toRelativeImport(resolvedOutDir, absolutePath),
          identifier: `botGroupMeta${String(index)}`,
        }),
      );

      const apiRoutes = yield* discoverSection(
        resolve(resolvedRoutesDir, "api"),
        resolvedOutDir,
        "apiRoute",
      );

      yield* validateActionRouteHashes(botRoutes);

      const apiTree = yield* buildApiContractTree(apiRoutes);

      const actionRoutes = botRoutes.filter(
        (route) =>
          nonCommandPathSet.has(route.absolutePath) && route.normalizedPath.startsWith("actions/"),
      );

      const actionHashes = new Map<string, string>();

      for (const route of actionRoutes) {
        actionHashes.set(route.normalizedPath, yield* CustomId.hashRoutePath(route.normalizedPath));
      }

      const actionLinksTree = yield* buildActionLinksTree(actionRoutes);

      const botManifestPath = resolve(resolvedOutDir, "conducord.bot.gen.ts");
      const apiManifestPath = resolve(resolvedOutDir, "conducord.api.gen.ts");
      const actionsManifestPath = resolve(resolvedOutDir, "conducord.actions.gen.ts");

      const botManifestContent = renderBotManifest(
        botRoutes,
        nonCommandPathSet,
        commandTree.entries,
        metaRoutes,
      );

      const apiManifestContent = renderApiManifest(apiRoutes, apiTree);

      const actionsManifestContent = renderActionsManifest(
        actionRoutes,
        actionLinksTree,
        actionHashes,
      );

      return {
        botRoutes,
        apiRoutes,
        botManifestPath,
        apiManifestPath,
        actionsManifestPath,
        botManifestContent,
        apiManifestContent,
        actionsManifestContent,
      };
    }),

  emit: (options: RouteCodegenOptions): Effect.Effect<RouteCodegenEmitResult, RouteCodegenError> =>
    RouteCodegen.generate(options).pipe(
      Effect.flatMap((result) =>
        Effect.tryPromise({
          try: async () => {
            const botChanged = await writeFileIfChanged(
              result.botManifestPath,
              result.botManifestContent,
            );

            const apiChanged = await writeFileIfChanged(
              result.apiManifestPath,
              result.apiManifestContent,
            );

            const actionsChanged = await writeFileIfChanged(
              result.actionsManifestPath,
              result.actionsManifestContent,
            );

            return {
              ...result,
              botChanged,
              apiChanged,
              actionsChanged,
            };
          },
          catch: (err) =>
            new CodegenIoError({
              path: options.outDir,
              reason: err instanceof Error ? err.message : String(err),
            }),
        }),
      ),
    ),

  watch: (options: RouteCodegenWatchOptions): Effect.Effect<void, CodegenIoError, Scope.Scope> =>
    Effect.gen(function* () {
      const resolvedRoutesDir = resolve(options.routesDir);
      const debounceMs = options.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
      const { onGenerated, onError } = options;
      const services = yield* Effect.context<never>();
      const runFork = Effect.runForkWith(services);

      yield* Effect.acquireRelease(
        Effect.gen(function* () {
          let closed = false;
          let running = false;
          let pending = false;
          let timer: Option.Option<ReturnType<typeof setTimeout>> = Option.none();
          let activeFiber: Option.Option<Fiber.Fiber<void, never>> = Option.none();

          const trigger = (): void => {
            if (closed) {
              return;
            }

            if (running) {
              pending = true;

              return;
            }

            running = true;
            pending = false;

            const pass = RouteCodegen.emit({
              routesDir: options.routesDir,
              outDir: options.outDir,
            }).pipe(
              Effect.flatMap((result) =>
                onGenerated !== undefined ? onGenerated(result) : Effect.void,
              ),
              Effect.catchCause((cause) => (onError !== undefined ? onError(cause) : Effect.void)),
              Effect.ensuring(
                Effect.sync(() => {
                  running = false;
                  activeFiber = Option.none();

                  if (!closed && pending) {
                    pending = false;
                    trigger();
                  }
                }),
              ),
            );

            activeFiber = Option.some(runFork(pass));
          };

          const schedule = (): void => {
            if (closed) {
              return;
            }

            if (Option.isSome(timer)) {
              clearTimeout(timer.value);
            }

            timer = Option.some(
              setTimeout(() => {
                timer = Option.none();
                trigger();
              }, debounceMs),
            );
          };

          const watcher = yield* openFsWatcher(resolvedRoutesDir, (_eventType, filename) => {
            if (isIgnoredWatchFilename(Option.fromNullOr(filename))) {
              return;
            }

            schedule();
          });

          watcher.on("error", (err) => {
            if (closed) {
              return;
            }

            const ioError = new CodegenIoError({
              path: resolvedRoutesDir,
              reason: err.message,
            });

            if (onError !== undefined) {
              runFork(onError(Cause.fail(ioError)));
            }
          });

          return {
            close: () =>
              Effect.gen(function* () {
                closed = true;
                pending = false;

                if (Option.isSome(timer)) {
                  clearTimeout(timer.value);
                  timer = Option.none();
                }

                watcher.close();

                if (Option.isSome(activeFiber)) {
                  yield* Fiber.interrupt(activeFiber.value);
                  activeFiber = Option.none();
                }
              }),
          };
        }),
        (handle) => handle.close(),
      ).pipe(Effect.asVoid);
    }),
} as const;
