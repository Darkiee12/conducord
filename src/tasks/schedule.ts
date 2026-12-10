import {
  Cron,
  DateTime,
  Duration,
  Effect,
  Match,
  Option,
  Predicate,
  Result,
  Schedule,
} from "effect";
import { type TaskExecutionError, TaskScheduleError } from "./errors.js";
import type { TaskRetryPolicy, TaskSchedule } from "./types.js";

const DEFAULT_RETRY_FACTOR = 2;

export const parseCronSchedule = (
  taskName: string,
  expression: string,
  timezone?: string,
): Effect.Effect<Cron.Cron, TaskScheduleError> =>
  Effect.suspend(() => {
    let zone: DateTime.TimeZone | undefined;

    if (Predicate.isNotUndefined(timezone)) {
      const parsedZone = DateTime.zoneFromString(timezone);

      if (Option.isNone(parsedZone)) {
        return Effect.fail(
          new TaskScheduleError({
            taskName,
            reason: `Invalid timezone: ${timezone}`,
          }),
        );
      }

      zone = parsedZone.value;
    }

    const parsedCron = Cron.parse(expression, zone);

    if (Result.isFailure(parsedCron)) {
      return Effect.fail(
        new TaskScheduleError({
          taskName,
          reason: `Invalid cron expression "${expression}": ${parsedCron.failure.message}`,
        }),
      );
    }

    return Effect.succeed(parsedCron.success);
  });

export const resolveRunAtMillis = (
  taskName: string,
  runAt: Date | number,
): Effect.Effect<number, TaskScheduleError> => {
  const millis = Predicate.isDate(runAt) ? runAt.getTime() : runAt;

  if (!Number.isFinite(millis)) {
    return Effect.fail(
      new TaskScheduleError({
        taskName,
        reason: "Scheduled timestamp must be a finite Date or epoch milliseconds value",
      }),
    );
  }

  return Effect.succeed(millis);
};

export const resolveDelayMillis = (
  taskName: string,
  input: Duration.Input,
): Effect.Effect<number, TaskScheduleError> => {
  const parsed = Duration.fromInput(input);

  if (Option.isNone(parsed)) {
    return Effect.fail(
      new TaskScheduleError({
        taskName,
        reason: "Invalid duration input",
      }),
    );
  }

  const millis = Duration.toMillis(parsed.value);

  if (!Number.isFinite(millis) || millis < 0) {
    return Effect.fail(
      new TaskScheduleError({
        taskName,
        reason: "Delay duration must be finite and non-negative",
      }),
    );
  }

  return Effect.succeed(millis);
};

export const validateConcurrency = (
  taskName: string,
  concurrency: number,
): Effect.Effect<number, TaskScheduleError> => {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    return Effect.fail(
      new TaskScheduleError({
        taskName,
        reason: `Concurrency must be a positive integer, received ${String(concurrency)}`,
      }),
    );
  }

  return Effect.succeed(concurrency);
};

export const validateRetryPolicy = (
  taskName: string,
  policy: TaskRetryPolicy,
): Effect.Effect<TaskRetryPolicy, TaskScheduleError> =>
  Effect.gen(function* () {
    if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
      return yield* new TaskScheduleError({
        taskName,
        reason: `Retry maxAttempts must be a positive integer, received ${String(policy.maxAttempts)}`,
      });
    }

    yield* resolveDelayMillis(taskName, policy.initialDelay);

    if (Predicate.isNotUndefined(policy.factor)) {
      if (!Number.isFinite(policy.factor) || policy.factor <= 0) {
        return yield* new TaskScheduleError({
          taskName,
          reason: `Retry factor must be a positive finite number, received ${String(policy.factor)}`,
        });
      }
    }

    if (Predicate.isNotUndefined(policy.maxDelay)) {
      yield* resolveDelayMillis(taskName, policy.maxDelay);
    }

    return policy;
  });

export const validateTaskSchedule = (
  taskName: string,
  schedule: TaskSchedule,
): Effect.Effect<void, TaskScheduleError> =>
  Match.valueTags(schedule, {
    Cron: ({ expression, timezone }) =>
      parseCronSchedule(taskName, expression, timezone).pipe(Effect.asVoid),
    Once: ({ runAt }) => resolveRunAtMillis(taskName, runAt).pipe(Effect.asVoid),
  });

export const isRetryableTaskError = (error: TaskExecutionError): boolean =>
  Match.valueTags(error, {
    TaskNotFoundError: () => false,
    TaskPayloadDecodeError: () => false,
    TaskExecutionFailedError: () => true,
  });

export const TaskRetry = {
  isRetryable: isRetryableTaskError,
  runWithPolicy: <A, R>(
    policy: Option.Option<TaskRetryPolicy>,
    attemptEffect: (attempt: number) => Effect.Effect<A, TaskExecutionError, R>,
  ): Effect.Effect<A, TaskExecutionError, R> => {
    if (Option.isNone(policy) || policy.value.maxAttempts <= 1) {
      return attemptEffect(1);
    }

    const resolved = policy.value;
    const factor = resolved.factor ?? DEFAULT_RETRY_FACTOR;
    const baseSchedule = Schedule.exponential(resolved.initialDelay, factor);

    const maxDelayOption = Predicate.isNotUndefined(resolved.maxDelay)
      ? Duration.fromInput(resolved.maxDelay)
      : Option.none<Duration.Duration>();

    const cappedSchedule = Option.isSome(maxDelayOption)
      ? baseSchedule.pipe(
          Schedule.modifyDelay(({ duration }) =>
            Effect.succeed(
              Duration.isGreaterThan(duration, maxDelayOption.value)
                ? maxDelayOption.value
                : duration,
            ),
          ),
        )
      : baseSchedule;

    const finalSchedule =
      resolved.jitter === true ? Schedule.jittered(cappedSchedule) : cappedSchedule;

    let currentAttempt = 0;

    return Effect.suspend(() => {
      currentAttempt += 1;

      return attemptEffect(currentAttempt);
    }).pipe(
      Effect.retry({
        schedule: finalSchedule,
        times: resolved.maxAttempts - 1,
        while: isRetryableTaskError,
      }),
    );
  },
} as const;
