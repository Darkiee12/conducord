import { Context, Effect, Layer, Logger, Option, References, Tracer } from "effect";

export type ObservabilityMode = "dev" | "prod";

export interface ObservabilityOptions {
  readonly mode: ObservabilityMode;
  readonly service?: string;
  readonly redactKeys?: ReadonlyArray<string>;
}

export type CorrelationValue = string | number | boolean;

export type CorrelationFields = Readonly<Record<string, CorrelationValue>>;

export type StructuredJsonLogger = typeof Logger.formatJson;

interface StructuredLogRecord {
  time: string;
  level: string;
  message: string;
  fiber_id: string;
  service?: string;
  trace_id?: string;
  span_id?: string;
  annotations?: Record<string, string>;
}

const REDACTED_VALUE = "[REDACTED]";

const buildRedactedSet = (keys: ReadonlyArray<string> | undefined): ReadonlySet<string> => {
  const lowered = new Set<string>();

  if (keys === undefined) {
    return lowered;
  }

  for (const key of keys) {
    lowered.add(key.toLowerCase());
  }

  return lowered;
};

export const makeStructuredJsonLogger = (
  options: Omit<ObservabilityOptions, "mode"> = {},
): StructuredJsonLogger => {
  const redactedKeys = buildRedactedSet(options.redactKeys);

  return Logger.make((logOptions) => {
    const formatted = Logger.formatStructured.log(logOptions);

    const record: StructuredLogRecord = {
      time: logOptions.date.toISOString(),
      level: logOptions.logLevel,
      message: String(formatted.message),
      fiber_id: String(logOptions.fiber.id),
    };

    if (options.service !== undefined) {
      record.service = options.service;
    }

    const parentSpan = Context.getOption(logOptions.fiber.context, Tracer.ParentSpan);

    if (Option.isSome(parentSpan)) {
      record.trace_id = parentSpan.value.traceId;
      record.span_id = parentSpan.value.spanId;
    }

    const annotations: Record<string, string> = {};

    for (const [key, value] of Object.entries(
      logOptions.fiber.getRef(References.CurrentLogAnnotations),
    )) {
      annotations[key] = redactedKeys.has(key.toLowerCase()) ? REDACTED_VALUE : String(value);
    }

    if (Object.keys(annotations).length > 0) {
      record.annotations = annotations;
    }

    return JSON.stringify(record);
  });
};

export const currentTraceId: Effect.Effect<Option.Option<string>> = Effect.serviceOption(
  Tracer.ParentSpan,
).pipe(Effect.map(Option.map((span) => span.traceId)));

export const Observability = {
  layer: (options: ObservabilityOptions): Layer.Layer<never> =>
    options.mode === "dev"
      ? Logger.layer([Logger.consolePretty()])
      : Logger.layer([Logger.withConsoleLog(makeStructuredJsonLogger(options))]),
  currentTraceId,
} as const;

export const withCorrelation =
  (fields: CorrelationFields) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.annotateLogs(effect, fields);
