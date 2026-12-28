import { Cause, Effect, Option, Predicate, Schema } from "effect";
import {
  type TaskExecutionError,
  TaskExecutionFailedError,
  TaskPayloadDecodeError,
  TaskPayloadEncodeError,
} from "./errors.ts";
import {
  type TaskAttemptMeta,
  type TaskContext,
  type TaskDefinition,
  TaskExecutionOutcome,
  type TaskJobId,
  type TaskPayloadArgs,
  type TaskRetryPolicy,
  type TaskSchedule,
  type TaskSpec,
  TaskSpecTypeId,
  TaskTypeId,
} from "./types.ts";

export interface VoidTaskSpecOptions<Name extends string> {
  readonly name: Name;
  readonly schema?: undefined;
  readonly schedule?: TaskSchedule | undefined;
  readonly retry?: TaskRetryPolicy | undefined;
  readonly concurrency?: number | undefined;
}

export interface SchemaTaskSpecOptions<Name extends string, A extends {} | null, I> {
  readonly name: Name;
  readonly schema: Schema.Codec<A, I, never, never>;
  readonly schedule?: undefined;
  readonly retry?: TaskRetryPolicy | undefined;
  readonly concurrency?: number | undefined;
}

export interface TaskHandlerOptions<A, PrepE = never, PrepR = never, ExecE = never, ExecR = never> {
  readonly prepare?: ((ctx: TaskContext<A>) => Effect.Effect<boolean, PrepE, PrepR>) | undefined;
  readonly execute: (ctx: TaskContext<A>) => Effect.Effect<void, ExecE, ExecR>;
}

export interface VoidTaskMakeOptions<
  Name extends string,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
>
  extends VoidTaskSpecOptions<Name>, TaskHandlerOptions<undefined, PrepE, PrepR, ExecE, ExecR> {}

export interface SchemaTaskMakeOptions<
  Name extends string,
  A extends {} | null,
  I,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
>
  extends SchemaTaskSpecOptions<Name, A, I>, TaskHandlerOptions<A, PrepE, PrepR, ExecE, ExecR> {}

const mapHandlerCause = <E>(
  taskName: string,
  meta: TaskAttemptMeta,
  cause: Cause.Cause<E>,
): Effect.Effect<never, TaskExecutionError> =>
  Effect.fail(
    new TaskExecutionFailedError({
      taskName,
      jobId: meta.jobId,
      attempt: meta.attempt,
      reason: Cause.pretty(cause),
    }),
  );

const buildVoidTaskSpec = <const Name extends string>(
  options: VoidTaskSpecOptions<Name>,
): TaskSpec<Name, undefined, undefined> => ({
  [TaskSpecTypeId]: {},
  kind: "TaskSpec",
  name: options.name,
  schema: Option.none(),
  schedule: Option.fromUndefinedOr(options.schedule),
  retry: Option.fromUndefinedOr(options.retry),
  concurrency: Option.fromUndefinedOr(options.concurrency),
  encodeArgs: (_args: TaskPayloadArgs<undefined>) => Effect.succeedNone,
  decodePayload: (_rawPayload: Option.Option<string>, _jobId: TaskJobId) => Effect.undefined,
});

const buildSchemaTaskSpec = <const Name extends string, A extends {} | null, I>(
  options: SchemaTaskSpecOptions<Name, A, I>,
): TaskSpec<Name, A, I> => {
  const jsonCodec = Schema.fromJsonString(options.schema);
  const encodeJson = Schema.encodeEffect(jsonCodec);
  const decodeJson = Schema.decodeEffect(jsonCodec);

  const encodeArgs = (
    args: TaskPayloadArgs<A>,
  ): Effect.Effect<Option.Option<string>, TaskPayloadEncodeError> => {
    const value = args[0];

    if (Predicate.isUndefined(value)) {
      return Effect.fail(
        new TaskPayloadEncodeError({
          taskName: options.name,
          reason: "Missing required payload for schema-validated task",
        }),
      );
    }

    return encodeJson(value).pipe(
      Effect.asSome,
      Effect.mapError(
        (error) =>
          new TaskPayloadEncodeError({
            taskName: options.name,
            reason: error.message,
          }),
      ),
    );
  };

  const decodePayload = (
    rawPayload: Option.Option<string>,
    jobId: TaskJobId,
  ): Effect.Effect<A, TaskPayloadDecodeError> => {
    if (Option.isNone(rawPayload)) {
      return Effect.fail(
        new TaskPayloadDecodeError({
          taskName: options.name,
          jobId,
          reason: "Missing required JSON payload for schema-validated task",
        }),
      );
    }

    return decodeJson(rawPayload.value).pipe(
      Effect.mapError(
        (error) =>
          new TaskPayloadDecodeError({
            taskName: options.name,
            jobId,
            reason: error.message,
          }),
      ),
    );
  };

  return {
    [TaskSpecTypeId]: {},
    kind: "TaskSpec",
    name: options.name,
    schema: Option.some(options.schema),
    schedule: Option.none(),
    retry: Option.fromUndefinedOr(options.retry),
    concurrency: Option.fromUndefinedOr(options.concurrency),
    encodeArgs,
    decodePayload,
  };
};

