import {
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
  type Cause,
  type Scope,
} from "effect";
import {
  ActivityOpcode,
  DEFAULT_ACTIVITY_SDK_VERSION,
  DEFAULT_ALLOWED_ORIGINS,
  HANDSHAKE_SDK_VERSION_MINIMUM_MOBILE_VERSION,
  RpcCloseCode,
  RpcErrorCode,
  type ActivityHandshakePayload,
  type ActivityJsonValue,
  type ActivityRpcArgs,
  type ActivityWireFrame,
} from "./constants.ts";
import {
  parseActivityContext,
  parseMajorMobileVersion,
  resolveDefaultHostWindow,
  resolveRpcServerSource,
  type ActivityContext,
  type ActivityHostWindow,
  type ActivityMessageEventLike,
} from "./context.ts";
import {
  ActivityCloseError,
  ActivityNotEmbeddedError,
  ActivityRpcError,
  ActivityTimeoutError,
} from "./errors.ts";
import { ActivityChannelId, ActivityClientId, ActivityGuildId } from "./schemas.ts";

export interface ActivityReadyConfig {
  readonly cdnHost: Option.Option<string>;
  readonly apiEndpoint: Option.Option<string>;
  readonly environment: Option.Option<string>;
}

export interface ActivityReadyPayload {
  readonly context: ActivityContext;
  readonly config: Option.Option<ActivityReadyConfig>;
}

export interface ActivitySendOptions {
  readonly timeout?: Duration.Input;
}

export interface ActivityTransportService {
  readonly context: ActivityContext;
  readonly ready: Effect.Effect<ActivityReadyPayload, ActivityTimeoutError | ActivityCloseError>;
  readonly send: (
    command: string,
    args?: ActivityRpcArgs,
    options?: ActivitySendOptions,
  ) => Effect.Effect<unknown, ActivityRpcError | ActivityTimeoutError | ActivityCloseError>;
  readonly subscribe: (
    event: string,
    args?: ActivityRpcArgs,
  ) => Stream.Stream<unknown, ActivityRpcError | ActivityTimeoutError | ActivityCloseError>;
  readonly close: (code?: number, message?: string) => Effect.Effect<void>;
}

export class ActivityTransport extends Context.Service<
  ActivityTransport,
  ActivityTransportService
>()("conducord/activity/ActivityTransport") {}

export interface ActivityTransportLiveOptions {
  readonly clientId: string;
  readonly readyTimeout?: Duration.Input;
  readonly commandTimeout?: Duration.Input;
  readonly allowedOrigins?: ReadonlyArray<string>;
  readonly sdkVersion?: string;
  readonly hostWindow?: ActivityHostWindow;
  readonly waitForReady?: boolean;
}

export type ActivityCommandHandler = (
  args: ActivityRpcArgs | undefined,
) => Effect.Effect<ActivityJsonValue, ActivityRpcError | ActivityTimeoutError | ActivityCloseError>;

export interface ActivityTransportTestOptions {
  readonly context?: Partial<ActivityContext>;
  readonly readyConfig?: ActivityReadyConfig;
  readonly readyError?: ActivityTimeoutError | ActivityCloseError;
  readonly handlers?: Readonly<Record<string, ActivityCommandHandler>>;
}

export interface ActivitySentCommand {
  readonly cmd: string;
  readonly args: ActivityRpcArgs | undefined;
}

export interface MemoryActivityTransportHandle {
  readonly layer: Layer.Layer<ActivityTransport>;
  readonly emit: (event: string, data: ActivityJsonValue) => Effect.Effect<void>;
  readonly sentCommands: () => ReadonlyArray<ActivitySentCommand>;
  readonly activeSubscriptions: () => ReadonlySet<string>;
}

const DEFAULT_READY_TIMEOUT = Duration.seconds(10);
const DEFAULT_COMMAND_TIMEOUT = Duration.seconds(15);

const ClosePayloadSchema = Schema.Struct({
  code: Schema.optional(Schema.Finite),
  message: Schema.optional(Schema.String),
});

const RpcErrorDataSchema = Schema.Struct({
  code: Schema.optional(Schema.Finite),
  message: Schema.optional(Schema.String),
});

const ReadyConfigSchema = Schema.Struct({
  cdn_host: Schema.OptionFromOptionalNullOr(Schema.String),
  api_endpoint: Schema.OptionFromOptionalNullOr(Schema.String),
  environment: Schema.OptionFromOptionalNullOr(Schema.String),
});

const ReadyDataSchema = Schema.Struct({
  config: Schema.optional(ReadyConfigSchema),
});

