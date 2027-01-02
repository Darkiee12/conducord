import {
  Clock,
  Context,
  DateTime,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Fiber,
  LogLevel,
  Option,
  Predicate,
  References,
  Schema,
} from "effect";
import {
  type CacheTelemetryOperation,
  type CacheTelemetryOutcome,
  TelemetryEvent,
  TelemetrySink,
  type TelemetrySinkService,
} from "#observability";
import { CacheCodecError, CacheStoreError } from "./errors.ts";
import {
  buildCacheKeyPrefix,
  CacheCircuitState,
  type CacheSetOptions,
  CacheStore,
  type CacheStoreService,
  deduplicateStrings,
  resolveTtlMs,
} from "./store.ts";
import {
  CacheStaleStrategy,
  formatSwrPayload,
  parseSwrPayload,
  ResolvedSwrConfig,
  resolveSwrConfig,
  resolveSwrFromMillis,
  SwrParseResult,
} from "./swr.ts";

export { CacheStaleStrategy };

export const CacheLookupSource = Schema.Literals(["hit", "stale-hit", "miss"]);

export type CacheLookupSource = typeof CacheLookupSource.Type;

export interface CacheLookupResult<A> {
  readonly value: A;
  readonly source: CacheLookupSource;
  readonly stale: boolean;
  readonly fromCache: boolean;
}

export type CacheTtl<A> = Duration.Input | ((value: A) => Duration.Input);

const INVALIDATION_CONCURRENCY = 4;
const EMPTY_TAGS: ReadonlyArray<string> = [];

export type CacheDecodeErrorPolicy =
  | "evict-and-reload"
  | "fail"
  | ((error: CacheCodecError) => Effect.Effect<void>);

type NonFailingDecodeErrorPolicy =
  | "evict-and-reload"
  | ((error: CacheCodecError) => Effect.Effect<void>);

interface CacheTelemetryState {
  outcome: CacheTelemetryOutcome;
}

interface CancellationFlag {
  cancelled: boolean;
}

type FlightError<ReadE> =
  | { readonly kind: "read"; readonly error: ReadE }
  | { readonly kind: "write"; readonly error: CacheStoreError | CacheCodecError };

interface InFlightEntry<A, ReadE> {
  readonly deferred: Deferred.Deferred<A, FlightError<ReadE>>;
  readonly fiber: Fiber.Fiber<void, never>;
  readonly tags: ReadonlyArray<string>;
  readonly cancellation: CancellationFlag;
  waiters: number;
}

interface RevalidatingEntry {
  readonly tags: ReadonlyArray<string>;
  cancelled: boolean;
}

const emitCacheTelemetryWithSink = (
  sink: TelemetrySinkService,
  cacheName: string,
  operation: CacheTelemetryOperation,
  outcome: CacheTelemetryOutcome,
  startedAtNanos: bigint,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const finishedAtNanos = yield* Clock.currentTimeNanos;
    const timestamp = yield* DateTime.now;
    const durationMs = Number(finishedAtNanos - startedAtNanos) / 1_000_000;

    yield* sink.emit(
      TelemetryEvent.CacheOperation({
        cacheName,
        operation,
        outcome,
        durationMs: durationMs >= 0 ? durationMs : 0,
        timestamp,
      }),
    );
  });

const emitCacheTelemetry = (
  cacheName: string,
  operation: CacheTelemetryOperation,
  outcome: CacheTelemetryOutcome,
  startedAtNanos: bigint,
  preResolvedSink?: Option.Option<TelemetrySinkService>,
): Effect.Effect<void> => {
  if (preResolvedSink !== undefined) {
    return Option.isSome(preResolvedSink)
      ? emitCacheTelemetryWithSink(
          preResolvedSink.value,
          cacheName,
          operation,
          outcome,
          startedAtNanos,
        )
      : Effect.void;
  }

  return Effect.flatMap(Effect.serviceOption(TelemetrySink), (maybeSink) =>
    Option.isSome(maybeSink)
      ? emitCacheTelemetryWithSink(maybeSink.value, cacheName, operation, outcome, startedAtNanos)
      : Effect.void,
  );
};

export interface ReadCacheDefinition<K, A, I, ReadE, ReadR> {
  readonly name: string;
  readonly version?: string;
  readonly key: (input: K) => string;
  readonly schema: Schema.Codec<A, I, never, never>;
  readonly ttl?: CacheTtl<A>;
  readonly staleTtl?: Duration.Input;
  readonly staleStrategy?: CacheStaleStrategy;
  readonly serveStaleOnError?: (error: ReadE) => boolean;
  readonly coalesce?: boolean;
  readonly fenceWrites?: boolean;
  readonly compareVersion?: (value: A) => number;
  readonly onDecodeError?: CacheDecodeErrorPolicy;
  readonly tags?: (input: K) => ReadonlyArray<string>;
  readonly read: (input: K) => Effect.Effect<A, ReadE, ReadR>;
}

export interface ReadWriteCacheDefinition<
  K,
  M,
  A,
  I,
  ReadE,
  MutateE,
  ReadR,
  MutateR,
> extends ReadCacheDefinition<K, A, I, ReadE, ReadR> {
  readonly mutate: (input: M) => Effect.Effect<A, MutateE, MutateR>;
  readonly mutationTags: (input: M) => ReadonlyArray<string>;
}

