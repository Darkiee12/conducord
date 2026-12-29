import {
  Cause,
  Context,
  Data,
  type DateTime,
  Effect,
  HashSet,
  Layer,
  Logger,
  type LogLevel,
  Match,
  Option,
  Predicate,
  Record as EffectRecord,
  Ref,
  References,
  Schema,
  Tracer,
} from "effect";
import type { GuildId } from "effecord/model/guild";
import type { UserId } from "effecord/model/user";

export const ObservabilityMode = Schema.Literals(["dev", "prod"]);

export type ObservabilityMode = typeof ObservabilityMode.Type;

export const ObservabilityVerbosity = Schema.Literals(["concise", "verbose"]);

export type ObservabilityVerbosity = typeof ObservabilityVerbosity.Type;

export interface LoggerMakeOptions {
  readonly verbosity?: ObservabilityVerbosity;
  readonly colors?: boolean;
  readonly service?: string;
  readonly environment?: string;
  readonly version?: string;
  readonly redactKeys?: ReadonlyArray<string>;
}

export interface ObservabilityOptions extends LoggerMakeOptions {
  readonly mode: ObservabilityMode;
  readonly minLevel?: LogLevel.LogLevel;
}

export type CorrelationValue = string | number | boolean;

export type CorrelationFields = EffectRecord.ReadonlyRecord<string, CorrelationValue>;

export type TelemetryEventName<
  PluginId extends string = string,
  Suffix extends string = string,
> = `${PluginId}:${Suffix}`;

export const TelemetryInvocationKind = Schema.Literals([
  "slash",
  "autocomplete",
  "user-menu",
  "message-menu",
  "component",
  "modal",
]);

export type TelemetryInvocationKind = typeof TelemetryInvocationKind.Type;

export const TelemetryOutcome = Schema.Literals(["succeeded", "rejected", "failed", "interrupted"]);

export type TelemetryOutcome = typeof TelemetryOutcome.Type;

export const CacheTelemetryOperation = Schema.Literals([
  "get",
  "invalidate",
  "invalidate-tag",
  "mutate",
]);

export type CacheTelemetryOperation = typeof CacheTelemetryOperation.Type;

export const CacheTelemetryOutcome = Schema.Literals([
  "hit",
  "miss",
  "store-error",
  "decode-miss",
  "encode-error",
  "write-error",
  "invalidated",
  "invalidate-error",
  "mutated",
  "mutate-error",
]);

export type CacheTelemetryOutcome = typeof CacheTelemetryOutcome.Type;

export const RateLimitTelemetrySurface = Schema.Literals(["discord", "http"]);

export type RateLimitTelemetrySurface = typeof RateLimitTelemetrySurface.Type;

export const RateLimitTelemetryOutcome = Schema.Literals([
  "allowed",
  "limited",
  "fail-open",
  "fail-closed",
]);

export type RateLimitTelemetryOutcome = typeof RateLimitTelemetryOutcome.Type;

export const TaskTelemetryTrigger = Schema.Literals(["driver", "immediate", "cron"]);

export type TaskTelemetryTrigger = typeof TaskTelemetryTrigger.Type;

export const TaskTelemetryOutcome = Schema.Literals([
  "succeeded",
  "skipped",
  "failed",
  "not-found",
]);

export type TaskTelemetryOutcome = typeof TaskTelemetryOutcome.Type;

export type TelemetryPrimitive = string | number | boolean | null;

export type TelemetryPropertyValue = TelemetryPrimitive | ReadonlyArray<TelemetryPrimitive>;

export type TelemetryMetadata = EffectRecord.ReadonlyRecord<string, TelemetryPropertyValue>;

