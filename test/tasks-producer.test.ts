import { describe, expect, it } from "bun:test";
import { Context, Effect, Exit, Layer, Predicate, Schema } from "effect";
import {
  MemoryTaskDriver,
  Task,
  TaskDuplicateError,
  TaskNotFoundError,
  TaskProducer,
  TaskSchedule,
  TaskScheduler,
  TasksPlugin,
} from "../src/tasks/index.ts";

class WorkerDb extends Context.Service<WorkerDb, { readonly query: Effect.Effect<string> }>()(
  "test/WorkerDb",
) {}

const EmailSpec = Task.spec({
  name: "send-email",
  schema: Schema.Struct({
    to: Schema.String,
    subject: Schema.String,
  }),
  retry: {
    maxAttempts: 3,
    initialDelay: "1 second",
  },
});

const CleanupSpec = Task.spec({
  name: "daily-cleanup",
  schedule: TaskSchedule.Cron({ expression: "0 0 * * *" }),
});

const EmailHandler = Task.handler(EmailSpec, {
  execute: (_ctx) =>
    Effect.gen(function* () {
      const db = yield* WorkerDb;
      yield* db.query;
    }),
});

describe("Pillar A: Task.spec, Task.handler, TaskProducer, and TasksPlugin.producer", () => {
  it("enqueues via Task.spec in TasksPlugin.producer without leaking worker R or calling driver.start", async () => {
    const plugin = TasksPlugin.producer({
      specs: [EmailSpec, CleanupSpec],
      driver: MemoryTaskDriver.layer(),
    });

    const program = Effect.gen(function* () {
      const producer = yield* TaskProducer;
      const before = yield* producer.list;
      expect(before.length).toBe(0);

      const jobId = yield* producer.scheduleDelay(
        EmailSpec,
        { delay: "5 seconds", jobKey: "welcome-1" },
        { to: "user@example.com", subject: "Welcome" },
      );

      const after = yield* producer.list;
      expect(after.some((item) => item.jobId === jobId)).toBe(true);

      const synced = yield* producer.syncStaticTasks;
      expect(synced.length).toBe(1);

      yield* producer.cancelByKey(EmailSpec, "welcome-1");
      const afterCancel = yield* producer.list;
      expect(afterCancel.some((item) => item.jobId === jobId)).toBe(false);
    }).pipe(Effect.provide(plugin.layer));

    await Effect.runPromise(Effect.scoped(program));
  });

  it("rejects duplicate specs eagerly and unregistered tasks at enqueue time", async () => {
    const dupPlugin = TasksPlugin.producer({
      specs: [EmailSpec, EmailSpec],
      driver: MemoryTaskDriver.layer(),
    });

    const dupExit = await Effect.runPromiseExit(
      Effect.scoped(Effect.void.pipe(Effect.provide(dupPlugin.layer))),
    );

    expect(Exit.isFailure(dupExit)).toBe(true);

    if (Exit.isFailure(dupExit)) {
      const err = dupExit.cause.reasons.find(
        (r) => Predicate.isTagged("Fail")(r) && r.error instanceof TaskDuplicateError,
      );

      expect(err).toBeDefined();
    }

    const plugin = TasksPlugin.producer({
      specs: [CleanupSpec],
      driver: MemoryTaskDriver.layer(),
    });

    const unregExit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const producer = yield* TaskProducer;
          yield* producer.scheduleOnce(
            EmailSpec,
            { runAt: Date.now() + 1000 },
            { to: "a@b.com", subject: "Hi" },
          );
        }).pipe(Effect.provide(plugin.layer)),
      ),
    );

    expect(Exit.isFailure(unregExit)).toBe(true);

    if (Exit.isFailure(unregExit)) {
      const err = unregExit.cause.reasons.find(
        (r) => Predicate.isTagged("Fail")(r) && r.error instanceof TaskNotFoundError,
      );

      expect(err).toBeDefined();
    }
  });

  it("provides both TaskScheduler and TaskProducer from a single runtime in TasksPlugin.make", async () => {
    const dbLayer = Layer.succeed(WorkerDb, { query: Effect.succeed("ok") });

    const plugin = TasksPlugin.make({
      tasks: [EmailHandler],
      driver: MemoryTaskDriver.layer(),
      autoStart: false,
    });

    const program = Effect.gen(function* () {
      const scheduler = yield* TaskScheduler;
      const producer = yield* TaskProducer;

      expect(producer.scheduleOnce).toBe(scheduler.scheduleOnce);

      const outcome = yield* scheduler.runNow(EmailHandler, {
        to: "dev@example.com",
        subject: "Test",
      });

      expect(outcome._tag).toBe("Executed");
    }).pipe(Effect.provide(plugin.layer.pipe(Layer.provideMerge(dbLayer))));

    await Effect.runPromise(Effect.scoped(program));
  });
});
