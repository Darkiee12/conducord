import {
  Cause,
  Clock,
  Context,
  DateTime,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Predicate,
  Ref,
  Schema,
  type Scope,
  Semaphore,
} from "effect";
import { Plugin } from "#bot/plugin";
import {
  Observability,
  type TaskTelemetryOutcome,
  type TaskTelemetryTrigger,
  TelemetryEvent,
} from "#observability";
import {
  defaultListFromDriver,
  MemoryTaskDriver,
  type ScheduledTaskInfo,
  TaskDriver,
  type TaskDriverExecution,
  type TaskDriverService,
  type TaskExecutionHandler,
} from "./driver.ts";
import {
  type TaskDriverError,
  TaskDuplicateError,
  type TaskExecutionError,
  TaskExecutionFailedError,
  TaskNotFoundError,
  type TaskPayloadEncodeError,
  type TaskScheduleError,
} from "./errors.ts";
import {
  parseCronSchedule,
  resolveDelayMillis,
  resolveRunAtMillis,
  TaskRetry,
  validateConcurrency,
  validateRetryPolicy,
  validateTaskSchedule,
} from "./schedule.ts";
import {
  type AnyTaskDefinition,
  type AnyTaskSpec,
  type TaskDefinition,
  type TaskEnqueueContract,
  type TaskExecutionOutcome,
  type TaskFailureEvent,
  TaskJobId,
  type TaskPayloadArgs,
  type TaskRetryPolicy,
  TaskSchedule,
  TaskTriggerOutcome,
  type TaskTriggerResult,
} from "./types.ts";

export interface ScheduleOnceOptions {
  readonly runAt: Date | number;
  readonly jobKey?: string | undefined;
}

export interface ScheduleDelayOptions {
  readonly delay: Duration.Input;
  readonly jobKey?: string | undefined;
}

export interface ScheduleCronOptions {
  readonly expression: string;
  readonly timezone?: string | undefined;
  readonly immediate?: boolean | undefined;
  readonly jobKey?: string | undefined;
}

export interface TriggerCronOptions {
  readonly scheduledAt?: number | undefined;
}

type ScheduleTaskError =
  | TaskNotFoundError
  | TaskScheduleError
  | TaskPayloadEncodeError
  | TaskDriverError;

export interface TaskProducerService {
  readonly scheduleOnce: <Name extends string, A, I>(
    task: TaskEnqueueContract<Name, A, I>,
    options: ScheduleOnceOptions,
    ...payload: TaskPayloadArgs<A>
  ) => Effect.Effect<TaskJobId, ScheduleTaskError>;
  readonly scheduleDelay: <Name extends string, A, I>(
    task: TaskEnqueueContract<Name, A, I>,
    options: ScheduleDelayOptions,
    ...payload: TaskPayloadArgs<A>
  ) => Effect.Effect<TaskJobId, ScheduleTaskError>;
  readonly scheduleCron: <Name extends string, A, I>(
    task: TaskEnqueueContract<Name, A, I>,
    options: ScheduleCronOptions,
    ...payload: TaskPayloadArgs<A>
  ) => Effect.Effect<TaskJobId, ScheduleTaskError>;
  readonly cancel: (jobId: TaskJobId) => Effect.Effect<void, TaskDriverError>;
  readonly cancelByKey: <Name extends string, A, I>(
    task: TaskEnqueueContract<Name, A, I>,
    jobKey: string,
  ) => Effect.Effect<void, TaskDriverError>;
  readonly syncStaticTasks: Effect.Effect<ReadonlyArray<TaskJobId>, TaskDriverError>;
  readonly list: Effect.Effect<ReadonlyArray<ScheduledTaskInfo>, TaskDriverError>;
}

export class TaskProducer extends Context.Service<TaskProducer, TaskProducerService>()(
  "conducord/tasks/TaskProducer",
) {}

export interface TaskSchedulerService extends TaskProducerService {
  readonly runNow: <Name extends string, A, I, E, R>(
    task: TaskDefinition<Name, A, I, E, R>,
    ...payload: TaskPayloadArgs<A>
  ) => Effect.Effect<
    TaskExecutionOutcome,
    TaskNotFoundError | TaskPayloadEncodeError | TaskExecutionError,
    R
  >;
  readonly triggerCron: (
    expression: string,
    options?: TriggerCronOptions,
  ) => Effect.Effect<ReadonlyArray<TaskTriggerResult>>;
}

