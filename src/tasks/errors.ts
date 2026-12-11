import { Data, Option, Schema } from "effect";
import type { TaskJobId } from "./types.js";

export const TaskDriverOperation = Schema.Literals(["enqueue", "cancel", "start", "list"]);

export type TaskDriverOperation = typeof TaskDriverOperation.Type;

export class TaskDuplicateError extends Data.TaggedError("TaskDuplicateError")<{
  readonly taskName: string;
}> {}

export class TaskNotFoundError extends Data.TaggedError("TaskNotFoundError")<{
  readonly taskName: string;
}> {}

export class TaskScheduleError extends Data.TaggedError("TaskScheduleError")<{
  readonly taskName: string;
  readonly reason: string;
}> {}

export class TaskPayloadDecodeError extends Data.TaggedError("TaskPayloadDecodeError")<{
  readonly taskName: string;
  readonly jobId: TaskJobId;
  readonly reason: string;
}> {}

export class TaskPayloadEncodeError extends Data.TaggedError("TaskPayloadEncodeError")<{
  readonly taskName: string;
  readonly reason: string;
}> {}

export class TaskDriverError extends Data.TaggedError("TaskDriverError")<{
  readonly operation: TaskDriverOperation;
  readonly reason: string;
  readonly detail: Option.Option<string>;
}> {}

export class TaskExecutionFailedError extends Data.TaggedError("TaskExecutionFailedError")<{
  readonly taskName: string;
  readonly jobId: TaskJobId;
  readonly attempt: number;
  readonly reason: string;
}> {}

export type TaskExecutionError =
  | TaskNotFoundError
  | TaskPayloadDecodeError
  | TaskExecutionFailedError;
