import {
  Cause,
  Clock,
  Context,
  Cron,
  Duration,
  Effect,
  Fiber,
  FiberSet,
  HashMap,
  Layer,
  Match,
  Option,
  Predicate,
  Ref,
  type Scope,
} from "effect";
import { TaskDriverError, type TaskExecutionError } from "./errors.ts";
import { parseCronSchedule, resolveRunAtMillis, TaskRetry } from "./schedule.ts";
import type { TaskExecutionOutcome, TaskJobId, TaskRetryPolicy, TaskSchedule } from "./types.ts";

export interface TaskDriverJob {
  readonly jobId: TaskJobId;
  readonly taskName: string;
  readonly payload: Option.Option<string>;
  readonly schedule: TaskSchedule;
  readonly retry: Option.Option<TaskRetryPolicy>;
  readonly createdAt: number;
}

export interface TaskDriverExecution {
  readonly jobId: TaskJobId;
  readonly taskName: string;
  readonly payload: Option.Option<string>;
  readonly scheduledAt: number;
  readonly attempt: number;
}

export interface ScheduledTaskInfo {
  readonly jobId: TaskJobId;
  readonly taskName: string;
  readonly schedule: TaskSchedule;
  readonly nextRunAt: Option.Option<number>;
}

export type TaskExecutionHandler = (
  execution: TaskDriverExecution,
) => Effect.Effect<TaskExecutionOutcome, TaskExecutionError, never>;

export interface TaskDriverStartOptions {
  readonly concurrency: Option.Option<number>;
}

export interface TaskDriverService {
  readonly enqueue: (job: TaskDriverJob) => Effect.Effect<TaskJobId, TaskDriverError>;
  readonly cancel: (jobId: TaskJobId) => Effect.Effect<void, TaskDriverError>;
  readonly start: (
    handler: TaskExecutionHandler,
    options?: TaskDriverStartOptions,
  ) => Effect.Effect<void, TaskDriverError, Scope.Scope>;
  readonly list?: Effect.Effect<ReadonlyArray<ScheduledTaskInfo>, TaskDriverError>;
}

export class TaskDriver extends Context.Service<TaskDriver, TaskDriverService>()(
  "conducord/tasks/TaskDriver",
) {}

interface MemoryJobEntry {
  readonly job: TaskDriverJob;
  readonly generation: number;
  readonly nextRunAt: Option.Option<number>;
  readonly fiber: Option.Option<Fiber.Fiber<void, never>>;
}

interface MemoryDriverState {
  readonly started: boolean;
  readonly nextGeneration: number;
  readonly handler: Option.Option<TaskExecutionHandler>;
  readonly fiberSet: Option.Option<FiberSet.FiberSet<void, never>>;
  readonly entries: HashMap.HashMap<TaskJobId, MemoryJobEntry>;
}

const initialMemoryState: MemoryDriverState = {
  started: false,
  nextGeneration: 1,
  handler: Option.none(),
  fiberSet: Option.none(),
  entries: HashMap.empty(),
};

const computeInitialNextRun = (
  job: TaskDriverJob,
  now: number,
): Effect.Effect<Option.Option<number>, TaskDriverError> =>
  Match.valueTags(job.schedule, {
    Once: ({ runAt }) =>
      resolveRunAtMillis(job.taskName, runAt).pipe(
        Effect.map((millis) => Option.some(Math.max(now, millis))),
        Effect.mapError(
          (err) =>
            new TaskDriverError({
              operation: "enqueue",
              reason: err.reason,
              detail: Option.none(),
            }),
        ),
      ),
    Cron: ({ expression, timezone, immediate }) =>
      parseCronSchedule(job.taskName, expression, timezone).pipe(
        Effect.map((cron) =>
          immediate === true
            ? Option.some(now)
            : Option.some(Cron.next(cron, new Date(now)).getTime()),
        ),
        Effect.mapError(
          (err) =>
            new TaskDriverError({
              operation: "enqueue",
              reason: err.reason,
              detail: Option.none(),
            }),
        ),
      ),
  });

