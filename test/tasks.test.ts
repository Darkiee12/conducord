import { describe, expect, it } from "bun:test";
import {
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Match,
  Option,
  Predicate,
  Queue,
  Redacted,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import {
  decodeGatewayEvent,
  type GatewayEvent,
  type GatewayEventTag,
} from "effecord/model/gateway";
import { DiscordRest } from "effecord/rest";
import { BotRunner, Command, Conducord, WorkerHandler } from "../src/index.js";
import {
  Task,
  TaskDriver,
  type TaskDriverExecution,
  type TaskDriverJob,
  type TaskDriverService,
  TaskDuplicateError,
  type TaskExecutionHandler,
  TaskExecutionOutcome,
  type TaskFailureEvent,
  TaskJobId,
  TaskPayloadDecodeError,
  TaskSchedule,
  TaskScheduleError,
  TaskScheduler,
  TasksPlugin,
} from "../src/tasks/index.js";

class TransientTaskError extends Data.TaggedError("TransientTaskError")<{
  readonly reason: string;
}> {}

class AuditLogService extends Context.Service<
  AuditLogService,
  { readonly record: (entry: string) => Effect.Effect<void> }
>()("test/AuditLogService") {}

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("tasks-test-bot-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const makeMockGateway = () =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<GatewayEvent>();
    const eventsStream = Stream.fromQueue(queue);

    const fromEvent: DiscordGatewayService["fromEvent"] = <Tag extends GatewayEventTag>(
      _tag: Tag,
    ) => Stream.empty;

    const service: DiscordGatewayService = {
      shardCount: 1,
      send: () => Effect.void,
      sendForGuild: () => Effect.void,
      shardStatus: () => Effect.die("unused"),
      shardStatuses: Effect.succeed([]),
      shardChanges: () => Stream.empty,
      restartShard: () => Effect.void,
      setPresence: () => Effect.void,
      updateVoiceState: () => Effect.void,
      awaitFailure: Effect.never,
      chunkGuild: () => Effect.die("unused"),
      dispatches: Stream.empty,
      events: eventsStream,
      fromEvent,
      handleEvent: () => Effect.void,
    };

    const emitReady = Effect.gen(function* () {
      const readyEvent = yield* decodeGatewayEvent("READY", {
        v: 10,
        user: {
          id: "100000000000000001",
          username: "conducord-test",
          global_name: null,
          discriminator: "0000",
          avatar: null,
        },
        guilds: [],
        session_id: "test-session",
        resume_gateway_url: "wss://gateway.discord.gg",
        application: { id: "100000000000000001", flags: 0 },
      });

      yield* Queue.offer(queue, readyEvent);
    });

    return {
      layer: Layer.succeed(DiscordGateway, service),
      emitReady,
      shutdown: Queue.shutdown(queue),
    };
  });

