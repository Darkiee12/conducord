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
});
