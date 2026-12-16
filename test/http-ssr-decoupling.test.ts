import { describe, expect, it } from "bun:test";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { DiscordGateway, type DiscordGatewayService } from "effecord/gateway";
import {
  decodeGatewayEvent,
  type GatewayEvent,
  type GatewayEventTag,
} from "effecord/model/gateway";
import { ApplicationCommandType, InteractionType } from "effecord/model/interaction";
import { DiscordRest } from "effecord/rest";
import { Client } from "../src/client/index";
import {
  HttpEdge,
  HttpEffect,
  HttpMiddleware,
  HttpRouter,
  HttpServerResponse,
  Rpc,
  RpcGroup,
  type RpcContractEntry,
} from "../src/http/index";
import { BotRunner, Command, Conducord, Event, InitialResponder, Plugin } from "../src/index";

class SharedStore extends Context.Service<
  SharedStore,
  {
    readonly getCount: Effect.Effect<number>;
    readonly increment: Effect.Effect<number>;
  }
>()("test/pr2/SharedStore") {}

class RequestTrace extends Context.Service<
  RequestTrace,
  { readonly requestId: string; readonly tenant: string }
>()("test/pr2/RequestTrace") {}

class AppGreeting extends Context.Service<AppGreeting, { readonly prefix: string }>()(
  "test/pr2/AppGreeting",
) {}

const GetStatsRpc = Rpc.make("stats.get", {
  success: Schema.Struct({
    count: Schema.Finite,
  }),
});

const WhoAmIRpc = Rpc.make("auth.whoami", {
  success: Schema.Struct({
    requestId: Schema.String,
    tenant: Schema.String,
  }),
});

const EchoRpc = Rpc.make("echo.say", {
  payload: {
    message: Schema.String,
  },
  success: Schema.Struct({
    reply: Schema.String,
  }),
});

const StatsGroup = RpcGroup.make(GetStatsRpc);
const WhoAmIGroup = RpcGroup.make(WhoAmIRpc);
const EchoGroup = RpcGroup.make(EchoRpc);

interface StatsContract {
  readonly stats: {
    readonly get: RpcContractEntry<typeof GetStatsRpc>;
  };
}

interface WhoAmIContract {
  readonly auth: {
    readonly whoami: RpcContractEntry<typeof WhoAmIRpc>;
  };
}

interface EchoContract {
  readonly echo: {
    readonly say: RpcContractEntry<typeof EchoRpc>;
  };
}