export class TaskScheduler extends Context.Service<TaskScheduler, TaskSchedulerService>()(
  "conducord/tasks/TaskScheduler",
) {}

export interface TasksProducerPluginOptions<
  Name extends string = "conducord/tasks/producer",
  DriverE = never,
  DriverR = never,
> {
  readonly name?: Name | undefined;
  readonly specs: ReadonlyArray<AnyTaskSpec>;
  readonly driver: Layer.Layer<TaskDriver, DriverE, DriverR>;
  readonly defaultRetry?: TaskRetryPolicy | undefined;
}

export interface TasksPluginOptions<
  TaskR = never,
  Name extends string = "conducord/tasks",
  DriverE = never,
  DriverR = never,
  ErrR = never,
> {
  readonly name?: Name | undefined;
  readonly tasks: ReadonlyArray<AnyTaskDefinition<TaskR>>;
  readonly driver?: Layer.Layer<TaskDriver, DriverE, DriverR> | undefined;
  readonly concurrency?: number | undefined;
  readonly defaultRetry?: TaskRetryPolicy | undefined;
  readonly autoStart?: boolean | undefined;
  readonly onError?: ((event: TaskFailureEvent) => Effect.Effect<void, never, ErrR>) | undefined;
}

const decodeTaggedErrorTag = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }));

const extractTaskErrorTag = <E>(cause: Cause.Cause<E>): string => {
  const errOption = Cause.findErrorOption(cause);

  if (Option.isSome(errOption)) {
    const err = errOption.value;
    const tagged = decodeTaggedErrorTag(err);

    if (Option.isSome(tagged)) {
      return tagged.value._tag;
    }

    return err instanceof Error ? err.name : "Error";
  }

  return "Defect";
};

const emitTaskTelemetry = (
  taskName: string,
  trigger: TaskTelemetryTrigger,
  outcome: TaskTelemetryOutcome,
  attempt: number,
  startedAtNanos: bigint,
  errorTag: Option.Option<string>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const finishedAtNanos = yield* Clock.currentTimeNanos;
    const timestamp = yield* DateTime.now;
    const durationMs = Number(finishedAtNanos - startedAtNanos) / 1_000_000;

    yield* Observability.emitTelemetry(
      TelemetryEvent.TaskExecuted({
        taskName,
        trigger,
        outcome,
        attempt,
        durationMs: durationMs >= 0 ? durationMs : 0,
        errorTag,
        timestamp,
      }),
    );
  });

const emitTaskExitTelemetry = (
  taskName: string,
  trigger: TaskTelemetryTrigger,
  attempt: number,
  startedAtNanos: bigint,
  exit: Exit.Exit<TaskExecutionOutcome, TaskExecutionError>,
): Effect.Effect<void> => {
  if (Exit.isSuccess(exit)) {
    return emitTaskTelemetry(
      taskName,
      trigger,
      Match.valueTags(exit.value, {
        Skipped: () => "skipped" as const,
        Executed: () => "succeeded" as const,
      }),
      attempt,
      startedAtNanos,
      Option.none(),
    );
  }

  if (Cause.hasInterruptsOnly(exit.cause)) {
    return Effect.void;
  }

  return emitTaskTelemetry(
    taskName,
    trigger,
    "failed",
    attempt,
    startedAtNanos,
    Option.some(extractTaskErrorTag(exit.cause)),
  );
};

const generateAttemptId = (): string => crypto.randomUUID();

const resolveJobId = (taskName: string, jobKey: string | undefined): TaskJobId =>
  Predicate.isNotUndefined(jobKey)
    ? TaskJobId.make(taskName, jobKey)
    : TaskJobId.make(taskName, crypto.randomUUID());

const withSemaphores =
  (
    taskSemaphore: Option.Option<Semaphore.Semaphore>,
    globalSemaphore: Option.Option<Semaphore.Semaphore>,
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    const withGlobal = Option.isSome(globalSemaphore)
      ? globalSemaphore.value.withPermits(1)(effect)
      : effect;

    return Option.isSome(taskSemaphore)
      ? taskSemaphore.value.withPermits(1)(withGlobal)
      : withGlobal;
  };

