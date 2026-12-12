import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Console, Data, Effect } from "effect";
import { type CliActor, formatSkillsSyncOutput } from "./output.js";

export class SkillsCliError extends Data.TaggedError("SkillsCliError")<{
  readonly reason: string;
}> {}

export interface SkillsSyncOptions {
  readonly dir: string;
  readonly out: string;
  readonly cwd?: string;
  readonly sourceDir?: string;
  readonly actor?: CliActor;
}

export interface SkillsSyncResult {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly filesWritten: ReadonlyArray<string>;
}

export const resolveBundledSkillDir = (): string =>
  resolve(dirname(fileURLToPath(import.meta.url)), "../../.agents/skills/conducord");

const collectFilesRecursive = async (
  rootDir: string,
  currentDir: string,
  acc: Array<string>,
): Promise<void> => {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const subdirs: Array<string> = [];

  for (const entry of entries) {
    const fullPath = resolve(currentDir, entry.name);

    if (entry.isDirectory()) {
      subdirs.push(fullPath);
    } else if (entry.isFile()) {
      acc.push(relative(rootDir, fullPath).replace(/\\/g, "/"));
    }
  }

  await Promise.all(subdirs.map((subdir) => collectFilesRecursive(rootDir, subdir, acc)));
};

export const syncSkills = (
  options: SkillsSyncOptions,
): Effect.Effect<SkillsSyncResult, SkillsCliError> =>
  Effect.tryPromise({
    try: async () => {
      const cwd = options.cwd ?? process.cwd();
      const sourceDir = options.sourceDir ?? resolveBundledSkillDir();
      const targetDir = resolve(cwd, options.dir, options.out);
      const relativeFiles: Array<string> = [];

      await collectFilesRecursive(sourceDir, sourceDir, relativeFiles);
      relativeFiles.sort((left, right) => left.localeCompare(right));

      if (relativeFiles.length === 0) {
        throw new Error(`No skill files found in "${sourceDir}".`);
      }

      await mkdir(targetDir, { recursive: true });

      await Promise.all(
        relativeFiles.map(async (relPath) => {
          const content = await readFile(resolve(sourceDir, relPath), "utf8");
          const destination = resolve(targetDir, relPath);

          await mkdir(dirname(destination), { recursive: true });
          await writeFile(destination, content, "utf8");
        }),
      );

      return {
        sourceDir,
        targetDir,
        filesWritten: relativeFiles,
      };
    },
    catch: (err) =>
      new SkillsCliError({
        reason: err instanceof Error ? err.message : String(err),
      }),
  });

export const runSkillsSync = (
  options: SkillsSyncOptions,
): Effect.Effect<SkillsSyncResult, SkillsCliError> =>
  Effect.gen(function* () {
    const result = yield* syncSkills(options);
    const actor = options.actor ?? "human";

    yield* Console.log(formatSkillsSyncOutput(result, actor));

    return result;
  });

export const SkillsCli = {
  resolveBundledSkillDir,
  sync: syncSkills,
  runSync: runSkillsSync,
} as const;
