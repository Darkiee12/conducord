import {
  type BackoffOptions,
  type ConnectionOptions,
  type DefaultJobOptions,
  type JobSchedulerJson,
  type JobSchedulerTemplateOptions,
  type JobsOptions,
  type JobType,
  Queue,
  type QueueOptions,
  type RepeatOptions,
  UnrecoverableError,
  Worker,
  type WorkerOptions,
} from "bullmq";
import { Cause, Clock, Effect, Exit, Layer, Match, Option, Predicate } from "effect";
import {
  type ScheduledTaskInfo,
  TaskDriver,
  type TaskDriverExecution,
  type TaskDriverService,
} from "#tasks/driver";
import { TaskDriverError, type TaskDriverOperation, type TaskExecutionError } from "#tasks/errors";
import {
  parseCronSchedule,
  resolveDelayMillis,
  resolveRunAtMillis,
  TaskRetry,
} from "#tasks/schedule";
import { TaskJobId, type TaskRetryPolicy, TaskSchedule } from "#tasks/types";

const DEFAULT_QUEUE_NAME = "conducord-tasks";
const DEFAULT_JITTER_RATIO = 0.5;

export interface BullMQTaskPayload {
  readonly jobId: string;
  readonly taskName: string;
  readonly payload: string | null;
  readonly scheduledAt?: number;
}

export interface BullMQJobHandle {
  readonly id?: string | undefined;
  readonly name: string;
  readonly data: BullMQTaskPayload;
  readonly attemptsMade: number;
  readonly timestamp: number;
  readonly delay: number;
  readonly isActive: () => Promise<boolean>;
  readonly remove: () => Promise<void>;
}

export type BullMQJobProcessor = (job: BullMQJobHandle) => Promise<void>;

export interface BullMQQueueHandle {
  readonly add: (
    name: string,
    data: BullMQTaskPayload,
    opts?: JobsOptions,
  ) => Promise<BullMQJobHandle>;
  readonly getJob: (jobId: string) => Promise<BullMQJobHandle | undefined>;
  readonly getJobs: (
    types?: Array<JobType> | JobType,
    start?: number,
    end?: number,
    asc?: boolean,
  ) => Promise<ReadonlyArray<BullMQJobHandle>>;
  readonly upsertJobScheduler: (
    jobSchedulerId: string,
    repeatOpts: Omit<RepeatOptions, "key">,
    jobTemplate?: {
      readonly name?: string;
      readonly data?: BullMQTaskPayload;
      readonly opts?: JobSchedulerTemplateOptions;
    },
  ) => Promise<BullMQJobHandle>;
  readonly removeJobScheduler: (jobSchedulerId: string) => Promise<boolean>;
  readonly getJobSchedulers: (
    start?: number,
    end?: number,
    asc?: boolean,
  ) => Promise<ReadonlyArray<JobSchedulerJson<BullMQTaskPayload>>>;
  readonly close: () => Promise<void>;
}

export interface BullMQWorkerHandle {
  readonly close: (force?: boolean) => Promise<void>;
}

export type BullMQQueueFactory = (name: string, options: QueueOptions) => BullMQQueueHandle;

export type BullMQWorkerFactory = (
  name: string,
  processor: BullMQJobProcessor,
  options: WorkerOptions,
) => BullMQWorkerHandle;

export interface BullMQTaskDriverOptions {
  readonly connection: ConnectionOptions;
  readonly queueName?: string | undefined;
  readonly prefix?: string | undefined;
  readonly defaultJobOptions?: DefaultJobOptions | undefined;
  readonly queueOptions?:
    | Omit<QueueOptions, "connection" | "defaultJobOptions" | "prefix">
    | undefined;
  readonly workerOptions?: Omit<WorkerOptions, "connection" | "prefix"> | undefined;
  readonly createQueue?: BullMQQueueFactory | undefined;
  readonly createWorker?: BullMQWorkerFactory | undefined;
}

interface BullMQRetryJobOptions {
  readonly attempts?: number;
  readonly backoff?: BackoffOptions;
}

const defaultCreateQueue: BullMQQueueFactory = (name, options) =>
  new Queue<BullMQTaskPayload, void, string>(name, options);

const defaultCreateWorker: BullMQWorkerFactory = (name, processor, options) =>
  new Worker<BullMQTaskPayload, void, string>(name, processor, options);