const makeSlashInteractionEvent = (name: string) =>
  decodeGatewayEvent("INTERACTION_CREATE", {
    id: "100000000000000051",
    application_id: "200000000000000052",
    type: InteractionType.enums.ApplicationCommand,
    token: "pr2-runner-test-token",
    version: 1,
    data: {
      id: "300000000000000053",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

const makeMessageCreateEvent = (content: string) =>
  decodeGatewayEvent("MESSAGE_CREATE", {
    id: "400000000000000054",
    channel_id: "500000000000000055",
    author: {
      id: "600000000000000056",
      username: "tester",
      discriminator: "0",
      global_name: null,
      avatar: null,
    },
    content,
    timestamp: "2026-01-01T00:00:00.000Z",
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: 0,
  });

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("pr2-test-bot-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const makeMockGatewayLayer = (
  eventsQueue: Queue.Queue<GatewayEvent>,
): Layer.Layer<DiscordGateway> => {
  const eventsStream = Stream.fromQueue(eventsQueue);

  const fromEvent: DiscordGatewayService["fromEvent"] = <Tag extends GatewayEventTag>(tag: Tag) =>
    eventsStream.pipe(
      Stream.filter(
        (event): event is Extract<GatewayEvent, { readonly _tag: Tag }> => event._tag === tag,
      ),
    );

  const gateway: DiscordGatewayService = {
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

  return Layer.succeed(DiscordGateway, gateway);
};

describe("PR 2: Conducord.make top-level HTTP/RPC routes", () => {
  it("mounts top-level rpcGroup and rawRoutes without wrapping in Plugin.make", async () => {
    const echoHandlers = EchoGroup.toLayer({
      "echo.say": ({ message }) =>
        Effect.gen(function* () {
          const greeting = yield* AppGreeting;

          return { reply: `${greeting.prefix}:${message}` };
        }),
    });

    const appLayer = echoHandlers.pipe(
      Layer.provideMerge(Layer.succeed(AppGreeting, { prefix: "hello" })),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer,
        rpcGroup: EchoGroup,
        rawRoutes: [
          HttpRouter.route("GET", "/healthz", () =>
            Effect.gen(function* () {
              const greeting = yield* AppGreeting;

              return HttpServerResponse.text(`ok:${greeting.prefix}`);
            }),
          ),
        ],
      }),
    );

    const edge = HttpEdge.fromApp(app, {
      publicKey: "00".repeat(32),
      disableLogger: true,
    });

    try {
      const health = await edge.fetch(new Request("https://bot.local/healthz"), {});
      expect(health.status).toBe(200);
      expect(await health.text()).toBe("ok:hello");

      const client = Client.make<EchoContract>({
        url: "https://bot.local/api/rpc",
        fetch: (input, init) =>
          edge.fetch(input instanceof Request ? input : new Request(String(input), init), {}),
      });

      const rpcRes = await client.echo.say({ message: "world" });
      expect(rpcRes).toEqual({ ok: true, value: { reply: "hello:world" } });
    } finally {
      await edge.dispose();
    }
  });

  it("merges top-level rpcGroups and rawRoutes with plugins and detects collisions", async () => {
    const echoHandlers = EchoGroup.toLayer({
      "echo.say": ({ message }) => Effect.succeed({ reply: message }),
    });

    const statsHandlers = StatsGroup.toLayer({
      "stats.get": () => Effect.succeed({ count: 7 }),
    });

    const statsPlugin = Plugin.make({
      name: "stats",
      layer: statsHandlers,
      rpcGroup: StatsGroup,
      rawRoutes: [
        HttpRouter.route("GET", "/plugin-health", () =>
          Effect.succeed(HttpServerResponse.text("plugin-ok")),
        ),
      ],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [statsPlugin],
        appLayer: echoHandlers,
        rpcGroups: [EchoGroup],
        rawRoutes: [
          HttpRouter.route("GET", "/app-health", () =>
            Effect.succeed(HttpServerResponse.text("app-ok")),
          ),
        ],
      }),
    );

    expect(app.rpcGroups.length).toBe(2);
    expect(app.rawRoutes.length).toBe(2);

    const duplicateTopLevel = await Effect.runPromiseExit(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        rawRoutes: [
          HttpRouter.route("GET", "/dup", () => Effect.succeed(HttpServerResponse.text("a"))),
          HttpRouter.route("GET", "/dup/", () => Effect.succeed(HttpServerResponse.text("b"))),
        ],
      }),
    );

    expect(Exit.isFailure(duplicateTopLevel)).toBe(true);

    const pluginCollision = await Effect.runPromiseExit(
      Conducord.make({
        routes: [],
        plugins: [statsPlugin],
        appLayer: Layer.empty,
        rawRoutes: [
          HttpRouter.route("GET", "/plugin-health", () =>
            Effect.succeed(HttpServerResponse.text("conflict")),
          ),
        ],
      }),
    );

    expect(Exit.isFailure(pluginCollision)).toBe(true);
  });
});

