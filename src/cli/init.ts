import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Console, Data, Effect, Option, Schema } from "effect";
import type { CommandHierarchyError, RouteCollisionError } from "#errors";
import { type CodegenIoError, RouteCodegen } from "./generate";
import { InitTemplate, renderTemplateFiles } from "./templates/index";

export { InitTemplate } from "./templates/index";

export class InitCliError extends Data.TaggedError("InitCliError")<{
  readonly reason: string;
}> {}

export interface ProjectInitOptions {
  readonly dir: string;
  readonly template: Option.Option<string>;
  readonly yes: boolean;
  readonly force: boolean;
  readonly cwd?: string;
}

export interface ProjectInitResult {
  readonly targetDir: string;
  readonly projectName: string;
  readonly template: InitTemplate;
  readonly filesWritten: ReadonlyArray<string>;
  readonly botManifestPath: string;
  readonly apiManifestPath: string;
}

const EnoentErrorSchema = Schema.Struct({
  code: Schema.Literal("ENOENT"),
});

const isEnoentError = Schema.is(EnoentErrorSchema);

const sanitizeProjectName = (raw: string): string => {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized.length > 0 ? normalized : "conducord-bot";
};

export const parseInitTemplate = (raw: string): Effect.Effect<InitTemplate, InitCliError> =>
  Schema.decodeUnknownEffect(InitTemplate)(raw.trim().toLowerCase()).pipe(
    Effect.mapError(
      () =>
        new InitCliError({
          reason: `Invalid --template "${raw}". Expected "vps" or "worker".`,
        }),
    ),
  );

const promptForTemplate = (): Effect.Effect<InitTemplate, InitCliError> =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      createInterface({
        input: process.stdin,
        output: process.stdout,
      }),
    ),
    (rl) =>
      Effect.tryPromise({
        try: () => rl.question("Select template (vps/worker) [vps]: "),
        catch: (err) =>
          new InitCliError({
            reason: err instanceof Error ? err.message : String(err),
          }),
      }).pipe(
        Effect.flatMap((answer) => {
          const trimmed = answer.trim();

          return trimmed.length === 0
            ? Effect.succeed<InitTemplate>("vps")
            : parseInitTemplate(trimmed);
        }),
      ),
    (rl) =>
      Effect.sync(() => {
        rl.close();
      }),
  );

const isInteractiveTty = (): boolean =>
  Option.getOrElse(Option.fromUndefinedOr(process.stdin.isTTY), () => false) &&
  Option.getOrElse(Option.fromUndefinedOr(process.stdout.isTTY), () => false);

const resolveInitTemplate = (
  template: Option.Option<string>,
  yes: boolean,
): Effect.Effect<InitTemplate, InitCliError> =>
  Option.match(template, {
    onSome: (raw) => parseInitTemplate(raw),
    onNone: () =>
      yes || !isInteractiveTty() ? Effect.succeed<InitTemplate>("vps") : promptForTemplate(),
  });

const checkTargetDirectory = (
  targetDir: string,
  force: boolean,
): Effect.Effect<void, InitCliError> =>
  Effect.tryPromise({
    try: async () => {
      try {
        const entries = await readdir(targetDir);

        return entries.length;
      } catch (err) {
        if (isEnoentError(err)) {
          return 0;
        }

        throw err;
      }
    },
    catch: (err) =>
      new InitCliError({
        reason: err instanceof Error ? err.message : String(err),
      }),
  }).pipe(
    Effect.flatMap((entryCount) =>
      entryCount > 0 && !force
        ? Effect.fail(
            new InitCliError({
              reason: `Target directory "${targetDir}" is not empty. Pass --force to scaffold into a non-empty directory.`,
            }),
          )
        : Effect.void,
    ),
  );

const writeTemplateFiles = (
  targetDir: string,
  template: InitTemplate,
  projectName: string,
): Effect.Effect<ReadonlyArray<string>, InitCliError> => {
  const files = renderTemplateFiles(template, projectName);

  return Effect.tryPromise({
    try: async () => {
      await mkdir(targetDir, { recursive: true });

      await Promise.all(
        files.map(async (file) => {
          const destination = resolve(targetDir, file.path);
          await mkdir(dirname(destination), { recursive: true });
          await writeFile(destination, file.content, "utf8");
        }),
      );

      return files.map((file) => file.path);
    },
    catch: (err) =>
      new InitCliError({
        reason: err instanceof Error ? err.message : String(err),
      }),
  });
};

export const scaffoldProject = (
  options: ProjectInitOptions,
): Effect.Effect<
  ProjectInitResult,
  InitCliError | CodegenIoError | RouteCollisionError | CommandHierarchyError
> =>
  Effect.gen(function* () {
    const cwd = Option.getOrElse(Option.fromUndefinedOr(options.cwd), () => process.cwd());
    const targetDir = resolve(cwd, options.dir);
    const projectName = sanitizeProjectName(basename(targetDir));

    yield* checkTargetDirectory(targetDir, options.force);

    const template = yield* resolveInitTemplate(options.template, options.yes);
    const filesWritten = yield* writeTemplateFiles(targetDir, template, projectName);

    const generated = yield* RouteCodegen.emit({
      routesDir: resolve(targetDir, "src/routes"),
      outDir: resolve(targetDir, "src"),
    });

    return {
      targetDir,
      projectName,
      template,
      filesWritten,
      botManifestPath: generated.botManifestPath,
      apiManifestPath: generated.apiManifestPath,
    };
  });

export const runInit = (
  options: ProjectInitOptions,
): Effect.Effect<
  ProjectInitResult,
  InitCliError | CodegenIoError | RouteCollisionError | CommandHierarchyError
> =>
  Effect.gen(function* () {
    const result = yield* scaffoldProject(options);

    yield* Console.log(
      `Initialized Conducord (${result.template}) project "${result.projectName}" in ${result.targetDir}`,
    );

    yield* Console.log(
      `Created ${String(result.filesWritten.length)} file(s) and emitted route manifests.`,
    );

    return result;
  });

export const ProjectInit = {
  parseTemplate: parseInitTemplate,
  scaffold: scaffoldProject,
  run: runInit,
} as const;
