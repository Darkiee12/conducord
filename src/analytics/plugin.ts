import {
  Context,
  Data,
  DateTime,
  Duration,
  Effect,
  HashSet,
  Layer,
  Match,
  Option,
  Queue,
  Ref,
  Schedule,
  Schema,
} from "effect";
import {
  AnalyticsDriver,
  type AnalyticsBatch,
  type AnalyticsDriverError,
  type AnalyticsDriverService,
} from "#analytics/driver";
import {
  AnalyticsInvocationKind,
  type AnalyticsEnvelope,
  type AnalyticsMetadata,
} from "#analytics/events";
import {
  Analytics,
  AnalyticsDisabled,
  AnalyticsPrivacyMode,
  resolveAnalyticsIdentity,
  sanitizeAnalyticsMetadata,
  type AnalyticsFilter,
  type AnalyticsService,
} from "#analytics/service";
import { Plugin, type PluginDaemon, type PluginDefinition } from "#bot/plugin";
import {
  CurrentTelemetryRun,
  currentTraceId,
  TelemetryEvent,
  TelemetrySink,
  type TelemetrySinkService,
} from "#observability";

export const AnalyticsDropStrategy = Schema.Literals(["drop-newest", "drop-oldest"]);

export type AnalyticsDropStrategy = typeof AnalyticsDropStrategy.Type;

export type AnalyticsFlushStrategy = Data.TaggedEnum<{
  readonly Auto: {};
  readonly PerRequest: {
    readonly timeoutMs?: number;
  };
  readonly Buffered: {
    readonly maxBatchSize?: number;
    readonly flushInterval?: Duration.Duration;
    readonly maxQueueSize?: number;
    readonly dropStrategy?: AnalyticsDropStrategy;
  };
}>;

export const AnalyticsFlushStrategy = Data.taggedEnum<AnalyticsFlushStrategy>();

export interface AnalyticsPluginOptions<DriverR = never, ErrR = never> {
  readonly driver: Layer.Layer<AnalyticsDriver, never, DriverR>;
  readonly capture?: ReadonlyArray<AnalyticsInvocationKind>;
  readonly privacy?: AnalyticsPrivacyMode;
  readonly flush?: AnalyticsFlushStrategy;
  readonly filter?: AnalyticsFilter;
  readonly shutdownTimeoutMs?: number;
  readonly onDriverError?: (error: AnalyticsDriverError) => Effect.Effect<void, never, ErrR>;
}

const DEFAULT_CAPTURE_KINDS: ReadonlyArray<AnalyticsInvocationKind> = [
  "slash",
  "user-menu",
  "message-menu",
  "component",
  "modal",
];

const DEFAULT_MAX_BATCH_SIZE = 100;
const DEFAULT_FLUSH_INTERVAL = Duration.seconds(5);
const DEFAULT_MAX_QUEUE_SIZE = 1_000;
const DEFAULT_DROP_STRATEGY: AnalyticsDropStrategy = "drop-newest";
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 200;

const CurrentInvocationBufferRef = Context.Reference<
  Option.Option<Ref.Ref<ReadonlyArray<AnalyticsEnvelope>>>
>("conducord/CurrentAnalyticsInvocationBuffer", {
  defaultValue: () => Option.none(),
});

interface RuntimeSinkState {
  mode: "PerRequest" | "Buffered";
  droppedCount: number;
}