const buildProducerRuntime = (options: {
  readonly specs: ReadonlyArray<AnyTaskSpec>;
  readonly driver: TaskDriverService;
  readonly defaultRetry: Option.Option<TaskRetryPolicy>;
}): Effect.Effect<TaskProducerService, TaskDuplicateError | TaskScheduleError> =>
  Effect.gen(function* () {
    if (Option.isSome(options.defaultRetry)) {
      yield* validateRetryPolicy("conducord/tasks", options.defaultRetry.value);
    }

    const specMap = new Map<string, AnyTaskSpec>();

    for (const spec of options.specs) {
      if (specMap.has(spec.name)) {
        return yield* new TaskDuplicateError({ taskName: spec.name });
      }

      if (Option.isSome(spec.schedule)) {
        yield* validateTaskSchedule(spec.name, spec.schedule.value);
      }

      if (Option.isSome(spec.retry)) {
        yield* validateRetryPolicy(spec.name, spec.retry.value);
      }

      if (Option.isSome(spec.concurrency)) {
        yield* validateConcurrency(spec.name, spec.concurrency.value);
      }

      specMap.set(spec.name, spec);
    }

    const resolveRetryForSpec = (spec: AnyTaskSpec): Option.Option<TaskRetryPolicy> =>
      Option.orElse(spec.retry, () => options.defaultRetry);

    const ensureRegistered = (taskName: string): Effect.Effect<AnyTaskSpec, TaskNotFoundError> => {
      const found = specMap.get(taskName);

      return Predicate.isNotUndefined(found)
        ? Effect.succeed(found)
        : Effect.fail(new TaskNotFoundError({ taskName }));
    };

    const syncStaticTasks: TaskProducerService["syncStaticTasks"] = Effect.gen(function* () {
      const createdAt = yield* Clock.currentTimeMillis;
      const jobIds: Array<TaskJobId> = [];

      for (const spec of options.specs) {
        if (Option.isNone(spec.schedule)) {
          continue;
        }

        const jobId = yield* options.driver.enqueue({
          jobId: TaskJobId.staticId(spec.name),
          taskName: spec.name,
          payload: Option.none(),
          schedule: spec.schedule.value,
          retry: resolveRetryForSpec(spec),
          createdAt,
        });

        jobIds.push(jobId);
      }

      return jobIds;
    });

    const scheduleOnce: TaskProducerService["scheduleOnce"] = (task, opts, ...payload) =>
      Effect.gen(function* () {
        const registered = yield* ensureRegistered(task.name);
        const runAtMs = yield* resolveRunAtMillis(task.name, opts.runAt);
        const encoded = yield* task.encodeArgs(payload);
        const createdAt = yield* Clock.currentTimeMillis;
        const jobId = resolveJobId(task.name, opts.jobKey);

        return yield* options.driver.enqueue({
          jobId,
          taskName: task.name,
          payload: encoded,
          schedule: TaskSchedule.Once({ runAt: runAtMs }),
          retry: resolveRetryForSpec(registered),
          createdAt,
        });
      });

    const scheduleDelay: TaskProducerService["scheduleDelay"] = (task, opts, ...payload) =>
      Effect.gen(function* () {
        const registered = yield* ensureRegistered(task.name);
        const delayMs = yield* resolveDelayMillis(task.name, opts.delay);
        const encoded = yield* task.encodeArgs(payload);
        const createdAt = yield* Clock.currentTimeMillis;
        const jobId = resolveJobId(task.name, opts.jobKey);

        return yield* options.driver.enqueue({
          jobId,
          taskName: task.name,
          payload: encoded,
          schedule: TaskSchedule.Once({ runAt: createdAt + delayMs }),
          retry: resolveRetryForSpec(registered),
          createdAt,
        });
      });

    const scheduleCron: TaskProducerService["scheduleCron"] = (task, opts, ...payload) =>
      Effect.gen(function* () {
        const registered = yield* ensureRegistered(task.name);
        yield* parseCronSchedule(task.name, opts.expression, opts.timezone);
        const encoded = yield* task.encodeArgs(payload);
        const createdAt = yield* Clock.currentTimeMillis;
        const jobId = resolveJobId(task.name, opts.jobKey);

        return yield* options.driver.enqueue({
          jobId,
          taskName: task.name,
          payload: encoded,
          schedule: TaskSchedule.Cron({
            expression: opts.expression,
            timezone: opts.timezone,
            immediate: opts.immediate,
          }),
          retry: resolveRetryForSpec(registered),
          createdAt,
        });
      });

    const cancel: TaskProducerService["cancel"] = (jobId) => options.driver.cancel(jobId);

    const cancelByKey: TaskProducerService["cancelByKey"] = (task, jobKey) =>
      options.driver.cancel(TaskJobId.make(task.name, jobKey));

    const list: TaskProducerService["list"] = defaultListFromDriver(options.driver);

    return {
      scheduleOnce,
      scheduleDelay,
      scheduleCron,
      cancel,
      cancelByKey,
      syncStaticTasks,
      list,
    };
  });