describe("PR 2: HttpEdge.fromApp middleware and per-request context/layer parity", () => {
  it("applies global middleware (CORS + custom response header) on HttpEdge.fromApp", async () => {
    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        rawRoutes: [
          HttpRouter.route("GET", "/status", () => Effect.succeed(HttpServerResponse.text("up"))),
        ],
      }),
    );

    const corsMiddleware = HttpMiddleware.cors({
      allowedOrigins: ["https://dashboard.example.com"],
      credentials: true,
    });

    const edge = HttpEdge.fromApp(app, {
      publicKey: "00".repeat(32),
      disableLogger: true,
      middleware: (httpApp) =>
        corsMiddleware(
          HttpEffect.appendPreResponseHandler((_req, response) =>
            Effect.succeed(HttpServerResponse.setHeader(response, "x-frame-options", "DENY")),
          ).pipe(Effect.andThen(httpApp)),
        ),
    });

    try {
      const response = await edge.fetch(
        new Request("https://api.example.com/status", {
          headers: { origin: "https://dashboard.example.com" },
        }),
        {},
      );

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("up");
      expect(response.headers.get("access-control-allow-origin")).toBe(
        "https://dashboard.example.com",
      );
      expect(response.headers.get("access-control-allow-credentials")).toBe("true");
      expect(response.headers.get("x-frame-options")).toBe("DENY");

      const preflight = await edge.fetch(
        new Request("https://api.example.com/status", {
          method: "OPTIONS",
          headers: { origin: "https://dashboard.example.com" },
        }),
        {},
      );

      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(
        "https://dashboard.example.com",
      );
    } finally {
      await edge.dispose();
    }
  });

  it("forwards requestLayer and requestContext to HTTP rawRoutes and RPC handlers without rebuilding appLayer", async () => {
    let appLayerBuilds = 0;
    let releasedScopes = 0;

    const appLayer = Layer.mergeAll(
      Layer.effect(
        AppGreeting,
        Effect.sync(() => {
          appLayerBuilds += 1;

          return { prefix: "shared" };
        }),
      ),
      WhoAmIGroup.toLayer({
        "auth.whoami": () =>
          Effect.gen(function* () {
            const trace = yield* Effect.serviceOption(RequestTrace);

            return Option.match(trace, {
              onNone: () => ({ requestId: "missing", tenant: "missing" }),
              onSome: (value) => ({ requestId: value.requestId, tenant: value.tenant }),
            });
          }),
      }),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer,
        rpcGroup: WhoAmIGroup,
        rawRoutes: [
          HttpRouter.route("GET", "/whoami", () =>
            Effect.gen(function* () {
              const greeting = yield* AppGreeting;
              const trace = yield* RequestTrace;

              return HttpServerResponse.text(
                `${greeting.prefix}:${trace.tenant}:${trace.requestId}`,
              );
            }),
          ),
        ],
      }),
    );

    const verifyMissingProvisionIsRejected = () => {
      // @ts-expect-error RequestTrace is required by rawRoutes and must be provided by requestLayer or requestContext
      HttpEdge.fromApp(app, {
        publicKey: "00".repeat(32),
      });
    };

    expect(verifyMissingProvisionIsRejected).toBeFunction();

    const edgeWithLayer = HttpEdge.fromApp(app, {
      publicKey: "00".repeat(32),
      disableLogger: true,
      requestLayer: (request, env: { readonly TENANT: string }) =>
        Layer.effect(
          RequestTrace,
          Effect.acquireRelease(
            Effect.succeed({
              requestId: request.headers.get("x-request-id") ?? "none",
              tenant: env.TENANT,
            }),
            () =>
              Effect.sync(() => {
                releasedScopes += 1;
              }),
          ),
        ),
    });

    try {
      const res1 = await edgeWithLayer.fetch(
        new Request("https://api.example.com/whoami", {
          headers: { "x-request-id": "req-1" },
        }),
        { TENANT: "acme" },
      );

      expect(res1.status).toBe(200);
      expect(await res1.text()).toBe("shared:acme:req-1");

      const client = Client.make<WhoAmIContract>({
        url: "https://api.example.com/api/rpc",
        headers: { "x-request-id": "req-2" },
        fetch: (input, init) =>
          edgeWithLayer.fetch(input instanceof Request ? input : new Request(String(input), init), {
            TENANT: "beta",
          }),
      });

      const rpcRes = await client.auth.whoami();
      expect(rpcRes).toEqual({ ok: true, value: { requestId: "req-2", tenant: "beta" } });
      expect(appLayerBuilds).toBe(1);
      expect(releasedScopes).toBe(2);
    } finally {
      await edgeWithLayer.dispose();
    }

    const edgeWithContext = HttpEdge.fromApp(app, {
      publicKey: "00".repeat(32),
      disableLogger: true,
      requestContext: (request, env: { readonly TENANT: string }) =>
        Context.make(RequestTrace, {
          requestId: request.headers.get("x-request-id") ?? "ctx-none",
          tenant: env.TENANT,
        }),
    });

    try {
      const res = await edgeWithContext.fetch(
        new Request("https://api.example.com/whoami", {
          headers: { "x-request-id": "ctx-99" },
        }),
        { TENANT: "gamma" },
      );

      expect(res.status).toBe(200);
      expect(await res.text()).toBe("shared:gamma:ctx-99");
    } finally {
      await edgeWithContext.dispose();
    }
  });
});

