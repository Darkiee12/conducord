import { describe, expect, it } from "bun:test";
import { Context, Effect, Layer, Schema } from "effect";
import { Client, type RpcClientFailure } from "../src/client/index";
import {
  HttpEdge,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  Rpc,
  RpcGroup,
  RpcMiddleware,
  type RpcContractEntry,
} from "../src/http/index";

class UnauthorizedRpcError extends Schema.TaggedError<
  UnauthorizedRpcError,
  { readonly brand: unique symbol }
>()("UnauthorizedRpcError", {
  reason: Schema.String,
}) {}

class GuildNotFoundRpcError extends Schema.TaggedError<
  GuildNotFoundRpcError,
  { readonly brand: unique symbol }
>()("GuildNotFoundRpcError", {
  guildId: Schema.String,
}) {}

class SessionContext extends Context.Service<SessionContext, { readonly userId: string }>()(
  "test/SessionContext",
) {}

class AuthMiddleware extends RpcMiddleware.Service<
  AuthMiddleware,
  {
    provides: SessionContext;
  }
>()("test/AuthMiddleware", {
  error: UnauthorizedRpcError,
}) {}

const UpdateSettingsRpc = Rpc.make("guilds.updateSettings", {
  payload: {
    guildId: Schema.String,
    prefix: Schema.String,
  },
  success: Schema.Struct({
    guildId: Schema.String,
    prefix: Schema.String,
    updatedBy: Schema.String,
  }),
  error: GuildNotFoundRpcError,
}).middleware(AuthMiddleware);

const PingRpc = Rpc.make("health.ping", {
  success: Schema.Struct({
    status: Schema.Literal("ok"),
  }),
});

const CrashRpc = Rpc.make("health.crash", {
  success: Schema.Void,
});

const DashboardGroup = RpcGroup.make(UpdateSettingsRpc, PingRpc, CrashRpc);

interface TestRpcContract {
  readonly guilds: {
    readonly updateSettings: RpcContractEntry<typeof UpdateSettingsRpc>;
  };
  readonly health: {
    readonly ping: RpcContractEntry<typeof PingRpc>;
    readonly crash: RpcContractEntry<typeof CrashRpc>;
  };
}

const AuthMiddlewareLive = Layer.succeed(
  AuthMiddleware,
  AuthMiddleware.of((next, { headers }) => {
    const auth = headers["authorization"];

    if (auth !== "Bearer valid-token") {
      return Effect.fail(new UnauthorizedRpcError({ reason: "Missing or invalid bearer token" }));
    }

    return Effect.provideService(next, SessionContext, { userId: "user-42" });
  }),
);

const HandlersLive = DashboardGroup.toLayer({
  "guilds.updateSettings": (payload) =>
    Effect.gen(function* () {
      if (payload.guildId === "missing") {
        return yield* new GuildNotFoundRpcError({ guildId: payload.guildId });
      }

      const session = yield* SessionContext;

      return {
        guildId: payload.guildId,
        prefix: payload.prefix,
        updatedBy: session.userId,
      };
    }),
  "health.ping": () => Effect.succeed({ status: "ok" as const }),
  "health.crash": () => Effect.die(new Error("sensitive-internal-stack")),
});