const tryBullMQ = <A>(
  operation: TaskDriverOperation,
  thunk: () => Promise<A>,
): Effect.Effect<A, TaskDriverError> =>
  Effect.tryPromise({
    try: thunk,
    catch: (err) =>
      new TaskDriverError({
        operation,
        reason: err instanceof Error ? err.message : String(err),
        detail: Option.none(),
      }),
  });

const tryBullMQSync = <A>(
  operation: TaskDriverOperation,
  thunk: () => A,
): Effect.Effect<A, TaskDriverError> =>
  Effect.try({
    try: thunk,
    catch: (err) =>
      new TaskDriverError({
        operation,
        reason: err instanceof Error ? err.message : String(err),
        detail: Option.none(),
      }),
  });

const validateJobId = (
  operation: TaskDriverOperation,
  jobId: TaskJobId,
): Effect.Effect<void, TaskDriverError> =>
  jobId.includes(":")
    ? Effect.fail(
        new TaskDriverError({
          operation,
          reason: `BullMQ jobId cannot contain ":" (received "${jobId}")`,
          detail: Option.none(),
        }),
      )
    : Effect.void;

const formatExecutionError = (error: TaskExecutionError): string =>
  Match.valueTags(error, {
    TaskNotFoundError: ({ taskName }) => `Task "${taskName}" is not registered`,
    TaskPayloadDecodeError: ({ taskName, jobId, reason }) =>
      `Task "${taskName}" (${jobId}) payload decode failed: ${reason}`,
    TaskExecutionFailedError: ({ taskName, jobId, attempt, reason }) =>
      `Task "${taskName}" (${jobId}) failed on attempt ${String(attempt)}: ${reason}`,
  });

const resolveRetryOptions = (
  taskName: string,
  retry: Option.Option<TaskRetryPolicy>,
): Effect.Effect<BullMQRetryJobOptions, TaskDriverError> => {
  if (Option.isNone(retry)) {
    return Effect.succeed({});
  }

  const policy = retry.value;

  return resolveDelayMillis(taskName, policy.initialDelay).pipe(
    Effect.map((delay): BullMQRetryJobOptions => {
      const type: BackoffOptions["type"] = policy.factor === 1 ? "fixed" : "exponential";

      const backoff: BackoffOptions =
        policy.jitter === true ? { type, delay, jitter: DEFAULT_JITTER_RATIO } : { type, delay };

      return {
        attempts: policy.maxAttempts,
        backoff,
      };
    }),
    Effect.mapError(
      (err) =>
        new TaskDriverError({
          operation: "enqueue",
          reason: err.reason,
          detail: Option.none(),
        }),
    ),
  );
};

const resolveQueueOptions = (
  options: BullMQTaskDriverOptions,
  defaultJobOptions: DefaultJobOptions,
): QueueOptions => {
  const base: QueueOptions = Predicate.isNotUndefined(options.queueOptions)
    ? {
        ...options.queueOptions,
        connection: options.connection,
        defaultJobOptions,
      }
    : {
        connection: options.connection,
        defaultJobOptions,
      };

  if (Predicate.isNotUndefined(options.prefix)) {
    return { ...base, prefix: options.prefix };
  }

  return base;
};

const resolveWorkerOptions = (
  options: BullMQTaskDriverOptions,
  startConcurrency: Option.Option<number>,
): WorkerOptions => {
  const base: WorkerOptions = Predicate.isNotUndefined(options.workerOptions)
    ? {
        ...options.workerOptions,
        connection: options.connection,
      }
    : {
        connection: options.connection,
      };

  const withPrefix: WorkerOptions = Predicate.isNotUndefined(options.prefix)
    ? { ...base, prefix: options.prefix }
    : base;

  if (Predicate.isUndefined(withPrefix.concurrency) && Option.isSome(startConcurrency)) {
    return { ...withPrefix, concurrency: startConcurrency.value };
  }

  return withPrefix;
};

