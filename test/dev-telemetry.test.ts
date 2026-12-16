import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  type LogLevel,
  Option,
  Predicate,
  Queue,
  type Record as EffectRecord,
  Redacted,
  Ref,
  References,
  Schema,
  Scope,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import type { GatewayEvent, GatewayEventTag } from "effecord/model/gateway";
import { DiscordRest } from "effecord/rest";
import { DevRunner, detectDevTarget, parseDevTarget, resolveDevSpawnSpec } from "../src/cli/dev";
import { RouteCodegen, type RouteCodegenEmitResult } from "../src/cli/generate";
import { Action, BotRunner, Command, Conducord, Event, InitialResponder } from "../src/index";

const withTempDir = <A, E>(
  prefix: string,
  fn: (rootDir: string) => Effect.Effect<A, E>,
): Promise<A> =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(() => mkdtemp(join(process.cwd(), prefix))),
      fn,
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("dev-telemetry-test-bot-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const makeMockGatewayLayer = (
  eventsQueue: Queue.Queue<GatewayEvent>,
  shardCount: number,
): Layer.Layer<DiscordGateway> => {
  const eventsStream = Stream.fromQueue(eventsQueue);

  const fromEvent: DiscordGatewayService["fromEvent"] = <Tag extends GatewayEventTag>(tag: Tag) =>
    eventsStream.pipe(
      Stream.filter(
        (event): event is Extract<GatewayEvent, { readonly _tag: Tag }> => event._tag === tag,
      ),
    );

  const gateway: DiscordGatewayService = {
    shardCount,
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

  return Layer.succeed(DiscordGateway, gateway);
};

const formatCapturedMessage = <A>(message: A): string => {
  if (Array.isArray(message)) {
    return message.map((part) => (Predicate.isString(part) ? part : String(part))).join(" ");
  }

  return Predicate.isString(message) ? message : String(message);
};

describe("RouteCodegen write-if-changed & debounced watcher", () => {
  it("skips overwriting identical manifests and rewrites only the changed manifest", async () => {
    await withTempDir(".tmp-codegen-wic-", (rootDir) =>
      Effect.gen(function* () {
        const routesDir = join(rootDir, "src", "routes");
        const outDir = join(rootDir, "src");

        yield* Effect.promise(async () => {
          await mkdir(join(routesDir, "bot", "commands"), { recursive: true });
          await mkdir(join(routesDir, "api"), { recursive: true });
          await writeFile(join(routesDir, "bot", "commands", "ping.ts"), "export default {};\n");
          await writeFile(join(routesDir, "api", "health.ts"), "export default {};\n");
        });

        const first = yield* RouteCodegen.emit({ routesDir, outDir });

        expect(first.botChanged).toBe(true);
        expect(first.apiChanged).toBe(true);

        const fixedTime = new Date(1_700_000_000_000);

        yield* Effect.promise(async () => {
          await utimes(first.botManifestPath, fixedTime, fixedTime);
          await utimes(first.apiManifestPath, fixedTime, fixedTime);
        });

        const second = yield* RouteCodegen.emit({ routesDir, outDir });

        expect(second.botChanged).toBe(false);
        expect(second.apiChanged).toBe(false);

        const botStatUnchanged = yield* Effect.promise(() => stat(first.botManifestPath));
        const apiStatUnchanged = yield* Effect.promise(() => stat(first.apiManifestPath));

        expect(Math.trunc(botStatUnchanged.mtimeMs)).toBe(fixedTime.getTime());
        expect(Math.trunc(apiStatUnchanged.mtimeMs)).toBe(fixedTime.getTime());

        yield* Effect.promise(() =>
          writeFile(join(routesDir, "bot", "commands", "pong.ts"), "export default {};\n"),
        );

        const third = yield* RouteCodegen.emit({ routesDir, outDir });

        expect(third.botChanged).toBe(true);
        expect(third.apiChanged).toBe(false);
        expect(third.botRoutes.map((route) => route.normalizedPath)).toEqual([
          "commands/ping",
          "commands/pong",
        ]);

        const botStatUpdated = yield* Effect.promise(() => stat(first.botManifestPath));
        const apiStatStillUnchanged = yield* Effect.promise(() => stat(first.apiManifestPath));

        expect(botStatUpdated.mtimeMs).toBeGreaterThan(fixedTime.getTime());
        expect(Math.trunc(apiStatStillUnchanged.mtimeMs)).toBe(fixedTime.getTime());
      }),
    );
  });

  it("coalesces rapid route writes single-flight and cleans up on scope close", async () => {
    await withTempDir(".tmp-codegen-watch-", (rootDir) =>
      Effect.gen(function* () {
        const routesDir = join(rootDir, "src", "routes");
        const outDir = join(rootDir, "src");

        yield* Effect.promise(async () => {
          await mkdir(join(routesDir, "bot", "commands"), { recursive: true });
          await writeFile(join(routesDir, "bot", "commands", "ping.ts"), "export default {};\n");
        });

        yield* RouteCodegen.emit({ routesDir, outDir });

        const runsRef = yield* Ref.make<ReadonlyArray<RouteCodegenEmitResult>>([]);
        const doneDeferred = yield* Deferred.make<RouteCodegenEmitResult>();
        const watchScope = yield* Scope.make();

        yield* RouteCodegen.watch({
          routesDir,
          outDir,
          debounceMs: 60,
          onGenerated: (result) =>
            Effect.gen(function* () {
              yield* Ref.update(runsRef, (runs) => [...runs, result]);

              if (result.botRoutes.length === 4) {
                yield* Deferred.succeed(doneDeferred, result);
              }
            }),
        }).pipe(Scope.provide(watchScope));

        yield* Effect.promise(async () => {
          await writeFile(join(routesDir, "bot", "commands", "alpha.ts"), "export default {};\n");
          await writeFile(join(routesDir, "bot", "commands", "beta.ts"), "export default {};\n");
          await writeFile(join(routesDir, "bot", "commands", "gamma.ts"), "export default {};\n");
        });

        const finalResult = yield* Deferred.await(doneDeferred).pipe(Effect.timeout("5 seconds"));

        expect(finalResult.botRoutes.map((route) => route.normalizedPath)).toEqual([
          "commands/alpha",
          "commands/beta",
          "commands/gamma",
          "commands/ping",
        ]);

        const runsDuringBurst = yield* Ref.get(runsRef);
        expect(runsDuringBurst.length).toBeGreaterThanOrEqual(1);
        expect(runsDuringBurst.length).toBeLessThanOrEqual(2);

        const botDisk = yield* Effect.promise(() =>
          readFile(join(outDir, "conducord.bot.gen.ts"), "utf8"),
        );

        expect(botDisk).toContain("commands/gamma");

        yield* Scope.close(watchScope, Exit.void);

        const countAfterClose = (yield* Ref.get(runsRef)).length;

        yield* Effect.promise(() =>
          writeFile(join(routesDir, "bot", "commands", "delta.ts"), "export default {};\n"),
        );
        yield* Effect.sleep("150 millis");

        const countAfterWrite = (yield* Ref.get(runsRef)).length;
        expect(countAfterWrite).toBe(countAfterClose);
      }),
    );
  });
});

describe("conducord dev target detection & spawn spec", () => {
  it("detects worker from wrangler.jsonc or wrangler.toml and defaults to vps", async () => {
    await withTempDir(".tmp-dev-target-jsonc-", (rootDir) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => writeFile(join(rootDir, "wrangler.jsonc"), "{}\n"));

        const detected = yield* detectDevTarget(rootDir);
        expect(detected).toBe("worker");
      }),
    );

    await withTempDir(".tmp-dev-target-toml-", (rootDir) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => writeFile(join(rootDir, "wrangler.toml"), 'name = "bot"\n'));

        const detected = yield* DevRunner.detectTarget(rootDir);
        expect(detected).toBe("worker");
      }),
    );

    await withTempDir(".tmp-dev-target-vps-", (rootDir) =>
      Effect.gen(function* () {
        const detected = yield* detectDevTarget(rootDir);
        expect(detected).toBe("vps");
      }),
    );
  });

  it("validates --target via Schema.Literals and resolves spawn specs with custom --entry", async () => {
    const validVps = await Effect.runPromise(parseDevTarget("vps"));
    const validWorker = await Effect.runPromise(parseDevTarget("worker"));
    const invalidExit = await Effect.runPromiseExit(parseDevTarget("deno"));

    expect(validVps).toBe("vps");
    expect(validWorker).toBe("worker");
    expect(Exit.isFailure(invalidExit)).toBe(true);

    expect(resolveDevSpawnSpec({ target: "vps" })).toEqual({
      command: "bun",
      args: ["--watch", "./src/index.ts"],
    });

    expect(resolveDevSpawnSpec({ target: "vps", entry: Option.some("./src/bot.ts") })).toEqual({
      command: "bun",
      args: ["--watch", "./src/bot.ts"],
    });

    expect(resolveDevSpawnSpec({ target: "worker" })).toEqual({
      command: "wrangler",
      args: ["dev"],
    });

    expect(
      resolveDevSpawnSpec({ target: "worker", entry: Option.some("./src/custom-worker.ts") }),
    ).toEqual({
      command: "wrangler",
      args: ["dev", "./src/custom-worker.ts"],
    });
  });
});