export interface ReadCache<K, A, ReadE, ReadR, ReadCacheE = never, InvalidateE = never> {
  readonly name: string;
  readonly get: (input: K) => Effect.Effect<A, ReadE | ReadCacheE, ReadR | CacheStore>;
  readonly getWithMeta: (
    input: K,
  ) => Effect.Effect<CacheLookupResult<A>, ReadE | ReadCacheE, ReadR | CacheStore>;
  readonly peek: (input: K) => Effect.Effect<Option.Option<A>, ReadCacheE, CacheStore>;
  readonly refresh: (input: K) => Effect.Effect<A, ReadE | ReadCacheE, ReadR | CacheStore>;
  readonly invalidate: (input: K) => Effect.Effect<void, InvalidateE, CacheStore>;
}

export interface ReadWriteCache<
  K,
  M,
  A,
  ReadE,
  MutateE,
  ReadR,
  MutateR,
  ReadCacheE = never,
  StoreOnlyE = never,
> extends ReadCache<K, A, ReadE, ReadR, ReadCacheE, StoreOnlyE> {
  readonly mutate: (input: M) => Effect.Effect<A, MutateE | StoreOnlyE, MutateR | CacheStore>;
}

interface InternalReadCacheHandle<K, A, ReadE, ReadR, ReadCacheE, InvalidateE> {
  readonly cache: ReadCache<K, A, ReadE, ReadR, ReadCacheE, InvalidateE>;
  readonly cancelByTags: (tags: ReadonlyArray<string>) => void;
}

const circuitState: Effect.Effect<CacheCircuitState, never, CacheStore> = Effect.flatMap(
  CacheStore,
  (store) => store.circuitState ?? Effect.succeed(CacheCircuitState.Closed()),
);

const isCircuitOpen: Effect.Effect<boolean, never, CacheStore> = Effect.map(
  circuitState,
  (state) => !CacheCircuitState.$is("Closed")(state),
);

const invalidateTag = (tag: string): Effect.Effect<void, CacheStoreError, CacheStore> =>
  Effect.gen(function* () {
    const startedAtNanos = yield* Clock.currentTimeNanos;
    const store = yield* CacheStore;

    return yield* store
      .invalidateTag(tag)
      .pipe(
        Effect.onExit((exit) =>
          emitCacheTelemetry(
            tag,
            "invalidate-tag",
            Exit.isSuccess(exit) ? "invalidated" : "invalidate-error",
            startedAtNanos,
          ),
        ),
      );
  });

const invalidateTags = (
  tags: ReadonlyArray<string>,
): Effect.Effect<void, CacheStoreError, CacheStore> => {
  const uniqueTags = deduplicateStrings(tags);

  if (uniqueTags.length === 0) {
    return Effect.void;
  }

  return Effect.gen(function* () {
    const store = yield* CacheStore;

    return yield* Effect.forEach(uniqueTags, (tag) => store.invalidateTag(tag), {
      concurrency: INVALIDATION_CONCURRENCY,
      discard: true,
    });
  });
};

const logCacheDebug = (
  message: string,
  cacheName: string,
  storageKey: string,
  outcome: "hit" | "miss",
): Effect.Effect<void> =>
  Effect.flatMap(Effect.service(References.MinimumLogLevel), (minLevel) =>
    LogLevel.isGreaterThanOrEqualTo("Debug", minLevel)
      ? Effect.logDebug(message).pipe(
          Effect.annotateLogs({
            "cache.name": cacheName,
            "cache.key": storageKey,
            "cache.outcome": outcome,
          }),
        )
      : Effect.void,
  );

const hasTagIntersection = (
  entryTags: ReadonlyArray<string>,
  targetTags: ReadonlySet<string>,
): boolean => {
  for (let i = 0; i < entryTags.length; i += 1) {
    const tag = entryTags[i];

    if (tag !== undefined && targetTags.has(tag)) {
      return true;
    }
  }

  return false;
};

function makeInternalReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
  strict: false,
): InternalReadCacheHandle<K, A, ReadE, ReadR, CacheCodecError, never>;
function makeInternalReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
  strict: true,
): InternalReadCacheHandle<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError>;
function makeInternalReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
  strict: boolean,
): InternalReadCacheHandle<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError> {
  const jsonSchema = Schema.fromJsonString(definition.schema);
  const decodeUnknownExit = Schema.decodeUnknownExit(definition.schema);
  const encode = Schema.encodeEffect(jsonSchema);

  const decodeJsonOption = (raw: string): Option.Option<A> => {
    try {
      const exit = decodeUnknownExit(JSON.parse(raw));

      return Exit.isSuccess(exit) ? Option.some(exit.value) : Option.none();
    } catch {
      return Option.none();
    }
  };

  const keyPrefix = buildCacheKeyPrefix(
    definition.name,
    Option.fromUndefinedOr(definition.version),
  );

  const dynamicTtlFn = Predicate.isFunction(definition.ttl) ? definition.ttl : undefined;
  const staticTtl = Predicate.isFunction(definition.ttl) ? undefined : definition.ttl;
  const hasStaleTtl = definition.staleTtl !== undefined;
  const staleTtlMs = resolveTtlMs(definition.staleTtl);

  const staticSwr =
    dynamicTtlFn === undefined ? resolveSwrConfig(staticTtl, definition.staleTtl) : undefined;

  const swrEnabled =
    staticSwr !== undefined
      ? ResolvedSwrConfig.$is("Enabled")(staticSwr)
      : hasStaleTtl && Option.isSome(staleTtlMs) && staleTtlMs.value > 0;

  const swrInvalid =
    staticSwr !== undefined
      ? ResolvedSwrConfig.$is("Invalid")(staticSwr)
      : hasStaleTtl && (Option.isNone(staleTtlMs) || staleTtlMs.value <= 0);

  const resolveSwrForWrite = (value: A): ResolvedSwrConfig => {
    if (staticSwr !== undefined) {
      return staticSwr;
    }

    const valueTtlMs = resolveTtlMs(dynamicTtlFn !== undefined ? dynamicTtlFn(value) : undefined);

    return resolveSwrFromMillis(valueTtlMs, staleTtlMs, hasStaleTtl);
  };

  const coalesce = definition.coalesce === true;
  const fenceWrites = definition.fenceWrites === true;
  const compareVersion = definition.compareVersion;

  const staleStrategy: CacheStaleStrategy =
    definition.staleStrategy ??
    (definition.serveStaleOnError !== undefined ? "revalidate-on-stale" : "swr");

  const decodeErrorPolicy = definition.onDecodeError;

  const failOnDecodeError =
    decodeErrorPolicy === "fail" || (strict && decodeErrorPolicy !== "evict-and-reload");

  const decodeErrorCallback = Predicate.isFunction(decodeErrorPolicy)
    ? decodeErrorPolicy
    : undefined;

  interface TrackedWriteEntry {
    readonly tags: ReadonlyArray<string>;
    readonly cancellation: CancellationFlag;
  }

  const inFlight = new Map<string, InFlightEntry<A, ReadE>>();
  const revalidating = new Map<string, RevalidatingEntry>();
  const activeWrites = new Map<string, Set<TrackedWriteEntry>>();
  let warnedInvalidSwr = false;

  const registerActiveWrite = (storageKey: string, tags: ReadonlyArray<string>) => {
    const entry: TrackedWriteEntry = { tags, cancellation: { cancelled: false } };
    let bucket = activeWrites.get(storageKey);

    if (bucket === undefined) {
      bucket = new Set();
      activeWrites.set(storageKey, bucket);
    }

    bucket.add(entry);

    return {
      entry,
      release: () => {
        const currentBucket = activeWrites.get(storageKey);

        if (currentBucket !== undefined) {
          currentBucket.delete(entry);

          if (currentBucket.size === 0) {
            activeWrites.delete(storageKey);
          }
        }
      },
    };
  };

  const cancelByKey = (storageKey: string): void => {
    const activeFlight = inFlight.get(storageKey);

    if (activeFlight !== undefined) {
      activeFlight.cancellation.cancelled = true;
      inFlight.delete(storageKey);
    }

    const activeReval = revalidating.get(storageKey);

    if (activeReval !== undefined) {
      activeReval.cancelled = true;
      revalidating.delete(storageKey);
    }

    const activeBucket = activeWrites.get(storageKey);

    if (activeBucket !== undefined) {
      for (const entry of activeBucket) {
        entry.cancellation.cancelled = true;
      }

      activeWrites.delete(storageKey);
    }
  };

  const cancelByTags = (tags: ReadonlyArray<string>): void => {
    if (
      tags.length === 0 ||
      (inFlight.size === 0 && revalidating.size === 0 && activeWrites.size === 0)
    ) {
      return;
    }

    const tagSet = new Set(tags);

    for (const [key, entry] of inFlight) {
      if (hasTagIntersection(entry.tags, tagSet)) {
        entry.cancellation.cancelled = true;
        inFlight.delete(key);
      }
    }

    for (const [key, entry] of revalidating) {
      if (hasTagIntersection(entry.tags, tagSet)) {
        entry.cancelled = true;
        revalidating.delete(key);
      }
    }

    for (const [key, bucket] of activeWrites) {
      for (const entry of bucket) {
        if (hasTagIntersection(entry.tags, tagSet)) {
          entry.cancellation.cancelled = true;
          bucket.delete(entry);
        }
      }

      if (bucket.size === 0) {
        activeWrites.delete(key);
      }
    }
  };

  type CapturedFenceState =
    | { readonly kind: "none" }
    | { readonly kind: "captured"; readonly expectedTagEpochs: Readonly<Record<string, string>> }
    | { readonly kind: "skip-write" };

  const captureFenceBeforeRead = (
    store: CacheStoreService,
    storageKey: string,
    tags: ReadonlyArray<string>,
    isStrict: boolean,
  ): Effect.Effect<CapturedFenceState, CacheStoreError> => {
    if (!fenceWrites || tags.length === 0) {
      return Effect.succeed({ kind: "none" });
    }

    if (store.captureFence === undefined) {
      const err = new CacheStoreError({
        operation: "captureFence",
        key: Option.some(storageKey),
        reason: "CacheStore does not support tag-epoch fencing (captureFence)",
      });

      if (isStrict) {
        return Effect.fail(err);
      }

      return Effect.logWarning(
        "CacheStore lacks captureFence; skipping fenced write-back to preserve safety",
      ).pipe(
        Effect.annotateLogs({
          "cache.name": definition.name,
          "cache.key": storageKey,
        }),
        Effect.as<CapturedFenceState>({ kind: "skip-write" }),
      );
    }

    const capture = store.captureFence(tags);

    if (isStrict) {
      return Effect.map(capture, (fence): CapturedFenceState => ({
        kind: "captured",
        expectedTagEpochs: fence.tagEpochs,
      }));
    }

    return capture.pipe(
      Effect.map((fence): CapturedFenceState => ({
        kind: "captured",
        expectedTagEpochs: fence.tagEpochs,
      })),
      Effect.catchTag("CacheStoreError", (error) =>
        Effect.logWarning("Cache fence capture failed; returning fresh value without caching").pipe(
          Effect.annotateLogs({
            "cache.name": definition.name,
            "cache.key": storageKey,
            "cache.reason": error.reason,
          }),
          Effect.as<CapturedFenceState>({ kind: "skip-write" }),
        ),
      ),
    );
  };

  const commitWrite = (
    store: CacheStoreService,
    storageKey: string,
    storedPayload: string,
    value: A,
    setOptions: CacheSetOptions,
  ): Effect.Effect<void, CacheStoreError> => {
    if (compareVersion === undefined) {
      return store.set(storageKey, storedPayload, setOptions);
    }

    if (store.setIfNewer === undefined) {
      return Effect.fail(
        new CacheStoreError({
          operation: "setIfNewer",
          key: Option.some(storageKey),
          reason: "CacheStore does not support version-fenced writes (setIfNewer)",
        }),
      );
    }

    const version = compareVersion(value);

    if (!Number.isFinite(version)) {
      return Effect.fail(
        new CacheStoreError({
          operation: "setIfNewer",
          key: Option.some(storageKey),
          reason: "compareVersion returned a non-finite number",
        }),
      );
    }

    return store.setIfNewer(storageKey, storedPayload, version, setOptions).pipe(Effect.asVoid);
  };

  const writeBackNonStrict = (
    store: CacheStoreService,
    storageKey: string,
    tags: ReadonlyArray<string>,
    value: A,
    telemetryState: CacheTelemetryState,
    isCancelled: () => boolean,
    fenceState: CapturedFenceState,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (isCancelled() || fenceState.kind === "skip-write") {
        return;
      }

      const encodedOption = yield* encode(value).pipe(
        Effect.asSome,
        Effect.catch(() => {
          if (telemetryState.outcome === "miss") {
            telemetryState.outcome = "encode-error";
          }

          return Effect.logWarning(
            "Cache encode failed; returning fresh value without caching",
          ).pipe(
            Effect.annotateLogs({
              "cache.name": definition.name,
              "cache.key": storageKey,
              "cache.outcome": "encode_error",
            }),
            Effect.as(Option.none<string>()),
          );
        }),
      );

      if (Option.isNone(encodedOption) || isCancelled()) {
        return;
      }

      const swr = resolveSwrForWrite(value);
      const storedPayload = yield* formatSwrPayload(swr, encodedOption.value);

      if (isCancelled()) {
        return;
      }

      const setOptions: CacheSetOptions =
        fenceState.kind === "captured"
          ? {
              ttlMs: swr.storageTtlMs,
              tags,
              expectedTagEpochs: fenceState.expectedTagEpochs,
            }
          : { ttlMs: swr.storageTtlMs, tags };

      yield* commitWrite(store, storageKey, storedPayload, value, setOptions).pipe(
        Effect.catchTag("CacheStoreError", (error) => {
          if (telemetryState.outcome === "miss") {
            telemetryState.outcome = "write-error";
          }

          return Effect.logWarning("Cache write failed; returning fresh value").pipe(
            Effect.annotateLogs({
              "cache.name": definition.name,
              "cache.key": storageKey,
              "cache.outcome": "write_error",
              "cache.reason": error.reason,
            }),
          );
        }),
      );
    });

  const writeBackStrict = (
    store: CacheStoreService,
    storageKey: string,
    tags: ReadonlyArray<string>,
    value: A,
    startedAtNanos: bigint,
    isCancelled: () => boolean,
    fenceState: CapturedFenceState,
  ): Effect.Effect<void, CacheStoreError | CacheCodecError> =>
    Effect.gen(function* () {
      if (isCancelled() || fenceState.kind === "skip-write") {
        return;
      }

      const encoded = yield* encode(value).pipe(
        Effect.mapError(
          () =>
            new CacheCodecError({
              cacheName: definition.name,
              key: storageKey,
              direction: "encode",
              reason: "Schema encode failed",
            }),
        ),
        Effect.tapError(() =>
          emitCacheTelemetry(definition.name, "get", "encode-error", startedAtNanos),
        ),
      );

      if (isCancelled()) {
        return;
      }

      const swr = resolveSwrForWrite(value);
      const storedPayload = yield* formatSwrPayload(swr, encoded);

      if (isCancelled()) {
        return;
      }

      const setOptions: CacheSetOptions =
        fenceState.kind === "captured"
          ? {
              ttlMs: swr.storageTtlMs,
              tags,
              expectedTagEpochs: fenceState.expectedTagEpochs,
            }
          : { ttlMs: swr.storageTtlMs, tags };

      yield* commitWrite(store, storageKey, storedPayload, value, setOptions).pipe(
        Effect.tapError(() =>
          emitCacheTelemetry(definition.name, "get", "write-error", startedAtNanos),
        ),
      );
    });

  const runCoalesced = (
    storageKey: string,
    tags: ReadonlyArray<string>,
    loader: (isCancelled: () => boolean) => Effect.Effect<A, FlightError<ReadE>, ReadR>,
  ): Effect.Effect<A, FlightError<ReadE>, ReadR> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const existing = inFlight.get(storageKey);
        let entry: InFlightEntry<A, ReadE>;

        if (existing !== undefined) {
          existing.waiters += 1;
          entry = existing;
        } else {
          const deferred = yield* Deferred.make<A, FlightError<ReadE>>();
          const cancellation: CancellationFlag = { cancelled: false };

          const fiber = yield* loader(() => cancellation.cancelled).pipe(
            Effect.onExit((exit) =>
              Effect.suspend(() => {
                if (inFlight.get(storageKey)?.deferred === deferred) {
                  inFlight.delete(storageKey);
                }

                return Deferred.done(deferred, exit).pipe(Effect.asVoid);
              }),
            ),
            Effect.ignoreCause,
            Effect.forkDetach,
          );

          entry = {
            deferred,
            fiber,
            tags,
            cancellation,
            waiters: 1,
          };

          inFlight.set(storageKey, entry);
        }

        return yield* restore(Deferred.await(entry.deferred)).pipe(
          Effect.onInterrupt(() =>
            Effect.uninterruptible(
              Effect.suspend(() => {
                entry.waiters = Math.max(0, entry.waiters - 1);

                if (entry.waiters === 0) {
                  if (inFlight.get(storageKey) === entry) {
                    inFlight.delete(storageKey);
                  }

                  return Effect.forkDetach(Fiber.interrupt(entry.fiber)).pipe(Effect.asVoid);
                }

                return Effect.void;
              }),
            ),
          ),
        );
      }),
    );

  const triggerBackgroundRevalidate = (
    store: CacheStoreService,
    storageKey: string,
    input: K,
    tags: ReadonlyArray<string>,
  ): Effect.Effect<void, never, ReadR> =>
    Effect.suspend(() => {
      if (revalidating.has(storageKey) || inFlight.has(storageKey)) {
        return Effect.void;
      }

      const entry: RevalidatingEntry = { tags, cancelled: false };
      const isCancelled = (): boolean => entry.cancelled;
      revalidating.set(storageKey, entry);

      const refreshEffect = Effect.gen(function* () {
        const fenceState = yield* captureFenceBeforeRead(store, storageKey, tags, false);
        const freshValue = yield* definition.read(input);

        if (isCancelled() || fenceState.kind === "skip-write") {
          return;
        }

        const encoded = yield* encode(freshValue);

        if (isCancelled()) {
          return;
        }

        const swr = resolveSwrForWrite(freshValue);
        const storedPayload = yield* formatSwrPayload(swr, encoded);

        if (isCancelled()) {
          return;
        }

        const setOptions: CacheSetOptions =
          fenceState.kind === "captured"
            ? {
                ttlMs: swr.storageTtlMs,
                tags,
                expectedTagEpochs: fenceState.expectedTagEpochs,
              }
            : { ttlMs: swr.storageTtlMs, tags };

        yield* commitWrite(store, storageKey, storedPayload, freshValue, setOptions);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Cache SWR background refresh failed").pipe(
            Effect.annotateLogs({
              "cache.name": definition.name,
              "cache.key": storageKey,
              "cache.reason": String(cause),
            }),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (revalidating.get(storageKey) === entry) {
              revalidating.delete(storageKey);
            }
          }),
        ),
      );

      return Effect.forkDetach(refreshEffect).pipe(Effect.asVoid);
    });

  const handleDecodeFailure = (
    store: CacheStoreService,
    storageKey: string,
    reason: string,
    startedAtNanos: bigint,
    telemetryState: CacheTelemetryState,
  ): Effect.Effect<Option.Option<A>, CacheCodecError> =>
    Effect.gen(function* () {
      const codecError = new CacheCodecError({
        cacheName: definition.name,
        key: storageKey,
        direction: "decode",
        reason,
      });

      if (decodeErrorCallback !== undefined) {
        yield* Effect.suspend(() => decodeErrorCallback(codecError)).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Cache onDecodeError callback failed").pipe(
              Effect.annotateLogs({
                "cache.name": definition.name,
                "cache.key": storageKey,
                "cache.reason": String(cause),
              }),
            ),
          ),
        );
      }

      if (failOnDecodeError) {
        yield* emitCacheTelemetry(definition.name, "get", "decode-miss", startedAtNanos);

        return yield* codecError;
      }

      telemetryState.outcome = "decode-miss";

      yield* Effect.logWarning("Cache decode failed; discarding corrupt entry").pipe(
        Effect.annotateLogs({
          "cache.name": definition.name,
          "cache.key": storageKey,
          "cache.outcome": "decode_miss",
        }),
      );

      yield* store.delete(storageKey).pipe(Effect.ignore);

      return Option.none<A>();
    });

  const recordHitObservability = (
    debugLogging: boolean,
    maybeSink: Option.Option<TelemetrySinkService>,
    storageKey: string,
    startedAtNanos: bigint,
  ): Effect.Effect<void> => {
    if (!debugLogging && Option.isNone(maybeSink)) {
      return Effect.void;
    }

    const debugEff = debugLogging
      ? logCacheDebug("Cache hit", definition.name, storageKey, "hit")
      : Effect.void;

    if (Option.isNone(maybeSink)) {
      return debugEff;
    }

    const telemetryEff = emitCacheTelemetryWithSink(
      maybeSink.value,
      definition.name,
      "get",
      "hit",
      startedAtNanos,
    );

    return debugLogging ? Effect.andThen(debugEff, telemetryEff) : telemetryEff;
  };

  const readCachedRaw = (
    store: CacheStoreService,
    storageKey: string,
    startedAtNanos: bigint,
    maybeSink: Option.Option<TelemetrySinkService>,
    telemetryState: CacheTelemetryState,
  ): Effect.Effect<Option.Option<string>, CacheStoreError> =>
    strict
      ? store
          .get(storageKey)
          .pipe(
            Effect.tapError(() =>
              emitCacheTelemetry(definition.name, "get", "store-error", startedAtNanos, maybeSink),
            ),
          )
      : store.get(storageKey).pipe(
          Effect.catchTag("CacheStoreError", (error) => {
            telemetryState.outcome = "store-error";

            return Effect.logWarning("Cache read failed; falling back to source").pipe(
              Effect.annotateLogs({
                "cache.name": definition.name,
                "cache.key": storageKey,
                "cache.outcome": "store_error",
                "cache.reason": error.reason,
              }),
              Effect.as(Option.none<string>()),
            );
          }),
        );

  const getWithMeta = (
    input: K,
  ): Effect.Effect<
    CacheLookupResult<A>,
    ReadE | CacheStoreError | CacheCodecError,
    ReadR | CacheStore
  > =>
    Effect.gen(function* () {
      if (swrInvalid && !warnedInvalidSwr) {
        warnedInvalidSwr = true;
        yield* Effect.logWarning(
          "Cache staleTtl requires a finite positive ttl and staleTtl; SWR disabled",
        ).pipe(Effect.annotateLogs({ "cache.name": definition.name }));
      }

      const ctx = yield* Effect.context<CacheStore>();
      const maybeSink = Context.getOption(ctx, TelemetrySink);
      const startedAtNanos = Option.isSome(maybeSink) ? yield* Clock.currentTimeNanos : 0n;
      const store = Context.get(ctx, CacheStore);

      const debugLogging = LogLevel.isGreaterThanOrEqualTo(
        "Debug",
        Context.get(ctx, References.MinimumLogLevel),
      );

      const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;
      const telemetryState: CacheTelemetryState = { outcome: "miss" };

      const cachedOption = yield* readCachedRaw(
        store,
        storageKey,
        startedAtNanos,
        maybeSink,
        telemetryState,
      );

      if (!swrEnabled && Option.isSome(cachedOption)) {
        const decodedHit = decodeJsonOption(cachedOption.value);

        if (Option.isSome(decodedHit)) {
          yield* recordHitObservability(debugLogging, maybeSink, storageKey, startedAtNanos);

          return {
            value: decodedHit.value,
            source: "hit",
            stale: false,
            fromCache: true,
          };
        }

        yield* handleDecodeFailure(
          store,
          storageKey,
          "Schema decode failed",
          startedAtNanos,
          telemetryState,
        );
      }

      const tags = definition.tags !== undefined ? definition.tags(input) : EMPTY_TAGS;
      let staleValueOption: Option.Option<A> = Option.none();

      if (swrEnabled && Option.isSome(cachedOption)) {
        const parsed = parseSwrPayload(cachedOption.value);

        if (SwrParseResult.$is("Malformed")(parsed)) {
          yield* handleDecodeFailure(
            store,
            storageKey,
            "Malformed SWR cache envelope",
            startedAtNanos,
            telemetryState,
          );
        } else {
          const decodedHit = decodeJsonOption(parsed.data);

          const decodedOption = Option.isSome(decodedHit)
            ? decodedHit
            : yield* handleDecodeFailure(
                store,
                storageKey,
                "Schema decode failed",
                startedAtNanos,
                telemetryState,
              );

          if (Option.isSome(decodedOption) && !SwrParseResult.$is("Envelope")(parsed)) {
            yield* recordHitObservability(debugLogging, maybeSink, storageKey, startedAtNanos);

            return {
              value: decodedOption.value,
              source: "hit",
              stale: false,
              fromCache: true,
            };
          }

          if (Option.isSome(decodedOption) && SwrParseResult.$is("Envelope")(parsed)) {
            const now = yield* Clock.currentTimeMillis;

            if (now < parsed.freshUntil) {
              yield* recordHitObservability(debugLogging, maybeSink, storageKey, startedAtNanos);

              return {
                value: decodedOption.value,
                source: "hit",
                stale: false,
                fromCache: true,
              };
            }

            if (staleStrategy === "swr") {
              yield* recordHitObservability(debugLogging, maybeSink, storageKey, startedAtNanos);
              yield* triggerBackgroundRevalidate(store, storageKey, input, tags);

              return {
                value: decodedOption.value,
                source: "stale-hit",
                stale: true,
                fromCache: true,
              };
            }

            staleValueOption = decodedOption;
          }
        }
      } else if (telemetryState.outcome === "miss") {
        yield* logCacheDebug("Cache miss", definition.name, storageKey, "miss");
      }

      const readAndWrite = (
        isCancelled: () => boolean,
      ): Effect.Effect<A, FlightError<ReadE>, ReadR> =>
        Effect.gen(function* () {
          const fenceState = yield* captureFenceBeforeRead(store, storageKey, tags, strict).pipe(
            Effect.mapError((error): FlightError<ReadE> => ({ kind: "write", error })),
          );

          const freshValue = yield* definition
            .read(input)
            .pipe(Effect.mapError((error): FlightError<ReadE> => ({ kind: "read", error })));

          if (strict) {
            yield* writeBackStrict(
              store,
              storageKey,
              tags,
              freshValue,
              startedAtNanos,
              isCancelled,
              fenceState,
            ).pipe(Effect.mapError((error): FlightError<ReadE> => ({ kind: "write", error })));
          } else {
            yield* writeBackNonStrict(
              store,
              storageKey,
              tags,
              freshValue,
              telemetryState,
              isCancelled,
              fenceState,
            );
          }

          return freshValue;
        });

      const flightEffect = coalesce
        ? runCoalesced(storageKey, tags, readAndWrite)
        : Effect.suspend(() => {
            const tracked = registerActiveWrite(storageKey, tags);

            return readAndWrite(() => tracked.entry.cancellation.cancelled).pipe(
              Effect.ensuring(Effect.sync(tracked.release)),
            );
          });

      const lookupResult = yield* flightEffect.pipe(
        Effect.map((value): CacheLookupResult<A> => ({
          value,
          source: "miss",
          stale: false,
          fromCache: false,
        })),
        Effect.catch(
          (
            flightError,
          ): Effect.Effect<CacheLookupResult<A>, ReadE | CacheStoreError | CacheCodecError> => {
            if (
              flightError.kind === "read" &&
              Option.isSome(staleValueOption) &&
              (definition.serveStaleOnError === undefined ||
                definition.serveStaleOnError(flightError.error))
            ) {
              telemetryState.outcome = "hit";

              return Effect.succeed({
                value: staleValueOption.value,
                source: "stale-hit",
                stale: true,
                fromCache: true,
              });
            }

            return Effect.fail(flightError.error);
          },
        ),
      );

      yield* emitCacheTelemetry(definition.name, "get", telemetryState.outcome, startedAtNanos);

      return lookupResult;
    });

  const peek = (
    input: K,
  ): Effect.Effect<Option.Option<A>, CacheStoreError | CacheCodecError, CacheStore> =>
    Effect.gen(function* () {
      const startedAtNanos = yield* Clock.currentTimeNanos;
      const store = yield* CacheStore;
      const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;
      const telemetryState: CacheTelemetryState = { outcome: "miss" };

      const cachedOption = strict
        ? yield* store
            .get(storageKey)
            .pipe(
              Effect.tapError(() =>
                emitCacheTelemetry(definition.name, "get", "store-error", startedAtNanos),
              ),
            )
        : yield* store.get(storageKey).pipe(
            Effect.catchTag("CacheStoreError", (error) => {
              telemetryState.outcome = "store-error";

              return Effect.logWarning("Cache peek failed; returning None").pipe(
                Effect.annotateLogs({
                  "cache.name": definition.name,
                  "cache.key": storageKey,
                  "cache.outcome": "store_error",
                  "cache.reason": error.reason,
                }),
                Effect.as(Option.none<string>()),
              );
            }),
          );

      if (Option.isNone(cachedOption)) {
        yield* emitCacheTelemetry(definition.name, "get", telemetryState.outcome, startedAtNanos);

        return Option.none<A>();
      }

      const parsed = swrEnabled
        ? parseSwrPayload(cachedOption.value)
        : SwrParseResult.Legacy({ data: cachedOption.value });

      if (SwrParseResult.$is("Malformed")(parsed)) {
        yield* handleDecodeFailure(
          store,
          storageKey,
          "Malformed SWR cache envelope",
          startedAtNanos,
          telemetryState,
        );
        yield* emitCacheTelemetry(definition.name, "get", telemetryState.outcome, startedAtNanos);

        return Option.none<A>();
      }

      const decodedHit = decodeJsonOption(parsed.data);

      const decodedOption = Option.isSome(decodedHit)
        ? decodedHit
        : yield* handleDecodeFailure(
            store,
            storageKey,
            "Schema decode failed",
            startedAtNanos,
            telemetryState,
          );

      yield* emitCacheTelemetry(
        definition.name,
        "get",
        Option.isSome(decodedOption) ? "hit" : telemetryState.outcome,
        startedAtNanos,
      );

      return decodedOption;
    });

  const refresh = (
    input: K,
  ): Effect.Effect<A, ReadE | CacheStoreError | CacheCodecError, ReadR | CacheStore> =>
    Effect.gen(function* () {
      const startedAtNanos = yield* Clock.currentTimeNanos;
      const store = yield* CacheStore;
      const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;
      const tags = definition.tags !== undefined ? definition.tags(input) : EMPTY_TAGS;
      const telemetryState: CacheTelemetryState = { outcome: "miss" };

      cancelByKey(storageKey);

      const tracked = registerActiveWrite(storageKey, tags);
      const isCancelled = () => tracked.entry.cancellation.cancelled;

      const freshValue = yield* Effect.gen(function* () {
        const fenceState = yield* captureFenceBeforeRead(store, storageKey, tags, strict);
        const value = yield* definition.read(input);

        if (strict) {
          yield* writeBackStrict(
            store,
            storageKey,
            tags,
            value,
            startedAtNanos,
            isCancelled,
            fenceState,
          );
        } else {
          yield* writeBackNonStrict(
            store,
            storageKey,
            tags,
            value,
            telemetryState,
            isCancelled,
            fenceState,
          );
        }

        return value;
      }).pipe(Effect.ensuring(Effect.sync(tracked.release)));

      yield* emitCacheTelemetry(definition.name, "get", telemetryState.outcome, startedAtNanos);

      return freshValue;
    });

  const cache: ReadCache<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError> = {
    name: definition.name,

    get: (input) => Effect.map(getWithMeta(input), (result) => result.value),

    getWithMeta,

    peek,

    refresh,

    invalidate: (input) =>
      Effect.gen(function* () {
        const startedAtNanos = yield* Clock.currentTimeNanos;
        const store = yield* CacheStore;
        const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;

        cancelByKey(storageKey);

        if (strict) {
          yield* store
            .delete(storageKey)
            .pipe(
              Effect.onExit((exit) =>
                emitCacheTelemetry(
                  definition.name,
                  "invalidate",
                  Exit.isSuccess(exit) ? "invalidated" : "invalidate-error",
                  startedAtNanos,
                ),
              ),
            );

          return;
        }

        let outcome: CacheTelemetryOutcome = "invalidated";

        yield* store.delete(storageKey).pipe(
          Effect.catchTag("CacheStoreError", (error) => {
            outcome = "invalidate-error";

            return Effect.logWarning("Cache key invalidation failed").pipe(
              Effect.annotateLogs({
                "cache.name": definition.name,
                "cache.key": storageKey,
                "cache.outcome": "invalidate_error",
                "cache.reason": error.reason,
              }),
            );
          }),
        );

        yield* emitCacheTelemetry(definition.name, "invalidate", outcome, startedAtNanos);
      }),
  };

  return {
    cache,
    cancelByTags,
  };
}

function makeReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR> & {
    readonly onDecodeError?: NonFailingDecodeErrorPolicy;
  },
): ReadCache<K, A, ReadE, ReadR, never, never>;
function makeReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
): ReadCache<K, A, ReadE, ReadR, CacheCodecError, never>;
function makeReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
): ReadCache<K, A, ReadE, ReadR, CacheCodecError, never> {
  return makeInternalReadCache(definition, false).cache;
}

const makeStrictReadCache = <A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
): ReadCache<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError> =>
  makeInternalReadCache(definition, true).cache;

function makeReadWriteCache<A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR> & {
    readonly onDecodeError?: NonFailingDecodeErrorPolicy;
  },
): ReadWriteCache<K, M, A, ReadE, MutateE, ReadR, MutateR, never, never>;
function makeReadWriteCache<A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR>,
): ReadWriteCache<K, M, A, ReadE, MutateE, ReadR, MutateR, CacheCodecError, never>;
function makeReadWriteCache<A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR>,
): ReadWriteCache<K, M, A, ReadE, MutateE, ReadR, MutateR, CacheCodecError, never> {
  const internal = makeInternalReadCache(definition, false);

  return {
    ...internal.cache,
    mutate: (input) =>
      Effect.gen(function* () {
        const startedAtNanos = yield* Clock.currentTimeNanos;
        const store = yield* CacheStore;

        const mutated = yield* definition
          .mutate(input)
          .pipe(
            Effect.tapError(() =>
              emitCacheTelemetry(definition.name, "mutate", "mutate-error", startedAtNanos),
            ),
          );

        const uniqueTags = deduplicateStrings(definition.mutationTags(input));
        internal.cancelByTags(uniqueTags);

        let outcome: CacheTelemetryOutcome = "mutated";

        if (uniqueTags.length > 0) {
          yield* Effect.forEach(
            uniqueTags,
            (tag) =>
              store.invalidateTag(tag).pipe(
                Effect.catchTag("CacheStoreError", (error) => {
                  outcome = "invalidate-error";

                  return Effect.logWarning("Cache tag invalidation failed after mutation").pipe(
                    Effect.annotateLogs({
                      "cache.name": definition.name,
                      "cache.tag": tag,
                      "cache.outcome": "invalidate_error",
                      "cache.reason": error.reason,
                    }),
                  );
                }),
              ),
            { concurrency: INVALIDATION_CONCURRENCY, discard: true },
          );
        }

        yield* emitCacheTelemetry(definition.name, "mutate", outcome, startedAtNanos);

        return mutated;
      }),
  };
}

