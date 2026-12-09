import { spawn, type ChildProcess } from "node:child_process";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { Cause, Console, Data, Effect, Match, Option, Schema } from "effect";
import type { CommandHierarchyError, RouteCollisionError } from "#errors";
import { type CodegenIoError, RouteCodegen, type RouteCodegenWatchOptions } from "./generate";

export const DevTarget = Schema.Literals(["vps", "worker"]);

export type DevTarget = typeof DevTarget.Type;

export class DevCliError extends Data.TaggedError("DevCliError")<{
  readonly reason: string;
}> {}

export interface DevSpawnSpec {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export interface DevSpawnSpecOptions {
  readonly target: DevTarget;
  readonly entry?: Option.Option<string>;
}

export interface DevRunnerOptions {
  readonly routesDir: string;
  readonly outDir: string;
  readonly entry: Option.Option<string>;
  readonly target: Option.Option<string>;
  readonly cwd?: string;
  readonly debounceMs?: number;
}

const DEFAULT_VPS_ENTRY = "./src/index.ts";
const WRANGLER_CONFIG_FILES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"] as const;

const fileExists = (filePath: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    access(filePath).then(
      () => true,
      () => false,
    ),
  );

export const detectDevTarget = (cwd?: string): Effect.Effect<DevTarget> =>
  Effect.gen(function* () {
    const resolvedCwd = Option.getOrElse(Option.fromUndefinedOr(cwd), () => process.cwd());

    for (const filename of WRANGLER_CONFIG_FILES) {
      if (yield* fileExists(resolve(resolvedCwd, filename))) {
        return "worker";
      }
    }

    return "vps";
  });

export const parseDevTarget = (raw: string): Effect.Effect<DevTarget, DevCliError> =>
  Schema.decodeUnknownEffect(DevTarget)(raw).pipe(
    Effect.mapError(
      () =>
        new DevCliError({
          reason: `Invalid --target "${raw}". Expected "vps" or "worker".`,
        }),
    ),
  );

export const resolveDevSpawnSpec = (options: DevSpawnSpecOptions): DevSpawnSpec => {
  const entry = Option.getOrElse(Option.fromUndefinedOr(options.entry), () => Option.none());

  return Match.value(options.target).pipe(
    Match.when("vps", () => ({
      command: "bun",
      args: ["--watch", Option.getOrElse(entry, () => DEFAULT_VPS_ENTRY)],
    })),
    Match.when("worker", () => ({
      command: "wrangler",
      args: Option.match(entry, {
        onNone: () => ["dev"],
        onSome: (entryPath) => ["dev", entryPath],
      }),
    })),
    Match.exhaustive,
  );
};

const awaitChildProcess = (
  child: ChildProcess,
  command: string,
): Effect.Effect<void, DevCliError> =>
  Effect.callback<void, DevCliError>((resume) => {
    const onError = (err: Error): void => {
      child.off("exit", onExit);
      resume(
        Effect.fail(
          new DevCliError({
            reason: `Failed to spawn "${command}": ${err.message}`,
          }),
        ),
      );
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      child.off("error", onError);

      if (Option.isSome(Option.fromNullOr(signal))) {
        resume(Effect.void);

        return;
      }

      const exitCode = Option.fromNullOr(code);

      if (Option.isSome(exitCode) && exitCode.value !== 0) {
        resume(
          Effect.fail(
            new DevCliError({
              reason: `Process "${command}" exited with code ${String(exitCode.value)}`,
            }),
          ),
        );

        return;
      }

      resume(Effect.void);
    };

    child.once("error", onError);
    child.once("exit", onExit);

    return Effect.sync(() => {
      child.off("error", onError);
      child.off("exit", onExit);
    });
  });

const spawnManagedProcess = (spec: DevSpawnSpec, cwd: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(spec.command, [...spec.args], {
        cwd,
        stdio: "inherit",
      });

      const onSigInt = (): void => {
        if (!child.killed) {
          child.kill("SIGINT");
        }
      };

      const onSigTerm = (): void => {
        if (!child.killed) {
          child.kill("SIGTERM");
        }
      };

      process.on("SIGINT", onSigInt);
      process.on("SIGTERM", onSigTerm);

      return { child, onSigInt, onSigTerm };
    }),
    ({ child, onSigInt, onSigTerm }) =>
      Effect.sync(() => {
        process.off("SIGINT", onSigInt);
        process.off("SIGTERM", onSigTerm);

        if (Option.isNone(Option.fromNullOr(child.exitCode)) && !child.killed) {
          child.kill("SIGTERM");
        }
      }),
  );

export const runDev = (
  options: DevRunnerOptions,
): Effect.Effect<
  void,
  DevCliError | CodegenIoError | RouteCollisionError | CommandHierarchyError
> =>
  Effect.gen(function* () {
    const cwd = Option.getOrElse(Option.fromUndefinedOr(options.cwd), () => process.cwd());

    const target = yield* Option.match(options.target, {
      onNone: () => detectDevTarget(cwd),
      onSome: (raw) => parseDevTarget(raw),
    });

    const initial = yield* RouteCodegen.emit({
      routesDir: options.routesDir,
      outDir: options.outDir,
    });

    yield* Console.log(
      `Generated ${String(initial.botRoutes.length)} bot / ${String(initial.apiRoutes.length)} api route(s)`,
    );

    const spec = resolveDevSpawnSpec({ target, entry: options.entry });

    yield* Effect.scoped(
      Effect.gen(function* () {
        const debounceOption = Option.fromUndefinedOr(options.debounceMs);

        const baseWatchOptions: RouteCodegenWatchOptions = {
          routesDir: options.routesDir,
          outDir: options.outDir,
          onGenerated: (updated) =>
            updated.botChanged || updated.apiChanged
              ? Console.log(
                  `Regenerated ${String(updated.botRoutes.length)} bot / ${String(updated.apiRoutes.length)} api route(s)`,
                )
              : Effect.void,
          onError: (cause) => Console.error(`Route regeneration failed: ${Cause.pretty(cause)}`),
        };

        const watchOptions: RouteCodegenWatchOptions = Option.match(debounceOption, {
          onNone: () => baseWatchOptions,
          onSome: (debounceMs) => ({ ...baseWatchOptions, debounceMs }),
        });

        yield* RouteCodegen.watch(watchOptions);

        yield* Console.log(
          `Starting conducord dev (${target}): ${spec.command} ${spec.args.join(" ")}`,
        );

        const managed = yield* spawnManagedProcess(spec, cwd);

        yield* awaitChildProcess(managed.child, spec.command);
      }),
    );
  });

export const DevRunner = {
  detectTarget: detectDevTarget,
  parseTarget: parseDevTarget,
  resolveSpawnSpec: resolveDevSpawnSpec,
  run: runDev,
} as const;
