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
  Record as EffectRecord,
  Ref,
  Schedule,
  Schema,
  Semaphore,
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
  DEFAULT_REDACT_KEYS,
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

interface BufferedConfig {
  readonly maxBatchSize: number;
  readonly flushInterval: Duration.Duration;
  readonly maxQueueSize: number;
  readonly dropStrategy: AnalyticsDropStrategy;
}

interface ResolvedPluginConfig {
  readonly captureSet: HashSet.HashSet<AnalyticsInvocationKind>;
  readonly privacyMode: AnalyticsPrivacyMode;
  readonly buffered: BufferedConfig;
  readonly perRequestTimeoutMs: number;
  readonly shutdownTimeoutMs: number;
  readonly filter: Option.Option<AnalyticsFilter>;
}

interface RuntimeSinkState {
  mode: "PerRequest" | "Buffered";
  droppedCount: number;
  activeFlushQueue: Option.Option<Effect.Effect<void>>;
}

interface SinkRuntime {
  readonly config: ResolvedPluginConfig;
  readonly state: RuntimeSinkState;
  readonly queue: Queue.Queue<AnalyticsEnvelope>;
  readonly baseDriver: AnalyticsDriverService;
  readonly flushSemaphore: Semaphore.Semaphore;
  readonly reportError: (error: AnalyticsDriverError) => Effect.Effect<void>;
}

const resolveBufferedConfig = (strategy: AnalyticsFlushStrategy): BufferedConfig =>
  Match.value(strategy).pipe(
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

const resolvePerRequestTimeoutMs = (strategy: AnalyticsFlushStrategy): number =>
  Match.value(strategy).pipe(
    Match.tag("PerRequest", (cfg) => cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    Match.orElse(() => DEFAULT_TIMEOUT_MS),
  );

const resolveInitialMode = (strategy: AnalyticsFlushStrategy): "PerRequest" | "Buffered" =>
  Match.value(strategy).pipe(
    Match.tag("Buffered", () => "Buffered" as const),
    Match.orElse(() => "PerRequest" as const),
  );

const shouldAttachDaemon = (strategy: AnalyticsFlushStrategy): boolean =>
  Match.value(strategy).pipe(
    Match.tag("PerRequest", () => false),
    Match.orElse(() => true),
  );

const shouldCaptureEvent = (
  captureSet: HashSet.HashSet<AnalyticsInvocationKind>,
  event: TelemetryEvent,
): boolean =>
  Match.value(event).pipe(
    Match.tag("InteractionCompleted", (ev) => HashSet.has(captureSet, ev.kind)),
    Match.tag("CacheOperation", () => true),
    Match.tag("RateLimitChecked", () => true),
    Match.tag("TaskExecuted", () => true),
    Match.tag("Custom", () => true),
    Match.exhaustive,
  );

const resolveEventIds = (event: TelemetryEvent) =>
  Match.value(event).pipe(
    Match.tag("InteractionCompleted", (ev) => ({ userId: ev.userId, guildId: ev.guildId })),
    Match.tag("RateLimitChecked", (ev) => ({ userId: ev.userId, guildId: ev.guildId })),
    Match.tag("Custom", (ev) => ({ userId: ev.userId, guildId: ev.guildId })),
    Match.tag("CacheOperation", () => ({ userId: Option.none(), guildId: Option.none() })),
    Match.tag("TaskExecuted", () => ({ userId: Option.none(), guildId: Option.none() })),
    Match.exhaustive,
  );

const resolvePrivacyIdFlags = (mode: AnalyticsPrivacyMode) =>
  Match.value(mode).pipe(
    Match.tag("Anonymous", () => ({ keepUser: false, keepGuild: false })),
    Match.tag("Hashed", () => ({ keepUser: false, keepGuild: false })),
    Match.tag("Identified", (cfg) => ({
      keepUser: cfg.includeDistinctId,
      keepGuild: cfg.includeGuildId,
    })),
    Match.exhaustive,
  );

const redactEventIds = (mode: AnalyticsPrivacyMode, event: TelemetryEvent): TelemetryEvent => {
  const { keepUser, keepGuild } = resolvePrivacyIdFlags(mode);

  if (keepUser && keepGuild) {
    return event;
  }

  return Match.value(event).pipe(
    Match.tag("InteractionCompleted", (ev) =>
      TelemetryEvent.InteractionCompleted({
        ...ev,
        userId: keepUser ? ev.userId : Option.none(),
        guildId: keepGuild ? ev.guildId : Option.none(),
      }),
    ),
    Match.tag("RateLimitChecked", (ev) =>
      TelemetryEvent.RateLimitChecked({
        ...ev,
        userId: keepUser ? ev.userId : Option.none(),
        guildId: keepGuild ? ev.guildId : Option.none(),
      }),
    ),
    Match.tag("Custom", (ev) =>
      TelemetryEvent.Custom({
        ...ev,
        userId: keepUser ? ev.userId : Option.none(),
        guildId: keepGuild ? ev.guildId : Option.none(),
      }),
    ),
    Match.tag("CacheOperation", (ev) => ev),
    Match.tag("TaskExecuted", (ev) => ev),
    Match.exhaustive,
  );
};

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json);
const JsonArraySchema = Schema.Array(Schema.Json);
const isJsonRecord = Schema.is(JsonRecordSchema);
const isJsonArray = Schema.is(JsonArraySchema);

const redactJsonValue = (
  value: Schema.Json,
  redactedKeys: HashSet.HashSet<string>,
): Schema.Json => {
  if (isJsonArray(value)) {
    return value.map((item) => redactJsonValue(item, redactedKeys));
  }

  if (isJsonRecord(value)) {
    return redactJsonRecord(value, redactedKeys);
  }

  return value;
};

const redactJsonRecord = (
  record: typeof JsonRecordSchema.Type,
  redactedKeys: HashSet.HashSet<string>,
): typeof JsonRecordSchema.Type =>
  EffectRecord.map(record, (val, key) =>
    HashSet.has(redactedKeys, key.toLowerCase())
      ? "[REDACTED]"
      : redactJsonValue(val, redactedKeys),
  );

const makeDriverErrorReporter =
  <ErrR>(
    onDriverError: ((error: AnalyticsDriverError) => Effect.Effect<void, never, ErrR>) | undefined,
    errCtx: Context.Context<ErrR>,
  ) =>
  (error: AnalyticsDriverError): Effect.Effect<void> =>
    onDriverError !== undefined
      ? onDriverError(error).pipe(Effect.provide(errCtx))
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
  reportError: (error: AnalyticsDriverError) => Effect.Effect<void>,
): Effect.Effect<void> => {
  if (events.length === 0) {
    return Effect.void;
  }

  return Effect.gen(function* () {
    let attempt = 0;

    const attemptFlush: Effect.Effect<void, AnalyticsDriverError> = Effect.gen(function* () {
      attempt += 1;
      const flushedAt = yield* DateTime.now;

      const batch: AnalyticsBatch = {
        events,
        flushedAt,
        attempt,
      };

      yield* driver.flush(batch);
    });

    yield* attemptFlush.pipe(
      Effect.retry({
        schedule: Schedule.exponential(Duration.millis(DEFAULT_RETRY_BASE_DELAY_MS)),
        times: DEFAULT_MAX_RETRIES,
        while: (err) => err.retryable,
      }),
      Effect.catch(reportError),
    );
  });
};

