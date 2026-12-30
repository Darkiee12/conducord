import {
  Cause,
  Context,
  Data,
  type DateTime,
  Effect,
  Layer,
  Match,
  Option,
  Predicate,
  Result,
  Schema,
  type Struct,
} from "effect";
import type { AnalyticsEnvelope } from "#analytics/events";

export const AnalyticsDriverOperation = Schema.Literals(["flush", "shutdown", "purgeSubject"]);

export type AnalyticsDriverOperation = typeof AnalyticsDriverOperation.Type;

const isAnalyticsDriverOperation = Schema.is(AnalyticsDriverOperation);

export class AnalyticsDriverError extends Data.TaggedError("AnalyticsDriverError")<{
  readonly driver: string;
  readonly operation: AnalyticsDriverOperation;
  readonly reason: string;
  readonly statusCode: Option.Option<number>;
  readonly retryable: boolean;
}> {}

const isAnalyticsDriverError = (value: unknown): value is AnalyticsDriverError =>
  Predicate.isTagged(value, "AnalyticsDriverError") &&
  Predicate.hasProperty(value, "driver") &&
  Predicate.isString(value.driver) &&
  Predicate.hasProperty(value, "operation") &&
  isAnalyticsDriverOperation(value.operation) &&
  Predicate.hasProperty(value, "reason") &&
  Predicate.isString(value.reason) &&
  Predicate.hasProperty(value, "statusCode") &&
  Option.isOption(value.statusCode) &&
  Predicate.hasProperty(value, "retryable") &&
  Predicate.isBoolean(value.retryable);

export interface AnalyticsBatch {
  readonly events: ReadonlyArray<AnalyticsEnvelope>;
  readonly flushedAt: DateTime.Utc;
  readonly attempt: number;
}

export interface AnalyticsDriverService {
  readonly name: string;
  readonly flush: (batch: AnalyticsBatch) => Effect.Effect<void, AnalyticsDriverError>;
  readonly shutdown?: Effect.Effect<void, AnalyticsDriverError>;
  readonly purgeSubject?: (distinctId: string) => Effect.Effect<void, AnalyticsDriverError>;
}

export class AnalyticsDriver extends Context.Service<AnalyticsDriver, AnalyticsDriverService>()(
  "conducord/AnalyticsDriver",
) {}

export interface AnalyticsMemoryStore {
  readonly events: ReadonlyArray<AnalyticsEnvelope>;
  readonly batches: ReadonlyArray<AnalyticsBatch>;
  readonly clear: () => void;
}

export interface AnalyticsMemoryResult {
  readonly layer: Layer.Layer<AnalyticsDriver>;
  readonly store: AnalyticsMemoryStore;
}

const CREDENTIAL_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]"],
  [/\bBot\s+[A-Za-z0-9\-._~+/]+=*/g, "Bot [REDACTED]"],
  [/\bBasic\s+[A-Za-z0-9+/=]+/g, "Basic [REDACTED]"],
  [
    /"(token|api_key|apikey|password|secret|authorization|x-api-key)"\s*:\s*"[^"]*"/gi,
    '"$1":"[REDACTED]"',
  ],
  [/(token|api_key|apikey|password|secret|authorization)=([^\s&]+)/gi, "$1=[REDACTED]"],
  [/:\/\/([^:@/\s]+):([^@/\s]+)@/g, "://$1:[REDACTED]@"],
];

export const scrubDriverErrorReason = (raw: string): string => {
  let scrubbed = raw;

  for (const [pattern, replacement] of CREDENTIAL_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, replacement);
  }

  return scrubbed;
};

const causeToDriverError = <E>(
  driver: string,
  operation: AnalyticsDriverOperation,
  cause: Cause.Cause<E>,
): AnalyticsDriverError => {
  const errOption = Cause.findErrorOption(cause);

  if (Option.isSome(errOption) && isAnalyticsDriverError(errOption.value)) {
    const err = errOption.value;

    return new AnalyticsDriverError({
      driver: err.driver,
      operation: err.operation,
      reason: scrubDriverErrorReason(err.reason),
      statusCode: err.statusCode,
      retryable: err.retryable,
    });
  }

  return new AnalyticsDriverError({
    driver,
    operation,
    reason: scrubDriverErrorReason(Cause.pretty(cause)),
    statusCode: Option.none(),
    retryable: false,
  });
};