const IncomingFrameEnvelopeSchema = Schema.Struct({
  cmd: Schema.String,
  evt: Schema.OptionFromOptionalNullOr(Schema.String),
  nonce: Schema.OptionFromOptionalNullOr(Schema.String),
  data: Schema.optional(Schema.Unknown),
});

type IncomingFrameEnvelope = typeof IncomingFrameEnvelopeSchema.Type;

type ReadyData = typeof ReadyDataSchema.Type;

const decodeClosePayload = Schema.decodeUnknownOption(ClosePayloadSchema);
const decodeRpcErrorData = Schema.decodeUnknownOption(RpcErrorDataSchema);
const decodeReadyData = Schema.decodeUnknownOption(ReadyDataSchema);
const decodeEnvelope = Schema.decodeUnknownOption(IncomingFrameEnvelopeSchema);

let nonceCounter = 0;

const nextNonce = (): string => {
  try {
    return crypto.randomUUID();
  } catch {
    nonceCounter += 1;

    return `conducord-activity-${String(nonceCounter)}`;
  }
};

const canonicalizeSubscriptionArgs = (args: ActivityRpcArgs): string => {
  const keys = Object.keys(args).sort();
  const entries = keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(args[key])}`);

  return `{${entries.join(",")}}`;
};

const subscriptionKey = (event: string, args: ActivityRpcArgs | undefined): string =>
  args === undefined ? event : `${event}:${canonicalizeSubscriptionArgs(args)}`;

interface PendingEntry {
  readonly command: string;
  readonly deferred: Deferred.Deferred<unknown, ActivityRpcError | ActivityCloseError>;
}

const extractReadyConfig = (
  decoded: Option.Option<ReadyData>,
): Option.Option<ActivityReadyConfig> => {
  if (Option.isNone(decoded) || decoded.value.config === undefined) {
    return Option.none();
  }

  const cfg = decoded.value.config;

  return Option.some({
    cdnHost: cfg.cdn_host,
    apiEndpoint: cfg.api_endpoint,
    environment: cfg.environment,
  });
};

const shouldIncludeSdkVersion = (context: ActivityContext): boolean => {
  if (context.platform === "desktop") {
    return true;
  }

  const major = parseMajorMobileVersion(context.mobileAppVersion);

  return Option.isSome(major) && major.value >= HANDSHAKE_SDK_VERSION_MINIMUM_MOBILE_VERSION;
};

const buildHandshakePayload = (
  context: ActivityContext,
  sdkVersion: string | undefined,
): ActivityHandshakePayload => {
  const base = {
    v: 1 as const,
    encoding: "json" as const,
    client_id: context.clientId,
    frame_id: context.frameId,
  };

  if (shouldIncludeSdkVersion(context)) {
    return {
      ...base,
      sdk_version: sdkVersion ?? DEFAULT_ACTIVITY_SDK_VERSION,
    };
  }

  return base;
};

const buildLiveTransport = (
  options: ActivityTransportLiveOptions,
): Effect.Effect<
  ActivityTransportService,
  ActivityNotEmbeddedError | ActivityTimeoutError | ActivityCloseError,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const resolvedHost =
      options.hostWindow !== undefined
        ? Option.some(options.hostWindow)
        : resolveDefaultHostWindow();

    if (Option.isNone(resolvedHost)) {
      return yield* new ActivityNotEmbeddedError({
        reason: "Window environment is unavailable (SSR or non-browser runtime).",
      });
    }

    const host = resolvedHost.value;
    const context = yield* parseActivityContext(options.clientId, host.location.search);
    const sourcePair = resolveRpcServerSource(host);

    if (Option.isNone(sourcePair)) {
      return yield* new ActivityNotEmbeddedError({
        reason: "Parent window postMessage target is unavailable.",
      });
    }

    const [target, targetOrigin] = sourcePair.value;

    const allowedOrigins = new Set<string>([
      host.location.origin,
      ...DEFAULT_ALLOWED_ORIGINS,
      ...(options.allowedOrigins ?? []),
    ]);

    const readyTimeout =
      options.readyTimeout !== undefined
        ? Duration.fromInputUnsafe(options.readyTimeout)
        : DEFAULT_READY_TIMEOUT;

    const defaultCommandTimeout =
      options.commandTimeout !== undefined
        ? Duration.fromInputUnsafe(options.commandTimeout)
        : DEFAULT_COMMAND_TIMEOUT;

    const readyDeferred = yield* Deferred.make<ActivityReadyPayload, ActivityCloseError>();
    const pending = new Map<string, PendingEntry>();
    const eventSubscribers = new Map<string, Set<Queue.Queue<unknown, Cause.Done>>>();
    const subscriptionRefCounts = new Map<string, number>();
    let closedError: Option.Option<ActivityCloseError> = Option.none();

    const failAllPending = (closeErr: ActivityCloseError): void => {
      if (Option.isNone(closedError)) {
        closedError = Option.some(closeErr);
      }

      Deferred.doneUnsafe(readyDeferred, Exit.fail(closeErr));

      for (const [, entry] of pending) {
        Deferred.doneUnsafe(entry.deferred, Exit.fail(closeErr));
      }

      pending.clear();

      for (const [, queues] of eventSubscribers) {
        for (const queue of queues) {
          Queue.endUnsafe(queue);
        }
      }

      eventSubscribers.clear();
      subscriptionRefCounts.clear();
    };

    const handleFrameEnvelope = (envelope: IncomingFrameEnvelope): void => {
      if (envelope.cmd === "DISPATCH" && Option.isSome(envelope.evt)) {
        const eventName = envelope.evt.value;

        if (eventName === "READY") {
          Deferred.doneUnsafe(
            readyDeferred,
            Exit.succeed({
              context,
              config: extractReadyConfig(decodeReadyData(envelope.data)),
            }),
          );
        }

        const queues = eventSubscribers.get(eventName);

        if (queues !== undefined) {
          for (const queue of queues) {
            Queue.offerUnsafe(queue, envelope.data);
          }
        }

        return;
      }

      if (Option.isSome(envelope.evt) && envelope.evt.value === "ERROR") {
        if (Option.isNone(envelope.nonce)) {
          return;
        }

        const entry = pending.get(envelope.nonce.value);

        if (entry === undefined) {
          return;
        }

        pending.delete(envelope.nonce.value);
        const errData = decodeRpcErrorData(envelope.data);

        const code = Option.isSome(errData)
          ? (errData.value.code ?? RpcErrorCode.InvalidPayload)
          : RpcErrorCode.InvalidPayload;

        const message = Option.isSome(errData)
          ? (errData.value.message ?? "Discord Activity RPC error")
          : "Discord Activity RPC error";

        Deferred.doneUnsafe(
          entry.deferred,
          Exit.fail(
            new ActivityRpcError({
              command: entry.command,
              code,
              message,
            }),
          ),
        );

        return;
      }

      if (Option.isNone(envelope.nonce)) {
        return;
      }

      const entry = pending.get(envelope.nonce.value);

      if (entry === undefined) {
        return;
      }

      pending.delete(envelope.nonce.value);
      Deferred.doneUnsafe(entry.deferred, Exit.succeed(envelope.data));
    };

    const handleMessage = (event: ActivityMessageEventLike): void => {
      if (!allowedOrigins.has(event.origin)) {
        return;
      }

      const tuple = event.data;

      if (!Array.isArray(tuple) || tuple.length < 2) {
        return;
      }

      const opcode: unknown = tuple[0];
      const payload: unknown = tuple[1];

      if (opcode === ActivityOpcode.Hello || opcode === ActivityOpcode.Handshake) {
        return;
      }

      if (opcode === ActivityOpcode.Close) {
        const decoded = decodeClosePayload(payload);

        const code = Option.isSome(decoded)
          ? (decoded.value.code ?? RpcCloseCode.CloseAbnormal)
          : RpcCloseCode.CloseAbnormal;

        const message = Option.isSome(decoded)
          ? (decoded.value.message ?? "Discord Activity IPC closed")
          : "Discord Activity IPC closed";

        failAllPending(new ActivityCloseError({ code, message }));

        return;
      }

      if (opcode === ActivityOpcode.Frame) {
        const parsed = decodeEnvelope(payload);

        if (Option.isSome(parsed)) {
          handleFrameEnvelope(parsed.value);
        }
      }
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        host.addEventListener("message", handleMessage);
        const handshakePayload = buildHandshakePayload(context, options.sdkVersion);
        target.postMessage([ActivityOpcode.Handshake, handshakePayload], targetOrigin);
      }),
      () =>
        Effect.sync(() => {
          host.removeEventListener("message", handleMessage);
          failAllPending(
            new ActivityCloseError({
              code: RpcCloseCode.CloseNormal,
              message: "ActivityTransport scope closed",
            }),
          );
        }),
    );

    const sendFrame = (
      frame: ActivityWireFrame,
      command: string,
      sendOptions?: ActivitySendOptions,
    ): Effect.Effect<unknown, ActivityRpcError | ActivityTimeoutError | ActivityCloseError> =>
      Effect.gen(function* () {
        if (Option.isSome(closedError)) {
          return yield* closedError.value;
        }

        const nonce = nextNonce();
        const deferred = yield* Deferred.make<unknown, ActivityRpcError | ActivityCloseError>();
        pending.set(nonce, { command, deferred });

        const timeout =
          sendOptions?.timeout !== undefined
            ? Duration.fromInputUnsafe(sendOptions.timeout)
            : defaultCommandTimeout;

        const result = yield* Effect.sync(() => {
          target.postMessage([ActivityOpcode.Frame, { ...frame, nonce }], targetOrigin);
        }).pipe(
          Effect.andThen(Deferred.await(deferred)),
          Effect.timeoutOption(timeout),
          Effect.ensuring(
            Effect.sync(() => {
              pending.delete(nonce);
            }),
          ),
        );

        if (Option.isNone(result)) {
          return yield* new ActivityTimeoutError({
            operation: command,
            timeoutMs: Duration.toMillis(timeout),
          });
        }

        return result.value;
      });

    const ready: Effect.Effect<ActivityReadyPayload, ActivityTimeoutError | ActivityCloseError> =
      Deferred.await(readyDeferred).pipe(
        Effect.timeoutOption(readyTimeout),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ActivityTimeoutError({
                  operation: "READY",
                  timeoutMs: Duration.toMillis(readyTimeout),
                }),
              ),
            onSome: Effect.succeed,
          }),
        ),
      );

    const send: ActivityTransportService["send"] = (command, args, sendOptions) => {
      const frame: ActivityWireFrame =
        args !== undefined ? { cmd: command, args } : { cmd: command };

      return sendFrame(frame, command, sendOptions);
    };

    const subscribe: ActivityTransportService["subscribe"] = (event, args) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<unknown, Cause.Done>();
          const subKey = subscriptionKey(event, args);

          yield* Effect.acquireRelease(
            Effect.gen(function* () {
              let set = eventSubscribers.get(event);

              if (set === undefined) {
                set = new Set();
                eventSubscribers.set(event, set);
              }

              const activeSet = set;
              activeSet.add(queue);

              const prevCount = subscriptionRefCounts.get(subKey) ?? 0;
              subscriptionRefCounts.set(subKey, prevCount + 1);

              if (prevCount === 0 && event !== "READY") {
                const frame: ActivityWireFrame =
                  args !== undefined
                    ? { cmd: "SUBSCRIBE", evt: event, args }
                    : { cmd: "SUBSCRIBE", evt: event };

                yield* sendFrame(frame, `SUBSCRIBE:${event}`).pipe(
                  Effect.tapError(() =>
                    Effect.sync(() => {
                      activeSet.delete(queue);

                      if (activeSet.size === 0) {
                        eventSubscribers.delete(event);
                      }

                      const current = subscriptionRefCounts.get(subKey) ?? 0;

                      if (current <= 1) {
                        subscriptionRefCounts.delete(subKey);
                      } else {
                        subscriptionRefCounts.set(subKey, current - 1);
                      }

                      Queue.endUnsafe(queue);
                    }),
                  ),
                );
              }
            }),
            () =>
              Effect.sync(() => {
                const set = eventSubscribers.get(event);

                if (set !== undefined) {
                  set.delete(queue);

                  if (set.size === 0) {
                    eventSubscribers.delete(event);
                  }
                }

                const current = subscriptionRefCounts.get(subKey) ?? 0;

                if (current <= 1) {
                  subscriptionRefCounts.delete(subKey);

                  if (current === 1 && event !== "READY" && Option.isNone(closedError)) {
                    const frame: ActivityWireFrame =
                      args !== undefined
                        ? { cmd: "UNSUBSCRIBE", evt: event, args, nonce: nextNonce() }
                        : { cmd: "UNSUBSCRIBE", evt: event, nonce: nextNonce() };

                    target.postMessage([ActivityOpcode.Frame, frame], targetOrigin);
                  }
                } else {
                  subscriptionRefCounts.set(subKey, current - 1);
                }

                Queue.endUnsafe(queue);
              }),
          );

          return Stream.fromQueue(queue);
        }),
      );

    const close: ActivityTransportService["close"] = (
      code = RpcCloseCode.CloseNormal,
      message = "Activity closed",
    ) =>
      Effect.sync(() => {
        host.removeEventListener("message", handleMessage);
        const nonce = nextNonce();
        target.postMessage([ActivityOpcode.Close, { code, message, nonce }], targetOrigin);
        failAllPending(new ActivityCloseError({ code, message }));
      });

    if (options.waitForReady === true) {
      yield* ready;
    }

    return {
      context,
      ready,
      send,
      subscribe,
      close,
    };
  });

const DEFAULT_TEST_CONTEXT: ActivityContext = {
  clientId: ActivityClientId("100000000000000000"),
  frameId: "frame-test-1",
  instanceId: "instance-test-1",
  platform: "desktop",
  guildId: Option.some(ActivityGuildId("200000000000000000")),
  channelId: Option.some(ActivityChannelId("300000000000000000")),
  customId: Option.none(),
  referrerId: Option.none(),
  locationId: Option.none(),
  mobileAppVersion: Option.none(),
};

const createMemorySubscribe = (
  subscribers: Map<string, Set<Queue.Queue<unknown, Cause.Done>>>,
  refCounts: Map<string, number>,
  sent: Array<ActivitySentCommand>,
): ActivityTransportService["subscribe"] => {
  return (event, args) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<unknown, Cause.Done>();
        const subKey = subscriptionKey(event, args);

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            let set = subscribers.get(event);

            if (set === undefined) {
              set = new Set();
              subscribers.set(event, set);
            }

            set.add(queue);

            const prevCount = refCounts.get(subKey) ?? 0;
            refCounts.set(subKey, prevCount + 1);

            if (prevCount === 0) {
              sent.push({ cmd: "SUBSCRIBE", args: { evt: event, ...args } });
            }
          }),
          () =>
            Effect.sync(() => {
              const set = subscribers.get(event);

              if (set !== undefined) {
                set.delete(queue);

                if (set.size === 0) {
                  subscribers.delete(event);
                }
              }

              const current = refCounts.get(subKey) ?? 0;

              if (current <= 1) {
                refCounts.delete(subKey);

                if (current === 1) {
                  sent.push({ cmd: "UNSUBSCRIBE", args: { evt: event, ...args } });
                }
              } else {
                refCounts.set(subKey, current - 1);
              }

              Queue.endUnsafe(queue);
            }),
        );

        return Stream.fromQueue(queue);
      }),
    );
};

export const memoryActivityTransport = (
  options?: ActivityTransportTestOptions,
): MemoryActivityTransportHandle => {
  const context: ActivityContext = {
    ...DEFAULT_TEST_CONTEXT,
    ...options?.context,
  };

  const sent: Array<ActivitySentCommand> = [];
  const subscribers = new Map<string, Set<Queue.Queue<unknown, Cause.Done>>>();
  const refCounts = new Map<string, number>();
  const handlers = options?.handlers ?? {};

  const service: ActivityTransportService = {
    context,
    ready:
      options?.readyError !== undefined
        ? Effect.fail(options.readyError)
        : Effect.succeed({
            context,
            config: Option.fromUndefinedOr(options?.readyConfig),
          }),
    send: (command, args) => {
      sent.push({ cmd: command, args });
      const handler = handlers[command];

      if (handler !== undefined) {
        return handler(args);
      }

      return Effect.fail(
        new ActivityRpcError({
          command,
          code: RpcErrorCode.InvalidCommand,
          message: `No test handler registered for command "${command}".`,
        }),
      );
    },
    subscribe: createMemorySubscribe(subscribers, refCounts, sent),
    close: (code = RpcCloseCode.CloseNormal, message = "Activity closed") =>
      Effect.sync(() => {
        sent.push({ cmd: "CLOSE", args: { code, message } });

        for (const [, queues] of subscribers) {
          for (const queue of queues) {
            Queue.endUnsafe(queue);
          }
        }

        subscribers.clear();
        refCounts.clear();
      }),
  };

  return {
    layer: Layer.succeed(ActivityTransport, service),
    emit: (event, data) =>
      Effect.sync(() => {
        const queues = subscribers.get(event);

        if (queues === undefined) {
          return;
        }

        for (const queue of queues) {
          Queue.offerUnsafe(queue, data);
        }
      }),
    sentCommands: () => sent,
    activeSubscriptions: () => new Set(subscribers.keys()),
  };
};

export const liveActivityTransport = (
  options: ActivityTransportLiveOptions,
): Layer.Layer<
  ActivityTransport,
  ActivityNotEmbeddedError | ActivityTimeoutError | ActivityCloseError
> => Layer.effect(ActivityTransport, buildLiveTransport(options));

export const testActivityTransport = (
  options?: ActivityTransportTestOptions,
): Layer.Layer<ActivityTransport> => memoryActivityTransport(options).layer;