const resolveActiveDriver = (
  baseDriver: AnalyticsDriverService,
): Effect.Effect<AnalyticsDriverService> =>
  Effect.serviceOption(AnalyticsDriver).pipe(Effect.map(Option.getOrElse(() => baseDriver)));

const flushQueuedBatch = (runtime: SinkRuntime): Effect.Effect<void> =>
  drainAllQueuedEvents(runtime);

const drainAllQueuedEvents = (runtime: SinkRuntime): Effect.Effect<void> =>
  runtime.flushSemaphore.withPermits(1)(
    Effect.gen(function* () {
      const allEvents = yield* Queue.clear(runtime.queue);

      if (allEvents.length === 0) {
        return;
      }

      const step = Number.isFinite(runtime.config.buffered.maxBatchSize)
        ? Math.max(1, Math.trunc(runtime.config.buffered.maxBatchSize))
        : 1;

      for (let i = 0; i < allEvents.length; i += step) {
        const slice = allEvents.slice(i, i + step);
        yield* flushBatchWithDriver(runtime.baseDriver, slice, runtime.reportError);
      }
    }),
  );

const readCurrentRunMetadata: Effect.Effect<AnalyticsMetadata> = Effect.serviceOption(
  CurrentTelemetryRun,
).pipe(
  Effect.flatMap((outer) =>
    Option.match(Option.flatten(outer), {
      onNone: () => Effect.succeed<AnalyticsMetadata>({}),
      onSome: (handle) => handle.snapshot.pipe(Effect.map((snap) => snap.metadata)),
    }),
  ),
);

