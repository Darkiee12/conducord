import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Data, Effect, Option, Predicate, Schema } from "effect";
import type { CodegenPlugin } from "./codegen-plugin.ts";
import { InitTemplate } from "./templates/index.ts";

export class ConfigLoadError extends Data.TaggedError("ConfigLoadError")<{
  readonly path: string;
  readonly reason: string;
  readonly cause?: unknown;
}> {}

export interface ConducordCodegenConfig {
  readonly plugins?: ReadonlyArray<CodegenPlugin>;
}

export interface ConducordConfig {
  readonly routes?: string;
  readonly out?: string;
  readonly entry?: string;
  readonly target?: InitTemplate;
  readonly syncGuild?: string;
  readonly codegen?: ConducordCodegenConfig;
}

export interface ResolvedProjectConfig {
  readonly path: string;
  readonly config: ConducordConfig;
}

export interface LoadProjectConfigOptions {
  readonly cacheBust?: boolean;
}

const DEFAULT_CONFIG_FILENAMES = [
  "conducord.config.ts",
  "conducord.config.mts",
  "conducord.config.mjs",
  "conducord.config.js",
] as const;

const isPlainObject = (value: unknown): value is object =>
  Predicate.isObject(value) && !Array.isArray(value);

const isCodegenPlugin = (value: unknown): value is CodegenPlugin =>
  isPlainObject(value) &&
  Predicate.hasProperty(value, "name") &&
  Predicate.isString(value.name) &&
  value.name.length > 0 &&
  Predicate.hasProperty(value, "claimDirectory") &&
  Predicate.isFunction(value.claimDirectory) &&
  Predicate.hasProperty(value, "emitBotContributions") &&
  Predicate.isFunction(value.emitBotContributions);

const NonEmptyStringSchema = Schema.String.pipe(
  Schema.check(Schema.makeFilter((value) => value.trim().length > 0)),
);

const CodegenPluginSchema = Schema.declare(isCodegenPlugin);

const ConducordConfigSchema = Schema.Struct({
  routes: Schema.optionalKey(NonEmptyStringSchema),
  out: Schema.optionalKey(NonEmptyStringSchema),
  entry: Schema.optionalKey(NonEmptyStringSchema),
  target: Schema.optionalKey(InitTemplate),
  syncGuild: Schema.optionalKey(NonEmptyStringSchema),
  codegen: Schema.optionalKey(
    Schema.Struct({
      plugins: Schema.optionalKey(Schema.Array(CodegenPluginSchema)),
    }),
  ),
});

const decodeConfig = Schema.decodeUnknownEffect(ConducordConfigSchema);

const fileExists = (filePath: string): Effect.Effect<boolean> =>
  Effect.tryPromise({
    try: () => access(filePath).then(() => true),
    catch: () => false,
  }).pipe(Effect.orElseSucceed(() => false));

const resolveConfigPath = (
  cwd: string,
  explicitPath: Option.Option<string>,
): Effect.Effect<Option.Option<string>, ConfigLoadError> =>
  Effect.gen(function* () {
    if (Option.isSome(explicitPath)) {
      const resolved = resolve(cwd, explicitPath.value);
      const exists = yield* fileExists(resolved);

      if (!exists) {
        return yield* new ConfigLoadError({
          path: resolved,
          reason: `Config file not found at "${resolved}".`,
        });
      }

      return Option.some(resolved);
    }

    for (const filename of DEFAULT_CONFIG_FILENAMES) {
      const candidate = resolve(cwd, filename);
      const exists = yield* fileExists(candidate);

      if (exists) {
        return Option.some(candidate);
      }
    }

    return Option.none();
  });

const formatImportErrorReason = (resolvedPath: string, cause: unknown): string => {
  const message = cause instanceof Error ? cause.message : String(cause);

  if (resolvedPath.endsWith(".ts") || resolvedPath.endsWith(".mts")) {
    if (
      message.includes("ERR_UNKNOWN_FILE_EXTENSION") ||
      message.includes("Unknown file extension")
    ) {
      return `Unable to import TypeScript config "${resolvedPath}" on this runtime. Run via Bun or use conducord.config.mjs. (${message})`;
    }
  }

  return `Failed to load config "${resolvedPath}": ${message}`;
};

export const defineConfig = (config: ConducordConfig): ConducordConfig => config;

export const loadProjectConfig = (
  cwd: string,
  explicitPath: Option.Option<string> = Option.none(),
  options?: LoadProjectConfigOptions,
): Effect.Effect<Option.Option<ResolvedProjectConfig>, ConfigLoadError> =>
  Effect.gen(function* () {
    const maybePath = yield* resolveConfigPath(cwd, explicitPath);

    if (Option.isNone(maybePath)) {
      return Option.none();
    }

    const resolvedPath = maybePath.value;
    const baseHref = pathToFileURL(resolvedPath).href;

    const specifier =
      options?.cacheBust === true ? `${baseHref}?t=${String(Date.now())}` : baseHref;

    const imported: unknown = yield* Effect.tryPromise({
      try: () => import(specifier),
      catch: (cause) =>
        new ConfigLoadError({
          path: resolvedPath,
          reason: formatImportErrorReason(resolvedPath, cause),
          cause,
        }),
    });

    const defaultExport =
      isPlainObject(imported) && Predicate.hasProperty(imported, "default")
        ? imported.default
        : undefined;

    if (!isPlainObject(defaultExport)) {
      return yield* new ConfigLoadError({
        path: resolvedPath,
        reason: "Default export of conducord config must be an object.",
      });
    }

    const config: ConducordConfig = yield* decodeConfig(defaultExport).pipe(
      Effect.mapError(
        (cause) =>
          new ConfigLoadError({
            path: resolvedPath,
            reason: `Invalid conducord config in "${resolvedPath}": ${cause.message}`,
            cause,
          }),
      ),
    );

    return Option.some({
      path: resolvedPath,
      config,
    });
  });
