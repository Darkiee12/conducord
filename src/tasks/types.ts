import { Brand, Data, type Duration, type Effect, type Option, type Schema } from "effect";
import type {
  TaskExecutionError,
  TaskPayloadDecodeError,
  TaskPayloadEncodeError,
} from "./errors.ts";

export type TaskJobId = Brand.Branded<string, "TaskJobId">;

const brandTaskJobId = Brand.nominal<TaskJobId>();

const encodeKeySegment = (value: string): string =>
  encodeURIComponent(value).replaceAll("-", "%2D");

export const TaskJobId = {
  make: (taskName: string, jobKey: string): TaskJobId =>
    brandTaskJobId(`d-${encodeKeySegment(taskName)}-${encodeKeySegment(jobKey)}`),
  staticId: (taskName: string): TaskJobId => brandTaskJobId(`s-${encodeKeySegment(taskName)}`),
  unsafe: (raw: string): TaskJobId => brandTaskJobId(raw),
} as const;

export type TaskSchedule = Data.TaggedEnum<{
  readonly Cron: {
    readonly expression: string;
    readonly timezone?: string | undefined;
    readonly immediate?: boolean | undefined;
  };
  readonly Once: {
    readonly runAt: Date | number;
  };
}>;

export const TaskSchedule = Data.taggedEnum<TaskSchedule>();

export interface TaskRetryPolicy {
  readonly maxAttempts: number;
  readonly initialDelay: Duration.Input;
  readonly factor?: number | undefined;
  readonly maxDelay?: Duration.Input | undefined;
  readonly jitter?: boolean | undefined;
}

export interface TaskContext<A> {
  readonly taskName: string;
  readonly jobId: TaskJobId;
  readonly attempt: number;
  readonly attemptId: string;
  readonly scheduledAt: number;
  readonly startedAt: number;
  readonly data: A;
}

export interface TaskAttemptMeta {
  readonly jobId: TaskJobId;
  readonly attempt: number;
  readonly attemptId: string;
  readonly scheduledAt: number;
  readonly startedAt: number;
}

export type TaskExecutionOutcome = Data.TaggedEnum<{
  readonly Executed: {
    readonly attempt: number;
  };
  readonly Skipped: {
    readonly reason: string;
  };
}>;

export const TaskExecutionOutcome = Data.taggedEnum<TaskExecutionOutcome>();

export type TaskTriggerOutcome = Data.TaggedEnum<{
  readonly Executed: {
    readonly attempt: number;
  };
  readonly Skipped: {
    readonly reason: string;
  };
  readonly Failed: {
    readonly error: TaskExecutionError;
  };
}>;

export const TaskTriggerOutcome = Data.taggedEnum<TaskTriggerOutcome>();

export interface TaskTriggerResult {
  readonly taskName: string;
  readonly jobId: TaskJobId;
  readonly outcome: TaskTriggerOutcome;
}

export interface TaskFailureEvent {
  readonly taskName: string;
  readonly jobId: TaskJobId;
  readonly attempt: number;
  readonly attemptId: string;
  readonly error: TaskExecutionError;
}

export type TaskPayloadSchema<A, I = A> = Schema.Codec<A, I, never, never>;

export type TaskPayloadArgs<A> = [A] extends [undefined] ? readonly [] : readonly [data: A];

export const TaskTypeId: unique symbol = Symbol.for("conducord/tasks/Task");

export const TaskSpecTypeId: unique symbol = Symbol.for("conducord/tasks/TaskSpec");

export interface TaskEnqueueContract<Name extends string = string, A = undefined, I = undefined> {
  readonly name: Name;
  readonly schema: Option.Option<Schema.Codec<A, I, never, never>>;
  readonly schedule: Option.Option<TaskSchedule>;
  readonly retry: Option.Option<TaskRetryPolicy>;
  readonly concurrency: Option.Option<number>;
  readonly encodeArgs: (
    args: TaskPayloadArgs<A>,
  ) => Effect.Effect<Option.Option<string>, TaskPayloadEncodeError>;
  readonly decodePayload: (
    rawPayload: Option.Option<string>,
    jobId: TaskJobId,
  ) => Effect.Effect<A, TaskPayloadDecodeError>;
}

export interface TaskSpec<
  Name extends string = string,
  A = undefined,
  I = undefined,
> extends TaskEnqueueContract<Name, A, I> {
  readonly [TaskSpecTypeId]: {
    readonly payload?: (value: A) => void;
    readonly encoded?: (value: I) => void;
  };
  readonly kind: "TaskSpec";
}

export interface AnyTaskSpec {
  readonly kind: "TaskSpec" | "Task";
  readonly name: string;
  readonly schedule: Option.Option<TaskSchedule>;
  readonly retry: Option.Option<TaskRetryPolicy>;
  readonly concurrency: Option.Option<number>;
}

export interface TaskDefinition<
  Name extends string = string,
  A = undefined,
  I = undefined,
  E = never,
  R = never,
> extends TaskEnqueueContract<Name, A, I> {
  readonly [TaskTypeId]: {
    readonly payload?: (value: A) => void;
    readonly encoded?: (value: I) => void;
    readonly error?: () => E;
    readonly requires?: () => R;
  };
  readonly kind: "Task";
  readonly prepare: Option.Option<(ctx: TaskContext<A>) => Effect.Effect<boolean, E, R>>;
  readonly execute: (ctx: TaskContext<A>) => Effect.Effect<void, E, R>;
  readonly executeRaw: (
    rawPayload: Option.Option<string>,
    meta: TaskAttemptMeta,
  ) => Effect.Effect<TaskExecutionOutcome, TaskExecutionError, R>;
}

export interface AnyTaskDefinition<R = never> {
  readonly kind: "Task";
  readonly name: string;
  readonly schedule: Option.Option<TaskSchedule>;
  readonly retry: Option.Option<TaskRetryPolicy>;
  readonly concurrency: Option.Option<number>;
  readonly executeRaw: (
    rawPayload: Option.Option<string>,
    meta: TaskAttemptMeta,
  ) => Effect.Effect<TaskExecutionOutcome, TaskExecutionError, R>;
}

export type TaskRequirements<T> =
  T extends TaskDefinition<infer _Name, infer _A, infer _I, infer _E, infer R>
    ? R
    : T extends AnyTaskDefinition<infer R>
      ? R
      : never;

export type TaskErrors<T> =
  T extends TaskDefinition<infer _Name, infer _A, infer _I, infer E, infer _R> ? E : never;