const buildEnvelope = (
  config: ResolvedPluginConfig,
  event: TelemetryEvent,
): Effect.Effect<Option.Option<AnalyticsEnvelope>> =>
  Effect.gen(function* () {
    const disabled = yield* Effect.service(AnalyticsDisabled);

    if (disabled || !shouldCaptureEvent(config.captureSet, event)) {
      return Option.none();
    }

    const runMeta = yield* readCurrentRunMetadata;

    const ids = resolveEventIds(event);

    const identity = yield* resolveAnalyticsIdentity(config.privacyMode, ids.userId, ids.guildId);

    const traceId = yield* currentTraceId;

    const rawEnvelope: AnalyticsEnvelope = {
      id: globalThis.crypto.randomUUID(),
      timestamp: event.timestamp,
      identity,
      traceId,
      metadata: sanitizeAnalyticsMetadata(runMeta),
      event: redactEventIds(config.privacyMode, event),
    };

    if (Option.isNone(config.filter)) {
      return Option.some(rawEnvelope);
    }

    return config.filter.value(rawEnvelope);
  });

const enqueueEnvelope = (runtime: SinkRuntime, envelope: AnalyticsEnvelope): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (runtime.config.buffered.dropStrategy === "drop-oldest") {
      yield* Queue.offer(runtime.queue, envelope);

      return;
    }

    const offered = yield* Queue.offer(runtime.queue, envelope);

    if (!offered) {
      runtime.state.droppedCount += 1;
      yield* Effect.logWarning("Analytics queue full; dropped event").pipe(
        Effect.annotateLogs({
          dropped_count: runtime.state.droppedCount,
          max_queue_size: runtime.config.buffered.maxQueueSize,
        }),
      );
    }
  });

const flushBufferRef = (
  runtime: SinkRuntime,
  bufferRef: Ref.Ref<ReadonlyArray<AnalyticsEnvelope>>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const events = yield* Ref.getAndSet(bufferRef, []);

    if (events.length === 0) {
      return;
    }

    const driver = yield* resolveActiveDriver(runtime.baseDriver);
    yield* flushBatchWithDriver(driver, events, runtime.reportError).pipe(
      Effect.timeoutOption(Duration.millis(runtime.config.perRequestTimeoutMs)),
    );
  });

const makeTelemetrySinkService = (runtime: SinkRuntime): TelemetrySinkService => ({
  emit: (event) =>
    Effect.gen(function* () {
      const maybeEnvelope = yield* buildEnvelope(runtime.config, event);

      if (Option.isNone(maybeEnvelope)) {
        return;
      }

      const envelope = maybeEnvelope.value;

      if (runtime.state.mode === "Buffered") {
        yield* enqueueEnvelope(runtime, envelope);

        return;
      }

      const maybeBuffer = yield* Effect.service(CurrentInvocationBufferRef);

      if (Option.isSome(maybeBuffer)) {
        yield* Ref.update(maybeBuffer.value, (items) => [...items, envelope]);

        return;
      }

      const driver = yield* resolveActiveDriver(runtime.baseDriver);
      yield* flushBatchWithDriver(driver, [envelope], runtime.reportError).pipe(
        Effect.timeoutOption(Duration.millis(runtime.config.perRequestTimeoutMs)),
        Effect.forkDetach,
        Effect.asVoid,
      );
    }),

  withInvocationBuffer: (run) =>
    Effect.gen(function* () {
      if (runtime.state.mode === "Buffered") {
        return yield* run({ flush: Effect.void, hasPendingFlush: false });
      }

      const bufferRef = yield* Ref.make<ReadonlyArray<AnalyticsEnvelope>>([]);
      const driver = yield* resolveActiveDriver(runtime.baseDriver);

      const flush: Effect.Effect<void> = flushBufferRef(runtime, bufferRef).pipe(
        Effect.provideService(AnalyticsDriver, driver),
      );

      return yield* run({ flush, hasPendingFlush: true }).pipe(
        Effect.provideService(CurrentInvocationBufferRef, Option.some(bufferRef)),
        Effect.onError(() => flush),
      );
    }),
});