const isSchemaSpecOptions = <Name extends string, A extends {} | null, I>(
  options: VoidTaskSpecOptions<Name> | SchemaTaskSpecOptions<Name, A, I>,
): options is SchemaTaskSpecOptions<Name, A, I> => Predicate.isNotUndefined(options.schema);

function createTaskSpec<const Name extends string>(
  options: VoidTaskSpecOptions<Name>,
): TaskSpec<Name, undefined, undefined>;
function createTaskSpec<const Name extends string, A extends {} | null, I>(
  options: SchemaTaskSpecOptions<Name, A, I>,
): TaskSpec<Name, A, I>;
function createTaskSpec<const Name extends string, A extends {} | null, I>(
  options: VoidTaskSpecOptions<Name> | SchemaTaskSpecOptions<Name, A, I>,
): TaskSpec<Name, undefined, undefined> | TaskSpec<Name, A, I> {
  return isSchemaSpecOptions(options) ? buildSchemaTaskSpec(options) : buildVoidTaskSpec(options);
}

const runTaskBody = <A, PrepE, PrepR, ExecE, ExecR>(
  prepareOption: Option.Option<(ctx: TaskContext<A>) => Effect.Effect<boolean, PrepE, PrepR>>,
  execute: (ctx: TaskContext<A>) => Effect.Effect<void, ExecE, ExecR>,
  ctx: TaskContext<A>,
  meta: TaskAttemptMeta,
): Effect.Effect<TaskExecutionOutcome, PrepE | ExecE, PrepR | ExecR> =>
  Effect.gen(function* () {
    if (Option.isSome(prepareOption)) {
      const shouldRun = yield* prepareOption.value(ctx);

      if (!shouldRun) {
        return TaskExecutionOutcome.Skipped({ reason: "prepare returned false" });
      }
    }

    yield* execute(ctx);

    return TaskExecutionOutcome.Executed({ attempt: meta.attempt });
  });

const createTaskHandler = <
  Name extends string,
  A,
  I,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
>(
  spec: TaskSpec<Name, A, I>,
  options: TaskHandlerOptions<A, PrepE, PrepR, ExecE, ExecR>,
): TaskDefinition<Name, A, I, PrepE | ExecE, PrepR | ExecR> => {
  const prepareOption = Option.fromUndefinedOr(options.prepare);

  const executeRaw = (
    rawPayload: Option.Option<string>,
    meta: TaskAttemptMeta,
  ): Effect.Effect<TaskExecutionOutcome, TaskExecutionError, PrepR | ExecR> =>
    Effect.gen(function* () {
      const decoded = yield* spec.decodePayload(rawPayload, meta.jobId);

      const ctx: TaskContext<A> = {
        taskName: spec.name,
        jobId: meta.jobId,
        attempt: meta.attempt,
        attemptId: meta.attemptId,
        scheduledAt: meta.scheduledAt,
        startedAt: meta.startedAt,
        data: decoded,
      };

      return yield* runTaskBody(prepareOption, options.execute, ctx, meta).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : mapHandlerCause(spec.name, meta, cause),
        ),
      );
    });

  return {
    [TaskTypeId]: {},
    kind: "Task",
    name: spec.name,
    schema: spec.schema,
    schedule: spec.schedule,
    retry: spec.retry,
    concurrency: spec.concurrency,
    prepare: prepareOption,
    execute: options.execute,
    encodeArgs: spec.encodeArgs,
    decodePayload: spec.decodePayload,
    executeRaw,
  };
};

function createTask<
  const Name extends string,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
>(
  options: VoidTaskMakeOptions<Name, PrepE, PrepR, ExecE, ExecR>,
): TaskDefinition<Name, undefined, undefined, PrepE | ExecE, PrepR | ExecR>;
function createTask<
  const Name extends string,
  A extends {} | null,
  I,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
>(
  options: SchemaTaskMakeOptions<Name, A, I, PrepE, PrepR, ExecE, ExecR>,
): TaskDefinition<Name, A, I, PrepE | ExecE, PrepR | ExecR>;
function createTask<
  const Name extends string,
  A extends {} | null,
  I,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
>(
  options:
    | VoidTaskMakeOptions<Name, PrepE, PrepR, ExecE, ExecR>
    | SchemaTaskMakeOptions<Name, A, I, PrepE, PrepR, ExecE, ExecR>,
):
  | TaskDefinition<Name, undefined, undefined, PrepE | ExecE, PrepR | ExecR>
  | TaskDefinition<Name, A, I, PrepE | ExecE, PrepR | ExecR> {
  if (isSchemaSpecOptions(options)) {
    return createTaskHandler(buildSchemaTaskSpec(options), options);
  }

  return createTaskHandler(buildVoidTaskSpec(options), options);
}

export const Task = {
  spec: createTaskSpec,
  handler: createTaskHandler,
  make: createTask,
} as const;