export type TelemetryEvent = Data.TaggedEnum<{
  readonly InteractionCompleted: {
    readonly kind: TelemetryInvocationKind;
    readonly routeKey: Option.Option<string>;
    readonly commandLabel: Option.Option<string>;
    readonly outcome: TelemetryOutcome;
    readonly durationMs: number;
    readonly errorTag: Option.Option<string>;
    readonly guardCode: Option.Option<string>;
    readonly locale: Option.Option<string>;
    readonly guildId: Option.Option<GuildId>;
    readonly userId: Option.Option<UserId>;
    readonly timestamp: DateTime.Utc;
  };
  readonly CacheOperation: {
    readonly cacheName: string;
    readonly operation: CacheTelemetryOperation;
    readonly outcome: CacheTelemetryOutcome;
    readonly durationMs: number;
    readonly timestamp: DateTime.Utc;
  };
  readonly RateLimitChecked: {
    readonly surface: RateLimitTelemetrySurface;
    readonly bucket: string;
    readonly outcome: RateLimitTelemetryOutcome;
    readonly retryAfterMs: Option.Option<number>;
    readonly guildId: Option.Option<GuildId>;
    readonly userId: Option.Option<UserId>;
    readonly timestamp: DateTime.Utc;
  };
  readonly TaskExecuted: {
    readonly taskName: string;
    readonly trigger: TaskTelemetryTrigger;
    readonly outcome: TaskTelemetryOutcome;
    readonly attempt: number;
    readonly durationMs: number;
    readonly errorTag: Option.Option<string>;
    readonly timestamp: DateTime.Utc;
  };
  readonly Custom: {
    readonly event: TelemetryEventName;
    readonly pluginId: string;
    readonly suffix: string;
    readonly payload: Schema.JsonObject;
    readonly guildId: Option.Option<GuildId>;
    readonly userId: Option.Option<UserId>;
    readonly timestamp: DateTime.Utc;
  };
}>;

export const TelemetryEvent = Data.taggedEnum<TelemetryEvent>();

export interface TelemetryRunSnapshot {
  readonly metadata: TelemetryMetadata;
  readonly rejectedReason: Option.Option<string>;
  readonly failedTag: Option.Option<string>;
}

export interface TelemetryRunHandle {
  readonly setMetadata: (key: string, value: TelemetryPropertyValue) => Effect.Effect<void>;
  readonly reject: (reason: string) => Effect.Effect<void>;
  readonly fail: (errorTag: string) => Effect.Effect<void>;
  readonly snapshot: Effect.Effect<TelemetryRunSnapshot>;
}

export const CurrentTelemetryRun = Context.Reference<Option.Option<TelemetryRunHandle>>(
  "conducord/CurrentTelemetryRun",
  {
    defaultValue: () => Option.none(),
  },
);

export const makeTelemetryRunHandle: Effect.Effect<TelemetryRunHandle> = Effect.map(
  Ref.make<TelemetryRunSnapshot>({
    metadata: {},
    rejectedReason: Option.none(),
    failedTag: Option.none(),
  }),
  (stateRef) => ({
    setMetadata: (key, value) =>
      Ref.update(stateRef, (state) => ({
        ...state,
        metadata: { ...state.metadata, [key]: value },
      })),
    reject: (reason) =>
      Ref.update(stateRef, (state) => ({
        ...state,
        rejectedReason: Option.some(reason),
      })),
    fail: (errorTag) =>
      Ref.update(stateRef, (state) => ({
        ...state,
        failedTag: Option.some(errorTag),
      })),
    snapshot: Ref.get(stateRef),
  }),
);

export interface TelemetryBufferSlot {
  readonly flush: Effect.Effect<void>;
  readonly hasPendingFlush: boolean;
}

export interface TelemetrySinkService {
  readonly emit: (event: TelemetryEvent) => Effect.Effect<void>;
  readonly withInvocationBuffer: <A, E, R>(
    run: (slot: TelemetryBufferSlot) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

export class TelemetrySink extends Context.Service<TelemetrySink, TelemetrySinkService>()(
  "conducord/TelemetrySink",
) {}

export const emitTelemetry = (event: TelemetryEvent): Effect.Effect<void> =>
  Effect.serviceOption(TelemetrySink).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (sink) => sink.emit(event),
      }),
    ),
  );

interface StructuredLogPayload {
  time: string;
  level: LogLevel.LogLevel;
  message: string;
  cause?: string;
  fiber_id?: string;
  service?: string;
  environment?: string;
  service_version?: string;
  trace_id?: string;
  span_id?: string;
  annotations?: EffectRecord.ReadonlyRecord<string, string>;
}

const REDACTED_VALUE = "[REDACTED]";