describe("BotRunner.start startup telemetry", () => {
  it("logs structured Conducord bot started telemetry with commands, actions, events, and shards", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          yield* responder.reply("pong");
        }),
    });

    const stats = Command.slash({
      name: "stats",
      description: "Stats",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          yield* responder.reply("ok");
        }),
    });

    const approve = Action.button({
      id: "approve",
      params: [Schema.String],
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          yield* responder.reply("approved");
        }),
    });

    const onMessage = Event.make({
      event: "MessageCreate",
      handler: () => Effect.void,
    });

    const onGuildCreate = Event.make({
      event: "GuildCreate",
      handler: () => Effect.void,
    });

    const onReady = Event.make({
      event: "Ready",
      handler: () => Effect.void,
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [ping, stats, approve, onMessage, onGuildCreate, onReady],
        appLayer: Layer.empty,
      }),
    );

    const runner = BotRunner.make(app);

    interface CapturedLog {
      readonly level: LogLevel.LogLevel;
      readonly message: string;
      readonly annotations: EffectRecord.ReadonlyRecord<string, unknown>;
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
        const startedLog = yield* Deferred.make<CapturedLog>();

        const captureLogger = Logger.make((logOptions) => {
          const message = formatCapturedMessage(logOptions.message);

          if (message === "Conducord bot started") {
            const annotations = logOptions.fiber.getRef(References.CurrentLogAnnotations);

            Deferred.doneUnsafe(
              startedLog,
              Exit.succeed({
                level: logOptions.logLevel,
                message,
                annotations,
              }),
            );
          }
        });

        const runtimeLayer = Layer.mergeAll(
          makeMockGatewayLayer(eventsQueue, 4),
          makeMockRestLayer(),
          Logger.layer([captureLogger]),
        );

        const runnerFiber = yield* Effect.forkChild(
          runner.start.pipe(Effect.provide(runtimeLayer)),
        );

        const entry = yield* Deferred.await(startedLog).pipe(Effect.timeout("5 seconds"));

        yield* Fiber.interrupt(runnerFiber);

        expect(entry.level).toBe("Info");
        expect(entry.message).toBe("Conducord bot started");
        expect(entry.annotations).toMatchObject({
          commands: 2,
          actions: 1,
          events: 3,
          shards: 4,
        });
      }),
    );
  });
});