describe("conducord/tasks", () => {
  describe("validation and job identity", () => {
    it("encodes deterministic colon-free job IDs without delimiter collisions", () => {
      const id1 = TaskJobId.make("lfg-room-expire", "room:1");
      const id2 = TaskJobId.make("a-b", "c");
      const id3 = TaskJobId.make("a", "b-c");
      const staticId = TaskJobId.staticId("lfg-reconcile");
      const dynamicScheduledId = TaskJobId.make("lfg-reconcile", "scheduled");

      expect(id1.includes(":")).toBe(false);
      expect(id2).not.toBe(id3);
      expect(staticId).not.toBe(dynamicScheduledId);
    });

    it("fails layer construction with TaskDuplicateError on duplicate task names", async () => {
      const first = Task.make({ name: "dup-task", execute: () => Effect.void });
      const second = Task.make({ name: "dup-task", execute: () => Effect.void });
      const plugin = TasksPlugin.make({ tasks: [first, second] });

      const exit = await Effect.runPromiseExit(Effect.scoped(Layer.build(plugin.layer)));

      expect(Exit.isFailure(exit)).toBe(true);

      if (Exit.isFailure(exit)) {
        const failure = exit.cause.reasons[0];
        expect(failure?._tag).toBe("Fail");

        if (failure?._tag === "Fail") {
          expect(failure.error).toBeInstanceOf(TaskDuplicateError);
        }
      }
    });

    it("fails layer construction on invalid static cron, timezone, concurrency, or retry policy", async () => {
      const invalidCron = Task.make({
        name: "bad-cron",
        schedule: TaskSchedule.Cron({ expression: "not a cron" }),
        execute: () => Effect.void,
      });

      const invalidTz = Task.make({
        name: "bad-tz",
        schedule: TaskSchedule.Cron({ expression: "0 * * * *", timezone: "Mars/Olympus_Mons" }),
        execute: () => Effect.void,
      });

      const invalidConcurrency = Task.make({
        name: "bad-concurrency",
        concurrency: 0,
        execute: () => Effect.void,
      });

      const invalidRetry = Task.make({
        name: "bad-retry",
        retry: { maxAttempts: 0, initialDelay: "1 second" },
        execute: () => Effect.void,
      });

      const exits = await Promise.all(
        [invalidCron, invalidTz, invalidConcurrency, invalidRetry].map((task) => {
          const plugin = TasksPlugin.make({ tasks: [task] });

          return Effect.runPromiseExit(Effect.scoped(Layer.build(plugin.layer)));
        }),
      );

      for (const exit of exits) {
        expect(Exit.isFailure(exit)).toBe(true);

        if (Exit.isFailure(exit)) {
          const failure = exit.cause.reasons[0];
          expect(failure?._tag).toBe("Fail");

          if (failure?._tag === "Fail") {
            expect(failure.error).toBeInstanceOf(TaskScheduleError);
          }
        }
      }
    });
  });

  describe("typed payloads, scheduling, and TestClock determinism", () => {
    it("schedules once, clamps past timestamps, schedules delay, and supports jobKey upsert & cancel", async () => {
      const RoomExpireSchema = Schema.Struct({
        roomId: Schema.String,
        reason: Schema.String,
      });

      const program = Effect.gen(function* () {
        yield* TestClock.setTime(10_000);

        const executedRef = yield* Ref.make<ReadonlyArray<string>>([]);

        const roomExpireTask = Task.make({
          name: "lfg-room-expire",
          schema: RoomExpireSchema,
          execute: (ctx) =>
            Ref.update(executedRef, (list) => [
              ...list,
              `${ctx.data.roomId}:${ctx.data.reason}@${String(ctx.startedAt)}`,
            ]),
        });

        const plugin = TasksPlugin.make({ tasks: [roomExpireTask] });

        yield* Effect.gen(function* () {
          const scheduler = yield* TaskScheduler;

          yield* scheduler.scheduleOnce(
            roomExpireTask,
            { runAt: 5_000, jobKey: "past-room" },
            { roomId: "past", reason: "late" },
          );

          yield* TestClock.adjust("1 millis");

          const afterPast = yield* Ref.get(executedRef);
          expect(afterPast).toEqual(["past:late@10000"]);

          yield* scheduler.scheduleDelay(
            roomExpireTask,
            { delay: "5 seconds", jobKey: "room-1" },
            { roomId: "room-1", reason: "first" },
          );

          yield* scheduler.scheduleDelay(
            roomExpireTask,
            { delay: "10 seconds", jobKey: "room-1" },
            { roomId: "room-1", reason: "replaced" },
          );

          const cancelledId = yield* scheduler.scheduleDelay(
            roomExpireTask,
            { delay: "3 seconds", jobKey: "room-2" },
            { roomId: "room-2", reason: "cancelled" },
          );

          yield* scheduler.cancel(cancelledId);
          yield* scheduler.cancelByKey(roomExpireTask, "missing-key");

          yield* TestClock.adjust("6 seconds");
          expect(yield* Ref.get(executedRef)).toEqual(["past:late@10000"]);

          yield* TestClock.adjust("5 seconds");
          expect(yield* Ref.get(executedRef)).toEqual(["past:late@10000", "room-1:replaced@20001"]);
        }).pipe(Effect.provide(plugin.layer));
      }).pipe(Effect.provide(TestClock.layer()));

      await Effect.runPromise(program);
    });

    it("runs static cron tasks with IANA timezone and immediate flag under TestClock", async () => {
      const program = Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 0, 1, 12, 0, 0));

        const ticksRef = yield* Ref.make<number>(0);

        const reconcileTask = Task.make({
          name: "lfg-reconcile",
          schedule: TaskSchedule.Cron({
            expression: "*/5 * * * *",
            timezone: "America/New_York",
            immediate: true,
          }),
          execute: () => Ref.update(ticksRef, (count) => count + 1),
        });

        const plugin = TasksPlugin.make({ tasks: [reconcileTask] });

        yield* Effect.gen(function* () {
          const scheduler = yield* TaskScheduler;

          const active = yield* scheduler.list;
          expect(active.length).toBe(1);
          expect(active[0]?.taskName).toBe("lfg-reconcile");

          yield* TestClock.adjust("1 millis");
          expect(yield* Ref.get(ticksRef)).toBe(1);

          yield* TestClock.adjust("5 minutes");
          expect(yield* Ref.get(ticksRef)).toBe(2);

          yield* TestClock.adjust("5 minutes");
          expect(yield* Ref.get(ticksRef)).toBe(3);
        }).pipe(Effect.provide(plugin.layer));
      }).pipe(Effect.provide(TestClock.layer()));

      await Effect.runPromise(program);
    });
  });

  describe("prepare guard, retries, concurrency, and error propagation", () => {
    it("skips execution when prepare returns false", async () => {
      const executedRef = await Effect.runPromise(Ref.make(false));

      const guardedTask = Task.make({
        name: "guarded-task",
        prepare: () => Effect.succeed(false),
        execute: () => Ref.set(executedRef, true),
      });

      const plugin = TasksPlugin.make({ tasks: [guardedTask] });

      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const scheduler = yield* TaskScheduler;

          return yield* scheduler.runNow(guardedTask);
        }).pipe(Effect.provide(plugin.layer)),
      );

      expect(outcome._tag).toBe("Skipped");
      expect(await Effect.runPromise(Ref.get(executedRef))).toBe(false);
    });

    it("retries transient failures with bounded exponential backoff and succeeds on later attempt", async () => {
      const program = Effect.gen(function* () {
        const attemptsRef = yield* Ref.make<ReadonlyArray<number>>([]);

        const flakyTask = Task.make({
          name: "flaky-deliver",
          retry: {
            maxAttempts: 4,
            initialDelay: "1 second",
            factor: 2,
            maxDelay: "2 seconds",
          },
          execute: (ctx) =>
            Effect.gen(function* () {
              yield* Ref.update(attemptsRef, (list) => [...list, ctx.attempt]);

              if (ctx.attempt < 3) {
                return yield* new TransientTaskError({ reason: "temporary outage" });
              }
            }),
        });

        const plugin = TasksPlugin.make({ tasks: [flakyTask] });

        yield* Effect.gen(function* () {
          const scheduler = yield* TaskScheduler;

          const fiber = yield* Effect.forkChild(scheduler.runNow(flakyTask));

          yield* TestClock.adjust("1 second");
          yield* TestClock.adjust("2 seconds");

          const outcome = yield* Fiber.join(fiber);

          expect(outcome).toEqual(TaskExecutionOutcome.Executed({ attempt: 3 }));
          expect(yield* Ref.get(attemptsRef)).toEqual([1, 2, 3]);
        }).pipe(Effect.provide(plugin.layer));
      }).pipe(Effect.provide(TestClock.layer()));

      await Effect.runPromise(program);
    });

    it("propagates errors to custom drivers without swallowing and never retries decode failures", async () => {
      const PayloadSchema = Schema.Struct({ id: Schema.String });

      const capturedJobs: Array<TaskDriverJob> = [];
      const capturedErrors: Array<TaskFailureEvent> = [];
      let runnerHandler: Option.Option<TaskExecutionHandler> = Option.none();

      const customDriverService: TaskDriverService = {
        enqueue: (job) =>
          Effect.sync(() => {
            capturedJobs.push(job);

            return job.jobId;
          }),
        cancel: () => Effect.void,
        start: (handler) =>
          Effect.sync(() => {
            runnerHandler = Option.some(handler);
          }),
      };

      const failingTask = Task.make({
        name: "alert-deliver",
        schema: PayloadSchema,
        retry: { maxAttempts: 5, initialDelay: "5 seconds" },
        execute: () => new TransientTaskError({ reason: "discord 503" }),
      });

      const plugin = TasksPlugin.make({
        tasks: [failingTask],
        driver: Layer.succeed(TaskDriver, customDriverService),
        onError: (event) =>
          Effect.sync(() => {
            capturedErrors.push(event);
          }),
      });

      await Effect.runPromise(
        Effect.gen(function* () {
          const scheduler = yield* TaskScheduler;

          yield* scheduler.scheduleOnce(
            failingTask,
            { runAt: Date.now() + 1000, jobKey: "alert-1" },
            { id: "uuid-1" },
          );

          expect(capturedJobs.length).toBe(1);

          const firstJob = capturedJobs[0];
          expect(Predicate.isNotUndefined(firstJob)).toBe(true);

          if (Predicate.isNotUndefined(firstJob)) {
            expect(Option.isSome(firstJob.retry)).toBe(true);
            expect(Option.isSome(runnerHandler)).toBe(true);

            if (Option.isSome(runnerHandler)) {
              const validExec: TaskDriverExecution = {
                jobId: firstJob.jobId,
                taskName: "alert-deliver",
                payload: firstJob.payload,
                scheduledAt: Date.now(),
                attempt: 2,
              };

              const failExit = yield* Effect.exit(runnerHandler.value(validExec));
              expect(Exit.isFailure(failExit)).toBe(true);

              const invalidExec: TaskDriverExecution = {
                jobId: TaskJobId.make("alert-deliver", "bad"),
                taskName: "alert-deliver",
                payload: Option.some('{"wrong": 123}'),
                scheduledAt: Date.now(),
                attempt: 1,
              };

              const decodeExit = yield* Effect.exit(runnerHandler.value(invalidExec));
              expect(Exit.isFailure(decodeExit)).toBe(true);

              if (Exit.isFailure(decodeExit)) {
                const reason = decodeExit.cause.reasons[0];
                expect(reason?._tag).toBe("Fail");

                if (reason?._tag === "Fail") {
                  expect(reason.error).toBeInstanceOf(TaskPayloadDecodeError);
                }
              }
            }
          }

          expect(capturedErrors.length).toBe(2);
          expect(capturedErrors[0]?.attempt).toBe(2);
          expect(capturedErrors[1]?.error._tag).toBe("TaskPayloadDecodeError");
        }).pipe(Effect.provide(plugin.layer)),
      );
    });

    it("enforces per-task and global concurrency caps via Semaphore", async () => {
      const activeRef = await Effect.runPromise(Ref.make(0));
      const maxObservedRef = await Effect.runPromise(Ref.make(0));
      const gate = await Effect.runPromise(Deferred.make<void>());

      const slowTask = Task.make({
        name: "bounded-task",
        concurrency: 2,
        execute: () =>
          Effect.gen(function* () {
            const current = yield* Ref.updateAndGet(activeRef, (n) => n + 1);
            yield* Ref.update(maxObservedRef, (max) => Math.max(max, current));
            yield* Deferred.await(gate);
            yield* Ref.update(activeRef, (n) => n - 1);
          }),
      });

      const plugin = TasksPlugin.make({
        tasks: [slowTask],
        concurrency: 2,
      });

      await Effect.runPromise(
        Effect.gen(function* () {
          const scheduler = yield* TaskScheduler;

          const fibers = yield* Effect.all([
            Effect.forkChild(scheduler.runNow(slowTask)),
            Effect.forkChild(scheduler.runNow(slowTask)),
            Effect.forkChild(scheduler.runNow(slowTask)),
            Effect.forkChild(scheduler.runNow(slowTask)),
          ]);

          yield* Effect.sleep(Duration.millis(20));
          expect(yield* Ref.get(maxObservedRef)).toBe(2);

          yield* Deferred.succeed(gate, undefined);
          yield* Fiber.joinAll(fibers);

          expect(yield* Ref.get(activeRef)).toBe(0);
          expect(yield* Ref.get(maxObservedRef)).toBe(2);
        }).pipe(Effect.provide(plugin.layer)),
      );
    });
  });

  describe("full-stack Conducord integration", () => {
    it("composes into Conducord.make and allows tasks to yield appLayer services", async () => {
      const logs: Array<string> = [];

      const auditLayer = Layer.succeed(AuditLogService, {
        record: (entry) =>
          Effect.sync(() => {
            logs.push(entry);
          }),
      });

      const syncTask = Task.make({
        name: "audit-sync",
        execute: () =>
          Effect.gen(function* () {
            const audit = yield* AuditLogService;
            yield* audit.record("synced");
          }),
      });

      const pingCommand = Command.slash({
        name: "trigger-audit",
        description: "Trigger audit task",
        handler: () =>
          Effect.gen(function* () {
            const scheduler = yield* TaskScheduler;
            yield* scheduler.runNow(syncTask);
          }),
      });

      const built = await Effect.runPromise(
        Conducord.make({
          routes: [pingCommand],
          plugins: [TasksPlugin.make({ tasks: [syncTask] })],
          appLayer: auditLayer,
        }),
      );

      await Effect.runPromise(
        Effect.gen(function* () {
          const scheduler = yield* TaskScheduler;
          yield* scheduler.runNow(syncTask);
        }).pipe(Effect.provide(built.appLayer)),
      );

      expect(logs).toEqual(["synced"]);
    });

    it("supports Cloudflare Worker onScheduled via triggerCron with autoStart: false and failure isolation", async () => {
      const ran: Array<string> = [];

      const healthyCron = Task.make({
        name: "cron-healthy",
        schedule: TaskSchedule.Cron({ expression: "*/5 * * * *" }),
        execute: (ctx) =>
          Effect.sync(() => {
            ran.push(`healthy:${String(ctx.scheduledAt)}`);
          }),
      });

      const brokenCron = Task.make({
        name: "cron-broken",
        schedule: TaskSchedule.Cron({ expression: "*/5 * * * *" }),
        execute: () => new TransientTaskError({ reason: "upstream timeout" }),
      });

      const otherCron = Task.make({
        name: "cron-hourly",
        schedule: TaskSchedule.Cron({ expression: "0 * * * *" }),
        execute: () =>
          Effect.sync(() => {
            ran.push("hourly");
          }),
      });

      const app = await Effect.runPromise(
        Conducord.make({
          routes: [],
          plugins: [
            TasksPlugin.make({
              tasks: [healthyCron, brokenCron, otherCron],
              autoStart: false,
            }),
          ],
          appLayer: Layer.empty,
        }),
      );

      let triggerResults: ReadonlyArray<string> = [];

      const worker = WorkerHandler.make(app, {
        publicKey: () => "0".repeat(64),
        onScheduled: (controller) =>
          Effect.gen(function* () {
            const scheduler = yield* TaskScheduler;
            const activeBefore = yield* scheduler.list;
            expect(activeBefore.length).toBe(0);

            const results = yield* scheduler.triggerCron(controller.cron, {
              scheduledAt: controller.scheduledTime,
            });

            triggerResults = results.map((result) =>
              Match.valueTags(result.outcome, {
                Executed: () => `${result.taskName}:executed`,
                Skipped: () => `${result.taskName}:skipped`,
                Failed: () => `${result.taskName}:failed`,
              }),
            );
          }),
      });

      expect(worker.scheduled).toBeDefined();

      if (Predicate.isNotUndefined(worker.scheduled)) {
        await worker.scheduled(
          {
            cron: "*/5 * * * *",
            scheduledTime: 1_700_000_000_000,
            noRetry: () => undefined,
          },
          {},
        );
      }

      expect(ran).toEqual(["healthy:1700000000000"]);
      expect(triggerResults).toEqual(["cron-healthy:executed", "cron-broken:failed"]);
    });

    it("supports TasksPlugin.gateway deferring startup until Discord Ready with DiscordRest in scope", async () => {
      const done = await Effect.runPromise(Deferred.make<boolean>());

      const restTask = Task.make({
        name: "gateway-rest-task",
        schedule: TaskSchedule.Cron({
          expression: "0 0 * * *",
          immediate: true,
        }),
        execute: () =>
          Effect.gen(function* () {
            const rest = yield* DiscordRest;
            yield* Deferred.succeed(done, Predicate.isNotUndefined(rest));
          }),
      });

      const gatewayPlugin = TasksPlugin.gateway({ tasks: [restTask] });
      expect(gatewayPlugin.routes.length).toBe(0);
      expect(gatewayPlugin.daemons.length).toBe(1);
      expect(gatewayPlugin.daemons[0]?.startAfter).toBe("ready");

      const app = await Effect.runPromise(
        Conducord.make({
          routes: [],
          plugins: [gatewayPlugin],
          appLayer: Layer.empty,
        }),
      );

      const runner = BotRunner.make(app);
      const mockGateway = await Effect.runPromise(makeMockGateway());
      const restLayer = makeMockRestLayer();

      const observed = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const runnerFiber = yield* Effect.forkChild(
              runner.start.pipe(Effect.provide(Layer.merge(mockGateway.layer, restLayer))),
            );

            yield* Effect.sleep(Duration.millis(20));
            expect(yield* Deferred.isDone(done)).toBe(false);

            yield* mockGateway.emitReady;

            const result = yield* Deferred.await(done);

            yield* mockGateway.shutdown;
            yield* Fiber.interrupt(runnerFiber);

            return result;
          }),
        ),
      );

      expect(observed).toBe(true);
    });

    it("cancels all pending MemoryTaskDriver timers cleanly when scope closes", async () => {
      const ranRef = await Effect.runPromise(Ref.make(false));

      const delayedTask = Task.make({
        name: "shutdown-cancel",
        execute: () => Ref.set(ranRef, true),
      });

      const plugin = TasksPlugin.make({ tasks: [delayedTask] });

      await Effect.runPromise(
        Effect.gen(function* () {
          const scope = yield* Scope.make();

          const ctx = yield* Layer.buildWithScope(plugin.layer, scope);
          const scheduler = Context.get(ctx, TaskScheduler);

          yield* scheduler.scheduleDelay(delayedTask, { delay: "50 millis" });
          yield* Scope.close(scope, Exit.void);

          yield* Effect.sleep(Duration.millis(80));
          expect(yield* Ref.get(ranRef)).toBe(false);
        }),
      );
    });
  });

  describe("edge / workerd safety", () => {
    it("contains zero node:* imports in src/tasks", async () => {
      const files = [
        "driver.ts",
        "errors.ts",
        "index.ts",
        "plugin.ts",
        "schedule.ts",
        "task.ts",
        "types.ts",
      ];

      const contents = await Promise.all(
        files.map((file) => Bun.file(new URL(`../src/tasks/${file}`, import.meta.url)).text()),
      );

      for (const content of contents) {
        expect(content.includes("node:")).toBe(false);
      }
    });
  });
});