const ANSI = {
  reset: "\u001b[0m",
  dim: "\u001b[2m",
  bold: "\u001b[1m",
  red: "\u001b[31m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  blue: "\u001b[34m",
  magenta: "\u001b[35m",
  cyan: "\u001b[36m",
  gray: "\u001b[90m",
  whiteBright: "\u001b[97m",
  bgRed: "\u001b[41m",
  bgGreen: "\u001b[42m",
  bgYellow: "\u001b[43m",
  bgBlue: "\u001b[44m",
  bgMagenta: "\u001b[45m",
} as const;

export const DEFAULT_REDACT_KEYS: HashSet.HashSet<string> = HashSet.fromIterable([
  "token",
  "authorization",
  "cookie",
  "set-cookie",
  "secret",
  "password",
  "api_key",
  "apikey",
  "access_token",
  "refresh_token",
  "bot_token",
  "interaction_token",
  "discord_token",
  "discord_bot_token",
]);

const LEVEL_LABELS: Readonly<Record<LogLevel.LogLevel, string>> = {
  All: "[ALL]",
  Fatal: "[FATAL]",
  Error: "[ERROR]",
  Warn: "[WARN]",
  Info: "[INFO]",
  Debug: "[DEBUG]",
  Trace: "[TRACE]",
  None: "[NONE]",
};

const LEVEL_COLORED_BADGES: Readonly<Record<LogLevel.LogLevel, string>> = {
  Debug: `${ANSI.bgBlue}${ANSI.whiteBright} ${LEVEL_LABELS.Debug} ${ANSI.reset} `,
  Trace: `${ANSI.bgBlue}${ANSI.whiteBright} ${LEVEL_LABELS.Trace} ${ANSI.reset} `,
  Info: `${ANSI.bgGreen}${ANSI.whiteBright} ${LEVEL_LABELS.Info} ${ANSI.reset} `,
  Warn: `${ANSI.bgYellow}${ANSI.whiteBright} ${LEVEL_LABELS.Warn} ${ANSI.reset} `,
  Error: `${ANSI.bgRed}${ANSI.whiteBright} ${LEVEL_LABELS.Error} ${ANSI.reset} `,
  Fatal: `${ANSI.bgMagenta}${ANSI.whiteBright} ${LEVEL_LABELS.Fatal} ${ANSI.reset} `,
  All: `${ANSI.bold}${LEVEL_LABELS.All}${ANSI.reset} `,
  None: `${ANSI.bold}${LEVEL_LABELS.None}${ANSI.reset} `,
};

const LEVEL_MESSAGE_COLORS: Readonly<Record<LogLevel.LogLevel, string>> = {
  Debug: ANSI.blue,
  Trace: ANSI.gray,
  Info: ANSI.green,
  Warn: ANSI.yellow,
  Error: ANSI.red,
  Fatal: ANSI.magenta,
  All: "",
  None: "",
};

const safeJsonStringify = Option.liftThrowable(JSON.stringify);

const buildRedactedSet = (keys: ReadonlyArray<string> | undefined): HashSet.HashSet<string> =>
  Predicate.isUndefined(keys)
    ? DEFAULT_REDACT_KEYS
    : HashSet.union(
        DEFAULT_REDACT_KEYS,
        HashSet.fromIterable(keys.map((key) => key.toLowerCase())),
      );

const formatValue = <A>(value: A): string => {
  if (Predicate.isString(value)) {
    return value;
  }

  if (
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value) ||
    Predicate.isBigInt(value) ||
    Predicate.isSymbol(value)
  ) {
    return String(value);
  }

  if (Predicate.isNull(value)) {
    return "null";
  }

  if (Predicate.isUndefined(value)) {
    return "undefined";
  }

  if (Predicate.isError(value)) {
    return value.message;
  }

  const serialized = safeJsonStringify(value);

  return Option.isSome(serialized) && Predicate.isString(serialized.value)
    ? serialized.value
    : String(value);
};

const formatLogMessage = <A>(message: A): string => {
  if (Predicate.isString(message)) {
    return message;
  }

  if (Array.isArray(message)) {
    if (message.length === 1) {
      return formatValue(message[0]);
    }

    const parts: Array<string> = [];

    for (const item of message) {
      parts.push(formatValue(item));
    }

    return parts.join(" ");
  }

  return formatValue(message);
};

const MAX_REDACT_DEPTH = 6;

const formatRedactedJsonValue = <A>(
  value: A,
  redactedKeys: HashSet.HashSet<string>,
  depth: number,
  seen: WeakSet<object>,
): string => {
  const isArray = Array.isArray(value);

  if (!isArray && !Predicate.isObject(value)) {
    if (Predicate.isString(value)) {
      return JSON.stringify(value);
    }

    if (Predicate.isNumber(value)) {
      return Number.isFinite(value) ? String(value) : "null";
    }

    if (Predicate.isBoolean(value)) {
      return String(value);
    }

    if (Predicate.isNull(value) || Predicate.isUndefined(value)) {
      return "null";
    }

    return JSON.stringify(String(value));
  }

  if (Predicate.isError(value)) {
    return JSON.stringify(value.message);
  }

  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }

  if (depth >= MAX_REDACT_DEPTH) {
    return JSON.stringify("[MaxDepth]");
  }

  if (seen.has(value)) {
    return JSON.stringify("[Circular]");
  }

  seen.add(value);

  try {
    if (isArray) {
      const items: Array<string> = [];

      for (const item of value) {
        items.push(formatRedactedJsonValue(item, redactedKeys, depth + 1, seen));
      }

      return `[${items.join(",")}]`;
    }

    const entries: Array<string> = [];

    for (const [k, v] of Object.entries(value)) {
      const isRedacted = HashSet.has(redactedKeys, k.toLowerCase());

      if (!isRedacted && Predicate.isUndefined(v)) {
        continue;
      }

      const encodedVal = isRedacted
        ? JSON.stringify(REDACTED_VALUE)
        : formatRedactedJsonValue(v, redactedKeys, depth + 1, seen);

      entries.push(`${JSON.stringify(k)}:${encodedVal}`);
    }

    return `{${entries.join(",")}}`;
  } finally {
    seen.delete(value);
  }
};

