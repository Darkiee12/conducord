import { Cause, Effect, Option, Predicate, Schema } from "effect";
import {
  type TaskExecutionError,
  TaskExecutionFailedError,
  TaskPayloadDecodeError,
  TaskPayloadEncodeError,
} from "./errors.js";
import {
  type TaskAttemptMeta,
  type TaskContext,
  type TaskDefinition,
  TaskExecutionOutcome,
  type TaskPayloadArgs,
  type TaskRetryPolicy,
  type TaskSchedule,
  TaskTypeId,
} from "./types.js";

export interface VoidTaskMakeOptions<
  Name extends string,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
> {
  readonly name: Name;
  readonly schema?: undefined;
  readonly schedule?: TaskSchedule | undefined;
  readonly retry?: TaskRetryPolicy | undefined;
  readonly concurrency?: number | undefined;
  readonly prepare?:
    | ((ctx: TaskContext<undefined>) => Effect.Effect<boolean, PrepE, PrepR>)
    | undefined;
  readonly execute: (ctx: TaskContext<undefined>) => Effect.Effect<void, ExecE, ExecR>;
}

export interface SchemaTaskMakeOptions<
  Name extends string,
  A,
  I,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
> {
  readonly name: Name;
  readonly schema: Schema.Codec<A, I, never, never>;
  readonly schedule?: undefined;
  readonly retry?: TaskRetryPolicy | undefined;
  readonly concurrency?: number | undefined;
  readonly prepare?: ((ctx: TaskContext<A>) => Effect.Effect<boolean, PrepE, PrepR>) | undefined;
  readonly execute: (ctx: TaskContext<A>) => Effect.Effect<void, ExecE, ExecR>;
}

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

const buildVoidTask = <
  const Name extends string,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
>(
  options: VoidTaskMakeOptions<Name, PrepE, PrepR, ExecE, ExecR>,
): TaskDefinition<Name, undefined, undefined, PrepE | ExecE, PrepR | ExecR> => {
  const scheduleOption = Option.fromUndefinedOr(options.schedule);
  const retryOption = Option.fromUndefinedOr(options.retry);
  const concurrencyOption = Option.fromUndefinedOr(options.concurrency);
  const prepareOption = Option.fromUndefinedOr(options.prepare);

  const encodeArgs = (
    _args: TaskPayloadArgs<undefined>,
  ): Effect.Effect<Option.Option<string>, TaskPayloadEncodeError> => Effect.succeedNone;

  const executeRaw = (
    _rawPayload: Option.Option<string>,
    meta: TaskAttemptMeta,
  ): Effect.Effect<TaskExecutionOutcome, TaskExecutionError, PrepR | ExecR> =>
    Effect.gen(function* () {
      const ctx: TaskContext<undefined> = {
        taskName: options.name,
        jobId: meta.jobId,
        attempt: meta.attempt,
        attemptId: meta.attemptId,
        scheduledAt: meta.scheduledAt,
        startedAt: meta.startedAt,
        data: undefined,
      };

      if (Option.isSome(prepareOption)) {
        const shouldRun = yield* prepareOption.value(ctx);

        if (!shouldRun) {
          return TaskExecutionOutcome.Skipped({ reason: "prepare returned false" });
        }
      }

      yield* options.execute(ctx);

      return TaskExecutionOutcome.Executed({ attempt: meta.attempt });
    }).pipe(Effect.catchCause((cause) => mapHandlerCause(options.name, meta, cause)));

  return {
    [TaskTypeId]: {},
    kind: "Task",
    name: options.name,
    schema: Option.none(),
    schedule: scheduleOption,
    retry: retryOption,
    concurrency: concurrencyOption,
    prepare: prepareOption,
    execute: options.execute,
    encodeArgs,
    executeRaw,
  };
};

const buildSchemaTask = <
  const Name extends string,
  A,
  I,
  PrepE = never,
  PrepR = never,
  ExecE = never,
  ExecR = never,
>(
  options: SchemaTaskMakeOptions<Name, A, I, PrepE, PrepR, ExecE, ExecR>,
): TaskDefinition<Name, A, I, PrepE | ExecE, PrepR | ExecR> => {
  const jsonCodec = Schema.fromJsonString(options.schema);
  const encodeJson = Schema.encodeEffect(jsonCodec);
  const decodeJson = Schema.decodeEffect(jsonCodec);
  const retryOption = Option.fromUndefinedOr(options.retry);
  const concurrencyOption = Option.fromUndefinedOr(options.concurrency);
  const prepareOption = Option.fromUndefinedOr(options.prepare);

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

  const executeRaw = (
    rawPayload: Option.Option<string>,
    meta: TaskAttemptMeta,
  ): Effect.Effect<TaskExecutionOutcome, TaskExecutionError, PrepR | ExecR> =>
    Effect.gen(function* () {
      if (Option.isNone(rawPayload)) {
        return yield* new TaskPayloadDecodeError({
          taskName: options.name,
          jobId: meta.jobId,
          reason: "Missing required JSON payload for schema-validated task",
        });
      }

      const decoded = yield* decodeJson(rawPayload.value).pipe(
        Effect.mapError(
          (error) =>
            new TaskPayloadDecodeError({
              taskName: options.name,
              jobId: meta.jobId,
              reason: error.message,
            }),
        ),
      );

      const ctx: TaskContext<A> = {
        taskName: options.name,
        jobId: meta.jobId,
        attempt: meta.attempt,
        attemptId: meta.attemptId,
        scheduledAt: meta.scheduledAt,
        startedAt: meta.startedAt,
        data: decoded,
      };

      const runBody = Effect.gen(function* () {
        if (Option.isSome(prepareOption)) {
          const shouldRun = yield* prepareOption.value(ctx);

          if (!shouldRun) {
            return TaskExecutionOutcome.Skipped({ reason: "prepare returned false" });
          }
        }

        yield* options.execute(ctx);

        return TaskExecutionOutcome.Executed({ attempt: meta.attempt });
      });

      return yield* runBody.pipe(
        Effect.catchCause((cause) => mapHandlerCause(options.name, meta, cause)),
      );
    });

  return {
    [TaskTypeId]: {},
    kind: "Task",
    name: options.name,
    schema: Option.some(options.schema),
    schedule: Option.none(),
    retry: retryOption,
    concurrency: concurrencyOption,
    prepare: prepareOption,
    execute: options.execute,
    encodeArgs,
    executeRaw,
  };
};

const isSchemaOptions = <Name extends string, A, I, PrepE, PrepR, ExecE, ExecR>(
  options:
    | VoidTaskMakeOptions<Name, PrepE, PrepR, ExecE, ExecR>
    | SchemaTaskMakeOptions<Name, A, I, PrepE, PrepR, ExecE, ExecR>,
): options is SchemaTaskMakeOptions<Name, A, I, PrepE, PrepR, ExecE, ExecR> =>
  Predicate.isNotUndefined(options.schema);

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
  A,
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
  A,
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
  return isSchemaOptions(options) ? buildSchemaTask(options) : buildVoidTask(options);
}

export const Task = {
  make: createTask,
} as const;