interface InternalTaskRuntime<TaskR> {
  readonly scheduler: TaskSchedulerService;
  readonly startWithContext: (
    ctx: Context.Context<TaskR>,
  ) => Effect.Effect<void, TaskDriverError, Scope.Scope>;
}

const buildTaskRuntime = <TaskR, ErrR>(options: {
  readonly tasks: ReadonlyArray<AnyTaskDefinition<TaskR>>;
  readonly driver: TaskDriverService;
  readonly errContext: Context.Context<ErrR>;
  readonly taskContext: Option.Option<Context.Context<TaskR>>;
  readonly concurrency: Option.Option<number>;
  readonly defaultRetry: Option.Option<TaskRetryPolicy>;
  readonly onError: Option.Option<(event: TaskFailureEvent) => Effect.Effect<void, never, ErrR>>;
}): Effect.Effect<InternalTaskRuntime<TaskR>, TaskDuplicateError | TaskScheduleError> =>
  Effect.gen(function* () {
    const validatedGlobalConcurrency = Option.isSome(options.concurrency)
      ? Option.some(yield* validateConcurrency("conducord/tasks", options.concurrency.value))
      : Option.none<number>();

    const globalSemaphore = Option.isSome(validatedGlobalConcurrency)
      ? Option.some(yield* Semaphore.make(validatedGlobalConcurrency.value))
      : Option.none<Semaphore.Semaphore>();

    if (Option.isSome(options.defaultRetry)) {
      yield* validateRetryPolicy("conducord/tasks", options.defaultRetry.value);
    }

    const taskMap = new Map<string, AnyTaskDefinition<TaskR>>();
    const taskSemaphores = new Map<string, Semaphore.Semaphore>();
    let taskConcurrencySum = 0;
    let hasTaskConcurrency = false;

    for (const task of options.tasks) {
      if (taskMap.has(task.name)) {
        return yield* new TaskDuplicateError({ taskName: task.name });
      }

      if (Option.isSome(task.schedule)) {
        yield* validateTaskSchedule(task.name, task.schedule.value);
      }

      if (Option.isSome(task.retry)) {
        yield* validateRetryPolicy(task.name, task.retry.value);
      }

      if (Option.isSome(task.concurrency)) {
        const permits = yield* validateConcurrency(task.name, task.concurrency.value);
        taskSemaphores.set(task.name, yield* Semaphore.make(permits));
        taskConcurrencySum += permits;
        hasTaskConcurrency = true;
      }

      taskMap.set(task.name, task);
    }

    const driverConcurrency: Option.Option<number> = Option.isSome(validatedGlobalConcurrency)
      ? validatedGlobalConcurrency
      : hasTaskConcurrency
        ? Option.some(taskConcurrencySum)
        : Option.none<number>();

    const startedRef = yield* Ref.make(false);
    const liveContextRef = yield* Ref.make(options.taskContext);

    const resolveRetryForTask = (task: AnyTaskDefinition<TaskR>): Option.Option<TaskRetryPolicy> =>
      Option.orElse(task.retry, () => options.defaultRetry);

    const notifyError = (event: TaskFailureEvent): Effect.Effect<void> => {
      if (Option.isNone(options.onError)) {
        return Effect.void;
      }

      return options.onError.value(event).pipe(
        Effect.provideContext(options.errContext),
        Effect.catchCause((cause) =>
          Effect.logError("Task onError observer failed", Cause.pretty(cause)).pipe(
            Effect.annotateLogs({ task: event.taskName, job_id: event.jobId }),
          ),
        ),
      );
    };

    const executeSingleAttempt = (
      execution: TaskDriverExecution,
      capturedCtx: Option.Option<Context.Context<TaskR>>,
      trigger: TaskTelemetryTrigger = "driver",
    ): Effect.Effect<TaskExecutionOutcome, TaskExecutionError> =>
      Effect.gen(function* () {
        const attemptId = generateAttemptId();
        const startedAt = yield* Clock.currentTimeMillis;
        const startedAtNanos = yield* Clock.currentTimeNanos;

        const correlation = {
          route_key: execution.taskName,
          trigger: "task",
          task: execution.taskName,
          job_id: execution.jobId,
          attempt: execution.attempt,
          attempt_id: attemptId,
        } as const;

        const task = taskMap.get(execution.taskName);

        if (Predicate.isUndefined(task)) {
          const notFound = new TaskNotFoundError({ taskName: execution.taskName });

          yield* Effect.logWarning("Task definition not found").pipe(
            Observability.withCorrelation(correlation),
          );

          yield* emitTaskTelemetry(
            execution.taskName,
            trigger,
            "not-found",
            execution.attempt,
            startedAtNanos,
            Option.some("TaskNotFoundError"),
          );

          yield* notifyError({
            taskName: execution.taskName,
            jobId: execution.jobId,
            attempt: execution.attempt,
            attemptId,
            error: notFound,
          });

          return yield* notFound;
        }

        const taskSemaphore = Option.fromUndefinedOr(taskSemaphores.get(task.name));

        const providedRun = task.executeRaw(execution.payload, {
          jobId: execution.jobId,
          attempt: execution.attempt,
          attemptId,
          scheduledAt: execution.scheduledAt,
          startedAt,
        });

        const scopedRun: Effect.Effect<TaskExecutionOutcome, TaskExecutionError> = Option.isSome(
          capturedCtx,
        )
          ? Effect.provideContext(providedRun, capturedCtx.value)
          : Effect.fail(
              new TaskExecutionFailedError({
                taskName: task.name,
                jobId: execution.jobId,
                attempt: execution.attempt,
                reason: "Task runtime context has not been initialized",
              }),
            );

        return yield* scopedRun.pipe(
          withSemaphores(taskSemaphore, globalSemaphore),
          Effect.withSpan("conducord.task", {
            attributes: {
              task: execution.taskName,
              job_id: execution.jobId,
              attempt: execution.attempt,
            },
          }),
          Observability.withCorrelation(correlation),
          Effect.tapError((error) =>
            Effect.logError("Task attempt failed", error.message).pipe(
              Observability.withCorrelation(correlation),
              Effect.andThen(
                notifyError({
                  taskName: execution.taskName,
                  jobId: execution.jobId,
                  attempt: execution.attempt,
                  attemptId,
                  error,
                }),
              ),
            ),
          ),
          Effect.onExit((exit) =>
            emitTaskExitTelemetry(
              execution.taskName,
              trigger,
              execution.attempt,
              startedAtNanos,
              exit,
            ),
          ),
        );
      });

    const syncStaticTasks: TaskSchedulerService["syncStaticTasks"] = Effect.gen(function* () {
      const createdAt = yield* Clock.currentTimeMillis;
      const jobIds: Array<TaskJobId> = [];

      for (const task of options.tasks) {
        if (Option.isNone(task.schedule)) {
          continue;
        }

        const jobId = yield* options.driver.enqueue({
          jobId: TaskJobId.staticId(task.name),
          taskName: task.name,
          payload: Option.none(),
          schedule: task.schedule.value,
          retry: resolveRetryForTask(task),
          createdAt,
        });

        jobIds.push(jobId);
      }

      return jobIds;
    });

    const startWithContext = (
      ctx: Context.Context<TaskR>,
    ): Effect.Effect<void, TaskDriverError, Scope.Scope> =>
      Effect.gen(function* () {
        const alreadyStarted = yield* Ref.modify(startedRef, (started) =>
          started ? ([true, true] as const) : ([false, true] as const),
        );

        if (alreadyStarted) {
          return;
        }

        yield* Ref.set(liveContextRef, Option.some(ctx));
        yield* syncStaticTasks;

        const runner: TaskExecutionHandler = (execution) =>
          executeSingleAttempt(execution, Option.some(ctx));

        yield* options.driver.start(runner, { concurrency: driverConcurrency });
      });

    const ensureRegistered = (
      taskName: string,
    ): Effect.Effect<AnyTaskDefinition<TaskR>, TaskNotFoundError> => {
      const found = taskMap.get(taskName);

      return Predicate.isNotUndefined(found)
        ? Effect.succeed(found)
        : Effect.fail(new TaskNotFoundError({ taskName }));
    };

    const scheduleOnce: TaskSchedulerService["scheduleOnce"] = (task, opts, ...payload) =>
      Effect.gen(function* () {
        const registered = yield* ensureRegistered(task.name);
        const runAtMs = yield* resolveRunAtMillis(task.name, opts.runAt);
        const encoded = yield* task.encodeArgs(payload);
        const createdAt = yield* Clock.currentTimeMillis;
        const jobId = resolveJobId(task.name, opts.jobKey);

        return yield* options.driver.enqueue({
          jobId,
          taskName: task.name,
          payload: encoded,
          schedule: TaskSchedule.Once({ runAt: runAtMs }),
          retry: resolveRetryForTask(registered),
          createdAt,
        });
      });

    const scheduleDelay: TaskSchedulerService["scheduleDelay"] = (task, opts, ...payload) =>
      Effect.gen(function* () {
        const registered = yield* ensureRegistered(task.name);
        const delayMs = yield* resolveDelayMillis(task.name, opts.delay);
        const encoded = yield* task.encodeArgs(payload);
        const createdAt = yield* Clock.currentTimeMillis;
        const jobId = resolveJobId(task.name, opts.jobKey);

        return yield* options.driver.enqueue({
          jobId,
          taskName: task.name,
          payload: encoded,
          schedule: TaskSchedule.Once({ runAt: createdAt + delayMs }),
          retry: resolveRetryForTask(registered),
          createdAt,
        });
      });

    const scheduleCron: TaskSchedulerService["scheduleCron"] = (task, opts, ...payload) =>
      Effect.gen(function* () {
        const registered = yield* ensureRegistered(task.name);
        yield* parseCronSchedule(task.name, opts.expression, opts.timezone);
        const encoded = yield* task.encodeArgs(payload);
        const createdAt = yield* Clock.currentTimeMillis;
        const jobId = resolveJobId(task.name, opts.jobKey);

        return yield* options.driver.enqueue({
          jobId,
          taskName: task.name,
          payload: encoded,
          schedule: TaskSchedule.Cron({
            expression: opts.expression,
            timezone: opts.timezone,
            immediate: opts.immediate,
          }),
          retry: resolveRetryForTask(registered),
          createdAt,
        });
      });

    const cancel: TaskSchedulerService["cancel"] = (jobId) => options.driver.cancel(jobId);

    const cancelByKey: TaskSchedulerService["cancelByKey"] = (task, jobKey) =>
      options.driver.cancel(TaskJobId.make(task.name, jobKey));

    const runNow: TaskSchedulerService["runNow"] = <Name extends string, A, I, E, R>(
      task: TaskDefinition<Name, A, I, E, R>,
      ...payload: TaskPayloadArgs<A>
    ) =>
      Effect.gen(function* () {
        const registered = yield* ensureRegistered(task.name);
        const encoded = yield* task.encodeArgs(payload);
        const scheduledAt = yield* Clock.currentTimeMillis;
        const jobId = TaskJobId.make(task.name, `run-${crypto.randomUUID()}`);
        const callerCtx = yield* Effect.context<R>();
        const taskSemaphore = Option.fromUndefinedOr(taskSemaphores.get(task.name));

        return yield* TaskRetry.runWithPolicy(resolveRetryForTask(registered), (attempt) =>
          Effect.gen(function* () {
            const attemptId = generateAttemptId();
            const startedAt = yield* Clock.currentTimeMillis;
            const startedAtNanos = yield* Clock.currentTimeNanos;

            const correlation = {
              route_key: task.name,
              trigger: "task",
              task: task.name,
              job_id: jobId,
              attempt,
              attempt_id: attemptId,
            } as const;

            const attemptRun: Effect.Effect<TaskExecutionOutcome, TaskExecutionError> = task
              .executeRaw(encoded, {
                jobId,
                attempt,
                attemptId,
                scheduledAt,
                startedAt,
              })
              .pipe(Effect.provideContext(callerCtx));

            return yield* attemptRun.pipe(
              withSemaphores(taskSemaphore, globalSemaphore),
              Effect.withSpan("conducord.task", {
                attributes: {
                  task: task.name,
                  job_id: jobId,
                  attempt,
                },
              }),
              Observability.withCorrelation(correlation),
              Effect.tapError((error) =>
                Effect.logError("Task attempt failed", error.message).pipe(
                  Observability.withCorrelation(correlation),
                  Effect.andThen(
                    notifyError({
                      taskName: task.name,
                      jobId,
                      attempt,
                      attemptId,
                      error,
                    }),
                  ),
                ),
              ),
              Effect.onExit((exit) =>
                emitTaskExitTelemetry(task.name, "immediate", attempt, startedAtNanos, exit),
              ),
            );
          }),
        );
      });

    const triggerCron: TaskSchedulerService["triggerCron"] = (expression, opts) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const scheduledAt = opts?.scheduledAt ?? now;

        const matchingTasks: Array<AnyTaskDefinition<TaskR>> = [];

        for (const task of options.tasks) {
          if (Option.isNone(task.schedule)) {
            continue;
          }

          const matches = Match.valueTags(task.schedule.value, {
            Cron: (cron) => cron.expression === expression,
            Once: () => false,
          });

          if (matches) {
            matchingTasks.push(task);
          }
        }

        const activeTaskContext = yield* Ref.get(liveContextRef);

        return yield* Effect.forEach(
          matchingTasks,
          (task) => {
            const jobId = TaskJobId.staticId(task.name);

            return TaskRetry.runWithPolicy(resolveRetryForTask(task), (attempt) =>
              executeSingleAttempt(
                {
                  jobId,
                  taskName: task.name,
                  payload: Option.none(),
                  scheduledAt,
                  attempt,
                },
                activeTaskContext,
                "cron",
              ),
            ).pipe(
              Effect.map((outcome): TaskTriggerResult => ({
                taskName: task.name,
                jobId,
                outcome: Match.valueTags(outcome, {
                  Executed: ({ attempt }) => TaskTriggerOutcome.Executed({ attempt }),
                  Skipped: ({ reason }) => TaskTriggerOutcome.Skipped({ reason }),
                }),
              })),
              Effect.catch((error) =>
                Effect.succeed<TaskTriggerResult>({
                  taskName: task.name,
                  jobId,
                  outcome: TaskTriggerOutcome.Failed({ error }),
                }),
              ),
            );
          },
          { concurrency: "unbounded" },
        );
      });

    const list: TaskSchedulerService["list"] = defaultListFromDriver(options.driver);

    const scheduler: TaskSchedulerService = {
      scheduleOnce,
      scheduleDelay,
      scheduleCron,
      cancel,
      cancelByKey,
      runNow,
      triggerCron,
      syncStaticTasks,
      list,
    };

    return {
      scheduler,
      startWithContext,
    };
  });

