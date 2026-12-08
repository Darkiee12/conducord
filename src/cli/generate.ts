import { readdir, writeFile } from "node:fs/promises";
import { posix, relative, resolve, sep } from "node:path";
import { Data, Effect, HashMap, Option } from "effect";
import { CustomId } from "#custom-id/codec";
import { RouteCollisionError } from "#errors";

export class CodegenIoError extends Data.TaggedError("CodegenIoError")<{
  readonly path: string;
  readonly reason: string;
}> {}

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
  readonly botManifestContent: string;
  readonly apiManifestContent: string;
}

const IGNORED_FILE_SUFFIXES = [
  ".d.ts",
  ".gen.ts",
  ".test.ts",
  ".test.tsx",
  ".spec.ts",
  ".spec.tsx",
];

const ALLOWED_EXTENSIONS = [".ts", ".tsx"];

const toPosixPath = (filePath: string): string => filePath.split(sep).join(posix.sep);

const stripExtension = (filePath: string): string => {
  for (const ext of ALLOWED_EXTENSIONS) {
    if (filePath.endsWith(ext)) {
      return filePath.slice(0, -ext.length);
    }
  }

  return filePath;
};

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

const walkDirAsync = async (dir: string): Promise<Array<string>> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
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

const validateBotRouteHashes = (
  routes: ReadonlyArray<DiscoveredRoute>,
): Effect.Effect<void, RouteCollisionError> =>
  Effect.gen(function* () {
    let seen = HashMap.empty<string, string>();

    for (const route of routes) {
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
      const segmentOption = Option.fromUndefinedOr(segments[index]);

      if (Option.isNone(segmentOption)) {
        continue;
      }

      const segment = segmentOption.value;
      const isLeaf = index === segments.length - 1;
      const existingChild = Option.fromUndefinedOr(cursor.children.get(segment));

      if (Option.isNone(existingChild)) {
        const nextNode: ApiContractTree = {
          children: new Map<string, ApiContractTree>(),
          identifier: isLeaf ? Option.some(route.identifier) : Option.none(),
          routePath: isLeaf ? Option.some(route.normalizedPath) : Option.none(),
        };

        cursor.children.set(segment, nextNode);
        cursor = nextNode;
      } else {
        const existing = existingChild.value;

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

const renderBotManifest = (routes: ReadonlyArray<DiscoveredRoute>): string => {
  const imports = routes.map(
    (route) => `import ${route.identifier} from "${route.importSpecifier}";`,
  );

  const entries = routes.map((route) => `  ${route.identifier},`);
  const header = imports.length > 0 ? `${imports.join("\n")}\n\n` : "";

  return `${header}export const botRoutes = [\n${entries.join("\n")}${entries.length > 0 ? "\n" : ""}] as const;\n`;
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

  const entries = routes.map((route) => `  ${route.identifier},`);
  const contractBody = renderContractTree(tree, "  ");
  const importBlock = imports.length > 0 ? `${imports.join("\n")}\n\n` : "";

  const contractBlock =
    contractBody.length > 0
      ? `export interface RpcContract {\n${contractBody}\n}\n`
      : `export interface RpcContract {}\n`;

  return `${typeImport}${importBlock}export const apiRoutes = [\n${entries.join("\n")}${entries.length > 0 ? "\n" : ""}] as const;\n\n${contractBlock}`;
};

export const RouteCodegen = {
  generate: (
    options: RouteCodegenOptions,
  ): Effect.Effect<RouteCodegenResult, CodegenIoError | RouteCollisionError> =>
    Effect.gen(function* () {
      const resolvedRoutesDir = resolve(options.routesDir);
      const resolvedOutDir = resolve(options.outDir);

      const botRoutes = yield* discoverSection(
        resolve(resolvedRoutesDir, "bot"),
        resolvedOutDir,
        "botRoute",
      );

      const apiRoutes = yield* discoverSection(
        resolve(resolvedRoutesDir, "api"),
        resolvedOutDir,
        "apiRoute",
      );

      yield* validateBotRouteHashes(botRoutes);

      const apiTree = yield* buildApiContractTree(apiRoutes);

      const botManifestPath = resolve(resolvedOutDir, "conducord.bot.gen.ts");
      const apiManifestPath = resolve(resolvedOutDir, "conducord.api.gen.ts");
      const botManifestContent = renderBotManifest(botRoutes);
      const apiManifestContent = renderApiManifest(apiRoutes, apiTree);

      return {
        botRoutes,
        apiRoutes,
        botManifestPath,
        apiManifestPath,
        botManifestContent,
        apiManifestContent,
      };
    }),

  emit: (
    options: RouteCodegenOptions,
  ): Effect.Effect<RouteCodegenResult, CodegenIoError | RouteCollisionError> =>
    RouteCodegen.generate(options).pipe(
      Effect.tap((result) =>
        Effect.tryPromise({
          try: async () => {
            await writeFile(result.botManifestPath, result.botManifestContent, "utf8");
            await writeFile(result.apiManifestPath, result.apiManifestContent, "utf8");
          },
          catch: (err) =>
            new CodegenIoError({
              path: options.outDir,
              reason: err instanceof Error ? err.message : String(err),
            }),
        }),
      ),
    ),
} as const;