describe("PR 2: BotRunner eventsOnly mode and shared Layer.MemoMap co-hosting", () => {
  it("skips InteractionCreate wiring in eventsOnly mode and shares appLayer with HttpEdge.httpFromApp", async () => {
    let storeBuilds = 0;
    const interactionCalled = await Effect.runPromise(Ref.make(false));
    const messageHandled = await Effect.runPromise(Deferred.make<string>());

    const ping = Command.slash({
      name: "ping",
      description: "Should not run on eventsOnly gateway",
      handler: () =>
        Effect.gen(function* () {
          yield* Ref.set(interactionCalled, true);
          const responder = yield* InitialResponder;
          yield* responder.reply("pong");
        }),
    });

    const onMessage = Event.make({
      event: "MessageCreate",
      handler: (event) =>
        Effect.gen(function* () {
          const store = yield* SharedStore;
          const next = yield* store.increment;
          yield* Deferred.succeed(messageHandled, `${event.data.content}:${String(next)}`);
        }),
    });

    const sharedStoreLayer = Layer.effect(
      SharedStore,
      Effect.gen(function* () {
        storeBuilds += 1;
        const counter = yield* Ref.make(0);

        return {
          getCount: Ref.get(counter),
          increment: Ref.updateAndGet(counter, (n) => n + 1),
        };
      }),
    );

    const statsHandlers = StatsGroup.toLayer({
      "stats.get": () =>
        Effect.gen(function* () {
          const store = yield* SharedStore;
          const count = yield* store.getCount;

          return { count };
        }),
    });

    const appLayer = statsHandlers.pipe(Layer.provideMerge(sharedStoreLayer));

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [ping, onMessage],
        appLayer,
        rpcGroup: StatsGroup,
      }),
    );

    const fullRunner = BotRunner.make(app);
    expect(fullRunner.requiredGatewayEvents.has("Ready")).toBe(true);
    expect(fullRunner.requiredGatewayEvents.has("InteractionCreate")).toBe(true);
    expect(fullRunner.requiredGatewayEvents.has("MessageCreate")).toBe(true);

    const eventsOnlyRunner = BotRunner.make(app, { eventsOnly: true });
    expect(eventsOnlyRunner.requiredGatewayEvents.has("Ready")).toBe(true);
    expect(eventsOnlyRunner.requiredGatewayEvents.has("InteractionCreate")).toBe(false);
    expect(eventsOnlyRunner.requiredGatewayEvents.has("MessageCreate")).toBe(true);

    const coHostedHttp = HttpEdge.httpFromApp(app, {
      memoMap: eventsOnlyRunner.memoMap,
      disableLogger: true,
    });

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const eventsQueue = yield* Queue.unbounded<GatewayEvent>();
          const runtimeLayer = Layer.merge(makeMockGatewayLayer(eventsQueue), makeMockRestLayer());

          const runnerFiber = yield* Effect.forkChild(
            eventsOnlyRunner.start.pipe(Effect.provide(runtimeLayer)),
          );

          const slashEvent = yield* makeSlashInteractionEvent("ping");
          const msgEvent = yield* makeMessageCreateEvent("hello");

          yield* Queue.offer(eventsQueue, slashEvent);
          yield* Queue.offer(eventsQueue, msgEvent);

          const observed = yield* Deferred.await(messageHandled);
          expect(observed).toBe("hello:1");
          expect(yield* Ref.get(interactionCalled)).toBe(false);

          const client = Client.make<StatsContract>({
            url: "https://vps.local/api/rpc",
            fetch: (input, init) =>
              coHostedHttp.fetch(
                input instanceof Request ? input : new Request(String(input), init),
              ),
          });

          const rpcResult = yield* Effect.promise(() => client.stats.get());
          expect(rpcResult).toEqual({ ok: true, value: { count: 1 } });
          expect(storeBuilds).toBe(1);

          yield* Fiber.interrupt(runnerFiber);
        }),
      );
    } finally {
      await coHostedHttp.dispose();
    }
  });
});

