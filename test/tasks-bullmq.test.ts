import { describe, expect, it } from "bun:test";
import {
  type JobSchedulerJson,
  type JobSchedulerTemplateOptions,
  type JobsOptions,
  type QueueOptions,
  type RepeatOptions,
  UnrecoverableError,
  type WorkerOptions,
} from "bullmq";
import {
  Context,
  Data,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Predicate,
  Ref,
  Schema,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import {
  type BullMQJobHandle,
  type BullMQJobProcessor,
  type BullMQQueueHandle,
  BullMQTaskDriver,
  type BullMQTaskPayload,
  type BullMQWorkerHandle,
} from "../src/tasks/drivers/bullmq.js";
import {
  Task,
  TaskDriver,
  type TaskDriverExecution,
  TaskDriverError,
  TaskExecutionFailedError,
  TaskExecutionOutcome,
  TaskJobId,
  TaskNotFoundError,
  TaskPayloadDecodeError,
  TaskSchedule,
  TaskScheduler,
  TasksPlugin,
} from "../src/tasks/index.js";

class TransientBoomError extends Data.TaggedError("TransientBoomError")<{
  readonly reason: string;
}> {}

interface RecordedAddCall {
  readonly name: string;
  readonly data: BullMQTaskPayload;
  readonly opts: JobsOptions | undefined;
}

interface RecordedUpsertCall {
  readonly jobSchedulerId: string;
  readonly repeatOpts: Omit<RepeatOptions, "key">;
  readonly jobTemplate:
    | {
        readonly name?: string;
        readonly data?: BullMQTaskPayload;
        readonly opts?: JobSchedulerTemplateOptions;
      }
    | undefined;
}

interface FakeBullMQJob {
  readonly id: string;
  readonly name: string;
  readonly data: BullMQTaskPayload;
  readonly attemptsMade: number;
  readonly timestamp: number;
  readonly delay: number;
  active: boolean;
  removedCount: number;
  readonly handle: BullMQJobHandle;
}

const captureRejection = async (thunk: () => Promise<void>): Promise<Option.Option<Error>> => {
  try {
    await thunk();

    return Option.none();
  } catch (err) {
    return err instanceof Error ? Option.some(err) : Option.none();
  }
};

const makeFakeJob = (params: {
  readonly id: string;
  readonly name: string;
  readonly data: BullMQTaskPayload;
  readonly attemptsMade?: number;
  readonly timestamp?: number;
  readonly delay?: number;
  readonly active?: boolean;
}): FakeBullMQJob => {
  const job: FakeBullMQJob = {
    id: params.id,
    name: params.name,
    data: params.data,
    attemptsMade: params.attemptsMade ?? 0,
    timestamp: params.timestamp ?? 10_000,
    delay: params.delay ?? 0,
    active: params.active ?? false,
    removedCount: 0,
    handle: {
      id: params.id,
      name: params.name,
      data: params.data,
      attemptsMade: params.attemptsMade ?? 0,
      timestamp: params.timestamp ?? 10_000,
      delay: params.delay ?? 0,
      isActive: async () => job.active,
      remove: async () => {
        if (job.active) {
          throw new Error("Cannot remove active job");
        }

        job.removedCount += 1;
      },
    },
  };

  return job;
};

const makeFakeBullMQHarness = () => {
  const events: Array<string> = [];
  const addCalls: Array<RecordedAddCall> = [];
  const upsertCalls: Array<RecordedUpsertCall> = [];
  const removeSchedulerCalls: Array<string> = [];
  const jobs = new Map<string, FakeBullMQJob>();
  const schedulers = new Map<string, JobSchedulerJson<BullMQTaskPayload>>();

  let createdQueueName: Option.Option<string> = Option.none();
  let createdQueueOptions: Option.Option<QueueOptions> = Option.none();
  let createdWorkerName: Option.Option<string> = Option.none();
  let createdWorkerOptions: Option.Option<WorkerOptions> = Option.none();
  let workerProcessor: Option.Option<BullMQJobProcessor> = Option.none();
  let workerCreateCount = 0;

  const queueHandle: BullMQQueueHandle = {
    add: async (name, data, opts) => {
      addCalls.push({ name, data, opts });
      const id = opts?.jobId ?? data.jobId;

      const created = makeFakeJob({
        id,
        name,
        data,
        timestamp: 10_000,
        delay: opts?.delay ?? 0,
      });

      jobs.set(id, created);

      return created.handle;
    },
    getJob: async (jobId) => jobs.get(jobId)?.handle,
    getJobs: async () => Array.from(jobs.values(), (entry) => entry.handle),
    upsertJobScheduler: async (jobSchedulerId, repeatOpts, jobTemplate) => {
      upsertCalls.push({ jobSchedulerId, repeatOpts, jobTemplate });

      const data: BullMQTaskPayload = jobTemplate?.data ?? {
        jobId: jobSchedulerId,
        taskName: jobTemplate?.name ?? jobSchedulerId,
        payload: null,
      };

      const schedulerJson: JobSchedulerJson<BullMQTaskPayload> = {
        key: jobSchedulerId,
        id: jobSchedulerId,
        name: jobTemplate?.name ?? jobSchedulerId,
        next: 20_000,
        template: { data },
      };

      if (Predicate.isNotUndefined(repeatOpts.pattern)) {
        schedulerJson.pattern = repeatOpts.pattern;
      }

      if (Predicate.isNotUndefined(repeatOpts.tz)) {
        schedulerJson.tz = repeatOpts.tz;
      }

      schedulers.set(jobSchedulerId, schedulerJson);

      return makeFakeJob({
        id: `repeat:${jobSchedulerId}:20000`,
        name: jobTemplate?.name ?? jobSchedulerId,
        data,
      }).handle;
    },
    removeJobScheduler: async (jobSchedulerId) => {
      removeSchedulerCalls.push(jobSchedulerId);

      return schedulers.delete(jobSchedulerId);
    },
    getJobSchedulers: async () => Array.from(schedulers.values()),
    close: async () => {
      events.push("queue.close");
    },
  };

  const workerHandle: BullMQWorkerHandle = {
    close: async () => {
      events.push("worker.close");
    },
  };

  const createQueue = (name: string, options: QueueOptions): BullMQQueueHandle => {
    events.push("queue.create");
    createdQueueName = Option.some(name);
    createdQueueOptions = Option.some(options);

    return queueHandle;
  };

  const createWorker = (
    name: string,
    processor: BullMQJobProcessor,
    options: WorkerOptions,
  ): BullMQWorkerHandle => {
    events.push("worker.create");
    workerCreateCount += 1;
    createdWorkerName = Option.some(name);
    createdWorkerOptions = Option.some(options);
    workerProcessor = Option.some(processor);

    return workerHandle;
  };

  return {
    events,
    addCalls,
    upsertCalls,
    removeSchedulerCalls,
    jobs,
    schedulers,
    createQueue,
    createWorker,
    getCreatedQueueName: () => createdQueueName,
    getCreatedQueueOptions: () => createdQueueOptions,
    getCreatedWorkerName: () => createdWorkerName,
    getCreatedWorkerOptions: () => createdWorkerOptions,
    getWorkerProcessor: () => workerProcessor,
    getWorkerCreateCount: () => workerCreateCount,
  };
};

describe("conducord/tasks/bullmq", () => {
  it("applies defaults (removeOnComplete: true), forwards workerOptions/prefix, and defers Worker creation until start()", async () => {
    const harness = makeFakeBullMQHarness();

    const driverLayer = BullMQTaskDriver.layer({
      connection: { host: "127.0.0.1", port: 6379 },
      queueName: "scutilities-tasks",
      prefix: "scu",
      defaultJobOptions: { removeOnFail: 50 },
      workerOptions: { concurrency: 8 },
      createQueue: harness.createQueue,
      createWorker: harness.createWorker,
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const driver = yield* TaskDriver;

        expect(harness.getCreatedQueueName()).toEqual(Option.some("scutilities-tasks"));
        expect(harness.getWorkerCreateCount()).toBe(0);

        const queueOpts = harness.getCreatedQueueOptions();
        expect(Option.isSome(queueOpts)).toBe(true);

        if (Option.isSome(queueOpts)) {
          expect(queueOpts.value.prefix).toBe("scu");
          expect(queueOpts.value.defaultJobOptions?.removeOnComplete).toBe(true);
          expect(queueOpts.value.defaultJobOptions?.removeOnFail).toBe(50);
        }

        const startScope = yield* Scope.make();
        yield* driver
          .start(() => Effect.succeed(TaskExecutionOutcome.Executed({ attempt: 1 })))
          .pipe(Scope.provide(startScope));

        expect(harness.getWorkerCreateCount()).toBe(1);
        expect(harness.getCreatedWorkerName()).toEqual(Option.some("scutilities-tasks"));

        const workerOpts = harness.getCreatedWorkerOptions();
        expect(Option.isSome(workerOpts)).toBe(true);

        if (Option.isSome(workerOpts)) {
          expect(workerOpts.value.concurrency).toBe(8);
          expect(workerOpts.value.prefix).toBe("scu");
        }

        yield* Scope.close(startScope, Exit.void);
      }).pipe(Effect.provide(driverLayer)),
    );

    expect(harness.events).toEqual([
      "queue.create",
      "worker.create",
      "worker.close",
      "queue.close",
    ]);
  });

  it("computes clamped Once delays, maps retry backoff, and removes non-active duplicate jobs before re-enqueueing", async () => {
    const harness = makeFakeBullMQHarness();

    const driverLayer = BullMQTaskDriver.layer({
      connection: { host: "127.0.0.1", port: 6379 },
      createQueue: harness.createQueue,
      createWorker: harness.createWorker,
    });

    const program = Effect.gen(function* () {
      yield* TestClock.setTime(10_000);

      yield* Effect.gen(function* () {
        const driver = yield* TaskDriver;
        const jobId = TaskJobId.make("room-expire", "room-42");

        yield* driver.enqueue({
          jobId,
          taskName: "room-expire",
          payload: Option.some('{"roomId":"42"}'),
          schedule: TaskSchedule.Once({ runAt: 15_000 }),
          retry: Option.some({
            maxAttempts: 4,
            initialDelay: "2 seconds",
            factor: 2,
            jitter: true,
          }),
          createdAt: 10_000,
        });

        expect(harness.addCalls.length).toBe(1);
        expect(harness.addCalls[0]?.opts?.delay).toBe(5_000);
        expect(harness.addCalls[0]?.opts?.jobId).toBe(jobId);
        expect(harness.addCalls[0]?.opts?.attempts).toBe(4);
        expect(harness.addCalls[0]?.opts?.backoff).toEqual({
          type: "exponential",
          delay: 2_000,
          jitter: 0.5,
        });
        expect(harness.addCalls[0]?.opts?.removeOnComplete).toBe(true);

        const firstJob = harness.jobs.get(jobId);
        expect(Predicate.isNotUndefined(firstJob)).toBe(true);

        yield* driver.enqueue({
          jobId,
          taskName: "room-expire",
          payload: Option.some('{"roomId":"42","v":2}'),
          schedule: TaskSchedule.Once({ runAt: 5_000 }),
          retry: Option.some({
            maxAttempts: 2,
            initialDelay: "500 millis",
            factor: 1,
          }),
          createdAt: 10_000,
        });

        expect(firstJob?.removedCount).toBe(1);
        expect(harness.addCalls.length).toBe(2);
        expect(harness.addCalls[1]?.opts?.delay).toBe(0);
        expect(harness.addCalls[1]?.opts?.backoff).toEqual({
          type: "fixed",
          delay: 500,
        });

        const secondJob = harness.jobs.get(jobId);
        expect(Predicate.isNotUndefined(secondJob)).toBe(true);

        if (Predicate.isNotUndefined(secondJob)) {
          secondJob.active = true;
        }

        yield* driver.enqueue({
          jobId,
          taskName: "room-expire",
          payload: Option.none(),
          schedule: TaskSchedule.Once({ runAt: 20_000 }),
          retry: Option.none(),
          createdAt: 10_000,
        });

        expect(secondJob?.removedCount).toBe(0);
      }).pipe(Effect.provide(driverLayer));
    }).pipe(Effect.provide(TestClock.layer()));

    await Effect.runPromise(program);
  });

  it("enqueues Cron schedules via BullMQ v6 upsertJobScheduler and lists both Cron and Once entries", async () => {
    const harness = makeFakeBullMQHarness();

    const driverLayer = BullMQTaskDriver.layer({
      connection: { host: "127.0.0.1", port: 6379 },
      createQueue: harness.createQueue,
      createWorker: harness.createWorker,
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const driver = yield* TaskDriver;
        const cronJobId = TaskJobId.staticId("lfg-reconcile");
        const onceJobId = TaskJobId.make("room-expire", "r1");

        yield* driver.enqueue({
          jobId: cronJobId,
          taskName: "lfg-reconcile",
          payload: Option.none(),
          schedule: TaskSchedule.Cron({
            expression: "*/5 * * * *",
            timezone: "America/New_York",
            immediate: true,
          }),
          retry: Option.some({ maxAttempts: 3, initialDelay: "1 second" }),
          createdAt: 10_000,
        });

        expect(harness.upsertCalls.length).toBe(1);
        expect(harness.upsertCalls[0]?.jobSchedulerId).toBe(cronJobId);
        expect(harness.upsertCalls[0]?.repeatOpts).toEqual({
          pattern: "*/5 * * * *",
          tz: "America/New_York",
          immediately: true,
        });
        expect(harness.upsertCalls[0]?.jobTemplate?.name).toBe("lfg-reconcile");
        expect(harness.upsertCalls[0]?.jobTemplate?.opts?.attempts).toBe(3);
        expect(harness.upsertCalls[0]?.jobTemplate?.opts?.removeOnComplete).toBe(true);

        yield* driver.enqueue({
          jobId: onceJobId,
          taskName: "room-expire",
          payload: Option.some('{"id":"r1"}'),
          schedule: TaskSchedule.Once({ runAt: 30_000 }),
          retry: Option.none(),
          createdAt: 10_000,
        });

        const listed = Predicate.isNotUndefined(driver.list) ? yield* driver.list : [];
        expect(listed.length).toBe(2);

        const cronInfo = listed.find((item) => item.jobId === cronJobId);
        const onceInfo = listed.find((item) => item.jobId === onceJobId);

        expect(cronInfo?.taskName).toBe("lfg-reconcile");
        expect(cronInfo?.nextRunAt).toEqual(Option.some(20_000));
        expect(cronInfo?.schedule).toEqual(
          TaskSchedule.Cron({ expression: "*/5 * * * *", timezone: "America/New_York" }),
        );

        expect(onceInfo?.taskName).toBe("room-expire");
        expect(onceInfo?.schedule).toEqual(TaskSchedule.Once({ runAt: 30_000 }));
        expect(onceInfo?.nextRunAt).toEqual(Option.some(30_000));
      }).pipe(Effect.provide(driverLayer)),
    );
  });

  it("rejects custom jobIds containing ':' in enqueue and cancel with TaskDriverError", async () => {
    const harness = makeFakeBullMQHarness();

    const driverLayer = BullMQTaskDriver.layer({
      connection: { host: "127.0.0.1", port: 6379 },
      createQueue: harness.createQueue,
      createWorker: harness.createWorker,
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const driver = yield* TaskDriver;
        const invalidJobId = TaskJobId.unsafe("room:123");

        const enqueueExit = yield* Effect.exit(
          driver.enqueue({
            jobId: invalidJobId,
            taskName: "room-expire",
            payload: Option.none(),
            schedule: TaskSchedule.Once({ runAt: 15_000 }),
            retry: Option.none(),
            createdAt: 10_000,
          }),
        );

        expect(Exit.isFailure(enqueueExit)).toBe(true);

        if (Exit.isFailure(enqueueExit)) {
          const reason = enqueueExit.cause.reasons[0];
          expect(reason?._tag).toBe("Fail");

          if (reason?._tag === "Fail") {
            expect(reason.error).toBeInstanceOf(TaskDriverError);
            expect(reason.error.operation).toBe("enqueue");
          }
        }

        const cancelExit = yield* Effect.exit(driver.cancel(invalidJobId));
        expect(Exit.isFailure(cancelExit)).toBe(true);

        if (Exit.isFailure(cancelExit)) {
          const reason = cancelExit.cause.reasons[0];
          expect(reason?._tag).toBe("Fail");

          if (reason?._tag === "Fail") {
            expect(reason.error).toBeInstanceOf(TaskDriverError);
            expect(reason.error.operation).toBe("cancel");
          }
        }
      }).pipe(Effect.provide(driverLayer)),
    );
  });

  it("cancels non-active Once jobs and Cron schedulers while guarding active jobs from removal", async () => {
    const harness = makeFakeBullMQHarness();

    const driverLayer = BullMQTaskDriver.layer({
      connection: { host: "127.0.0.1", port: 6379 },
      createQueue: harness.createQueue,
      createWorker: harness.createWorker,
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const driver = yield* TaskDriver;
        const inactiveId = TaskJobId.make("task-a", "inactive");
        const activeId = TaskJobId.make("task-a", "active");
        const cronId = TaskJobId.staticId("cron-a");

        yield* driver.enqueue({
          jobId: inactiveId,
          taskName: "task-a",
          payload: Option.none(),
          schedule: TaskSchedule.Once({ runAt: 50_000 }),
          retry: Option.none(),
          createdAt: 10_000,
        });

        yield* driver.enqueue({
          jobId: activeId,
          taskName: "task-a",
          payload: Option.none(),
          schedule: TaskSchedule.Once({ runAt: 50_000 }),
          retry: Option.none(),
          createdAt: 10_000,
        });

        yield* driver.enqueue({
          jobId: cronId,
          taskName: "cron-a",
          payload: Option.none(),
          schedule: TaskSchedule.Cron({ expression: "0 * * * *" }),
          retry: Option.none(),
          createdAt: 10_000,
        });

        const inactiveJob = harness.jobs.get(inactiveId);
        const activeJob = harness.jobs.get(activeId);

        if (Predicate.isNotUndefined(activeJob)) {
          activeJob.active = true;
        }

        yield* driver.cancel(inactiveId);
        expect(inactiveJob?.removedCount).toBe(1);
        expect(harness.removeSchedulerCalls).toContain(inactiveId);

        yield* driver.cancel(activeId);
        expect(activeJob?.removedCount).toBe(0);
        expect(harness.removeSchedulerCalls).toContain(activeId);

        yield* driver.cancel(cronId);
        expect(harness.schedulers.has(cronId)).toBe(false);

        yield* driver.cancel(TaskJobId.make("task-a", "missing"));
      }).pipe(Effect.provide(driverLayer)),
    );
  });

  it("maps attemptsMade + 1 to attempt, throws UnrecoverableError for non-retryable errors, and rethrows retryable errors", async () => {
    const harness = makeFakeBullMQHarness();
    const observed: Array<TaskDriverExecution> = [];

    const driverLayer = BullMQTaskDriver.layer({
      connection: { host: "127.0.0.1", port: 6379 },
      createQueue: harness.createQueue,
      createWorker: harness.createWorker,
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* TaskDriver;

          yield* driver.start((execution) => {
            observed.push(execution);

            return Match.value(execution.taskName).pipe(
              Match.when("missing-task", () =>
                Effect.fail(new TaskNotFoundError({ taskName: execution.taskName })),
              ),
              Match.when("bad-payload", () =>
                Effect.fail(
                  new TaskPayloadDecodeError({
                    taskName: execution.taskName,
                    jobId: execution.jobId,
                    reason: "invalid json",
                  }),
                ),
              ),
              Match.when("transient-fail", () =>
                Effect.fail(
                  new TaskExecutionFailedError({
                    taskName: execution.taskName,
                    jobId: execution.jobId,
                    attempt: execution.attempt,
                    reason: "discord 503",
                  }),
                ),
              ),
              Match.orElse(() =>
                Effect.succeed(TaskExecutionOutcome.Executed({ attempt: execution.attempt })),
              ),
            );
          });

          const processorOpt = harness.getWorkerProcessor();
          expect(Option.isSome(processorOpt)).toBe(true);

          if (Option.isNone(processorOpt)) {
            return;
          }

          const processor = processorOpt.value;

          const okJob = makeFakeJob({
            id: "ok-1",
            name: "ok-task",
            data: {
              jobId: "d-ok-1",
              taskName: "ok-task",
              payload: '{"hello":"world"}',
              scheduledAt: 12_345,
            },
            attemptsMade: 2,
          });

          yield* Effect.promise(() => processor(okJob.handle));
          expect(observed[0]).toEqual({
            jobId: TaskJobId.unsafe("d-ok-1"),
            taskName: "ok-task",
            payload: Option.some('{"hello":"world"}'),
            scheduledAt: 12_345,
            attempt: 3,
          });

          const missingJob = makeFakeJob({
            id: "missing-1",
            name: "missing-task",
            data: { jobId: "d-missing-1", taskName: "missing-task", payload: null },
            attemptsMade: 0,
          });

          const missingErr = yield* Effect.promise(() =>
            captureRejection(() => processor(missingJob.handle)),
          );

          expect(Option.isSome(missingErr)).toBe(true);

          if (Option.isSome(missingErr)) {
            expect(missingErr.value).toBeInstanceOf(UnrecoverableError);
          }

          const badPayloadJob = makeFakeJob({
            id: "bad-1",
            name: "bad-payload",
            data: { jobId: "d-bad-1", taskName: "bad-payload", payload: "{" },
            attemptsMade: 0,
          });

          const badPayloadErr = yield* Effect.promise(() =>
            captureRejection(() => processor(badPayloadJob.handle)),
          );

          expect(Option.isSome(badPayloadErr)).toBe(true);

          if (Option.isSome(badPayloadErr)) {
            expect(badPayloadErr.value).toBeInstanceOf(UnrecoverableError);
          }

          const transientJob = makeFakeJob({
            id: "transient-1",
            name: "transient-fail",
            data: { jobId: "d-transient-1", taskName: "transient-fail", payload: null },
            attemptsMade: 1,
          });

          const transientErr = yield* Effect.promise(() =>
            captureRejection(() => processor(transientJob.handle)),
          );

          expect(Option.isSome(transientErr)).toBe(true);

          if (Option.isSome(transientErr)) {
            expect(transientErr.value).toBeInstanceOf(TaskExecutionFailedError);
            expect(transientErr.value instanceof UnrecoverableError).toBe(false);
          }
        }).pipe(Effect.provide(driverLayer)),
      ),
    );
  });

  it("integrates end-to-end with TasksPlugin.make and enforces LIFO worker/queue shutdown", async () => {
    const harness = makeFakeBullMQHarness();
    const executedRef = await Effect.runPromise(Ref.make<ReadonlyArray<string>>([]));

    const PingPayload = Schema.Struct({ target: Schema.String });

    const pingTask = Task.make({
      name: "ping-target",
      schema: PingPayload,
      retry: { maxAttempts: 3, initialDelay: "1 second" },
      execute: (ctx) =>
        Effect.gen(function* () {
          if (ctx.data.target === "flaky") {
            return yield* new TransientBoomError({ reason: "retry me" });
          }

          yield* Ref.update(executedRef, (list) => [
            ...list,
            `${ctx.data.target}#${String(ctx.attempt)}`,
          ]);
        }),
    });

    const cronTask = Task.make({
      name: "nightly-sync",
      schedule: TaskSchedule.Cron({ expression: "0 0 * * *" }),
      execute: () => Ref.update(executedRef, (list) => [...list, "nightly-sync"]),
    });

    const plugin = TasksPlugin.make({
      tasks: [pingTask, cronTask],
      driver: BullMQTaskDriver.layer({
        connection: { host: "127.0.0.1", port: 6379 },
        createQueue: harness.createQueue,
        createWorker: harness.createWorker,
      }),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const ctx = yield* Layer.buildWithScope(plugin.layer, scope);
        const scheduler = Context.get(ctx, TaskScheduler);

        expect(harness.upsertCalls.length).toBe(1);
        expect(harness.getWorkerCreateCount()).toBe(1);

        const jobId = yield* scheduler.scheduleOnce(
          pingTask,
          { runAt: Date.now() + 5_000, jobKey: "guild-1" },
          { target: "guild-1" },
        );

        const processorOpt = harness.getWorkerProcessor();
        expect(Option.isSome(processorOpt)).toBe(true);

        if (Option.isSome(processorOpt)) {
          const enqueued = harness.jobs.get(jobId);
          expect(Predicate.isNotUndefined(enqueued)).toBe(true);

          if (Predicate.isNotUndefined(enqueued)) {
            yield* Effect.promise(() => processorOpt.value(enqueued.handle));
          }

          const decodeFailJob = makeFakeJob({
            id: "bad-schema",
            name: "ping-target",
            data: {
              jobId: "d-ping-target-bad",
              taskName: "ping-target",
              payload: '{"target":123}',
            },
          });

          const decodeErr = yield* Effect.promise(() =>
            captureRejection(() => processorOpt.value(decodeFailJob.handle)),
          );

          expect(Option.isSome(decodeErr)).toBe(true);

          if (Option.isSome(decodeErr)) {
            expect(decodeErr.value).toBeInstanceOf(UnrecoverableError);
          }

          const flakyJob = makeFakeJob({
            id: "flaky-1",
            name: "ping-target",
            data: {
              jobId: "d-ping-target-flaky",
              taskName: "ping-target",
              payload: '{"target":"flaky"}',
            },
            attemptsMade: 0,
          });

          const flakyErr = yield* Effect.promise(() =>
            captureRejection(() => processorOpt.value(flakyJob.handle)),
          );

          expect(Option.isSome(flakyErr)).toBe(true);

          if (Option.isSome(flakyErr)) {
            expect(flakyErr.value).toBeInstanceOf(TaskExecutionFailedError);
            expect(flakyErr.value instanceof UnrecoverableError).toBe(false);
          }
        }

        expect(yield* Ref.get(executedRef)).toEqual(["guild-1#1"]);

        yield* Scope.close(scope, Exit.void);
      }),
    );

    expect(harness.events).toEqual([
      "queue.create",
      "worker.create",
      "worker.close",
      "queue.close",
    ]);
  });

  it("forwards TasksPlugin concurrency to BullMQ Worker while respecting explicit workerOptions.concurrency", async () => {
    const globalHarness = makeFakeBullMQHarness();

    const simpleTask = Task.make({
      name: "simple-job",
      execute: () => Effect.void,
    });

    const globalPlugin = TasksPlugin.make({
      tasks: [simpleTask],
      concurrency: 6,
      driver: BullMQTaskDriver.layer({
        connection: { host: "127.0.0.1", port: 6379 },
        createQueue: globalHarness.createQueue,
        createWorker: globalHarness.createWorker,
      }),
    });

    await Effect.runPromise(Effect.scoped(Layer.build(globalPlugin.layer)));

    const globalWorkerOpts = globalHarness.getCreatedWorkerOptions();
    expect(Option.isSome(globalWorkerOpts)).toBe(true);

    if (Option.isSome(globalWorkerOpts)) {
      expect(globalWorkerOpts.value.concurrency).toBe(6);
    }

    const perTaskHarness = makeFakeBullMQHarness();

    const taskA = Task.make({
      name: "task-a",
      concurrency: 3,
      execute: () => Effect.void,
    });

    const taskB = Task.make({
      name: "task-b",
      concurrency: 2,
      execute: () => Effect.void,
    });

    const perTaskPlugin = TasksPlugin.make({
      tasks: [taskA, taskB],
      driver: BullMQTaskDriver.layer({
        connection: { host: "127.0.0.1", port: 6379 },
        createQueue: perTaskHarness.createQueue,
        createWorker: perTaskHarness.createWorker,
      }),
    });

    await Effect.runPromise(Effect.scoped(Layer.build(perTaskPlugin.layer)));

    const perTaskWorkerOpts = perTaskHarness.getCreatedWorkerOptions();
    expect(Option.isSome(perTaskWorkerOpts)).toBe(true);

    if (Option.isSome(perTaskWorkerOpts)) {
      expect(perTaskWorkerOpts.value.concurrency).toBe(5);
    }

    const overrideHarness = makeFakeBullMQHarness();

    const overridePlugin = TasksPlugin.make({
      tasks: [taskA, taskB],
      concurrency: 4,
      driver: BullMQTaskDriver.layer({
        connection: { host: "127.0.0.1", port: 6379 },
        workerOptions: { concurrency: 12 },
        createQueue: overrideHarness.createQueue,
        createWorker: overrideHarness.createWorker,
      }),
    });

    await Effect.runPromise(Effect.scoped(Layer.build(overridePlugin.layer)));

    const overrideWorkerOpts = overrideHarness.getCreatedWorkerOptions();
    expect(Option.isSome(overrideWorkerOpts)).toBe(true);

    if (Option.isSome(overrideWorkerOpts)) {
      expect(overrideWorkerOpts.value.concurrency).toBe(12);
    }
  });
});
