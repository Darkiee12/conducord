import {
  Clock,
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
  Observability,
  TelemetryEvent,
} from "#observability";
import { CacheCodecError, type CacheStoreError } from "./errors.ts";
import { CacheStore, type CacheStoreService, deduplicateStrings, resolveTtlMs } from "./store.ts";

const INVALIDATION_CONCURRENCY = 4;
const SWR_ENVELOPE_VERSION = 1;

export type CacheStaleStrategy = "swr" | "revalidate-on-stale";

export type CacheDecodeErrorPolicy =
  | "evict-and-reload"
  | "fail"
  | ((error: CacheCodecError) => Effect.Effect<void>);

interface CacheTelemetryState {
  outcome: CacheTelemetryOutcome;
}

interface InFlightEntry<A, FlightE> {
  readonly deferred: Deferred.Deferred<A, FlightE>;
  readonly fiber: Fiber.Fiber<void, never>;
  readonly tags: ReadonlyArray<string>;
  waiters: number;
  cancelled: boolean;
}

interface RevalidatingEntry {
  readonly tags: ReadonlyArray<string>;
  cancelled: boolean;
}

interface SwrEnvelopeParsed {
  readonly kind: "envelope";
  readonly freshUntil: number;
  readonly data: string;
}

interface SwrLegacyParsed {
  readonly kind: "legacy";
  readonly data: string;
}

interface SwrMalformedParsed {
  readonly kind: "malformed";
}

type SwrParseResult = SwrEnvelopeParsed | SwrLegacyParsed | SwrMalformedParsed;

const SwrEnvelopeObjectSchema = Schema.Struct({
  __conducord_swr: Schema.Literal(SWR_ENVELOPE_VERSION),
  freshUntil: Schema.Finite,
  data: Schema.String,
});

const SwrMarkerSchema = Schema.Struct({
  __conducord_swr: Schema.Literal(SWR_ENVELOPE_VERSION),
});

const SwrWireEnvelopeSchema = Schema.fromJsonString(SwrEnvelopeObjectSchema);

const encodeSwrEnvelope = Schema.encodeSync(SwrWireEnvelopeSchema);
const decodeSwrMarker = Schema.decodeUnknownOption(SwrMarkerSchema);
const decodeSwrEnvelopeObject = Schema.decodeUnknownOption(SwrEnvelopeObjectSchema);

const parseSwrPayload = (raw: string): SwrParseResult => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "legacy", data: raw };
  }

  if (Option.isSome(decodeSwrMarker(parsed))) {
    const envelope = decodeSwrEnvelopeObject(parsed);

    if (Option.isSome(envelope)) {
      return {
        kind: "envelope",
        freshUntil: envelope.value.freshUntil,
        data: envelope.value.data,
      };
    }

    return { kind: "malformed" };
  }

  return { kind: "legacy", data: raw };
};

const emitCacheTelemetry = (
  cacheName: string,
  operation: CacheTelemetryOperation,
  outcome: CacheTelemetryOutcome,
  startedAtNanos: bigint,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const finishedAtNanos = yield* Clock.currentTimeNanos;
    const timestamp = yield* DateTime.now;
    const durationMs = Number(finishedAtNanos - startedAtNanos) / 1_000_000;

    yield* Observability.emitTelemetry(
      TelemetryEvent.CacheOperation({
        cacheName,
        operation,
        outcome,
        durationMs: durationMs >= 0 ? durationMs : 0,
        timestamp,
      }),
    );
  });