describe("Phase 4 conducord/http + conducord/client", () => {
  it("executes end-to-end JSON-RPC 2.0 round-trips, RpcMiddleware auth, rawRoutes, and traceparent", async () => {
    const capturedHeaders: Array<string | null> = [];

    const edgeLayer = HttpEdge.layer({
      group: DashboardGroup,
      rpcPath: "/api/rpc",
      rawRoutes: [
        HttpRouter.route("GET", "/healthz", (_request: HttpServerRequest.HttpServerRequest) =>
          Effect.succeed(HttpServerResponse.text("healthy")),
        ),
      ],
    }).pipe(
      Layer.provide(HandlersLive),
      Layer.provide(AuthMiddlewareLive),
      Layer.provideMerge(HttpRouter.layer),
    );

    const edge = HttpEdge.toWebHandler(edgeLayer, { disableLogger: true });

    try {
      const healthResponse = await edge.fetch(new Request("https://dashboard.local/healthz"));
      expect(healthResponse.status).toBe(200);
      expect(await healthResponse.text()).toBe("healthy");

      const authedClient = Client.make<TestRpcContract>({
        url: "https://dashboard.local/api/rpc",
        headers: () => ({ authorization: "Bearer valid-token" }),
        getTraceparent: () => "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        fetch: (input, init) => {
          const request = input instanceof Request ? input : new Request(String(input), init);
          capturedHeaders.push(request.headers.get("traceparent"));

          return edge.fetch(request);
        },
      });

      const pingResult = await authedClient.health.ping();
      expect(pingResult).toEqual({ ok: true, value: { status: "ok" } });

      const updateResult = await authedClient.guilds.updateSettings({
        guildId: "guild-1",
        prefix: "!",
      });

      expect(updateResult).toEqual({
        ok: true,
        value: {
          guildId: "guild-1",
          prefix: "!",
          updatedBy: "user-42",
        },
      });

      expect(capturedHeaders).toEqual([
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      ]);

      const missingGuildResult = await authedClient.guilds.updateSettings({
        guildId: "missing",
        prefix: "?",
      });

      expect(missingGuildResult.ok).toBe(false);

      if (!missingGuildResult.ok) {
        const failure: RpcClientFailure<
          typeof GuildNotFoundRpcError.Encoded | typeof UnauthorizedRpcError.Encoded
        > = missingGuildResult.error;

        expect(failure.kind).toBe("RpcError");

        if (failure.kind === "RpcError") {
          expect(failure.error._tag).toBe("GuildNotFoundRpcError");
        }
      }

      const unauthedClient = Client.make<TestRpcContract>({
        url: "https://dashboard.local/api/rpc",
        fetch: (input, init) =>
          edge.fetch(input instanceof Request ? input : new Request(String(input), init)),
      });

      const rejectedResult = await unauthedClient.guilds.updateSettings({
        guildId: "guild-1",
        prefix: "!",
      });

      expect(rejectedResult.ok).toBe(false);

      if (!rejectedResult.ok) {
        expect(rejectedResult.error.kind).toBe("RpcError");

        if (rejectedResult.error.kind === "RpcError") {
          expect(rejectedResult.error.error._tag).toBe("UnauthorizedRpcError");
        }
      }
    } finally {
      await edge.dispose();
    }
  });

  it("returns RpcTransportError on non-2xx HTTP status or network failure", async () => {
    const httpErrorClient = Client.make<TestRpcContract>({
      url: "https://dashboard.local/api/rpc",
      fetch: () => Promise.resolve(new Response("Bad Gateway", { status: 502 })),
    });

    const httpErrorResult = await httpErrorClient.health.ping();
    expect(httpErrorResult.ok).toBe(false);

    if (!httpErrorResult.ok) {
      expect(httpErrorResult.error.kind).toBe("RpcTransportError");

      if (httpErrorResult.error.kind === "RpcTransportError") {
        expect(httpErrorResult.error.status).toBe(502);
      }
    }

    const networkErrorClient = Client.make<TestRpcContract>({
      url: "https://dashboard.local/api/rpc",
      fetch: () => Promise.reject(new Error("ECONNREFUSED")),
    });

    const networkErrorResult = await networkErrorClient.health.ping();
    expect(networkErrorResult.ok).toBe(false);

    if (!networkErrorResult.ok) {
      expect(networkErrorResult.error.kind).toBe("RpcTransportError");

      if (networkErrorResult.error.kind === "RpcTransportError") {
        expect(networkErrorResult.error.status).toBe(0);
        expect(networkErrorResult.error.message).toBe("ECONNREFUSED");
      }
    }
  });

  it("guards Proxy traps, handles invalid JSON, and sanitizes server defects", async () => {
    let fetchCalls = 0;

    const edgeLayer = HttpEdge.layer({
      group: DashboardGroup,
      rpcPath: "/api/rpc",
    }).pipe(
      Layer.provide(HandlersLive),
      Layer.provide(AuthMiddlewareLive),
      Layer.provideMerge(HttpRouter.layer),
    );

    const edge = HttpEdge.toWebHandler(edgeLayer, { disableLogger: true });

    try {
      const client = Client.make<TestRpcContract>({
        url: "https://dashboard.local/api/rpc",
        fetch: (input, init) => {
          fetchCalls += 1;

          return edge.fetch(input instanceof Request ? input : new Request(String(input), init));
        },
      });

      expect(JSON.stringify(client)).toBeUndefined();
      expect(fetchCalls).toBe(0);

      const crashResult = await client.health.crash();
      expect(crashResult.ok).toBe(false);

      if (!crashResult.ok) {
        expect(crashResult.error.kind).toBe("RpcProtocolError");

        if (crashResult.error.kind === "RpcProtocolError") {
          expect(crashResult.error.code).toBe(-32603);
          expect(crashResult.error.message).toBe("Internal error");
          expect(crashResult.error.message).not.toContain("sensitive-internal-stack");
        }
      }

      const invalidJsonClient = Client.make<TestRpcContract>({
        url: "https://dashboard.local/api/rpc",
        fetch: () => Promise.resolve(new Response("not-json", { status: 200 })),
      });

      const invalidResult = await invalidJsonClient.health.ping();
      expect(invalidResult.ok).toBe(false);

      if (!invalidResult.ok) {
        expect(invalidResult.error.kind).toBe("RpcProtocolError");

        if (invalidResult.error.kind === "RpcProtocolError") {
          expect(invalidResult.error.code).toBe(-32700);
        }
      }
    } finally {
      await edge.dispose();
    }
  });

  it("enforces JSON-RPC 2.0 Section 5 response validation and strict error handling", async () => {
    const makeMockClient = (responseJson: string) =>
      Client.make<TestRpcContract>({
        url: "https://dashboard.local/api/rpc",
        fetch: () => Promise.resolve(new Response(responseJson, { status: 200 })),
      });

    const voidNullResult = await makeMockClient(
      JSON.stringify({ jsonrpc: "2.0", id: "1", result: null }),
    ).health.crash();

    expect(voidNullResult.ok).toBe(true);

    if (voidNullResult.ok) {
      expect(voidNullResult.value).toBeNull();
    }

    const strictErrorResult = await makeMockClient(
      JSON.stringify({
        jsonrpc: "2.0",
        id: "1",
        error: { code: -32601, message: "Method not found" },
      }),
    ).health.ping();

    expect(strictErrorResult).toEqual({
      ok: false,
      error: { kind: "RpcProtocolError", code: -32601, message: "Method not found" },
    });

    const nullIdErrorResult = await makeMockClient(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      }),
    ).health.ping();

    expect(nullIdErrorResult).toEqual({
      ok: false,
      error: { kind: "RpcProtocolError", code: -32600, message: "Invalid Request" },
    });

    const invalidCases: ReadonlyArray<string> = [
      "null",
      "[]",
      JSON.stringify({ jsonrpc: "1.0", id: "1", result: { status: "ok" } }),
      JSON.stringify({ jsonrpc: "2.0", id: "1" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: "1",
        result: { status: "ok" },
        error: { code: -32603, message: "Both" },
      }),
      JSON.stringify({ jsonrpc: "2.0", id: "999", result: { status: "ok" } }),
      JSON.stringify({ jsonrpc: "2.0", id: "999", error: { code: -32600, message: "Wrong ID" } }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: "1",
        error: { code: 1.5, message: "Non-integer code" },
      }),
      JSON.stringify({ jsonrpc: "2.0", id: "1", error: { code: -32600 } }),
    ];

    const invalidResults = await Promise.all(
      invalidCases.map((body) => makeMockClient(body).health.ping()),
    );

    for (const result of invalidResults) {
      expect(result.ok).toBe(false);

      if (!result.ok) {
        expect(result.error.kind).toBe("RpcProtocolError");

        if (result.error.kind === "RpcProtocolError") {
          expect(result.error.code).toBe(-32603);
        }
      }
    }
  });

  it("sends payloads without duck-typing and supports Client.withOptions composition", async () => {
    interface SignalPayloadContract {
      readonly config: {
        readonly set: {
          readonly payload: {
            readonly timeoutMs: number;
            readonly headers: Record<string, string>;
          };
          readonly success: { readonly saved: boolean };
          readonly error: never;
        };
      };
    }

    const capturedBodies: Array<string> = [];
    const capturedHeaders: Array<Record<string, string>> = [];

    const client = Client.make<SignalPayloadContract>({
      url: "https://dashboard.local/api/rpc",
      headers: { "x-base": "1" },
      fetch: async (_input, init) => {
        capturedBodies.push(await new Response(init?.body).text());
        const h = new Headers(init?.headers);
        capturedHeaders.push({
          base: h.get("x-base") ?? "",
          scoped: h.get("x-scoped") ?? "",
          call: h.get("x-call") ?? "",
        });

        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", result: { saved: true } }), {
            status: 200,
          }),
        );
      },
    });

    const scoped = Client.withOptions(client, { headers: { "x-scoped": "2" } });

    const res = await scoped.config.set(
      { timeoutMs: 5000, headers: { custom: "payload-value" } },
      { headers: { "x-call": "3" } },
    );

    expect(res).toEqual({ ok: true, value: { saved: true } });
    expect(JSON.parse(capturedBodies[0] ?? "{}")).toEqual({
      jsonrpc: "2.0",
      id: "1",
      method: "config.set",
      params: { timeoutMs: 5000, headers: { custom: "payload-value" } },
    });
    expect(capturedHeaders).toEqual([{ base: "1", scoped: "2", call: "3" }]);
  });
});