const telemetryEventTag = Match.type<AnalyticsEnvelope["event"]>().pipe(
  Match.tagsExhaustive({
    InteractionCompleted: () => "InteractionCompleted",
    CacheOperation: () => "CacheOperation",
    RateLimitChecked: () => "RateLimitChecked",
    TaskExecuted: () => "TaskExecuted",
    Custom: () => "Custom",
  }),
);

const matchesSubject = (envelope: AnalyticsEnvelope, distinctId: string): boolean => {
  const { identity } = envelope;

  if (Predicate.isTagged(identity, "Hashed")) {
    return Option.isSome(identity.distinctHash) && identity.distinctHash.value === distinctId;
  }

  if (Predicate.isTagged(identity, "Raw")) {
    return Option.isSome(identity.userId) && String(identity.userId.value) === distinctId;
  }

  return false;
};

export const AnalyticsDrivers = {
  noop: (): Layer.Layer<AnalyticsDriver> =>
    Layer.succeed(AnalyticsDriver, {
      name: "noop",
      flush: () => Effect.void,
    }),

  console: (options: { readonly pretty?: boolean } = {}): Layer.Layer<AnalyticsDriver> =>
    Layer.succeed(AnalyticsDriver, {
      name: "console",
      flush: (batch) =>
        Effect.logInfo(
          options.pretty === true
            ? JSON.stringify(batch, null, 2)
            : JSON.stringify({
                count: batch.events.length,
                attempt: batch.attempt,
                events: batch.events.map((ev) => telemetryEventTag(ev.event)),
              }),
        ),
    }),

  memory: (): AnalyticsMemoryResult => {
    const events: Array<AnalyticsEnvelope> = [];
    const batches: Array<AnalyticsBatch> = [];

    const store: AnalyticsMemoryStore = {
      get events() {
        return events;
      },
      get batches() {
        return batches;
      },
      clear: () => {
        events.length = 0;
        batches.length = 0;
      },
    };

    const layer = Layer.succeed(AnalyticsDriver, {
      name: "memory",
      flush: (batch) =>
        Effect.sync(() => {
          batches.push(batch);

          for (const ev of batch.events) {
            events.push(ev);
          }
        }),
      purgeSubject: (distinctId) =>
        Effect.sync(() => {
          let writeIdx = 0;

          for (let i = 0; i < events.length; i += 1) {
            const ev = events[i];

            if (ev !== undefined && !matchesSubject(ev, distinctId)) {
              events[writeIdx] = ev;
              writeIdx += 1;
            }
          }

          events.length = writeIdx;

          let batchWriteIdx = 0;

          for (let i = 0; i < batches.length; i += 1) {
            const batch = batches[i];

            if (batch === undefined) {
              continue;
            }

            const remaining = batch.events.filter((ev) => !matchesSubject(ev, distinctId));

            if (remaining.length > 0) {
              batches[batchWriteIdx] =
                remaining.length === batch.events.length ? batch : { ...batch, events: remaining };
              batchWriteIdx += 1;
            }
          }

          batches.length = batchWriteIdx;
        }),
    });

    return { layer, store };
  },

  callback: <E = never, R = never>(options: {
    readonly name?: string;
    readonly onFlush: (batch: AnalyticsBatch) => Effect.Effect<void, E, R>;
    readonly onShutdown?: Effect.Effect<void, E, R>;
    readonly onPurgeSubject?: (distinctId: string) => Effect.Effect<void, E, R>;
  }): Layer.Layer<AnalyticsDriver, never, R> => {
    const driverName = options.name ?? "callback";

    return Layer.effect(
      AnalyticsDriver,
      Effect.gen(function* () {
        const ctx = yield* Effect.context<R>();

        const flush = (batch: AnalyticsBatch): Effect.Effect<void, AnalyticsDriverError> =>
          options.onFlush(batch).pipe(
            Effect.provide(ctx),
            Effect.catchCause((cause) =>
              Effect.fail(causeToDriverError(driverName, "flush", cause)),
            ),
          );

        const shutdown =
          options.onShutdown !== undefined
            ? options.onShutdown.pipe(
                Effect.provide(ctx),
                Effect.catchCause((cause) =>
                  Effect.fail(causeToDriverError(driverName, "shutdown", cause)),
                ),
              )
            : undefined;

        const onPurgeSubject = options.onPurgeSubject;

        const purgeSubject =
          onPurgeSubject !== undefined
            ? (distinctId: string): Effect.Effect<void, AnalyticsDriverError> =>
                onPurgeSubject(distinctId).pipe(
                  Effect.provide(ctx),
                  Effect.catchCause((cause) =>
                    Effect.fail(causeToDriverError(driverName, "purgeSubject", cause)),
                  ),
                )
            : undefined;

        const service: Struct.Mutable<AnalyticsDriverService> = {
          name: driverName,
          flush,
        };

        if (shutdown !== undefined) {
          service.shutdown = shutdown;
        }

        if (purgeSubject !== undefined) {
          service.purgeSubject = purgeSubject;
        }

        return service;
      }),
    );
  },

  fanOut: (options: {
    readonly name?: string;
    readonly drivers: ReadonlyArray<Layer.Layer<AnalyticsDriver>>;
  }): Layer.Layer<AnalyticsDriver> => {
    const driverName = options.name ?? "fan-out";

    return Layer.effect(
      AnalyticsDriver,
      Effect.gen(function* () {
        const resolvedDrivers = yield* Effect.forEach(options.drivers, (driverLayer) =>
          Layer.build(driverLayer).pipe(Effect.map((ctx) => Context.get(ctx, AnalyticsDriver))),
        );

        return {
          name: driverName,
          flush: (batch) =>
            Effect.forEach(
              resolvedDrivers,
              (driver) =>
                driver.flush(batch).pipe(
                  Effect.catch((err) =>
                    Effect.logWarning("Analytics fanOut driver flush failed").pipe(
                      Effect.annotateLogs({
                        driver: driver.name,
                        reason: err.reason,
                      }),
                    ),
                  ),
                ),
              { concurrency: "unbounded", discard: true },
            ),
          shutdown: Effect.forEach(
            resolvedDrivers,
            (driver) =>
              driver.shutdown !== undefined
                ? driver.shutdown.pipe(
                    Effect.catch((err) =>
                      Effect.logWarning("Analytics fanOut driver shutdown failed").pipe(
                        Effect.annotateLogs({
                          driver: driver.name,
                          reason: err.reason,
                        }),
                      ),
                    ),
                  )
                : Effect.void,
            { concurrency: "unbounded", discard: true },
          ),
          purgeSubject: (distinctId) =>
            Effect.gen(function* () {
              const results = yield* Effect.forEach(
                resolvedDrivers,
                (driver) =>
                  driver.purgeSubject !== undefined
                    ? Effect.result(driver.purgeSubject(distinctId)).pipe(
                        Effect.map((result) => ({ driver: driver.name, result })),
                      )
                    : Effect.succeed({
                        driver: driver.name,
                        result: Result.succeed<void>(undefined),
                      }),
                { concurrency: "unbounded" },
              );

              const failures: Array<{
                readonly driver: string;
                readonly error: AnalyticsDriverError;
              }> = [];

              for (const entry of results) {
                if (Result.isFailure(entry.result)) {
                  failures.push({ driver: entry.driver, error: entry.result.failure });
                }
              }

              if (failures.length > 0) {
                const reason = failures.map((f) => `${f.driver}: ${f.error.reason}`).join("; ");

                return yield* new AnalyticsDriverError({
                  driver: driverName,
                  operation: "purgeSubject",
                  reason: scrubDriverErrorReason(reason),
                  statusCode: Option.none(),
                  retryable: failures.some((f) => f.error.retryable),
                });
              }
            }),
        };
      }),
    );
  },
} as const;