export const redactValue = <A>(
  key: string,
  value: A,
  redactedKeys: HashSet.HashSet<string>,
): string => {
  if (HashSet.size(redactedKeys) === 0) {
    return formatValue(value);
  }

  if (HashSet.has(redactedKeys, key.toLowerCase())) {
    return REDACTED_VALUE;
  }

  if ((Array.isArray(value) || Predicate.isObject(value)) && !Predicate.isError(value)) {
    return formatRedactedJsonValue(value, redactedKeys, 0, new WeakSet<object>());
  }

  return formatValue(value);
};

const collectRedactedAnnotations = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  redactedKeys: HashSet.HashSet<string>,
): Option.Option<ReadonlyMap<string, string>> => {
  if (EffectRecord.isEmptyRecord(raw)) {
    return Option.none();
  }

  const map = new Map<string, string>();

  for (const [key, value] of EffectRecord.toEntries(raw)) {
    map.set(key, redactValue(key, value, redactedKeys));
  }

  return Option.some(map);
};

const collectRedactedAnnotationsRecord = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  redactedKeys: HashSet.HashSet<string>,
): Option.Option<EffectRecord.ReadonlyRecord<string, string>> => {
  if (EffectRecord.isEmptyRecord(raw)) {
    return Option.none();
  }

  return Option.some(EffectRecord.map(raw, (value, key) => redactValue(key, value, redactedKeys)));
};

const formatClockTime = (date: Date): string => {
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  const seconds = date.getSeconds().toString().padStart(2, "0");
  const millis = date.getMilliseconds().toString().padStart(3, "0");

  return `${hours}:${minutes}:${seconds}.${millis}`;
};

const levelBadge = (level: LogLevel.LogLevel, useColors: boolean): string =>
  useColors ? LEVEL_COLORED_BADGES[level] : LEVEL_LABELS[level].padEnd(8);

const levelMessageColor = (level: LogLevel.LogLevel, text: string, useColors: boolean): string => {
  if (!useColors) {
    return text;
  }

  const color = LEVEL_MESSAGE_COLORS[level];

  return color.length > 0 ? `${color}${text}${ANSI.reset}` : text;
};

const paint = (useColors: boolean, code: string, text: string): string =>
  useColors ? `${code}${text}${ANSI.reset}` : text;

const readAnnotationString = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  key: string,
  redactedKeys: HashSet.HashSet<string>,
): Option.Option<string> =>
  Option.map(EffectRecord.get(raw, key), (value) => redactValue(key, value, redactedKeys));

const formatContextSegment = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  redactedKeys: HashSet.HashSet<string>,
  useColors: boolean,
): string => {
  const label = Option.orElse(readAnnotationString(raw, "command", redactedKeys), () =>
    readAnnotationString(raw, "route_key", redactedKeys),
  );

  if (Option.isNone(label)) {
    return "";
  }

  const trigger = readAnnotationString(raw, "trigger", redactedKeys);

  const triggerSuffix = Option.isSome(trigger)
    ? ` ${paint(useColors, ANSI.gray, `[${trigger.value}]`)}`
    : "";

  return `${paint(useColors, ANSI.dim, "│")} ${paint(useColors, ANSI.cyan, label.value)}${triggerSuffix} `;
};