describe("PR 2: SSR-ready conducord/client", () => {
  it("forwards credentials, supports per-call AbortSignal, timeoutMs, and per-call headers", async () => {
    const capturedCredentials: Array<RequestInit["credentials"]> = [];
    const capturedCustomHeaders: Array<string | null> = [];

    const client = Client.make<EchoContract>({
      url: "https://api.example.com/api/rpc",
      credentials: "include",
      headers: { "x-client": "base" },
      fetch: (_input, init) => {
        capturedCredentials.push(init?.credentials);
        capturedCustomHeaders.push(new Headers(init?.headers).get("x-client"));

        const body = JSON.stringify({
          jsonrpc: "2.0",
          id: "1",
          result: { reply: "ok" },
        });

        return Promise.resolve(new Response(body, { status: 200 }));
      },
    });

    const result = await client.echo.say(
      { message: "hi" },
      { headers: { "x-client": "override" } },
    );

    expect(result).toEqual({ ok: true, value: { reply: "ok" } });
    expect(capturedCredentials).toEqual(["include"]);
    expect(capturedCustomHeaders).toEqual(["override"]);

    const abortController = new AbortController();
    abortController.abort(new Error("cancelled-by-caller"));

    const abortedClient = Client.make<StatsContract>({
      url: "https://api.example.com/api/rpc",
      fetch: (_input, init) => {
        if (init?.signal?.aborted === true) {
          const reason: unknown = init.signal.reason;

          return Promise.reject(reason instanceof Error ? reason : new Error(String(reason)));
        }

        return Promise.resolve(new Response("ok", { status: 200 }));
      },
    });

    const abortedResult = await Client.withOptions(abortedClient, {
      signal: abortController.signal,
    }).stats.get();

    expect(abortedResult.ok).toBe(false);

    if (!abortedResult.ok) {
      expect(abortedResult.error.kind).toBe("RpcTransportError");

      if (abortedResult.error.kind === "RpcTransportError") {
        expect(abortedResult.error.message).toBe("cancelled-by-caller");
      }
    }

    const slowClient = Client.make<StatsContract>({
      url: "https://api.example.com/api/rpc",
      timeoutMs: 25,
      fetch: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const reason: unknown = init.signal?.reason;

            reject(reason instanceof Error ? reason : new Error(String(reason)));
          });
        }),
    });

    const timedOutResult = await slowClient.stats.get();
    expect(timedOutResult.ok).toBe(false);

    if (!timedOutResult.ok) {
      expect(timedOutResult.error.kind).toBe("RpcTransportError");

      if (timedOutResult.error.kind === "RpcTransportError") {
        expect(timedOutResult.error.message).toContain("timed out");
      }
    }

    const scopedHeaders: Array<string | null> = [];

    const voidHeaderClient = Client.make<StatsContract>({
      url: "https://api.example.com/api/rpc",
      headers: { "x-scope": "base" },
      fetch: (_input, init) => {
        scopedHeaders.push(new Headers(init?.headers).get("x-scope"));

        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", result: { count: 9 } }), {
            status: 200,
          }),
        );
      },
    });

    const scopedResult = await Client.withOptions(voidHeaderClient, {
      headers: { "x-scope": "scoped" },
    }).stats.get();

    expect(scopedResult).toEqual({ ok: true, value: { count: 9 } });
    expect(scopedHeaders).toEqual(["scoped"]);
  });

  it("forwards cookie, authorization, and traceparent in Client.fromRequest with explicit header overrides", async () => {
    const incomingRequest = new Request("https://web.example.com/dashboard", {
      headers: {
        cookie: "session=abc123",
        authorization: "Bearer incoming-token",
        traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        "x-unrelated": "should-not-forward",
      },
    });

    let forwardedHeaders = new Headers();

    const ssrClient = Client.fromRequest<StatsContract>(incomingRequest, {
      url: "https://api.example.com/api/rpc",
      allowedOrigins: ["https://api.example.com"],
      headers: {
        authorization: "Bearer explicit-override",
      },
      fetch: (_input, init) => {
        forwardedHeaders = new Headers(init?.headers);

        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", result: { count: 42 } }), {
            status: 200,
          }),
        );
      },
    });

    const result = await ssrClient.stats.get();
    expect(result).toEqual({ ok: true, value: { count: 42 } });
    expect(forwardedHeaders.get("cookie")).toBe("session=abc123");
    expect(forwardedHeaders.get("authorization")).toBe("Bearer explicit-override");
    expect(forwardedHeaders.get("traceparent")).toBe(
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    );
    expect(forwardedHeaders.get("x-unrelated")).toBeNull();
  });

  it("blocks cookie and authorization forwarding in Client.fromRequest for unallowlisted cross-origin URLs", async () => {
    const incomingRequest = new Request("https://web.example.com/dashboard", {
      headers: {
        cookie: "session=secret",
        authorization: "Bearer secret-token",
        traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      },
    });

    let forwardedHeaders = new Headers();

    const thirdPartyClient = Client.fromRequest<StatsContract>(incomingRequest, {
      url: "https://untrusted.example.com/api/rpc",
      fetch: (_input, init) => {
        forwardedHeaders = new Headers(init?.headers);

        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", result: { count: 1 } }), {
            status: 200,
          }),
        );
      },
    });

    await thirdPartyClient.stats.get();
    expect(forwardedHeaders.get("cookie")).toBeNull();
    expect(forwardedHeaders.get("authorization")).toBeNull();
    expect(forwardedHeaders.get("traceparent")).toBe(
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    );
  });
});