const makeAnalyticsService = (
  sinkService: TelemetrySinkService,
  runtime: SinkRuntime,
): AnalyticsService => ({
  track: (definition, payload, trackOptions) =>
    Effect.gen(function* () {
      const encodedOption = yield* Schema.encodeEffect(definition.schema)(payload).pipe(
        Effect.asSome,
        Effect.catchCause((cause) =>
          Effect.logWarning("Analytics custom event encode failed; dropping event").pipe(
            Effect.annotateLogs({ event: definition.event, cause: String(cause) }),
            Effect.as(Option.none()),
          ),
        ),
      );

      if (Option.isNone(encodedOption)) {
        return;
      }

      const timestamp = yield* DateTime.now;

      const safePayload = isJsonRecord(encodedOption.value)
        ? redactJsonRecord(encodedOption.value, DEFAULT_REDACT_KEYS)
        : encodedOption.value;

      yield* sinkService.emit(
        TelemetryEvent.Custom({
          event: definition.event,
          pluginId: definition.pluginId,
          suffix: definition.suffix,
          payload: safePayload,
          guildId: trackOptions?.guildId ?? Option.none(),
          userId: trackOptions?.userId ?? Option.none(),
          timestamp,
        }),
      );
    }),

  flush: Effect.gen(function* () {
    if (runtime.state.mode === "Buffered") {
      yield* drainAllQueuedEvents(runtime);

      return;
    }

    const maybeBuffer = yield* Effect.service(CurrentInvocationBufferRef);

    if (Option.isSome(maybeBuffer)) {
      yield* flushBufferRef(runtime, maybeBuffer.value);
    }
  }),
});

const makePluginLayer = <DriverR, ErrR>(
  options: AnalyticsPluginOptions<DriverR, ErrR>,
  config: ResolvedPluginConfig,
  state: RuntimeSinkState,
): Layer.Layer<Analytics | TelemetrySink, never, DriverR | ErrR> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const baseDriverCtx = yield* Layer.build(options.driver);
      const baseDriver = Context.get(baseDriverCtx, AnalyticsDriver);
      const errCtx = yield* Effect.context<ErrR>();

      const queue =
        config.buffered.dropStrategy === "drop-oldest"
          ? yield* Queue.sliding<AnalyticsEnvelope>(config.buffered.maxQueueSize)
          : yield* Queue.dropping<AnalyticsEnvelope>(config.buffered.maxQueueSize);

      const runtime: SinkRuntime = {
        config,
        state,
        queue,
        baseDriver,
        flushSemaphore: Semaphore.makeUnsafe(1),
        reportError: makeDriverErrorReporter(options.onDriverError, errCtx),
      };

      state.activeFlushQueue = Option.some(flushQueuedBatch(runtime));

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* drainAllQueuedEvents(runtime).pipe(
            Effect.timeoutOption(Duration.millis(config.shutdownTimeoutMs)),
          );

          if (baseDriver.shutdown !== undefined) {
            yield* baseDriver.shutdown.pipe(
              Effect.catch(runtime.reportError),
              Effect.timeoutOption(Duration.millis(config.shutdownTimeoutMs)),
            );
          }
        }),
      );

      const sinkService = makeTelemetrySinkService(runtime);
      const analyticsService = makeAnalyticsService(sinkService, runtime);

      return Context.make(Analytics, analyticsService).pipe(
        Context.add(TelemetrySink, sinkService),
      );
    }),
  );

const makeFlusherDaemon = (
  state: RuntimeSinkState,
  flushInterval: Duration.Duration,
): PluginDaemon => ({
  name: "conducord/analytics-flusher",
  startAfter: "boot",
  run: Effect.gen(function* () {
    state.mode = "Buffered";

    const tick = Effect.gen(function* () {
      if (Option.isSome(state.activeFlushQueue)) {
        yield* state.activeFlushQueue.value;
      }
    });

    yield* tick.pipe(
      Effect.repeat(Schedule.spaced(flushInterval)),
      Effect.catchCause((cause) => Effect.logWarning("Analytics flusher daemon error", cause)),
    );
  }),
});

const make = <DriverR = never, ErrR = never>(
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
  const flushStrategy = options.flush ?? AnalyticsFlushStrategy.Auto();
  const buffered = resolveBufferedConfig(flushStrategy);

  const config: ResolvedPluginConfig = {
    captureSet: HashSet.fromIterable(options.capture ?? DEFAULT_CAPTURE_KINDS),
    privacyMode: options.privacy ?? AnalyticsPrivacyMode.Anonymous(),
    buffered,
    perRequestTimeoutMs: resolvePerRequestTimeoutMs(flushStrategy),
    shutdownTimeoutMs: options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
    filter: Option.fromUndefinedOr(options.filter),
  };

  const state: RuntimeSinkState = {
    mode: resolveInitialMode(flushStrategy),
    droppedCount: 0,
    activeFlushQueue: Option.none(),
  };

  const daemons: ReadonlyArray<PluginDaemon> = shouldAttachDaemon(flushStrategy)
    ? [makeFlusherDaemon(state, buffered.flushInterval)]
    : [];

  return Plugin.make({
    name: "conducord/analytics",
    layer: makePluginLayer(options, config, state),
    daemons,
  });
};

export const AnalyticsPlugin = {
  make,
} as const;