const buildMemoryDriver: Effect.Effect<TaskDriverService> = Effect.gen(function* () {
  const stateRef = yield* Ref.make<MemoryDriverState>(initialMemoryState);

  const removeIfSameGeneration = (jobId: TaskJobId, generation: number): Effect.Effect<void> =>
    Ref.update(stateRef, (state) => {
      const existing = HashMap.get(state.entries, jobId);

      if (Option.isNone(existing) || existing.value.generation !== generation) {
        return state;
      }

      return {
        ...state,
        entries: HashMap.remove(state.entries, jobId),
      };
    });

  const updateNextRunIfSameGeneration = (
    jobId: TaskJobId,
    generation: number,
    nextRunAt: Option.Option<number>,
  ): Effect.Effect<void> =>
    Ref.update(stateRef, (state) => {
      const existing = HashMap.get(state.entries, jobId);

      if (Option.isNone(existing) || existing.value.generation !== generation) {
        return state;
      }

      return {
        ...state,
        entries: HashMap.set(state.entries, jobId, {
          ...existing.value,
          nextRunAt,
        }),
      };
    });

  const executeWithRetries = (
    job: TaskDriverJob,
    handler: TaskExecutionHandler,
    scheduledAt: number,
  ): Effect.Effect<void> =>
    TaskRetry.runWithPolicy(job.retry, (attempt) =>
      handler({
        jobId: job.jobId,
        taskName: job.taskName,
        payload: job.payload,
        scheduledAt,
        attempt,
      }),
    ).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Cause.hasDies(cause)
            ? Effect.logError("MemoryTaskDriver job execution defect", Cause.pretty(cause)).pipe(
                Effect.annotateLogs({
                  task: job.taskName,
                  job_id: job.jobId,
                }),
              )
            : Effect.void,
      ),
    );

  const runEntryLoop = (
    entry: MemoryJobEntry,
    handler: TaskExecutionHandler,
  ): Effect.Effect<void> =>
    Match.valueTags(entry.job.schedule, {
      Once: ({ runAt }) =>
        Effect.gen(function* () {
          const targetMs = yield* resolveRunAtMillis(entry.job.taskName, runAt).pipe(
            Effect.orElseSucceed(() => entry.job.createdAt),
          );

          const now = yield* Clock.currentTimeMillis;
          const delayMs = Math.max(0, targetMs - now);

          if (delayMs > 0) {
            yield* sleepBounded(delayMs);
          }

          const currentState = yield* Ref.get(stateRef);
          const active = HashMap.get(currentState.entries, entry.job.jobId);

          if (Option.isNone(active) || active.value.generation !== entry.generation) {
            return;
          }

          yield* executeWithRetries(entry.job, handler, targetMs);
        }).pipe(Effect.ensuring(removeIfSameGeneration(entry.job.jobId, entry.generation))),
      Cron: ({ expression, timezone, immediate }) =>
        Effect.gen(function* () {
          const parsedCron = yield* parseCronSchedule(
            entry.job.taskName,
            expression,
            timezone,
          ).pipe(Effect.option);

          if (Option.isNone(parsedCron)) {
            return;
          }

          const cron = parsedCron.value;

          if (immediate === true) {
            const immediateState = yield* Ref.get(stateRef);
            const immediateActive = HashMap.get(immediateState.entries, entry.job.jobId);

            if (
              Option.isNone(immediateActive) ||
              immediateActive.value.generation !== entry.generation
            ) {
              return;
            }

            const immediateAt = yield* Clock.currentTimeMillis;
            yield* executeWithRetries(entry.job, handler, immediateAt);
          }

          let cursorMs = yield* Clock.currentTimeMillis;

          while (true) {
            const currentState = yield* Ref.get(stateRef);
            const active = HashMap.get(currentState.entries, entry.job.jobId);

            if (Option.isNone(active) || active.value.generation !== entry.generation) {
              return;
            }

            const now = yield* Clock.currentTimeMillis;
            const baseMs = Math.max(now, cursorMs);
            const nextMs = Cron.next(cron, new Date(baseMs)).getTime();

            yield* updateNextRunIfSameGeneration(
              entry.job.jobId,
              entry.generation,
              Option.some(nextMs),
            );

            const waitMs = Math.max(1, nextMs - now);
            yield* sleepBounded(waitMs);

            const afterSleepState = yield* Ref.get(stateRef);
            const stillActive = HashMap.get(afterSleepState.entries, entry.job.jobId);

            if (Option.isNone(stillActive) || stillActive.value.generation !== entry.generation) {
              return;
            }

            yield* executeWithRetries(entry.job, handler, nextMs);
            cursorMs = nextMs;
          }
        }).pipe(Effect.ensuring(removeIfSameGeneration(entry.job.jobId, entry.generation))),
    });

  const MAX_TIMEOUT_MS = 2_147_483_647;

  const sleepBounded = (totalMs: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      let remaining = totalMs;

      while (remaining > 0) {
        const chunk = Math.min(remaining, MAX_TIMEOUT_MS);
        yield* Effect.sleep(Duration.millis(chunk));
        remaining -= chunk;
      }
    });

  const spawnEntryFiber = (
    entry: MemoryJobEntry,
    handler: TaskExecutionHandler,
    fiberSet: FiberSet.FiberSet<void, never>,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const fiber = yield* FiberSet.run(fiberSet)(runEntryLoop(entry, handler));

      const stillActive = yield* Ref.modify(stateRef, (state) => {
        const current = HashMap.get(state.entries, entry.job.jobId);

        if (Option.isNone(current) || current.value.generation !== entry.generation) {
          return [false, state] as const;
        }

        return [
          true,
          {
            ...state,
            entries: HashMap.set(state.entries, entry.job.jobId, {
              ...current.value,
              fiber: Option.some(fiber),
            }),
          },
        ] as const;
      });

      if (!stillActive) {
        yield* Fiber.interrupt(fiber);
      }
    });

  const enqueue: TaskDriverService["enqueue"] = (job) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const nextRunAt = yield* computeInitialNextRun(job, now);

      const transition = yield* Ref.modify(stateRef, (state) => {
        const previous = HashMap.get(state.entries, job.jobId);
        const generation = state.nextGeneration;

        const nextEntry: MemoryJobEntry = {
          job,
          generation,
          nextRunAt,
          fiber: Option.none(),
        };

        const nextState: MemoryDriverState = {
          ...state,
          nextGeneration: generation + 1,
          entries: HashMap.set(state.entries, job.jobId, nextEntry),
        };

        return [
          {
            previousFiber: Option.flatMap(previous, (entry) => entry.fiber),
            entry: nextEntry,
            handler: state.handler,
            fiberSet: state.fiberSet,
            started: state.started,
          },
          nextState,
        ] as const;
      });

      if (Option.isSome(transition.previousFiber)) {
        yield* Fiber.interrupt(transition.previousFiber.value);
      }

      if (
        transition.started &&
        Option.isSome(transition.handler) &&
        Option.isSome(transition.fiberSet)
      ) {
        yield* spawnEntryFiber(
          transition.entry,
          transition.handler.value,
          transition.fiberSet.value,
        );
      }

      return job.jobId;
    });

  const cancel: TaskDriverService["cancel"] = (jobId) =>
    Effect.gen(function* () {
      const removedFiber = yield* Ref.modify(stateRef, (state) => {
        const existing = HashMap.get(state.entries, jobId);

        if (Option.isNone(existing)) {
          return [Option.none<Fiber.Fiber<void, never>>(), state] as const;
        }

        return [
          existing.value.fiber,
          {
            ...state,
            entries: HashMap.remove(state.entries, jobId),
          },
        ] as const;
      });

      if (Option.isSome(removedFiber)) {
        yield* Fiber.interrupt(removedFiber.value);
      }
    });

  const start: TaskDriverService["start"] = (handler) =>
    Effect.gen(function* () {
      const fiberSet = yield* FiberSet.make<void, never>();

      const pendingEntries = yield* Ref.modify(stateRef, (state) => {
        const entries = Array.from(HashMap.values(state.entries));

        return [
          entries,
          {
            ...state,
            started: true,
            handler: Option.some(handler),
            fiberSet: Option.some(fiberSet),
          },
        ] as const;
      });

      yield* Effect.addFinalizer(() =>
        Ref.update(stateRef, (state) => ({
          ...state,
          started: false,
          handler: Option.none(),
          fiberSet: Option.none(),
          entries: HashMap.map(state.entries, (entry) => ({
            ...entry,
            fiber: Option.none(),
          })),
        })),
      );

      for (const entry of pendingEntries) {
        yield* spawnEntryFiber(entry, handler, fiberSet);
      }
    });

  const list: NonNullable<TaskDriverService["list"]> = Ref.get(stateRef).pipe(
    Effect.map((state) => {
      const results: Array<ScheduledTaskInfo> = [];

      for (const entry of HashMap.values(state.entries)) {
        results.push({
          jobId: entry.job.jobId,
          taskName: entry.job.taskName,
          schedule: entry.job.schedule,
          nextRunAt: entry.nextRunAt,
        });
      }

      return results;
    }),
  );

  return {
    enqueue,
    cancel,
    start,
    list,
  };
});

export const MemoryTaskDriver = {
  layer: (): Layer.Layer<TaskDriver> => Layer.effect(TaskDriver, buildMemoryDriver),
} as const;

export const defaultListFromDriver = (
  driver: TaskDriverService,
): Effect.Effect<ReadonlyArray<ScheduledTaskInfo>, TaskDriverError> =>
  Predicate.isNotUndefined(driver.list) ? driver.list : Effect.succeed([]);