export interface ReadCacheDefinition<K, A, I, ReadE, ReadR> {
  readonly name: string;
  readonly version?: string;
  readonly key: (input: K) => string;
  readonly schema: Schema.Codec<A, I, never, never>;
  readonly ttl?: Duration.Input;
  readonly staleTtl?: Duration.Input;
  readonly staleStrategy?: CacheStaleStrategy;
  readonly serveStaleOnError?: (error: ReadE) => boolean;
  readonly coalesce?: boolean;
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

const buildCacheKeyPrefix = (name: string, version: string | undefined): string => {
  const encodedName = encodeURIComponent(name);

  return version !== undefined && version.length > 0
    ? `${encodedName}:v=${encodeURIComponent(version)}:`
    : `${encodedName}:`;
};

const logCacheDebug = (
  message: string,
  cacheName: string,
  storageKey: string,
  outcome: "hit" | "miss",
): Effect.Effect<void> =>
  Effect.flatMap(References.MinimumLogLevel, (minLevel) =>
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

interface ResolvedSwrConfig {
  readonly enabled: boolean;
  readonly ttlMs: Option.Option<number>;
  readonly freshTtlMs: number;
  readonly storageTtlMs: Option.Option<number>;
  readonly invalidConfigWarning: boolean;
}

const resolveSwrConfig = (
  ttl: Duration.Input | undefined,
  staleTtl: Duration.Input | undefined,
): ResolvedSwrConfig => {
  const ttlMs = resolveTtlMs(ttl);

  if (staleTtl === undefined) {
    return {
      enabled: false,
      ttlMs,
      freshTtlMs: 0,
      storageTtlMs: ttlMs,
      invalidConfigWarning: false,
    };
  }

  const staleTtlMs = resolveTtlMs(staleTtl);

  if (
    Option.isSome(ttlMs) &&
    ttlMs.value > 0 &&
    Option.isSome(staleTtlMs) &&
    staleTtlMs.value > 0
  ) {
    return {
      enabled: true,
      ttlMs,
      freshTtlMs: ttlMs.value,
      storageTtlMs: Option.some(ttlMs.value + staleTtlMs.value),
      invalidConfigWarning: false,
    };
  }

  return {
    enabled: false,
    ttlMs,
    freshTtlMs: 0,
    storageTtlMs: ttlMs,
    invalidConfigWarning: true,
  };
};

const hasTagIntersection = (
  entryTags: ReadonlyArray<string>,
  targetSet: ReadonlySet<string>,
): boolean => {
  for (let i = 0; i < entryTags.length; i += 1) {
    const tag = entryTags[i];

    if (tag !== undefined && targetSet.has(tag)) {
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
  const decode = Schema.decodeEffect(jsonSchema);
  const encode = Schema.encodeEffect(jsonSchema);
  const keyPrefix = buildCacheKeyPrefix(definition.name, definition.version);
  const swr = resolveSwrConfig(definition.ttl, definition.staleTtl);
  const coalesce = definition.coalesce === true;

  const staleStrategy: CacheStaleStrategy =
    definition.staleStrategy ??
    (definition.serveStaleOnError !== undefined ? "revalidate-on-stale" : "swr");

  const decodeErrorPolicy = definition.onDecodeError;

  const failOnDecodeError =
    decodeErrorPolicy === "fail" || (strict && decodeErrorPolicy !== "evict-and-reload");

  const decodeErrorCallback = Predicate.isFunction(decodeErrorPolicy)
    ? decodeErrorPolicy
    : undefined;

  const inFlight = new Map<string, InFlightEntry<A, ReadE | CacheStoreError | CacheCodecError>>();
  const revalidating = new Map<string, RevalidatingEntry>();
  let warnedInvalidSwr = false;

  const cancelByKey = (storageKey: string): void => {
    const activeFlight = inFlight.get(storageKey);

    if (activeFlight !== undefined) {
      activeFlight.cancelled = true;
      inFlight.delete(storageKey);
    }

    const activeReval = revalidating.get(storageKey);

    if (activeReval !== undefined) {
      activeReval.cancelled = true;
      revalidating.delete(storageKey);
    }
  };

  const cancelByTags = (tags: ReadonlyArray<string>): void => {
    if (tags.length === 0 || (inFlight.size === 0 && revalidating.size === 0)) {
      return;
    }

    const tagSet = new Set(tags);

    for (const [key, entry] of inFlight) {
      if (hasTagIntersection(entry.tags, tagSet)) {
        entry.cancelled = true;
        inFlight.delete(key);
      }
    }

    for (const [key, entry] of revalidating) {
      if (hasTagIntersection(entry.tags, tagSet)) {
        entry.cancelled = true;
        revalidating.delete(key);
      }
    }
  };

  const formatForStorage = (encodedJson: string): Effect.Effect<string> => {
    if (!swr.enabled) {
      return Effect.succeed(encodedJson);
    }

    return Effect.map(Clock.currentTimeMillis, (now) =>
      encodeSwrEnvelope({
        __conducord_swr: SWR_ENVELOPE_VERSION,
        freshUntil: now + swr.freshTtlMs,
        data: encodedJson,
      }),
    );
  };

  const writeBackNonStrict = (
    store: CacheStoreService,
    storageKey: string,
    tags: ReadonlyArray<string>,
    value: A,
    telemetryState: CacheTelemetryState,
    isCancelled: () => boolean,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (isCancelled()) {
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

      const storedPayload = yield* formatForStorage(encodedOption.value);

      if (isCancelled()) {
        return;
      }

      yield* store.set(storageKey, storedPayload, { ttlMs: swr.storageTtlMs, tags }).pipe(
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
  ): Effect.Effect<void, CacheStoreError | CacheCodecError> =>
    Effect.gen(function* () {
      if (isCancelled()) {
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

      const storedPayload = yield* formatForStorage(encoded);

      if (isCancelled()) {
        return;
      }

      yield* store
        .set(storageKey, storedPayload, { ttlMs: swr.storageTtlMs, tags })
        .pipe(
          Effect.tapError(() =>
            emitCacheTelemetry(definition.name, "get", "write-error", startedAtNanos),
          ),
        );
    });

  const runCoalesced = (
    storageKey: string,
    tags: ReadonlyArray<string>,
    loader: (
      isCancelled: () => boolean,
    ) => Effect.Effect<A, ReadE | CacheStoreError | CacheCodecError, ReadR>,
  ): Effect.Effect<A, ReadE | CacheStoreError | CacheCodecError, ReadR> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const existing = inFlight.get(storageKey);
        let entry: InFlightEntry<A, ReadE | CacheStoreError | CacheCodecError>;

        if (existing !== undefined) {
          existing.waiters += 1;
          entry = existing;
        } else {
          const deferred = yield* Deferred.make<A, ReadE | CacheStoreError | CacheCodecError>();

          let createdEntry:
            | InFlightEntry<A, ReadE | CacheStoreError | CacheCodecError>
            | undefined = undefined;

          const fiber = yield* loader(() => createdEntry?.cancelled === true).pipe(
            Effect.onExit((exit) =>
              Effect.suspend(() => {
                if (createdEntry !== undefined && inFlight.get(storageKey) === createdEntry) {
                  inFlight.delete(storageKey);
                }

                return Deferred.done(deferred, exit).pipe(Effect.asVoid);
              }),
            ),
            Effect.asVoid,
            Effect.ignoreCause,
            Effect.forkDetach,
          );

          createdEntry = {
            deferred,
            fiber,
            tags,
            waiters: 1,
            cancelled: false,
          };

          inFlight.set(storageKey, createdEntry);
          entry = createdEntry;
        }

        return yield* restore(Deferred.await(entry.deferred)).pipe(
          Effect.onInterrupt(() =>
            Effect.uninterruptible(
              Effect.suspend(() => {
                entry.waiters = Math.max(0, entry.waiters - 1);

                if (entry.waiters === 0 && inFlight.get(storageKey) === entry) {
                  inFlight.delete(storageKey);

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
        const freshValue = yield* definition.read(input);

        if (isCancelled()) {
          return;
        }

        const encoded = yield* encode(freshValue);

        if (isCancelled()) {
          return;
        }

        const storedPayload = yield* formatForStorage(encoded);

        if (isCancelled()) {
          return;
        }

        yield* store.set(storageKey, storedPayload, { ttlMs: swr.storageTtlMs, tags });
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
        yield* decodeErrorCallback(codecError);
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

  const cache: ReadCache<K, A, ReadE, ReadR, CacheStoreError | CacheCodecError, CacheStoreError> = {
    name: definition.name,

    get: (input) =>
      Effect.gen(function* () {
        if (swr.invalidConfigWarning && !warnedInvalidSwr) {
          warnedInvalidSwr = true;
          yield* Effect.logWarning(
            "Cache staleTtl requires a finite positive ttl and staleTtl; SWR disabled",
          ).pipe(Effect.annotateLogs({ "cache.name": definition.name }));
        }

        const startedAtNanos = yield* Clock.currentTimeNanos;
        const store = yield* CacheStore;
        const storageKey = `${keyPrefix}${encodeURIComponent(definition.key(input))}`;
        const tags = definition.tags !== undefined ? definition.tags(input) : [];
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

        let staleValueOption: Option.Option<A> = Option.none();

        if (Option.isSome(cachedOption)) {
          const parsed = swr.enabled
            ? parseSwrPayload(cachedOption.value)
            : ({ kind: "legacy", data: cachedOption.value } as const);

          if (parsed.kind === "malformed") {
            yield* handleDecodeFailure(
              store,
              storageKey,
              "Malformed SWR cache envelope",
              startedAtNanos,
              telemetryState,
            );
          } else {
            const decodedOption = yield* decode(parsed.data).pipe(
              Effect.asSome,
              Effect.catch(() =>
                handleDecodeFailure(
                  store,
                  storageKey,
                  "Schema decode failed",
                  startedAtNanos,
                  telemetryState,
                ),
              ),
            );

            if (Option.isSome(decodedOption) && parsed.kind !== "envelope") {
              yield* logCacheDebug("Cache hit", definition.name, storageKey, "hit");
              yield* emitCacheTelemetry(definition.name, "get", "hit", startedAtNanos);

              return decodedOption.value;
            }

            if (Option.isSome(decodedOption) && parsed.kind === "envelope") {
              const now = yield* Clock.currentTimeMillis;

              if (now < parsed.freshUntil) {
                yield* logCacheDebug("Cache hit", definition.name, storageKey, "hit");
                yield* emitCacheTelemetry(definition.name, "get", "hit", startedAtNanos);

                return decodedOption.value;
              }

              if (staleStrategy === "swr") {
                yield* logCacheDebug("Cache hit", definition.name, storageKey, "hit");
                yield* emitCacheTelemetry(definition.name, "get", "hit", startedAtNanos);
                yield* triggerBackgroundRevalidate(store, storageKey, input, tags);

                return decodedOption.value;
              }

              staleValueOption = decodedOption;
            }
          }
        } else if (telemetryState.outcome === "miss") {
          yield* logCacheDebug("Cache miss", definition.name, storageKey, "miss");
        }

        const readAndWrite = (
          isCancelled: () => boolean,
        ): Effect.Effect<A, ReadE | CacheStoreError | CacheCodecError, ReadR> =>
          Effect.gen(function* () {
            const freshResult = yield* definition.read(input).pipe(
              Effect.map((value) => ({ fromStaleFallback: false, value })),
              Effect.catchIf(
                (readError): readError is ReadE =>
                  Option.isSome(staleValueOption) &&
                  (definition.serveStaleOnError === undefined ||
                    definition.serveStaleOnError(readError)),
                () =>
                  Effect.succeed({
                    fromStaleFallback: true,
                    value: Option.getOrThrow(staleValueOption),
                  }),
              ),
            );

            if (freshResult.fromStaleFallback) {
              return freshResult.value;
            }

            if (strict) {
              yield* writeBackStrict(
                store,
                storageKey,
                tags,
                freshResult.value,
                startedAtNanos,
                isCancelled,
              );
            } else {
              yield* writeBackNonStrict(
                store,
                storageKey,
                tags,
                freshResult.value,
                telemetryState,
                isCancelled,
              );
            }

            return freshResult.value;
          });

        const resolvedValue = coalesce
          ? yield* runCoalesced(storageKey, tags, readAndWrite)
          : yield* readAndWrite(() => false);

        yield* emitCacheTelemetry(definition.name, "get", telemetryState.outcome, startedAtNanos);

        return resolvedValue;
      }),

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
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR> & { readonly onDecodeError: "fail" },
): ReadCache<K, A, ReadE, ReadR, CacheCodecError, never>;
function makeReadCache<A, I, ReadE, ReadR, K = void>(
  definition: ReadCacheDefinition<K, A, I, ReadE, ReadR>,
): ReadCache<K, A, ReadE, ReadR, never, never>;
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
    readonly onDecodeError: "fail";
  },
): ReadWriteCache<K, M, A, ReadE, MutateE, ReadR, MutateR, CacheCodecError, never>;
function makeReadWriteCache<A, I, ReadE, MutateE, ReadR, MutateR, K = void, M = void>(
  definition: ReadWriteCacheDefinition<K, M, A, I, ReadE, MutateE, ReadR, MutateR>,
): ReadWriteCache<K, M, A, ReadE, MutateE, ReadR, MutateR, never, never>;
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
} as const;