const makeStrictReadWriteCache = <A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR>,
): ReadWriteCache<
  K,
  M,
  A,
  ReadE,
  MutateE,
  ReadR,
  MutateR,
  CacheStoreError | CacheCodecError,
  CacheStoreError
> => {
  const internal = makeInternalReadCache(definition, true);

  return {
    ...internal.cache,
    mutate: (input) =>
      Effect.gen(function* () {
        const startedAtNanos = yield* Clock.currentTimeNanos;

        const mutated = yield* definition
          .mutate(input)
          .pipe(
            Effect.tapError(() =>
              emitCacheTelemetry(definition.name, "mutate", "mutate-error", startedAtNanos),
            ),
          );

        const tags = deduplicateStrings(definition.mutationTags(input));
        internal.cancelByTags(tags);

        yield* invalidateTags(tags).pipe(
          Effect.onExit((exit) =>
            emitCacheTelemetry(
              definition.name,
              "mutate",
              Exit.isSuccess(exit) ? "mutated" : "invalidate-error",
              startedAtNanos,
            ),
          ),
        );

        return mutated;
      }),
  };
};

export const Cache = {
  read: makeReadCache,
  readStrict: makeStrictReadCache,
  readWrite: makeReadWriteCache,
  readWriteStrict: makeStrictReadWriteCache,
  invalidateTag,
  invalidateTags,
  circuitState,
  isCircuitOpen,
} as const;