export const ConsoleLogger = {
  make: ({
    verbosity = "concise",
    colors: useColors = true,
    service,
    redactKeys,
  }: LoggerMakeOptions = {}): Logger.Logger<unknown, string> => {
    const redactedKeys = buildRedactedSet(redactKeys);

    return Logger.make((logOptions) => {
      const badge = levelBadge(logOptions.logLevel, useColors);
      const time = paint(useColors, ANSI.dim, formatClockTime(logOptions.date));
      const pipe = paint(useColors, ANSI.dim, "│");
      const rawAnnotations = logOptions.fiber.getRef(References.CurrentLogAnnotations);
      const contextSeg = formatContextSegment(rawAnnotations, redactedKeys, useColors);

      const serviceSeg = Predicate.isNotUndefined(service)
        ? `${paint(useColors, ANSI.magenta, service)} ${pipe} `
        : "";

      const msg = levelMessageColor(
        logOptions.logLevel,
        formatLogMessage(logOptions.message),
        useColors,
      );

      const head = `${badge}${pipe} ${time} ${serviceSeg}${contextSeg}${paint(useColors, ANSI.dim, "└")} ${msg}`;
      const hasCause = logOptions.cause.reasons.length > 0;

      if (verbosity === "concise") {
        return hasCause
          ? `${head}\n${paint(useColors, ANSI.red, Cause.pretty(logOptions.cause))}`
          : head;
      }

      const parentSpan = Context.getOption(logOptions.fiber.context, Tracer.ParentSpan);
      const metaParts: Array<string> = [`fiber=${String(logOptions.fiber.id)}`];

      if (Option.isSome(parentSpan)) {
        metaParts.push(`trace=${parentSpan.value.traceId}`, `span=${parentSpan.value.spanId}`);
      }

      const annotations = collectRedactedAnnotations(rawAnnotations, redactedKeys);

      if (Option.isSome(annotations)) {
        for (const [key, value] of annotations.value) {
          metaParts.push(`${key}=${value}`);
        }
      }

      const verboseLine = `${head}\n  ${paint(useColors, ANSI.dim, metaParts.join(" "))}`;

      return hasCause
        ? `${verboseLine}\n${paint(useColors, ANSI.red, Cause.pretty(logOptions.cause))}`
        : verboseLine;
    });
  },
} as const;

export const StructuredJsonLogger = {
  make: ({
    verbosity = "verbose",
    service,
    environment,
    version,
    redactKeys,
  }: Omit<LoggerMakeOptions, "colors"> = {}): Logger.Logger<unknown, string> => {
    const redactedKeys = buildRedactedSet(redactKeys);

    return Logger.make((logOptions) => {
      const parentSpan = Context.getOption(logOptions.fiber.context, Tracer.ParentSpan);

      const payload: StructuredLogPayload = {
        time: logOptions.date.toISOString(),
        level: logOptions.logLevel,
        message: formatLogMessage(logOptions.message),
      };

      if (logOptions.cause.reasons.length > 0) {
        payload.cause = Cause.pretty(logOptions.cause);
      }

      if (Predicate.isNotUndefined(service)) {
        payload.service = service;
      }

      if (Predicate.isNotUndefined(environment)) {
        payload.environment = environment;
      }

      if (Predicate.isNotUndefined(version)) {
        payload.service_version = version;
      }

      if (Option.isSome(parentSpan)) {
        payload.trace_id = parentSpan.value.traceId;

        if (verbosity === "verbose") {
          payload.span_id = parentSpan.value.spanId;
        }
      }

      if (verbosity === "verbose") {
        payload.fiber_id = String(logOptions.fiber.id);

        const annotations = collectRedactedAnnotationsRecord(
          logOptions.fiber.getRef(References.CurrentLogAnnotations),
          redactedKeys,
        );

        if (Option.isSome(annotations)) {
          payload.annotations = annotations.value;
        }
      }

      return JSON.stringify(payload);
    });
  },
} as const;

export const currentTraceId: Effect.Effect<Option.Option<string>> = Effect.serviceOption(
  Tracer.ParentSpan,
).pipe(Effect.map(Option.map((span) => span.traceId)));

export const withCorrelation =
  (fields: CorrelationFields) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    EffectRecord.isEmptyRecord(fields) ? effect : Effect.annotateLogs(effect, fields);

export const Observability = {
  layer: (options: ObservabilityOptions): Layer.Layer<never> => {
    const loggerLayer = Match.value(options.mode).pipe(
      Match.when("dev", () => Logger.layer([Logger.withConsoleLog(ConsoleLogger.make(options))])),
      Match.when("prod", () =>
        Logger.layer([Logger.withConsoleLog(StructuredJsonLogger.make(options))]),
      ),
      Match.exhaustive,
    );

    return Predicate.isNotUndefined(options.minLevel)
      ? Layer.merge(loggerLayer, Layer.succeed(References.MinimumLogLevel, options.minLevel))
      : loggerLayer;
  },
  currentTraceId,
  withCorrelation,
  emitTelemetry,
} as const;