const buildBullMQDriver = (options: BullMQTaskDriverOptions) =>
  Effect.gen(function* () {
    const queueName = options.queueName ?? DEFAULT_QUEUE_NAME;

    const resolvedDefaultJobOptions: DefaultJobOptions = Predicate.isNotUndefined(
      options.defaultJobOptions,
    )
      ? { removeOnComplete: true, ...options.defaultJobOptions }
      : { removeOnComplete: true };

    const { delay: _ignoredDefaultDelay, ...schedulerDefaultJobOptions } =
      resolvedDefaultJobOptions;

    const queueOptions = resolveQueueOptions(options, resolvedDefaultJobOptions);
    const createQueue = options.createQueue ?? defaultCreateQueue;
    const createWorker = options.createWorker ?? defaultCreateWorker;

    const queue = yield* Effect.acquireRelease(
      tryBullMQSync("start", () => createQueue(queueName, queueOptions)),
      (createdQueue) =>
        Effect.promise(() => createdQueue.close()).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("BullMQTaskDriver failed to close queue", Cause.pretty(cause)),
          ),
        ),
    );

    const enqueue: TaskDriverService["enqueue"] = (job) =>
      Effect.gen(function* () {
        yield* validateJobId("enqueue", job.jobId);

        const retryOpts = yield* resolveRetryOptions(job.taskName, job.retry);
        const serializedPayload = Option.getOrNull(job.payload);

        return yield* Match.valueTags(job.schedule, {
          Once: ({ runAt }) =>
            Effect.gen(function* () {
              const runAtMs = yield* resolveRunAtMillis(job.taskName, runAt).pipe(
                Effect.mapError(
                  (err) =>
                    new TaskDriverError({
                      operation: "enqueue",
                      reason: err.reason,
                      detail: Option.none(),
                    }),
                ),
              );

              const nowMs = yield* Clock.currentTimeMillis;
              const delay = Math.max(0, runAtMs - nowMs);

              const existing = yield* tryBullMQ("enqueue", () => queue.getJob(job.jobId));

              if (Predicate.isNotUndefined(existing)) {
                const active = yield* tryBullMQ("enqueue", () => existing.isActive());

                if (!active) {
                  yield* tryBullMQ("enqueue", () => existing.remove());
                }
              }

              const payloadData: BullMQTaskPayload = {
                jobId: job.jobId,
                taskName: job.taskName,
                payload: serializedPayload,
                scheduledAt: runAtMs,
              };

              const jobOpts: JobsOptions = {
                ...resolvedDefaultJobOptions,
                ...retryOpts,
                jobId: job.jobId,
                delay,
              };

              yield* tryBullMQ("enqueue", () => queue.add(job.taskName, payloadData, jobOpts));

              return job.jobId;
            }),
          Cron: ({ expression, timezone, immediate }) =>
            Effect.gen(function* () {
              yield* parseCronSchedule(job.taskName, expression, timezone).pipe(
                Effect.mapError(
                  (err) =>
                    new TaskDriverError({
                      operation: "enqueue",
                      reason: err.reason,
                      detail: Option.none(),
                    }),
                ),
              );

              const repeatOpts: Omit<RepeatOptions, "key"> = {
                pattern: expression,
              };

              if (Predicate.isNotUndefined(timezone)) {
                repeatOpts.tz = timezone;
              }

              if (immediate === true) {
                repeatOpts.immediately = true;
              }

              const payloadData: BullMQTaskPayload = {
                jobId: job.jobId,
                taskName: job.taskName,
                payload: serializedPayload,
              };

              const templateOpts: JobSchedulerTemplateOptions = {
                ...schedulerDefaultJobOptions,
                ...retryOpts,
              };

              yield* tryBullMQ("enqueue", () =>
                queue.upsertJobScheduler(job.jobId, repeatOpts, {
                  name: job.taskName,
                  data: payloadData,
                  opts: templateOpts,
                }),
              );

              return job.jobId;
            }),
        });
      });

    const cancel: TaskDriverService["cancel"] = (jobId) =>
      Effect.gen(function* () {
        yield* validateJobId("cancel", jobId);

        const existing = yield* tryBullMQ("cancel", () => queue.getJob(jobId));

        if (Predicate.isNotUndefined(existing)) {
          const active = yield* tryBullMQ("cancel", () => existing.isActive());

          if (!active) {
            yield* tryBullMQ("cancel", () => existing.remove());
          }
        }

        yield* tryBullMQ("cancel", () => queue.removeJobScheduler(jobId));
      });

    const start: TaskDriverService["start"] = (handler, startOptions) =>
      Effect.gen(function* () {
        const startConcurrency = Predicate.isNotUndefined(startOptions)
          ? startOptions.concurrency
          : Option.none<number>();

        const workerOptions = resolveWorkerOptions(options, startConcurrency);
        const services = yield* Effect.context<never>();
        const runPromiseExit = Effect.runPromiseExitWith(services);

        const processor: BullMQJobProcessor = async (bullJob) => {
          const rawJobId = bullJob.data.jobId.length > 0 ? bullJob.data.jobId : (bullJob.id ?? "");
          const taskName = bullJob.data.taskName.length > 0 ? bullJob.data.taskName : bullJob.name;

          const scheduledAt = Predicate.isNumber(bullJob.data.scheduledAt)
            ? bullJob.data.scheduledAt
            : bullJob.timestamp + bullJob.delay;

          const execution: TaskDriverExecution = {
            jobId: TaskJobId.unsafe(rawJobId),
            taskName,
            payload: Option.fromNullOr(bullJob.data.payload),
            scheduledAt,
            attempt: bullJob.attemptsMade + 1,
          };

          const exit = await runPromiseExit(handler(execution));

          if (Exit.isSuccess(exit)) {
            return;
          }

          const errorOption = Cause.findErrorOption(exit.cause);

          if (Option.isSome(errorOption)) {
            const err = errorOption.value;

            if (!TaskRetry.isRetryable(err)) {
              throw new UnrecoverableError(formatExecutionError(err));
            }

            throw err;
          }

          throw new Error(Cause.pretty(exit.cause));
        };

        yield* Effect.acquireRelease(
          tryBullMQSync("start", () => createWorker(queueName, processor, workerOptions)),
          (worker) =>
            Effect.promise(() => worker.close()).pipe(
              Effect.catchCause((cause) =>
                Effect.logError("BullMQTaskDriver failed to close worker", Cause.pretty(cause)),
              ),
            ),
        );
      });

    const list: NonNullable<TaskDriverService["list"]> = Effect.gen(function* () {
      const schedulers = yield* tryBullMQ("list", () => queue.getJobSchedulers());
      const jobs = yield* tryBullMQ("list", () => queue.getJobs(["delayed", "waiting"]));

      const results: Array<ScheduledTaskInfo> = [];
      const seenJobIds = new Set<string>();

      for (const scheduler of schedulers) {
        const rawJobId = scheduler.template?.data?.jobId ?? scheduler.id ?? scheduler.key;
        const jobId = TaskJobId.unsafe(rawJobId);
        const taskName = scheduler.template?.data?.taskName ?? scheduler.name;

        seenJobIds.add(jobId);

        const schedule = Predicate.isNotUndefined(scheduler.tz)
          ? TaskSchedule.Cron({
              expression: scheduler.pattern ?? "",
              timezone: scheduler.tz,
            })
          : TaskSchedule.Cron({
              expression: scheduler.pattern ?? "",
            });

        const nextRunAt = Predicate.isNumber(scheduler.next)
          ? Option.some(scheduler.next)
          : Option.none<number>();

        results.push({
          jobId,
          taskName,
          schedule,
          nextRunAt,
        });
      }

      for (const job of jobs) {
        const rawJobId = job.data.jobId.length > 0 ? job.data.jobId : (job.id ?? "");

        if (rawJobId.length === 0 || seenJobIds.has(rawJobId)) {
          continue;
        }

        const jobId = TaskJobId.unsafe(rawJobId);
        seenJobIds.add(jobId);

        const taskName = job.data.taskName.length > 0 ? job.data.taskName : job.name;

        const runAt = Predicate.isNumber(job.data.scheduledAt)
          ? job.data.scheduledAt
          : job.timestamp + job.delay;

        results.push({
          jobId,
          taskName,
          schedule: TaskSchedule.Once({ runAt }),
          nextRunAt: Option.some(runAt),
        });
      }

      return results;
    });

    const service: TaskDriverService = {
      enqueue,
      cancel,
      start,
      list,
    };

    return service;
  });

export const BullMQTaskDriver = {
  layer: (options: BullMQTaskDriverOptions): Layer.Layer<TaskDriver, TaskDriverError> =>
    Layer.effect(TaskDriver, buildBullMQDriver(options)),
} as const;
