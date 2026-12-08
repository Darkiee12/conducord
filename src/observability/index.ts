import {
  Cause,
  Context,
  Effect,
  HashMap,
  HashSet,
  Layer,
  Logger,
  type LogLevel,
  Match,
  Option,
  Predicate,
  type Record as EffectRecord,
  References,
  Schema,
  Tracer,
} from "effect";

export const ObservabilityMode = Schema.Literals(["dev", "prod"]);

export type ObservabilityMode = typeof ObservabilityMode.Type;

export const ObservabilityVerbosity = Schema.Literals(["concise", "verbose"]);

export type ObservabilityVerbosity = typeof ObservabilityVerbosity.Type;

export interface ObservabilityOptions {
  readonly mode: ObservabilityMode;
  readonly verbosity?: ObservabilityVerbosity;
  readonly colors?: boolean;
  readonly service?: string;
  readonly redactKeys?: ReadonlyArray<string>;
}

export interface LoggerMakeOptions {
  readonly verbosity?: ObservabilityVerbosity;
  readonly colors?: boolean;
  readonly service?: string;
  readonly redactKeys?: ReadonlyArray<string>;
}

export type CorrelationValue = string | number | boolean;

export type CorrelationFields = HashMap.HashMap<string, CorrelationValue>;

interface StructuredLogPayload {
  time: string;
  level: LogLevel.LogLevel;
  message: string;
  cause?: string;
  fiber_id?: string;
  service?: string;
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

const DEFAULT_REDACT_KEYS: HashSet.HashSet<string> = HashSet.fromIterable([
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

const buildRedactedSet = (keys: Option.Option<ReadonlyArray<string>>): HashSet.HashSet<string> =>
  Option.match(keys, {
    onNone: () => DEFAULT_REDACT_KEYS,
    onSome: (list) =>
      HashSet.union(
        DEFAULT_REDACT_KEYS,
        HashSet.fromIterable(list.map((key) => key.toLowerCase())),
      ),
  });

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

  try {
    const serialized = JSON.stringify(value);

    return Predicate.isString(serialized) ? serialized : String(value);
  } catch {
    return String(value);
  }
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

const redactValue = <A>(key: string, value: A, redactedKeys: HashSet.HashSet<string>): string =>
  HashSet.size(redactedKeys) > 0 && HashSet.has(redactedKeys, key.toLowerCase())
    ? REDACTED_VALUE
    : formatValue(value);

const collectRedactedAnnotations = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  redactedKeys: HashSet.HashSet<string>,
): Option.Option<ReadonlyMap<string, string>> => {
  let result: Option.Option<Map<string, string>> = Option.none();
  const hasRedactions = HashSet.size(redactedKeys) > 0;

  for (const key in raw) {
    if (Object.hasOwn(raw, key)) {
      let map: Map<string, string>;

      if (Option.isSome(result)) {
        map = result.value;
      } else {
        map = new Map<string, string>();
        result = Option.some(map);
      }

      map.set(
        key,
        hasRedactions && HashSet.has(redactedKeys, key.toLowerCase())
          ? REDACTED_VALUE
          : formatValue(raw[key]),
      );
    }
  }

  return result;
};

const collectRedactedAnnotationsRecord = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  redactedKeys: HashSet.HashSet<string>,
): Option.Option<EffectRecord.ReadonlyRecord<string, string>> => {
  let result: Option.Option<Record<string, string>> = Option.none();
  const hasRedactions = HashSet.size(redactedKeys) > 0;

  for (const key in raw) {
    if (Object.hasOwn(raw, key)) {
      let record: Record<string, string>;

      if (Option.isSome(result)) {
        record = result.value;
      } else {
        record = {};
        result = Option.some(record);
      }

      record[key] =
        hasRedactions && HashSet.has(redactedKeys, key.toLowerCase())
          ? REDACTED_VALUE
          : formatValue(raw[key]);
    }
  }

  return result;
};

const formatClockTime = (date: Date): string => {
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  const seconds = date.getSeconds().toString().padStart(2, "0");
  const millis = date.getMilliseconds().toString().padStart(3, "0");

  return `${hours}:${minutes}:${seconds}.${millis}`;
};

const levelLabel = (level: LogLevel.LogLevel): string =>
  Match.value(level).pipe(
    Match.when("All", () => "[ALL]"),
    Match.when("Fatal", () => "[FATAL]"),
    Match.when("Error", () => "[ERROR]"),
    Match.when("Warn", () => "[WARN]"),
    Match.when("Info", () => "[INFO]"),
    Match.when("Debug", () => "[DEBUG]"),
    Match.when("Trace", () => "[TRACE]"),
    Match.when("None", () => "[NONE]"),
    Match.exhaustive,
  );

const levelBadge = (level: LogLevel.LogLevel, useColors: boolean): string => {
  const label = levelLabel(level);

  if (!useColors) {
    return label.padEnd(8);
  }

  const styled = Match.value(level).pipe(
    Match.when("Debug", () => `${ANSI.bgBlue}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("Trace", () => `${ANSI.bgBlue}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("Info", () => `${ANSI.bgGreen}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("Warn", () => `${ANSI.bgYellow}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("Error", () => `${ANSI.bgRed}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("Fatal", () => `${ANSI.bgMagenta}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("All", () => `${ANSI.bold}${label}${ANSI.reset}`),
    Match.when("None", () => `${ANSI.bold}${label}${ANSI.reset}`),
    Match.exhaustive,
  );

  return `${styled} `;
};

const levelMessageColor = (level: LogLevel.LogLevel, text: string, useColors: boolean): string => {
  if (!useColors) {
    return text;
  }

  return Match.value(level).pipe(
    Match.when("Debug", () => `${ANSI.blue}${text}${ANSI.reset}`),
    Match.when("Trace", () => `${ANSI.gray}${text}${ANSI.reset}`),
    Match.when("Info", () => `${ANSI.green}${text}${ANSI.reset}`),
    Match.when("Warn", () => `${ANSI.yellow}${text}${ANSI.reset}`),
    Match.when("Error", () => `${ANSI.red}${text}${ANSI.reset}`),
    Match.when("Fatal", () => `${ANSI.magenta}${text}${ANSI.reset}`),
    Match.when("All", () => text),
    Match.when("None", () => text),
    Match.exhaustive,
  );
};

const paint = (useColors: boolean, code: string, text: string): string =>
  useColors ? `${code}${text}${ANSI.reset}` : text;

const readAnnotationString = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  key: string,
  redactedKeys: HashSet.HashSet<string>,
): Option.Option<string> =>
  Object.hasOwn(raw, key) ? Option.some(redactValue(key, raw[key], redactedKeys)) : Option.none();

const formatContextSegment = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  redactedKeys: HashSet.HashSet<string>,
  useColors: boolean,
): string => {
  const command = readAnnotationString(raw, "command", redactedKeys);

  const label = Option.isSome(command)
    ? command
    : readAnnotationString(raw, "route_key", redactedKeys);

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
  make: (options: LoggerMakeOptions = {}): Logger.Logger<unknown, string> => {
    const verbosity: ObservabilityVerbosity = Option.getOrElse(
      Option.fromUndefinedOr(options.verbosity),
      () => "concise",
    );

    const useColors = Option.getOrElse(Option.fromUndefinedOr(options.colors), () => true);

    const service = Option.fromUndefinedOr(options.service);

    const redactedKeys = buildRedactedSet(Option.fromUndefinedOr(options.redactKeys));

    return Logger.make((logOptions) => {
      const badge = levelBadge(logOptions.logLevel, useColors);
      const time = paint(useColors, ANSI.dim, formatClockTime(logOptions.date));
      const pipe = paint(useColors, ANSI.dim, "│");
      const rawAnnotations = logOptions.fiber.getRef(References.CurrentLogAnnotations);
      const contextSeg = formatContextSegment(rawAnnotations, redactedKeys, useColors);

      const serviceSeg = Option.isSome(service)
        ? `${paint(useColors, ANSI.magenta, service.value)} ${pipe} `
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
  make: (options: Omit<LoggerMakeOptions, "colors"> = {}): Logger.Logger<unknown, string> => {
    const verbosity: ObservabilityVerbosity = Option.getOrElse(
      Option.fromUndefinedOr(options.verbosity),
      () => "verbose",
    );

    const service = Option.fromUndefinedOr(options.service);

    const redactedKeys = buildRedactedSet(Option.fromUndefinedOr(options.redactKeys));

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

      if (Option.isSome(service)) {
        payload.service = service.value;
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
    HashMap.isEmpty(fields)
      ? effect
      : Effect.annotateLogs(effect, Object.fromEntries(HashMap.entries(fields)));

export const Observability = {
  layer: (options: ObservabilityOptions): Layer.Layer<never> =>
    Match.value(options.mode).pipe(
      Match.when("dev", () => Logger.layer([Logger.withConsoleLog(ConsoleLogger.make(options))])),
      Match.when("prod", () =>
        Logger.layer([Logger.withConsoleLog(StructuredJsonLogger.make(options))]),
      ),
      Match.exhaustive,
    ),
  currentTraceId,
  withCorrelation,
} as const;