export const TasksPlugin = {
  make: <
    TaskR = never,
    const Name extends string = "conducord/tasks",
    DriverE = never,
    DriverR = never,
    ErrR = never,
  >(
    options: TasksPluginOptions<TaskR, Name, DriverE, DriverR, ErrR>,
  ) => {
    const pluginName = options.name ?? "conducord/tasks";
    const driverLayer = options.driver ?? MemoryTaskDriver.layer();
    const autoStart = options.autoStart ?? true;

    const schedulerLayer: Layer.Layer<
      TaskScheduler | TaskProducer,
      TaskDuplicateError | TaskScheduleError | TaskDriverError | DriverE,
      DriverR | ErrR | TaskR
    > = Layer.effectContext(
      Effect.gen(function* () {
        const driver = yield* TaskDriver;
        const capturedTaskCtx = yield* Effect.context<TaskR>();
        const capturedErrCtx = yield* Effect.context<ErrR>();

        const runtime = yield* buildTaskRuntime<TaskR, ErrR>({
          tasks: options.tasks,
          driver,
          errContext: capturedErrCtx,
          taskContext: Option.some(capturedTaskCtx),
          concurrency: Option.fromUndefinedOr(options.concurrency),
          defaultRetry: Option.fromUndefinedOr(options.defaultRetry),
          onError: Option.fromUndefinedOr(options.onError),
        });

        if (autoStart) {
          yield* runtime.startWithContext(capturedTaskCtx);
        }

        return Context.make(TaskScheduler, runtime.scheduler).pipe(
          Context.add(TaskProducer, runtime.scheduler),
        );
      }),
    ).pipe(Layer.provide(driverLayer));

    return Plugin.make({
      name: pluginName,
      layer: schedulerLayer,
    });
  },

  gateway: <
    TaskR = never,
    const Name extends string = "conducord/tasks",
    DriverE = never,
    DriverR = never,
    ErrR = never,
  >(
    options: Omit<TasksPluginOptions<TaskR, Name, DriverE, DriverR, ErrR>, "autoStart">,
  ) => {
    const pluginName = options.name ?? "conducord/tasks";
    const driverLayer = options.driver ?? MemoryTaskDriver.layer();

    const startDeferred =
      Deferred.makeUnsafe<
        (ctx: Context.Context<TaskR>) => Effect.Effect<void, TaskDriverError, Scope.Scope>
      >();

    const pluginLayer: Layer.Layer<
      TaskScheduler | TaskProducer,
      TaskDuplicateError | TaskScheduleError | DriverE,
      DriverR | ErrR
    > = Layer.effectContext(
      Effect.gen(function* () {
        const driver = yield* TaskDriver;
        const baseErrCtx = yield* Effect.context<ErrR>();

        const runtime = yield* buildTaskRuntime<TaskR, ErrR>({
          tasks: options.tasks,
          driver,
          errContext: baseErrCtx,
          taskContext: Option.none(),
          concurrency: Option.fromUndefinedOr(options.concurrency),
          defaultRetry: Option.fromUndefinedOr(options.defaultRetry),
          onError: Option.fromUndefinedOr(options.onError),
        });

        yield* Deferred.succeed(startDeferred, runtime.startWithContext);

        return Context.make(TaskScheduler, runtime.scheduler).pipe(
          Context.add(TaskProducer, runtime.scheduler),
        );
      }),
    ).pipe(Layer.provide(driverLayer));

    return Plugin.make({
      name: pluginName,
      layer: pluginLayer,
      daemons: [
        {
          name: `${pluginName}:scheduler`,
          startAfter: "ready",
          run: Effect.scoped(
            Effect.gen(function* () {
              const liveCtx = yield* Effect.context<TaskR>();
              const start = yield* Deferred.await(startDeferred);

              yield* start(liveCtx);

              return yield* Effect.never;
            }),
          ),
        },
      ],
    });
  },
  producer: <
    const Name extends string = "conducord/tasks/producer",
    DriverE = never,
    DriverR = never,
  >(
    options: TasksProducerPluginOptions<Name, DriverE, DriverR>,
  ) => {
    const pluginName = options.name ?? "conducord/tasks/producer";

    const producerLayer: Layer.Layer<
      TaskProducer,
      TaskDuplicateError | TaskScheduleError | DriverE,
      DriverR
    > = Layer.effect(
      TaskProducer,
      Effect.gen(function* () {
        const driver = yield* TaskDriver;

        return yield* buildProducerRuntime({
          specs: options.specs,
          driver,
          defaultRetry: Option.fromUndefinedOr(options.defaultRetry),
        });
      }),
    ).pipe(Layer.provide(options.driver));

    return Plugin.make({
      name: pluginName,
      layer: producerLayer,
    });
  },
} as const;