export const AnalyticsPlugin = {
  make: <DriverR = never, ErrR = never>(
    options: AnalyticsPluginOptions<DriverR, ErrR>,
  ): PluginDefinition<
    "conducord/analytics",
    {
      readonly routeE: never;
      readonly routeR: never;
      readonly routeAckR: never;
      readonly routeAutoR: never;
      readonly provides: Analytics | TelemetrySink;
      readonly layerE: never;
      readonly layerR: DriverR | ErrR;
      readonly mwE: never;
      readonly mwR: never;
      readonly mwProvides: never;
      readonly preMwProvides: never;
      readonly autoMwProvides: never;
      readonly httpE: never;
      readonly httpR: never;
      readonly daemonE: never;
      readonly daemonR: never;
      readonly ingressR: never;
    }
  > => {
    const captureSet = HashSet.fromIterable(options.capture ?? DEFAULT_CAPTURE_KINDS);
    const privacyMode = options.privacy ?? AnalyticsPrivacyMode.Anonymous();
    const flushStrategy = options.flush ?? AnalyticsFlushStrategy.Auto();
    const shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;

    const bufferedConfig = Match.value(flushStrategy).pipe(
      Match.tag("Buffered", (cfg) => ({
        maxBatchSize: cfg.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE,
        flushInterval: cfg.flushInterval ?? DEFAULT_FLUSH_INTERVAL,
        maxQueueSize: cfg.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE,
        dropStrategy: cfg.dropStrategy ?? DEFAULT_DROP_STRATEGY,
      })),
      Match.orElse(() => ({
        maxBatchSize: DEFAULT_MAX_BATCH_SIZE,
        flushInterval: DEFAULT_FLUSH_INTERVAL,
        maxQueueSize: DEFAULT_MAX_QUEUE_SIZE,
        dropStrategy: DEFAULT_DROP_STRATEGY,
      })),
    );

    const perRequestTimeoutMs = Match.value(flushStrategy).pipe(
      Match.tag("PerRequest", (cfg) => cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      Match.orElse(() => DEFAULT_TIMEOUT_MS),
    );

    const initialMode: "PerRequest" | "Buffered" = Match.value(flushStrategy).pipe(
      Match.tag("Buffered", () => "Buffered" as const),
      Match.orElse(() => "PerRequest" as const),
    );

    const runtimeState: RuntimeSinkState = {
      mode: initialMode,
      droppedCount: 0,
    };

    const attachDaemon = Match.value(flushStrategy).pipe(
      Match.tag("PerRequest", () => false),
      Match.orElse(() => true),
    );

    let activeFlushQueue: Effect.Effect<void> | undefined;

    const makeLayer: Layer.Layer<Analytics | TelemetrySink, never, DriverR | ErrR> =
      Layer.effectContext(
        Effect.gen(function* () {
          const baseDriverCtx = yield* Layer.build(options.driver);
          const baseDriver = Context.get(baseDriverCtx, AnalyticsDriver);
          const errCtx = yield* Effect.context<ErrR>();

          const queue =
            bufferedConfig.dropStrategy === "drop-oldest"
              ? yield* Queue.sliding<AnalyticsEnvelope>(bufferedConfig.maxQueueSize)
              : yield* Queue.dropping<AnalyticsEnvelope>(bufferedConfig.maxQueueSize);

          const reportDriverError = (error: AnalyticsDriverError): Effect.Effect<void> =>
            options.onDriverError !== undefined
              ? options.onDriverError(error).pipe(Effect.provide(errCtx))
              : Effect.logWarning("Analytics driver operation failed").pipe(
                  Effect.annotateLogs({
                    driver: error.driver,
                    operation: error.operation,
                    reason: error.reason,
                    retryable: error.retryable,
                  }),
                );

          const flushBatchWithDriver = (
            driver: AnalyticsDriverService,
            events: ReadonlyArray<AnalyticsEnvelope>,
          ): Effect.Effect<void> => {
            if (events.length === 0) {
              return Effect.void;
            }

            return Effect.gen(function* () {
              let attempt = 0;

              const attemptFlush: Effect.Effect<void, AnalyticsDriverError> = Effect.gen(
                function* () {
                  attempt += 1;
                  const flushedAt = yield* DateTime.now;

                  const batch: AnalyticsBatch = {
                    events,
                    flushedAt,
                    attempt,
                  };

                  yield* driver.flush(batch);
                },
              );

              yield* attemptFlush.pipe(
                Effect.retry({
                  schedule: Schedule.exponential(Duration.millis(DEFAULT_RETRY_BASE_DELAY_MS)),
                  times: DEFAULT_MAX_RETRIES,
                  while: (err) => err.retryable,
                }),
                Effect.catch(reportDriverError),
              );
            });
          };

          const resolveActiveDriver: Effect.Effect<AnalyticsDriverService> = Effect.serviceOption(
            AnalyticsDriver,
          ).pipe(Effect.map(Option.getOrElse(() => baseDriver)));

          const flushQueuedEvents: Effect.Effect<void> = Effect.gen(function* () {
            const currentSize = yield* Queue.size(queue);

            if (currentSize === 0) {
              return;
            }

            const batchEvents = yield* Queue.takeBetween(
              queue,
              1,
              bufferedConfig.maxBatchSize,
            ).pipe(Effect.timeoutOption(Duration.millis(1)));

            if (Option.isNone(batchEvents) || batchEvents.value.length === 0) {
              return;
            }

            yield* flushBatchWithDriver(baseDriver, batchEvents.value);
          });

          const drainAllQueuedEvents: Effect.Effect<void> = Effect.gen(function* () {
            const allEvents = yield* Queue.clear(queue);

            if (allEvents.length === 0) {
              return;
            }

            for (let i = 0; i < allEvents.length; i += bufferedConfig.maxBatchSize) {
              const slice = allEvents.slice(i, i + bufferedConfig.maxBatchSize);
              yield* flushBatchWithDriver(baseDriver, slice);
            }
          });

          activeFlushQueue = flushQueuedEvents;

          yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
              yield* drainAllQueuedEvents.pipe(
                Effect.timeoutOption(Duration.millis(shutdownTimeoutMs)),
              );

              if (baseDriver.shutdown !== undefined) {
                yield* baseDriver.shutdown.pipe(
                  Effect.catch(reportDriverError),
                  Effect.timeoutOption(Duration.millis(shutdownTimeoutMs)),
                );
              }
            }),
          );

          const shouldCaptureEvent = (event: TelemetryEvent): boolean =>
            Match.value(event).pipe(
              Match.tag("InteractionCompleted", (ev) => HashSet.has(captureSet, ev.kind)),
              Match.tag("Custom", () => true),
              Match.exhaustive,
            );

          const buildEnvelope = (
            event: TelemetryEvent,
          ): Effect.Effect<Option.Option<AnalyticsEnvelope>> =>
            Effect.gen(function* () {
              const disabled = yield* Effect.service(AnalyticsDisabled);

              if (disabled || !shouldCaptureEvent(event)) {
                return Option.none();
              }

              const runMeta: AnalyticsMetadata = yield* Effect.serviceOption(
                CurrentTelemetryRun,
              ).pipe(
                Effect.flatMap((outer) =>
                  Option.match(Option.flatten(outer), {
                    onNone: () => Effect.succeed<AnalyticsMetadata>({}),
                    onSome: (handle) => handle.snapshot.pipe(Effect.map((snap) => snap.metadata)),
                  }),
                ),
              );

              const identity = yield* resolveAnalyticsIdentity(
                privacyMode,
                event.userId,
                event.guildId,
              );

              const traceId = yield* currentTraceId;

              const rawEnvelope: AnalyticsEnvelope = {
                id: globalThis.crypto.randomUUID(),
                timestamp: event.timestamp,
                identity,
                traceId,
                metadata: sanitizeAnalyticsMetadata(runMeta),
                event,
              };

              if (options.filter === undefined) {
                return Option.some(rawEnvelope);
              }

              return options.filter(rawEnvelope);
            });

          const enqueueEnvelope = (envelope: AnalyticsEnvelope): Effect.Effect<void> =>
            Effect.gen(function* () {
              if (bufferedConfig.dropStrategy === "drop-oldest") {
                yield* Queue.offer(queue, envelope);

                return;
              }

              const offered = yield* Queue.offer(queue, envelope);

              if (!offered) {
                runtimeState.droppedCount += 1;
                yield* Effect.logWarning("Analytics queue full; dropped event").pipe(
                  Effect.annotateLogs({
                    dropped_count: runtimeState.droppedCount,
                    max_queue_size: bufferedConfig.maxQueueSize,
                  }),
                );
              }
            });

          const flushBufferRef = (
            bufferRef: Ref.Ref<ReadonlyArray<AnalyticsEnvelope>>,
          ): Effect.Effect<void> =>
            Effect.gen(function* () {
              const events = yield* Ref.getAndSet(bufferRef, []);

              if (events.length === 0) {
                return;
              }

              const driver = yield* resolveActiveDriver;
              yield* flushBatchWithDriver(driver, events).pipe(
                Effect.timeoutOption(Duration.millis(perRequestTimeoutMs)),
              );
            });

          const sinkService: TelemetrySinkService = {
            emit: (event) =>
              Effect.gen(function* () {
                const maybeEnvelope = yield* buildEnvelope(event);

                if (Option.isNone(maybeEnvelope)) {
                  return;
                }

                const envelope = maybeEnvelope.value;

                if (runtimeState.mode === "Buffered") {
                  yield* enqueueEnvelope(envelope);

                  return;
                }

                const maybeBuffer = yield* Effect.service(CurrentInvocationBufferRef);

                if (Option.isSome(maybeBuffer)) {
                  yield* Ref.update(maybeBuffer.value, (items) => [...items, envelope]);

                  return;
                }

                const driver = yield* resolveActiveDriver;
                yield* flushBatchWithDriver(driver, [envelope]).pipe(
                  Effect.timeoutOption(Duration.millis(perRequestTimeoutMs)),
                  Effect.forkDetach,
                  Effect.asVoid,
                );
              }),

            withInvocationBuffer: (run) =>
              Effect.gen(function* () {
                if (runtimeState.mode === "Buffered") {
                  return yield* run({ flush: Effect.void, hasPendingFlush: false });
                }

                const bufferRef = yield* Ref.make<ReadonlyArray<AnalyticsEnvelope>>([]);
                const driver = yield* resolveActiveDriver;

                const flush: Effect.Effect<void> = flushBufferRef(bufferRef).pipe(
                  Effect.provideService(AnalyticsDriver, driver),
                );

                return yield* run({ flush, hasPendingFlush: true }).pipe(
                  Effect.provideService(CurrentInvocationBufferRef, Option.some(bufferRef)),
                  Effect.onError(() => flush),
                );
              }),
          };

          const analyticsService: AnalyticsService = {
            track: (definition, payload, trackOptions) =>
              Effect.gen(function* () {
                const encodedPayload = yield* Schema.encodeEffect(definition.schema)(payload).pipe(
                  Effect.orDie,
                );

                const timestamp = yield* DateTime.now;
                yield* sinkService.emit(
                  TelemetryEvent.Custom({
                    event: definition.event,
                    pluginId: definition.pluginId,
                    suffix: definition.suffix,
                    payload: encodedPayload,
                    guildId: trackOptions?.guildId ?? Option.none(),
                    userId: trackOptions?.userId ?? Option.none(),
                    timestamp,
                  }),
                );
              }),

            flush: drainAllQueuedEvents,
          };

          return Context.make(Analytics, analyticsService).pipe(
            Context.add(TelemetrySink, sinkService),
          );
        }),
      );

    const daemons: ReadonlyArray<PluginDaemon> = attachDaemon
      ? [
          {
            name: "conducord/analytics-flusher",
            startAfter: "boot",
            run: Effect.gen(function* () {
              runtimeState.mode = "Buffered";

              const loop = Effect.gen(function* () {
                if (activeFlushQueue !== undefined) {
                  yield* activeFlushQueue;
                }
              }).pipe(
                Effect.repeat(Schedule.spaced(bufferedConfig.flushInterval)),
                Effect.catchCause((cause) =>
                  Effect.logWarning("Analytics flusher daemon error", cause),
                ),
              );

              yield* loop;
            }),
          },
        ]
      : [];

    return Plugin.make({
      name: "conducord/analytics",
      layer: makeLayer,
      daemons,
    });
  },
} as const;
