import { watch, type FSWatcher } from "node:fs";
import { readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { posix, relative, resolve, sep } from "node:path";
import { Cause, Data, Effect, Fiber, HashMap, HashSet, Option, Schema, type Scope } from "effect";
import { CustomId } from "#custom-id/codec";
import { SlashCommandName } from "#bot/metadata";
import { CommandHierarchyError, RouteCollisionError } from "#errors";
import {
  CodegenIoError,
  CodegenPluginError,
  type BotRouteContribution,
  type ClaimedSubtree,
  type CodegenPlugin,
  type DirectoryClaimContext,
  type EnclosingGroupMetaIdents,
  type MountedPluginTreeNode,
  type VirtualDirEntry,
  type VirtualFs,
} from "./codegen-plugin.ts";

export { CodegenIoError, CodegenPluginError };

export class CodegenDriftError extends Data.TaggedError("CodegenDriftError")<{
  readonly driftedPaths: ReadonlyArray<string>;
  readonly reason: string;
}> {}

export type RouteCodegenError =
  | CodegenIoError
  | RouteCollisionError
  | CommandHierarchyError
  | CodegenPluginError;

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
  readonly plugins?: ReadonlyArray<CodegenPlugin>;
}

export interface RouteCodegenResult {
  readonly botRoutes: ReadonlyArray<DiscoveredRoute>;
  readonly apiRoutes: ReadonlyArray<DiscoveredRoute>;
  readonly pluginNodes?: ReadonlyArray<MountedPluginTreeNode>;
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

export interface RouteCodegenCheckResult extends RouteCodegenEmitResult {
  readonly driftedPaths: ReadonlyArray<string>;
  readonly upToDate: boolean;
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

interface RawClaimedBranchNode {
  readonly kind: "ClaimedBranch";
  readonly slug: string;
  readonly pluginName: string;
  readonly subtree: ClaimedSubtree;
}

type RawSubgroupChild =
  | { readonly kind: "Leaf"; readonly leaf: RawCommandLeaf }
  | RawClaimedBranchNode;

interface RawSubgroupNode {
  readonly kind: "SubcommandGroup";
  readonly slug: string;
  readonly metaPath: Option.Option<string>;
  readonly subcommands: ReadonlyArray<RawSubgroupChild>;
}

interface RawCommandGroupNode {
  readonly kind: "CommandGroup";
  readonly slug: string;
  readonly metaPath: Option.Option<string>;
  readonly children: ReadonlyArray<
    | { readonly kind: "Leaf"; readonly leaf: RawCommandLeaf }
    | RawClaimedBranchNode
    | RawSubgroupNode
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

interface ClaimedPluginEntry {
  readonly pluginName: string;
  readonly subtree: ClaimedSubtree;
}

interface DiscoveredCommandTree {
  readonly entries: ReadonlyArray<RawCommandTreeEntry>;
  readonly leafPaths: ReadonlyArray<string>;
  readonly metaPaths: ReadonlyArray<string>;
  readonly claims: ReadonlyArray<ClaimedPluginEntry>;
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

const makeVirtualFs = (commandsDir: string): VirtualFs => ({
  readDir: (absoluteDir) =>
    Effect.map(readDirEntries(absoluteDir), (entries): ReadonlyArray<VirtualDirEntry> =>
      entries.map((entry) => ({
        name: entry.name,
        absolutePath: entry.absolutePath,
        relPath: toPosixPath(relative(commandsDir, entry.absolutePath)),
        isDirectory: entry.isDirectory,
        isFile: entry.isFile,
      })),
    ),
});

const tryClaimDirectory = (
  plugins: ReadonlyArray<CodegenPlugin>,
  ctx: DirectoryClaimContext,
  claims: Array<ClaimedPluginEntry>,
): Effect.Effect<
  Option.Option<ClaimedPluginEntry>,
  CodegenIoError | CommandHierarchyError | CodegenPluginError
> =>
  Effect.gen(function* () {
    if (plugins.length === 0) {
      return Option.none();
    }

    const matched: Array<ClaimedPluginEntry> = [];

    for (const plugin of plugins) {
      const maybeClaim = yield* plugin.claimDirectory(ctx);

      if (Option.isSome(maybeClaim)) {
        matched.push({ pluginName: plugin.name, subtree: maybeClaim.value });
      }
    }

    const firstMatch = matched[0];
    const secondMatch = matched[1];

    if (firstMatch !== undefined && secondMatch !== undefined) {
      return yield* new CodegenPluginError({
        plugin: secondMatch.pluginName,
        path: ctx.relPath,
        reason: `Overlapping directory claim for "${ctx.relPath}" between plugins "${firstMatch.pluginName}" and "${secondMatch.pluginName}".`,
      });
    }

    const winner = matched[0];

    if (winner === undefined) {
      return Option.none();
    }

    claims.push(winner);

    return Option.some(winner);
  });

const scanSubcommandGroupDir = (
  dir: string,
  relPath: string,
  rootSlug: string,
  slug: string,
  plugins: ReadonlyArray<CodegenPlugin>,
  virtualFs: VirtualFs,
  claims: Array<ClaimedPluginEntry>,
): Effect.Effect<
  Option.Option<RawSubgroupNode>,
  CodegenIoError | CommandHierarchyError | CodegenPluginError
> =>
  Effect.gen(function* () {
    const parts = yield* scanCommandDir(dir, relPath);

    let leafSlugs = HashSet.empty<string>();

    for (const leaf of parts.leaves) {
      leafSlugs = HashSet.add(leafSlugs, leaf.slug);
    }

    const subcommands: Array<RawSubgroupChild> = parts.leaves.map((leaf) => ({
      kind: "Leaf" as const,
      leaf,
    }));

    for (const nestedDir of parts.subdirs) {
      const nestedRelPath = `${relPath}/${nestedDir.name}`;
      const nestedEntries = yield* virtualFs.readDir(nestedDir.absolutePath);

      const maybeClaim = yield* tryClaimDirectory(
        plugins,
        {
          scope: "commands",
          depth: 3,
          rootSlug,
          groupSlug: Option.some(slug),
          slug: nestedDir.name,
          relPath: nestedRelPath,
          absoluteDir: nestedDir.absolutePath,
          entries: nestedEntries,
          fs: virtualFs,
        },
        claims,
      );

      if (Option.isSome(maybeClaim)) {
        if (HashSet.has(leafSlugs, nestedDir.name)) {
          return yield* new CommandHierarchyError({
            path: nestedRelPath,
            reason: `Subcommand "${nestedRelPath}" collides with claimed branch folder "${nestedRelPath}/".`,
          });
        }

        subcommands.push({
          kind: "ClaimedBranch",
          slug: nestedDir.name,
          pluginName: maybeClaim.value.pluginName,
          subtree: maybeClaim.value.subtree,
        });
        continue;
      }

      if (yield* hasAnyCommandContent(nestedDir.absolutePath)) {
        return yield* new CommandHierarchyError({
          path: nestedRelPath,
          reason: `Command hierarchy at "${nestedRelPath}" exceeds Discord's maximum depth of 3.`,
        });
      }
    }

    if (subcommands.length === 0) {
      if (Option.isSome(parts.groupMeta)) {
        return yield* new CommandHierarchyError({
          path: relPath,
          reason: `Subcommand group "${relPath}" defines _group metadata but contains no subcommand files.`,
        });
      }

      return Option.none();
    }

    yield* validateCommandSlug(slug, relPath);

    if (subcommands.length > MAX_CHILDREN_PER_GROUP) {
      return yield* new CommandHierarchyError({
        path: relPath,
        reason: `Subcommand group "${relPath}" contains ${String(subcommands.length)} subcommands, exceeding Discord's limit of ${String(MAX_CHILDREN_PER_GROUP)}.`,
      });
    }

    subcommands.sort((left, right) => {
      const leftSlug = left.kind === "Leaf" ? left.leaf.slug : left.slug;
      const rightSlug = right.kind === "Leaf" ? right.leaf.slug : right.slug;

      return leftSlug.localeCompare(rightSlug);
    });

    return Option.some({
      kind: "SubcommandGroup",
      slug,
      metaPath: parts.groupMeta,
      subcommands,
    });
  });

const scanCommandGroupDir = (
  dir: string,
  slug: string,
  plugins: ReadonlyArray<CodegenPlugin>,
  virtualFs: VirtualFs,
  claims: Array<ClaimedPluginEntry>,
): Effect.Effect<
  Option.Option<RawCommandGroupNode>,
  CodegenIoError | CommandHierarchyError | CodegenPluginError
> =>
  Effect.gen(function* () {
    const parts = yield* scanCommandDir(dir, slug);

    let leafSlugs = HashSet.empty<string>();

    for (const leaf of parts.leaves) {
      leafSlugs = HashSet.add(leafSlugs, leaf.slug);
    }

    const children: Array<
      | { readonly kind: "Leaf"; readonly leaf: RawCommandLeaf }
      | RawClaimedBranchNode
      | RawSubgroupNode
    > = parts.leaves.map((leaf) => ({ kind: "Leaf" as const, leaf }));

    for (const subDir of parts.subdirs) {
      const subPath = `${slug}/${subDir.name}`;
      const subEntries = yield* virtualFs.readDir(subDir.absolutePath);

      const maybeClaim = yield* tryClaimDirectory(
        plugins,
        {
          scope: "commands",
          depth: 2,
          rootSlug: slug,
          groupSlug: Option.none(),
          slug: subDir.name,
          relPath: subPath,
          absoluteDir: subDir.absolutePath,
          entries: subEntries,
          fs: virtualFs,
        },
        claims,
      );

      if (Option.isSome(maybeClaim)) {
        if (HashSet.has(leafSlugs, subDir.name)) {
          return yield* new CommandHierarchyError({
            path: subPath,
            reason: `Subcommand "${subPath}" collides with claimed branch folder "${subPath}/".`,
          });
        }

        children.push({
          kind: "ClaimedBranch",
          slug: subDir.name,
          pluginName: maybeClaim.value.pluginName,
          subtree: maybeClaim.value.subtree,
        });
        continue;
      }

      const maybeSubgroup = yield* scanSubcommandGroupDir(
        subDir.absolutePath,
        subPath,
        slug,
        subDir.name,
        plugins,
        virtualFs,
        claims,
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

      if (child.kind === "ClaimedBranch") {
        continue;
      }

      if (Option.isSome(child.metaPath)) {
        metaPaths.push(child.metaPath.value);
      }

      for (const sub of child.subcommands) {
        if (sub.kind === "Leaf") {
          leafPaths.push(sub.leaf.absolutePath);
        }
      }
    }
  }

  return { leafPaths, metaPaths };
};

const discoverCommandTree = (
  commandsDir: string,
  plugins: ReadonlyArray<CodegenPlugin>,
): Effect.Effect<
  DiscoveredCommandTree,
  CodegenIoError | CommandHierarchyError | CodegenPluginError
> =>
  Effect.gen(function* () {
    const virtualFs = makeVirtualFs(commandsDir);
    const claims: Array<ClaimedPluginEntry> = [];
    const rootEntries = yield* virtualFs.readDir(commandsDir);

    for (const entry of rootEntries) {
      if (entry.isFile && (entry.name === "_branch.ts" || entry.name === "_branch.tsx")) {
        return yield* new CommandHierarchyError({
          path: `commands/${entry.name}`,
          reason: `"${entry.name}" is not allowed directly at routes/bot/commands/.`,
        });
      }
    }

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
      const groupDirEntries = yield* virtualFs.readDir(groupDir.absolutePath);

      const maybeDepth1Claim = yield* tryClaimDirectory(
        plugins,
        {
          scope: "commands",
          depth: 1,
          rootSlug: groupDir.name,
          groupSlug: Option.none(),
          slug: groupDir.name,
          relPath: groupDir.name,
          absoluteDir: groupDir.absolutePath,
          entries: groupDirEntries,
          fs: virtualFs,
        },
        claims,
      );

      if (Option.isSome(maybeDepth1Claim)) {
        return yield* new CodegenPluginError({
          plugin: maybeDepth1Claim.value.pluginName,
          path: groupDir.name,
          reason: `Plugin "${maybeDepth1Claim.value.pluginName}" cannot claim depth-1 command directory "${groupDir.name}". Directory claims are only supported at depth 2 or depth 3.`,
        });
      }

      const maybeGroup = yield* scanCommandGroupDir(
        groupDir.absolutePath,
        groupDir.name,
        plugins,
        virtualFs,
        claims,
      );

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

    return { entries, leafPaths, metaPaths, claims };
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

const RESERVED_IDENTIFIERS = new Set<string>([
  "botRoutes",
  "Action",
  "Command",
  "CommandGroup",
  "SubcommandGroup",
]);

const isReservedIdentifier = (ident: string): boolean =>
  RESERVED_IDENTIFIERS.has(ident) || /^botRoute\d+$/.test(ident) || /^botGroupMeta\d+$/.test(ident);

const contributionLookupKey = (
  rootSlug: string,
  groupSlug: Option.Option<string>,
  branchSlug: string,
): string =>
  Option.isSome(groupSlug)
    ? `${rootSlug}/${groupSlug.value}/${branchSlug}`
    : `${rootSlug}/${branchSlug}`;

const makeRawExprItem = (expr: string): FormattedArrayItem => ({
  singleLine: Option.some(expr),
  renderMultiline: (itemIndent) => `${itemIndent}${expr},`,
});

const renderSubgroupExpr = (
  rootSlug: string,
  subgroup: RawSubgroupNode,
  routeByPath: ReadonlyMap<string, DiscoveredRoute>,
  metaByPath: ReadonlyMap<string, DiscoveredRoute>,
  contributionByKey: ReadonlyMap<string, BotRouteContribution>,
): string => {
  const metaLine = Option.match(subgroup.metaPath, {
    onNone: () => `        description: ${JSON.stringify(`${subgroup.slug} commands`)},`,
    onSome: (metaPath) => `        meta: ${lookupIdentifier(metaByPath, metaPath)},`,
  });

  const subItems = subgroup.subcommands.map((sub) => {
    if (sub.kind === "Leaf") {
      return makeBindSubcommandItem(
        lookupIdentifier(routeByPath, sub.leaf.absolutePath),
        sub.leaf.slug,
      );
    }

    const contrib = contributionByKey.get(
      contributionLookupKey(rootSlug, Option.some(subgroup.slug), sub.slug),
    );

    return makeRawExprItem(contrib !== undefined ? contrib.subcommandExpr : sub.slug);
  });

  const subcommandsBlock = formatArray("        subcommands: ", ",", "        ", subItems);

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
    } else if (child.kind === "SubcommandGroup") {
      for (const sub of child.subcommands) {
        if (sub.kind === "Leaf") {
          paths.push(sub.leaf.absolutePath);
        }
      }
    }
  }

  return paths;
};

const renderCommandEntryItems = (
  entry: RawCommandTreeEntry,
  routeByPath: ReadonlyMap<string, DiscoveredRoute>,
  metaByPath: ReadonlyMap<string, DiscoveredRoute>,
  contributionByKey: ReadonlyMap<string, BotRouteContribution>,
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

  const children: ReadonlyArray<FormattedArrayItem> = entry.children.map((child) => {
    if (child.kind === "Leaf") {
      return makeBindSubcommandItem(
        lookupIdentifier(routeByPath, child.leaf.absolutePath),
        child.leaf.slug,
      );
    }

    if (child.kind === "ClaimedBranch") {
      const contrib = contributionByKey.get(
        contributionLookupKey(entry.slug, Option.none(), child.slug),
      );

      return makeRawExprItem(contrib !== undefined ? contrib.subcommandExpr : child.slug);
    }

    return {
      singleLine: Option.none(),
      renderMultiline: () =>
        renderSubgroupExpr(entry.slug, child, routeByPath, metaByPath, contributionByKey),
    };
  });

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

interface PluginImportBucket {
  defaultAs: Option.Option<string>;
  readonly named: Set<string>;
}

const bindDefaultImport = (
  from: string,
  defaultAs: string,
  bucket: PluginImportBucket,
  boundLocals: Map<string, string>,
): Effect.Effect<void, CodegenPluginError> => {
  if (isReservedIdentifier(defaultAs)) {
    return Effect.fail(
      new CodegenPluginError({
        plugin: "codegen",
        path: from,
        reason: `Plugin attempted to bind reserved identifier "${defaultAs}".`,
      }),
    );
  }

  if (Option.isSome(bucket.defaultAs) && bucket.defaultAs.value !== defaultAs) {
    return Effect.fail(
      new CodegenPluginError({
        plugin: "codegen",
        path: from,
        reason: `Conflicting default import aliases "${bucket.defaultAs.value}" and "${defaultAs}" for "${from}".`,
      }),
    );
  }

  const existingOwner = boundLocals.get(defaultAs);

  if ((existingOwner !== undefined && existingOwner !== from) || bucket.named.has(defaultAs)) {
    return Effect.fail(
      new CodegenPluginError({
        plugin: "codegen",
        path: from,
        reason: `Conflicting import identifier "${defaultAs}" already bound by "${existingOwner ?? from}".`,
      }),
    );
  }

  bucket.defaultAs = Option.some(defaultAs);
  boundLocals.set(defaultAs, from);

  return Effect.void;
};

const bindNamedImports = (
  from: string,
  named: ReadonlyArray<string>,
  bucket: PluginImportBucket,
  boundLocals: Map<string, string>,
): Effect.Effect<void, CodegenPluginError> => {
  for (const name of named) {
    if (isReservedIdentifier(name)) {
      return Effect.fail(
        new CodegenPluginError({
          plugin: "codegen",
          path: from,
          reason: `Plugin attempted to import reserved identifier "${name}".`,
        }),
      );
    }

    const existingOwner = boundLocals.get(name);

    if (
      (existingOwner !== undefined && existingOwner !== from) ||
      (Option.isSome(bucket.defaultAs) && bucket.defaultAs.value === name)
    ) {
      return Effect.fail(
        new CodegenPluginError({
          plugin: "codegen",
          path: from,
          reason: `Conflicting import identifier "${name}" already bound by "${existingOwner ?? from}".`,
        }),
      );
    }

    bucket.named.add(name);
    boundLocals.set(name, from);
  }

  return Effect.void;
};

const formatPluginImportLine = (
  from: string,
  bucket: PluginImportBucket,
): Option.Option<string> => {
  const namedSorted = [...bucket.named].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const namedPart = namedSorted.length > 0 ? `{ ${namedSorted.join(", ")} }` : "";
  const fromLiteral = JSON.stringify(from);

  if (Option.isSome(bucket.defaultAs) && namedPart.length > 0) {
    return Option.some(`import ${bucket.defaultAs.value}, ${namedPart} from ${fromLiteral};`);
  }

  if (Option.isSome(bucket.defaultAs)) {
    return Option.some(`import ${bucket.defaultAs.value} from ${fromLiteral};`);
  }

  if (namedPart.length > 0) {
    return Option.some(`import ${namedPart} from ${fromLiteral};`);
  }

  return Option.none();
};

const mergePluginImports = (
  contributions: ReadonlyArray<BotRouteContribution>,
): Effect.Effect<ReadonlyArray<string>, CodegenPluginError> =>
  Effect.gen(function* () {
    const order: Array<string> = [];
    const boundLocals = new Map<string, string>();
    const byFrom = new Map<string, PluginImportBucket>();

    for (const contrib of contributions) {
      for (const spec of contrib.imports) {
        let bucket = byFrom.get(spec.from);

        if (bucket === undefined) {
          bucket = { defaultAs: Option.none(), named: new Set<string>() };
          byFrom.set(spec.from, bucket);
          order.push(spec.from);
        }

        if (spec.defaultAs !== undefined) {
          yield* bindDefaultImport(spec.from, spec.defaultAs, bucket, boundLocals);
        }

        if (spec.named !== undefined) {
          yield* bindNamedImports(spec.from, spec.named, bucket, boundLocals);
        }
      }
    }

    const lines: Array<string> = [];

    for (const from of order) {
      const bucket = byFrom.get(from);

      if (bucket === undefined) {
        continue;
      }

      const maybeLine = formatPluginImportLine(from, bucket);

      if (Option.isSome(maybeLine)) {
        lines.push(maybeLine.value);
      }
    }

    return lines;
  });

const validatePluginContributions = (
  claims: ReadonlyArray<ClaimedPluginEntry>,
  contributions: ReadonlyArray<BotRouteContribution>,
): Effect.Effect<void, CodegenPluginError> => {
  const claimedByKey = new Map<string, ClaimedPluginEntry>();

  for (const claim of claims) {
    claimedByKey.set(
      contributionLookupKey(
        claim.subtree.rootSlug,
        claim.subtree.groupSlug,
        claim.subtree.branchSlug,
      ),
      claim,
    );
  }

  const seenContributionKeys = new Set<string>();

  for (const contrib of contributions) {
    const key = contributionLookupKey(contrib.rootSlug, contrib.groupSlug, contrib.branchSlug);

    if (seenContributionKeys.has(key)) {
      return Effect.fail(
        new CodegenPluginError({
          plugin: "codegen",
          path: key,
          reason: `Duplicate BotRouteContribution emitted for "${key}".`,
        }),
      );
    }

    if (!claimedByKey.has(key)) {
      return Effect.fail(
        new CodegenPluginError({
          plugin: "codegen",
          path: key,
          reason: `Plugin emitted BotRouteContribution for unclaimed route "${key}".`,
        }),
      );
    }

    seenContributionKeys.add(key);
  }

  for (const [key, claim] of claimedByKey) {
    if (!seenContributionKeys.has(key)) {
      return Effect.fail(
        new CodegenPluginError({
          plugin: claim.pluginName,
          path: claim.subtree.claimedRelPath,
          reason: `Plugin "${claim.pluginName}" claimed "${claim.subtree.claimedRelPath}" without emitting a matching BotRouteContribution.`,
        }),
      );
    }
  }

  return Effect.void;
};

const buildBotImportLines = (input: {
  readonly usesAction: boolean;
  readonly usesCommand: boolean;
  readonly usesCommandGroup: boolean;
  readonly usesSubcommandGroup: boolean;
  readonly pluginImportLines: ReadonlyArray<string>;
  readonly allBotRoutes: ReadonlyArray<DiscoveredRoute>;
  readonly nonCommandPaths: ReadonlySet<string>;
  readonly metaRoutes: ReadonlyArray<DiscoveredRoute>;
}): ReadonlyArray<string> => {
  const helperImports: Array<string> = [];

  if (input.usesAction) {
    helperImports.push("Action");
  }

  if (input.usesCommand) {
    helperImports.push("Command");
  }

  if (input.usesCommandGroup) {
    helperImports.push("CommandGroup");
  }

  if (input.usesSubcommandGroup) {
    helperImports.push("SubcommandGroup");
  }

  const importLines: Array<string> = [];

  if (helperImports.length > 0) {
    importLines.push(`import { ${helperImports.join(", ")} } from "conducord";`);
  }

  for (const line of input.pluginImportLines) {
    importLines.push(line);
  }

  for (const route of input.allBotRoutes) {
    if (input.nonCommandPaths.has(route.absolutePath)) {
      importLines.push(`import ${route.identifier} from "${route.importSpecifier}";`);
    } else {
      importLines.push(`import * as ${route.identifier} from "${route.importSpecifier}";`);
    }
  }

  for (const meta of input.metaRoutes) {
    importLines.push(`import ${meta.identifier} from "${meta.importSpecifier}";`);
  }

  return importLines;
};

const renderBotManifest = (
  allBotRoutes: ReadonlyArray<DiscoveredRoute>,
  nonCommandPaths: ReadonlySet<string>,
  commandEntries: ReadonlyArray<RawCommandTreeEntry>,
  metaRoutes: ReadonlyArray<DiscoveredRoute>,
  commandLeafCount: number,
  contributions: ReadonlyArray<BotRouteContribution>,
  pluginImportLines: ReadonlyArray<string>,
): string => {
  const routeByPath = new Map<string, DiscoveredRoute>();

  for (const route of allBotRoutes) {
    routeByPath.set(route.absolutePath, route);
  }

  const metaByPath = new Map<string, DiscoveredRoute>();

  for (const meta of metaRoutes) {
    metaByPath.set(meta.absolutePath, meta);
  }

  const contributionByKey = new Map<string, BotRouteContribution>();

  for (const contrib of contributions) {
    contributionByKey.set(
      contributionLookupKey(contrib.rootSlug, contrib.groupSlug, contrib.branchSlug),
      contrib,
    );
  }

  const usesAction = allBotRoutes.some(
    (route) =>
      nonCommandPaths.has(route.absolutePath) && route.normalizedPath.startsWith("actions/"),
  );

  const usesCommand = commandLeafCount > 0;
  const usesCommandGroup = commandEntries.some((entry) => entry.kind === "CommandGroup");

  const usesSubcommandGroup = commandEntries.some(
    (entry) =>
      entry.kind === "CommandGroup" &&
      entry.children.some((child) => child.kind === "SubcommandGroup"),
  );

  const importLines = buildBotImportLines({
    usesAction,
    usesCommand,
    usesCommandGroup,
    usesSubcommandGroup,
    pluginImportLines,
    allBotRoutes,
    nonCommandPaths,
    metaRoutes,
  });

  const declarations = contributions.flatMap((contrib) => contrib.declarations);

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
    manifestEntries.push(
      ...renderCommandEntryItems(entry, routeByPath, metaByPath, contributionByKey),
    );
  }

  for (const contrib of contributions) {
    for (const spreadExpr of contrib.spreadActionExprs) {
      manifestEntries.push(makeRawExprItem(spreadExpr));
    }
  }

  const importSection = importLines.length > 0 ? `${importLines.join("\n")}\n\n` : "";
  const declSection = declarations.length > 0 ? `${declarations.join("\n\n")}\n\n` : "";
  const routesBlock = formatArray("export const botRoutes = ", " as const;", "", manifestEntries);

  return `${importSection}${declSection}${routesBlock}\n`;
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

let atomicWriteSeq = 0;

const isFileDifferent = async (filePath: string, content: string): Promise<boolean> => {
  const nextBytes = Buffer.from(content, "utf8");
  const existingBytes = await readFile(filePath).then(Option.some, () => Option.none<Buffer>());

  return Option.isNone(existingBytes) || !existingBytes.value.equals(nextBytes);
};

const writeFileIfChanged = async (filePath: string, content: string): Promise<boolean> => {
  const nextBytes = Buffer.from(content, "utf8");
  const existingBytes = await readFile(filePath).then(Option.some, () => Option.none<Buffer>());

  if (Option.isSome(existingBytes) && existingBytes.value.equals(nextBytes)) {
    return false;
  }

  const tmpPath = `${filePath}.${String(process.pid)}.${String(Date.now())}.${String(atomicWriteSeq++)}.tmp`;

  try {
    await writeFile(tmpPath, nextBytes);
    await rename(tmpPath, filePath);
  } catch (err) {
    await unlink(tmpPath).catch(() => undefined);
    throw err;
  }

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
      const plugins = options.plugins ?? [];
      const seenPluginNames = new Set<string>();

      for (const plugin of plugins) {
        if (seenPluginNames.has(plugin.name)) {
          return yield* new CodegenPluginError({
            plugin: plugin.name,
            path: options.routesDir,
            reason: `Duplicate codegen plugin name "${plugin.name}".`,
          });
        }

        seenPluginNames.add(plugin.name);
      }

      const resolvedRoutesDir = resolve(options.routesDir);
      const resolvedOutDir = resolve(options.outDir);
      const botDir = resolve(resolvedRoutesDir, "bot");
      const commandsDir = resolve(botDir, "commands");

      const nonCommandFiles = yield* discoverNonCommandBotFiles(botDir);
      const commandTree = yield* discoverCommandTree(commandsDir, plugins);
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

      const metaIdentByPath = new Map<string, string>();

      for (const meta of metaRoutes) {
        metaIdentByPath.set(meta.absolutePath, meta.identifier);
      }

      const rootMetaIdentBySlug = new Map<string, string>();
      const subgroupMetaIdentByKey = new Map<string, string>();

      for (const entry of commandTree.entries) {
        if (entry.kind !== "CommandGroup") {
          continue;
        }

        const rootIdent = Option.isSome(entry.metaPath)
          ? metaIdentByPath.get(entry.metaPath.value)
          : undefined;

        if (rootIdent !== undefined) {
          rootMetaIdentBySlug.set(entry.slug, rootIdent);
        }

        for (const child of entry.children) {
          if (child.kind !== "SubcommandGroup" || Option.isNone(child.metaPath)) {
            continue;
          }

          const subIdent = metaIdentByPath.get(child.metaPath.value);

          if (subIdent !== undefined) {
            subgroupMetaIdentByKey.set(`${entry.slug}/${child.slug}`, subIdent);
          }
        }
      }

      const identCounters = new Map<string, number>();

      const allocIdent = (prefix: string): string => {
        const next = identCounters.get(prefix) ?? 0;
        identCounters.set(prefix, next + 1);

        return `_p_${prefix}${String(next)}`;
      };

      const getGroupMetaIdents = (
        rootSlug: string,
        groupSlug: Option.Option<string>,
      ): EnclosingGroupMetaIdents => {
        const rootIdent = rootMetaIdentBySlug.get(rootSlug);

        const subIdent = Option.isSome(groupSlug)
          ? subgroupMetaIdentByKey.get(`${rootSlug}/${groupSlug.value}`)
          : undefined;

        return {
          rootMetaIdent: rootIdent !== undefined ? Option.some(rootIdent) : Option.none(),
          subgroupMetaIdent: subIdent !== undefined ? Option.some(subIdent) : Option.none(),
        };
      };

      const contributions: Array<BotRouteContribution> = [];

      for (const plugin of plugins) {
        const pluginClaims = commandTree.claims
          .filter((entry) => entry.pluginName === plugin.name)
          .map((entry) => entry.subtree);

        if (pluginClaims.length === 0) {
          continue;
        }

        const emitted = yield* plugin.emitBotContributions({
          outDir: resolvedOutDir,
          toRelativeImport: (targetAbsolutePath) =>
            toRelativeImport(resolvedOutDir, targetAbsolutePath),
          allocIdent,
          getGroupMetaIdents,
          claimed: pluginClaims,
        });

        contributions.push(...emitted);
      }

      yield* validatePluginContributions(commandTree.claims, contributions);
      const pluginImportLines = yield* mergePluginImports(contributions);

      const pluginNodes: ReadonlyArray<MountedPluginTreeNode> = contributions.map((contrib) => ({
        rootSlug: contrib.rootSlug,
        groupSlug: contrib.groupSlug,
        node: contrib.treeNode,
      }));

      const botManifestContent = renderBotManifest(
        botRoutes,
        nonCommandPathSet,
        commandTree.entries,
        metaRoutes,
        commandTree.leafPaths.length,
        contributions,
        pluginImportLines,
      );

      const apiManifestContent = renderApiManifest(apiRoutes, apiTree);

      const actionsManifestContent = renderActionsManifest(
        actionRoutes,
        actionLinksTree,
        actionHashes,
      );

      const baseResult: RouteCodegenResult = {
        botRoutes,
        apiRoutes,
        botManifestPath,
        apiManifestPath,
        actionsManifestPath,
        botManifestContent,
        apiManifestContent,
        actionsManifestContent,
      };

      return pluginNodes.length > 0 ? { ...baseResult, pluginNodes } : baseResult;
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

  check: (
    options: RouteCodegenOptions,
  ): Effect.Effect<RouteCodegenCheckResult, RouteCodegenError> =>
    RouteCodegen.generate(options).pipe(
      Effect.flatMap((result) =>
        Effect.tryPromise({
          try: async () => {
            const botChanged = await isFileDifferent(
              result.botManifestPath,
              result.botManifestContent,
            );

            const apiChanged = await isFileDifferent(
              result.apiManifestPath,
              result.apiManifestContent,
            );

            const actionsChanged = await isFileDifferent(
              result.actionsManifestPath,
              result.actionsManifestContent,
            );

            const driftedPaths: Array<string> = [];

            if (botChanged) {
              driftedPaths.push(result.botManifestPath);
            }

            if (apiChanged) {
              driftedPaths.push(result.apiManifestPath);
            }

            if (actionsChanged) {
              driftedPaths.push(result.actionsManifestPath);
            }

            return {
              ...result,
              botChanged,
              apiChanged,
              actionsChanged,
              driftedPaths,
              upToDate: driftedPaths.length === 0,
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
              plugins: options.plugins ?? [],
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
