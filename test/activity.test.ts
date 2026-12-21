import { describe, expect, it } from "bun:test";
import { Cause, Duration, Effect, Exit, Fiber, Layer, Option, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import {
  Activity,
  ActivityCloseError,
  ActivityDecodeError,
  ActivityLayoutMode,
  ActivityNotEmbeddedError,
  ActivityOpcode,
  ActivityProxy,
  ActivityRpcError,
  ActivityTimeoutError,
  ActivityChannelId,
  ActivityClientId,
  ActivityGuildId,
  ActivityTransport,
  DEFAULT_ACTIVITY_SDK_VERSION,
  RpcCloseCode,
  RpcErrorCode,
  resolveRpcServerSource,
  type ActivityHostWindow,
  type ActivityMessageEventLike,
  type ActivityPostMessageTarget,
  type ActivityWireFrame,
  type ActivityWireMessage,
} from "../src/activity/index.ts";

interface PostedMessage {
  readonly target: "parent" | "opener";
  readonly message: ActivityWireMessage;
  readonly targetOrigin: string;
}

interface FakeHostController {
  readonly hostWindow: ActivityHostWindow;
  readonly posted: ReadonlyArray<PostedMessage>;
  readonly listenerCount: () => number;
  readonly dispatchMessage: (origin: string, data: ActivityWireMessage) => void;
}

const extractFrame = (posted: PostedMessage | undefined): ActivityWireFrame | undefined => {
  if (posted === undefined || posted.message[0] !== ActivityOpcode.Frame) {
    return undefined;
  }

  return posted.message[1];
};

const makeFakeHost = (options?: {
  readonly origin?: string;
  readonly search?: string;
  readonly referrer?: string;
  readonly withOpener?: boolean;
}): FakeHostController => {
  const listeners = new Set<(event: ActivityMessageEventLike) => void>();
  const posted: Array<PostedMessage> = [];

  const openerTarget: ActivityPostMessageTarget | undefined =
    options?.withOpener === true
      ? {
          postMessage: (message, targetOrigin) => {
            posted.push({ target: "opener", message, targetOrigin });
          },
        }
      : undefined;

  const parentTarget: ActivityPostMessageTarget = {
    postMessage: (message, targetOrigin) => {
      posted.push({ target: "parent", message, targetOrigin });
    },
    opener: openerTarget,
  };

  const hostWindow: ActivityHostWindow = {
    location: {
      origin: options?.origin ?? "https://1234567890.discordsays.com",
      search:
        options?.search ??
        "?frame_id=1234&instance_id=2345&platform=desktop&channel_id=3456&guild_id=4567",
    },
    parent: parentTarget,
    document: options?.referrer !== undefined ? { referrer: options.referrer } : {},
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };

  return {
    hostWindow,
    posted,
    listenerCount: () => listeners.size,
    dispatchMessage: (origin, data) => {
      for (const listener of listeners) {
        listener({ origin, data });
      }
    },
  };
};

describe("conducord/activity", () => {
  it("reproduces discord/embedded-app-sdk handshake, query params, and READY flow", async () => {
    const fake = makeFakeHost();

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const readyFiber = yield* Effect.forkChild(Activity.ready);
          yield* Effect.yieldNow;

          expect(fake.posted.length).toBe(1);
          expect(fake.posted[0]).toEqual({
            target: "parent",
            message: [
              ActivityOpcode.Handshake,
              {
                v: 1,
                encoding: "json",
                client_id: "1234567890",
                frame_id: "1234",
                sdk_version: DEFAULT_ACTIVITY_SDK_VERSION,
              },
            ],
            targetOrigin: "*",
          });

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "DISPATCH",
              evt: "READY",
              nonce: null,
              data: {
                v: 1,
                config: {
                  cdn_host: "cdn.discordapp.com",
                  api_endpoint: "//canary.discord.com/api",
                  environment: "production",
                },
                user: {
                  id: "999",
                  username: "darkie",
                  discriminator: "0",
                  avatar: null,
                },
              },
            },
          ]);

          const readyPayload = yield* Fiber.join(readyFiber);
          const secondReady = yield* Activity.ready;

          return { readyPayload, secondReady };
        }).pipe(
          Effect.provide(
            ActivityTransport.live({
              clientId: "1234567890",
              hostWindow: fake.hostWindow,
            }),
          ),
        ),
      ),
    );

    expect(fake.listenerCount()).toBe(0);
    expect(result.readyPayload.context.clientId).toBe(ActivityClientId("1234567890"));
    expect(result.readyPayload.context.frameId).toBe("1234");
    expect(result.readyPayload.context.instanceId).toBe("2345");
    expect(result.readyPayload.context.platform).toBe("desktop");
    expect(Option.getOrUndefined(result.readyPayload.context.channelId)).toBe(
      ActivityChannelId("3456"),
    );
    expect(Option.getOrUndefined(result.readyPayload.context.guildId)).toBe(
      ActivityGuildId("4567"),
    );
    expect(Option.isSome(result.readyPayload.config)).toBe(true);

    if (Option.isSome(result.readyPayload.config)) {
      expect(Option.getOrUndefined(result.readyPayload.config.value.cdnHost)).toBe(
        "cdn.discordapp.com",
      );
    }

    expect(result.secondReady.context.instanceId).toBe("2345");
  });

  it("handles mobile sdk_version threshold (>= 250), popout opener, referrer origin, and mobile null origin", async () => {
    const oldMobile = makeFakeHost({
      search: "?frame_id=f1&instance_id=i1&platform=mobile&mobile_app_version=249.5",
      referrer: "https://ptb.discord.com/",
      withOpener: true,
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const readyFiber = yield* Effect.forkChild(Activity.ready);
          yield* Effect.yieldNow;

          expect(oldMobile.posted[0]).toEqual({
            target: "opener",
            message: [
              ActivityOpcode.Handshake,
              {
                v: 1,
                encoding: "json",
                client_id: "app-1",
                frame_id: "f1",
              },
            ],
            targetOrigin: "https://ptb.discord.com/",
          });

          oldMobile.dispatchMessage("https://evil.example", [
            ActivityOpcode.Frame,
            { cmd: "DISPATCH", evt: "READY", nonce: null, data: {} },
          ]);

          yield* Effect.yieldNow;
          expect(readyFiber.pollUnsafe()).toBeUndefined();

          oldMobile.dispatchMessage("null", [ActivityOpcode.Hello, { frame_id: "f1" }]);

          yield* Effect.yieldNow;
          expect(readyFiber.pollUnsafe()).toBeUndefined();

          oldMobile.dispatchMessage("null", [
            ActivityOpcode.Frame,
            { cmd: "DISPATCH", evt: "READY", nonce: null, data: {} },
          ]);

          const ready = yield* Fiber.join(readyFiber);
          expect(ready.context.platform).toBe("mobile");
          expect(Option.getOrUndefined(ready.context.mobileAppVersion)).toBe("249.5");
        }).pipe(
          Effect.provide(
            ActivityTransport.live({
              clientId: "app-1",
              hostWindow: oldMobile.hostWindow,
            }),
          ),
        ),
      ),
    );

    const newMobile = makeFakeHost({
      search: "?frame_id=f2&instance_id=i2&platform=mobile&mobile_app_version=250",
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* Activity.context;
          expect(ctx.frameId).toBe("f2");
          expect(newMobile.posted[0]?.message).toEqual([
            ActivityOpcode.Handshake,
            {
              v: 1,
              encoding: "json",
              client_id: "app-2",
              frame_id: "f2",
              sdk_version: DEFAULT_ACTIVITY_SDK_VERSION,
            },
          ]);
        }).pipe(
          Effect.provide(
            ActivityTransport.live({
              clientId: "app-2",
              hostWindow: newMobile.hostWindow,
            }),
          ),
        ),
      ),
    );
  });

  it("correlates RPC commands, handles RPC errors, decode errors, fiber interruption, CLOSE frames, and TestClock timeouts", async () => {
    const fake = makeFakeHost();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const authFiber = yield* Effect.forkChild(
            Activity.authorize({
              scope: ["identify", "guilds"],
              prompt: "none",
              state: "st-1",
            }),
          );

          yield* Effect.yieldNow;

          const authFrame = extractFrame(fake.posted[1]);
          expect(authFrame?.cmd).toBe("AUTHORIZE");
          expect(authFrame?.args).toEqual({
            client_id: "1234567890",
            response_type: "code",
            scope: ["identify", "guilds"],
            prompt: "none",
            state: "st-1",
          });

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "AUTHORIZE",
              evt: null,
              nonce: authFrame?.nonce ?? null,
              data: { code: "oauth-code-xyz" },
            },
          ]);

          const authRes = yield* Fiber.join(authFiber);
          expect(authRes.code).toBe("oauth-code-xyz");

          const interruptedFiber = yield* Effect.forkChild(
            Activity.openExternalLink({ url: "https://example.com" }),
          );

          yield* Effect.yieldNow;

          const interruptedFrame = extractFrame(fake.posted[2]);
          yield* Fiber.interrupt(interruptedFiber);

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "OPEN_EXTERNAL_LINK",
              evt: null,
              nonce: interruptedFrame?.nonce ?? null,
              data: { opened: true },
            },
          ]);

          const nullLinkFiber = yield* Effect.forkChild(
            Activity.openExternalLink({ url: "https://scutilities.gg" }),
          );

          yield* Effect.yieldNow;

          const nullLinkFrame = extractFrame(fake.posted[3]);
          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "OPEN_EXTERNAL_LINK",
              evt: null,
              nonce: nullLinkFrame?.nonce ?? null,
              data: null,
            },
          ]);

          const nullLinkRes = yield* Fiber.join(nullLinkFiber);
          expect(Option.isNone(nullLinkRes.opened)).toBe(true);

          const rpcErrFiber = yield* Effect.forkChild(
            Effect.exit(Activity.openExternalLink({ url: "https://scutilities.gg" })),
          );

          yield* Effect.yieldNow;

          const linkFrame = extractFrame(fake.posted[4]);

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "OPEN_EXTERNAL_LINK",
              evt: "ERROR",
              nonce: linkFrame?.nonce ?? null,
              data: { code: RpcErrorCode.InvalidPermissions, message: "Blocked by user" },
            },
          ]);

          const rpcErrExit = yield* Fiber.join(rpcErrFiber);
          expect(Exit.isFailure(rpcErrExit)).toBe(true);

          if (Exit.isFailure(rpcErrExit)) {
            const err = Cause.squash(rpcErrExit.cause);
            expect(err instanceof ActivityRpcError).toBe(true);

            if (err instanceof ActivityRpcError) {
              expect(err.command).toBe("OPEN_EXTERNAL_LINK");
              expect(err.code).toBe(RpcErrorCode.InvalidPermissions);
              expect(err.message).toBe("Blocked by user");
            }
          }

          const badDecodeFiber = yield* Effect.forkChild(
            Effect.exit(Activity.getChannel({ channelId: ActivityChannelId("3456") })),
          );

          yield* Effect.yieldNow;

          const chanFrame = extractFrame(fake.posted[5]);

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "GET_CHANNEL",
              evt: null,
              nonce: chanFrame?.nonce ?? null,
              data: { wrong: true },
            },
          ]);

          const badDecodeExit = yield* Fiber.join(badDecodeFiber);
          expect(Exit.isFailure(badDecodeExit)).toBe(true);

          if (Exit.isFailure(badDecodeExit)) {
            expect(Cause.squash(badDecodeExit.cause) instanceof ActivityDecodeError).toBe(true);
          }

          const pendingBeforeClose = yield* Effect.forkChild(
            Effect.exit(Activity.openInviteDialog()),
          );

          yield* Effect.yieldNow;

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Close,
            { code: RpcCloseCode.TokenRevoked, message: "Token revoked" },
          ]);

          const closeExit = yield* Fiber.join(pendingBeforeClose);
          expect(Exit.isFailure(closeExit)).toBe(true);

          if (Exit.isFailure(closeExit)) {
            const err = Cause.squash(closeExit.cause);
            expect(err instanceof ActivityCloseError).toBe(true);

            if (err instanceof ActivityCloseError) {
              expect(err.code).toBe(RpcCloseCode.TokenRevoked);
            }
          }
        }).pipe(
          Effect.provide(
            ActivityTransport.live({
              clientId: "1234567890",
              hostWindow: fake.hostWindow,
            }),
          ),
        ),
      ),
    );

    const timeoutHost = makeFakeHost();

    const timeoutExit = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(Effect.exit(Activity.ready));
          yield* Effect.yieldNow;
          yield* TestClock.adjust(Duration.seconds(6));

          return yield* Fiber.join(fiber);
        }).pipe(
          Effect.provide(
            Layer.merge(
              ActivityTransport.live({
                clientId: "1234567890",
                readyTimeout: Duration.seconds(5),
                hostWindow: timeoutHost.hostWindow,
              }),
              TestClock.layer(),
            ),
          ),
        ),
      ),
    );

    expect(Exit.isFailure(timeoutExit)).toBe(true);

    if (Exit.isFailure(timeoutExit)) {
      const err = Cause.squash(timeoutExit.cause);
      expect(err instanceof ActivityTimeoutError).toBe(true);

      if (err instanceof ActivityTimeoutError) {
        expect(err.operation).toBe("READY");
        expect(err.timeoutMs).toBe(5000);
      }
    }
  });

  it("ref-counts SUBSCRIBE and UNSUBSCRIBE across concurrent subscribers and distinct args", async () => {
    const fake = makeFakeHost();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const firstFiber = yield* Effect.forkChild(
            Activity.events.layoutModeUpdate.pipe(Stream.take(1), Stream.runCollect),
          );

          yield* Effect.yieldNow;

          const subFrame = extractFrame(fake.posted[1]);
          expect(subFrame?.cmd).toBe("SUBSCRIBE");
          expect(subFrame?.evt).toBe("ACTIVITY_LAYOUT_MODE_UPDATE");

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "SUBSCRIBE",
              evt: null,
              nonce: subFrame?.nonce ?? null,
              data: { evt: "ACTIVITY_LAYOUT_MODE_UPDATE" },
            },
          ]);

          yield* Effect.yieldNow;

          const secondFiber = yield* Effect.forkChild(
            Activity.events.layoutModeUpdate.pipe(Stream.take(1), Stream.runCollect),
          );

          yield* Effect.yieldNow;

          expect(fake.posted.length).toBe(2);

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "DISPATCH",
              evt: "ACTIVITY_LAYOUT_MODE_UPDATE",
              nonce: null,
              data: { layout_mode: ActivityLayoutMode.Pip },
            },
          ]);

          const firstItems = yield* Fiber.join(firstFiber);
          const secondItems = yield* Fiber.join(secondFiber);

          expect(firstItems.length).toBe(1);
          expect(firstItems[0]?.layout_mode).toBe("pip");
          expect(secondItems.length).toBe(1);
          expect(secondItems[0]?.layout_mode).toBe("pip");

          const unsubFrame = extractFrame(fake.posted[2]);
          expect(unsubFrame?.cmd).toBe("UNSUBSCRIBE");
          expect(unsubFrame?.evt).toBe("ACTIVITY_LAYOUT_MODE_UPDATE");
        }).pipe(
          Effect.provide(
            ActivityTransport.live({
              clientId: "1234567890",
              hostWindow: fake.hostWindow,
            }),
          ),
        ),
      ),
    );
  });

  it("fails cleanly with ActivityNotEmbeddedError outside an embedded iframe and supports ActivityProxy.url", async () => {
    expect(Activity.isEmbedded("")).toBe(false);
    expect(Activity.isEmbedded("?frame_id=1&instance_id=2&platform=desktop")).toBe(true);
    expect(Activity.isEmbedded("?frame_id=1&instance_id=2&platform=invalid")).toBe(false);

    expect(ActivityProxy.url("/api/auth/activity/token", { embedded: true })).toBe(
      "/.proxy/api/auth/activity/token",
    );
    expect(ActivityProxy.url("api/auth/activity/token", { embedded: true })).toBe(
      "/.proxy/api/auth/activity/token",
    );
    expect(ActivityProxy.url("/.proxy/api/auth/activity/token", { embedded: true })).toBe(
      "/.proxy/api/auth/activity/token",
    );
    expect(ActivityProxy.url("/api/auth/activity/token", { embedded: false })).toBe(
      "/api/auth/activity/token",
    );
    expect(
      ActivityProxy.url("/api/v1?x=1", {
        search: "?frame_id=1&instance_id=2&platform=mobile",
      }),
    ).toBe("/.proxy/api/v1?x=1");

    const ssrExit = await Effect.runPromiseExit(
      Effect.scoped(
        Activity.ready.pipe(Effect.provide(ActivityTransport.live({ clientId: "1234567890" }))),
      ),
    );

    expect(Exit.isFailure(ssrExit)).toBe(true);

    if (Exit.isFailure(ssrExit)) {
      expect(Cause.squash(ssrExit.cause) instanceof ActivityNotEmbeddedError).toBe(true);
    }
  });

  it("runs full dashboard commands, escape hatches, and event streams via MemoryActivityTransport without DOM globals", async () => {
    const CustomEventSchema = Schema.Struct({
      ok: Schema.Boolean,
    });

    const memory = ActivityTransport.memory({
      handlers: {
        AUTHORIZE: () => Effect.succeed({ code: "mem-code-1" }),
        AUTHENTICATE: () =>
          Effect.succeed({
            access_token: "tok-1",
            user: {
              id: "111",
              username: "darkie",
              discriminator: "0",
              avatar: null,
              global_name: "Darkie",
              public_flags: 0,
            },
            scopes: ["identify", "guilds"],
            expires: "2026-12-31T00:00:00.000Z",
            application: {
              id: "100000000000000000",
              name: "GreaterSCUtilities",
              description: "Activity",
              icon: null,
            },
          }),
        OPEN_EXTERNAL_LINK: () => Effect.succeed({ opened: true }),
        OPEN_INVITE_DIALOG: () => Effect.succeed(null),
        SHARE_LINK: () =>
          Effect.succeed({ success: true, didCopyLink: false, didSendMessage: true }),
        GET_CHANNEL: () =>
          Effect.succeed({
            id: "300000000000000000",
            type: 2,
            guild_id: "200000000000000000",
            name: "Voice Lobby",
            topic: null,
          }),
        GET_ACTIVITY_INSTANCE_CONNECTED_PARTICIPANTS: () =>
          Effect.succeed({
            participants: [
              {
                id: "111",
                username: "darkie",
                discriminator: "0",
                avatar: null,
                flags: 0,
                bot: false,
              },
            ],
          }),
        CAPTURE_LOG: () => Effect.succeed(null),
        SET_ORIENTATION_LOCK_STATE: () => Effect.succeed({ locked: true }),
      },
    });

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const ready = yield* Activity.ready;
        const authCode = yield* Activity.authorize({ scope: ["identify", "guilds"] });
        const auth = yield* Activity.authenticate({ accessToken: "tok-1" });
        const link = yield* Activity.openExternalLink({ url: "https://scutilities.gg" });
        yield* Activity.openInviteDialog();
        const shared = yield* Activity.shareLink({ message: "Join my room!" });

        const channel = yield* Activity.getChannel({
          channelId: ActivityChannelId("300000000000000000"),
        });

        const participants = yield* Activity.getInstanceConnectedParticipants();
        yield* Activity.captureLog({ level: "info", message: "ready" });

        const rawRes = yield* Activity.sendRaw("SET_ORIENTATION_LOCK_STATE", {
          lock_state: 2,
        });

        const eventFiber = yield* Effect.forkChild(
          Activity.events.participantsUpdate.pipe(Stream.take(1), Stream.runCollect),
        );

        const customFiber = yield* Effect.forkChild(
          Activity.subscribe("CUSTOM_EVENT", CustomEventSchema).pipe(
            Stream.take(1),
            Stream.runCollect,
          ),
        );

        yield* Effect.yieldNow;

        yield* memory.emit("ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE", {
          participants: [
            {
              id: "222",
              username: "teammate",
              discriminator: "0",
              avatar: null,
              flags: 0,
              bot: false,
            },
          ],
        });
        yield* memory.emit("CUSTOM_EVENT", { ok: true });

        const updates = yield* Fiber.join(eventFiber);
        const customUpdates = yield* Fiber.join(customFiber);
        yield* Activity.close();

        return {
          ready,
          authCode,
          auth,
          link,
          shared,
          channel,
          participants,
          rawRes,
          updates,
          customUpdates,
        };
      }).pipe(Effect.provide(memory.layer)),
    );

    expect(outcome.authCode.code).toBe("mem-code-1");
    expect(outcome.auth.user.username).toBe("darkie");
    expect(Option.isNone(outcome.auth.user.avatar)).toBe(true);
    expect(Option.getOrUndefined(outcome.link.opened)).toBe(true);
    expect(outcome.shared.success).toBe(true);
    expect(Option.getOrUndefined(outcome.channel.name)).toBe("Voice Lobby");
    expect(outcome.participants.participants.length).toBe(1);
    expect(outcome.rawRes).toEqual({ locked: true });
    expect(outcome.updates[0]?.participants[0]?.username).toBe("teammate");
    expect(outcome.customUpdates[0]?.ok).toBe(true);
    expect(memory.sentCommands().map((c) => c.cmd)).toContain("SUBSCRIBE");
    expect(memory.sentCommands().map((c) => c.cmd)).toContain("UNSUBSCRIBE");
    expect(memory.sentCommands().map((c) => c.cmd)).toContain("CLOSE");
  });

  it("awaits READY automatically via Activity.run and scopes cleanup", async () => {
    const fake = makeFakeHost();

    const fiber = Effect.runFork(
      Activity.run(
        { clientId: "1234567890", hostWindow: fake.hostWindow },
        Effect.gen(function* () {
          const ctx = yield* Activity.context;

          return ctx.instanceId;
        }),
      ),
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.posted.length).toBe(1);
    expect(fake.listenerCount()).toBe(1);

    fake.dispatchMessage("https://discord.com", [
      ActivityOpcode.Frame,
      {
        cmd: "DISPATCH",
        evt: "READY",
        nonce: null,
        data: {
          v: 1,
          config: {
            cdn_host: "cdn.discordapp.com",
            api_endpoint: "//discord.com/api",
            environment: "production",
          },
        },
      },
    ]);

    const instanceId = await Effect.runPromise(Fiber.join(fiber));
    expect(instanceId).toBe("2345");
    expect(fake.listenerCount()).toBe(0);
  });

  it("falls back safely to parent when cross-origin parent.opener throws SecurityError", () => {
    const fake = makeFakeHost();

    const throwingParent: ActivityPostMessageTarget = {
      postMessage: () => {},
      get opener(): ActivityPostMessageTarget | undefined {
        throw new DOMException("Blocked a frame with origin", "SecurityError");
      },
    };

    const hostWindow: ActivityHostWindow = {
      ...fake.hostWindow,
      parent: throwingParent,
    };

    const resolved = resolveRpcServerSource(hostWindow);
    expect(Option.getOrUndefined(resolved)?.target).toBe(throwingParent);
  });

  it("enforces post-close send/subscribe guards, idempotent close(), UNSUBSCRIBE suppression, and lazy memory send", async () => {
    const fake = makeFakeHost();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const subFiber = yield* Effect.forkChild(
            Activity.events.layoutModeUpdate.pipe(Stream.take(1), Stream.runCollect),
          );

          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const subMsg = fake.posted.find(
            (entry) =>
              entry.message[0] === ActivityOpcode.Frame && entry.message[1].cmd === "SUBSCRIBE",
          );

          expect(subMsg).toBeDefined();

          if (subMsg !== undefined && subMsg.message[0] === ActivityOpcode.Frame) {
            fake.dispatchMessage("https://discord.com", [
              ActivityOpcode.Frame,
              {
                cmd: "SUBSCRIBE",
                evt: null,
                nonce: subMsg.message[1].nonce ?? null,
                data: { evt: "ACTIVITY_LAYOUT_MODE_UPDATE" },
              },
            ]);
          }

          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          yield* Activity.close();
          yield* Activity.close();

          const closeFrames = fake.posted.filter(
            (entry) => entry.message[0] === ActivityOpcode.Close,
          );

          expect(closeFrames).toHaveLength(1);

          const countAfterClose = fake.posted.length;
          const sendErr = yield* Effect.flip(Activity.openInviteDialog());
          expect(sendErr).toBeInstanceOf(ActivityCloseError);
          expect(fake.posted.length).toBe(countAfterClose);

          const subErr = yield* Effect.flip(
            Activity.subscribe("READY", Schema.Unknown).pipe(Stream.runCollect),
          );

          expect(subErr).toBeInstanceOf(ActivityCloseError);

          yield* Fiber.join(subFiber);

          const unsubFrames = fake.posted.filter(
            (entry) =>
              entry.message[0] === ActivityOpcode.Frame && entry.message[1].cmd === "UNSUBSCRIBE",
          );

          expect(unsubFrames).toHaveLength(0);
        }).pipe(
          Effect.provide(
            ActivityTransport.live({
              clientId: "1234567890",
              hostWindow: fake.hostWindow,
            }),
          ),
        ),
      ),
    );

    const memory = ActivityTransport.memory({
      handlers: {
        OPEN_INVITE_DIALOG: () => Effect.succeed(null),
      },
    });

    const lazyEffect = Activity.openInviteDialog().pipe(Effect.provide(memory.layer));
    expect(memory.sentCommands()).toHaveLength(0);

    await Effect.runPromise(lazyEffect);
    await Effect.runPromise(lazyEffect);
    expect(memory.sentCommands()).toHaveLength(2);
  });

  it("single-flights concurrent SUBSCRIBE calls and rolls back all waiters when SUBSCRIBE fails", async () => {
    const fake = makeFakeHost();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fiberA = yield* Effect.forkChild(
            Effect.flip(Activity.events.layoutModeUpdate.pipe(Stream.take(1), Stream.runCollect)),
          );

          const fiberB = yield* Effect.forkChild(
            Effect.flip(Activity.events.layoutModeUpdate.pipe(Stream.take(1), Stream.runCollect)),
          );

          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const firstSubFrames = fake.posted.filter(
            (entry) =>
              entry.message[0] === ActivityOpcode.Frame && entry.message[1].cmd === "SUBSCRIBE",
          );

          expect(firstSubFrames).toHaveLength(1);

          const firstSub = firstSubFrames[0];

          if (firstSub !== undefined && firstSub.message[0] === ActivityOpcode.Frame) {
            fake.dispatchMessage("https://discord.com", [
              ActivityOpcode.Frame,
              {
                cmd: "SUBSCRIBE",
                evt: "ERROR",
                nonce: firstSub.message[1].nonce ?? null,
                data: { code: 4004, message: "Invalid event" },
              },
            ]);
          }

          const errA = yield* Fiber.join(fiberA);
          const errB = yield* Fiber.join(fiberB);

          expect(errA).toBeInstanceOf(ActivityRpcError);
          expect(errB).toBeInstanceOf(ActivityRpcError);

          const fiberC = yield* Effect.forkChild(
            Activity.events.layoutModeUpdate.pipe(Stream.take(1), Stream.runCollect),
          );

          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const retrySubFrames = fake.posted.filter(
            (entry) =>
              entry.message[0] === ActivityOpcode.Frame && entry.message[1].cmd === "SUBSCRIBE",
          );

          expect(retrySubFrames).toHaveLength(2);

          const secondSub = retrySubFrames[1];

          if (secondSub !== undefined && secondSub.message[0] === ActivityOpcode.Frame) {
            fake.dispatchMessage("https://discord.com", [
              ActivityOpcode.Frame,
              {
                cmd: "SUBSCRIBE",
                evt: null,
                nonce: secondSub.message[1].nonce ?? null,
                data: { evt: "ACTIVITY_LAYOUT_MODE_UPDATE" },
              },
            ]);
          }

          yield* Effect.yieldNow;

          fake.dispatchMessage("https://discord.com", [
            ActivityOpcode.Frame,
            {
              cmd: "DISPATCH",
              evt: "ACTIVITY_LAYOUT_MODE_UPDATE",
              nonce: null,
              data: { layout_mode: ActivityLayoutMode.Pip },
            },
          ]);

          const events = yield* Fiber.join(fiberC);
          expect(events).toHaveLength(1);
          expect(events[0]?.layout_mode).toBe("pip");
        }).pipe(
          Effect.provide(
            ActivityTransport.live({
              clientId: "1234567890",
              hostWindow: fake.hostWindow,
            }),
          ),
        ),
      ),
    );
  });
});
