import {
  Cause,
  Duration,
  Effect,
  Fiber,
  Layer,
  Logger,
  ManagedRuntime,
  References,
  Schema,
} from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Rpc, RpcGroup } from "effect/rpc";
import { Client } from "../../src/client/index.ts";
import { HttpEdge } from "../../src/http/index.ts";
import { Conducord, Plugin } from "../../src/index.ts";
import { ConsoleLogger, StructuredJsonLogger } from "../../src/observability/index.ts";
import { MemoryTaskDriver, Task, TaskScheduler, TasksPlugin } from "../../src/tasks/index.ts";
import { bench, benchAsync, defineSuite } from "../harness.ts";

const PingRpc = Rpc.make("ping", {
  payload: Schema.Struct({ msg: Schema.String }),
  success: Schema.Struct({ reply: Schema.String, ok: Schema.Boolean }),
});

const BenchRpcGroup = RpcGroup.make(PingRpc);
const BenchRpcHandlers = BenchRpcGroup.toLayer({
  ping: ({ msg }) => Effect.succeed({ reply: `pong:${msg}`, ok: true }),
});

const benchHttpPlugin = Plugin.make({
  name: "bench-http",
  rpcGroup: BenchRpcGroup,
  rawRoutes: [HttpRouter.route("GET", "/healthz", HttpServerResponse.text("ok"))],
  layer: BenchRpcHandlers,
});

interface BenchContract {
  readonly ping: {
    readonly payload: { readonly msg: string };
    readonly success: { readonly reply: string; readonly ok: boolean };
    readonly error: never;
  };
}

const voidTask = Task.make({
  name: "bench-void",
  execute: () => Effect.void,
});

const schemaTask = Task.make({
  name: "bench-schema",
  schema: Schema.Struct({ id: Schema.String, count: Schema.Finite }),
  execute: () => Effect.void,
});

const silentLogLayer = Layer.merge(
  Logger.layer([]),
  Layer.succeed(References.MinimumLogLevel, "None"),
);

interface HttpTasksObsCtx {
  readonly edge: ReturnType<typeof HttpEdge.fromApp>;
  readonly client: ReturnType<typeof Client.make<BenchContract>>;
  readonly taskRuntime: ManagedRuntime.ManagedRuntime<TaskScheduler, unknown>;
  readonly jsonConcise: Logger.Logger<unknown, string>;
  readonly jsonVerbose: Logger.Logger<unknown, string>;
  readonly consoleConcise: Logger.Logger<unknown, string>;
  readonly consoleVerbose: Logger.Logger<unknown, string>;
  readonly sampleLogOptions: Logger.Options<unknown>;
  counter: number;
}

export const httpTasksObsSuite = defineSuite<HttpTasksObsCtx>({
  name: "http-tasks-obs",
  setup: async () => {
    const builtApp = Effect.runSync(
      Conducord.make({
        routes: [],
        plugins: [benchHttpPlugin],
        appLayer: silentLogLayer,
      }),
    );

    const edge = HttpEdge.fromApp(builtApp, {
      publicKey: () => "0".repeat(64),
      interactionsPath: "/interactions",
      rpcPath: "/api/rpc",
      disableLogger: true,
    });

    const client = Client.make<BenchContract>({
      url: "https://bench.local/api/rpc",
      fetch: (input, init) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        return edge.fetch(req, {}, { waitUntil: () => {} });
      },
    });

    const tasksPlugin = TasksPlugin.make({
      tasks: [voidTask, schemaTask],
      driver: MemoryTaskDriver.layer(),
      autoStart: false,
    });
    const taskRuntime = ManagedRuntime.make(Layer.merge(tasksPlugin.layer, silentLogLayer));

    const jsonConcise = StructuredJsonLogger.make({ verbosity: "concise" });
    const jsonVerbose = StructuredJsonLogger.make({ verbosity: "verbose" });
    const consoleConcise = ConsoleLogger.make({ verbosity: "concise", colors: false });
    const consoleVerbose = ConsoleLogger.make({ verbosity: "verbose", colors: true });

    const fiber = Effect.runFork(
      Effect.logInfo("ok").pipe(
        Effect.annotateLogs({
          command: "ping",
          route_key: "slash:ping",
          guild_id: "123456789012345678",
          token: "secret-bot-token",
          authorization: "Bearer xyz",
        }),
        Effect.provide(silentLogLayer),
      ),
    );
    await Effect.runPromise(Fiber.await(fiber));

    const sampleLogOptions: Logger.Options<unknown> = {
      fiber,
      logLevel: "Info",
      message: "Handled interaction",
      cause: Cause.empty,
      date: new Date("2026-12-12T00:00:00.000Z"),
    };

    return {
      edge,
      client,
      taskRuntime,
      jsonConcise,
      jsonVerbose,
      consoleConcise,
      consoleVerbose,
      sampleLogOptions,
      counter: 0,
    };
  },
  teardown: async (ctx) => {
    await ctx.taskRuntime.dispose();
  },
  cases: [
    benchAsync("HttpEdge raw GET /healthz", (ctx) =>
      ctx.edge.fetch(new Request("https://bench.local/healthz"), {}, { waitUntil: () => {} }),
    ),
    benchAsync("HttpEdge 404 miss", (ctx) =>
      ctx.edge.fetch(new Request("https://bench.local/unknown"), {}, { waitUntil: () => {} }),
    ),
    benchAsync("HttpEdge + Client.make JSON-RPC 2.0 round-trip", (ctx) =>
      ctx.client.ping({ msg: "hello" }),
    ),
    benchAsync("TaskScheduler.runNow (VoidTask)", (ctx) =>
      ctx.taskRuntime.runPromise(Effect.flatMap(TaskScheduler, (s) => s.runNow(voidTask))),
    ),
    benchAsync("TaskScheduler.runNow (SchemaTask JSON round-trip)", (ctx) =>
      ctx.taskRuntime.runPromise(
        Effect.flatMap(TaskScheduler, (s) => s.runNow(schemaTask, { id: "a1", count: 42 })),
      ),
    ),
    benchAsync("TaskScheduler.scheduleDelay + cancel churn", (ctx) => {
      ctx.counter++;
      const key = `job-${String(ctx.counter)}`;
      return ctx.taskRuntime.runPromise(
        Effect.gen(function* () {
          const s = yield* TaskScheduler;
          const jobId = yield* s.scheduleDelay(voidTask, {
            delay: Duration.hours(1),
            jobKey: key,
          });
          yield* s.cancel(jobId);
        }),
      );
    }),
    bench("StructuredJsonLogger (concise)", (ctx) => ctx.jsonConcise.log(ctx.sampleLogOptions)),
    bench("StructuredJsonLogger (verbose + redaction)", (ctx) =>
      ctx.jsonVerbose.log(ctx.sampleLogOptions)),
    bench("ConsoleLogger (concise, no ANSI)", (ctx) =>
      ctx.consoleConcise.log(ctx.sampleLogOptions)),
    bench("ConsoleLogger (verbose + ANSI + redaction)", (ctx) =>
      ctx.consoleVerbose.log(ctx.sampleLogOptions)),
  ],
});
