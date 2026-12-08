import {
  Context,
  Effect,
  HashMap,
  HashSet,
  Layer,
  Logger,
  Match,
  Option,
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
  level: string;
  message: string;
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

const buildRedactedSet = (keys: Option.Option<ReadonlyArray<string>>): HashSet.HashSet<string> =>
  Option.match(keys, {
    onNone: () => HashSet.empty(),
    onSome: (list) => HashSet.fromIterable(list.map((key) => key.toLowerCase())),
  });

const collectRedactedAnnotations = (
  raw: EffectRecord.ReadonlyRecord<string, unknown>,
  redactedKeys: HashSet.HashSet<string>,
): Option.Option<ReadonlyMap<string, string>> => {
  const result = new Map<string, string>();

  for (const key in raw) {
    if (Object.hasOwn(raw, key)) {
      const value = raw[key];

      result.set(
        key,
        HashSet.has(redactedKeys, key.toLowerCase()) ? REDACTED_VALUE : String(value),
      );
    }
  }

  return result.size > 0 ? Option.some(result) : Option.none();
};

const formatClockTime = (date: Date): string => {
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  const seconds = date.getSeconds().toString().padStart(2, "0");
  const millis = date.getMilliseconds().toString().padStart(3, "0");

  return `${hours}:${minutes}:${seconds}.${millis}`;
};

const levelBadge = (level: string, useColors: boolean): string => {
  const upper = level.toUpperCase();
  const label = `[${upper}]`;

  if (!useColors) {
    return label.padEnd(8);
  }

  const styled = Match.value(upper).pipe(
    Match.when("DEBUG", () => `${ANSI.bgBlue}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("TRACE", () => `${ANSI.bgBlue}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("INFO", () => `${ANSI.bgGreen}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("WARN", () => `${ANSI.bgYellow}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("ERROR", () => `${ANSI.bgRed}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.when("FATAL", () => `${ANSI.bgMagenta}${ANSI.whiteBright} ${label} ${ANSI.reset}`),
    Match.orElse(() => `${ANSI.bold}${label}${ANSI.reset}`),
  );

  return `${styled} `;
};

const levelMessageColor = (level: string, text: string, useColors: boolean): string => {
  if (!useColors) {
    return text;
  }

  return Match.value(level.toUpperCase()).pipe(
    Match.when("DEBUG", () => `${ANSI.blue}${text}${ANSI.reset}`),
    Match.when("TRACE", () => `${ANSI.gray}${text}${ANSI.reset}`),
    Match.when("INFO", () => `${ANSI.green}${text}${ANSI.reset}`),
    Match.when("WARN", () => `${ANSI.yellow}${text}${ANSI.reset}`),
    Match.when("ERROR", () => `${ANSI.red}${text}${ANSI.reset}`),
    Match.when("FATAL", () => `${ANSI.magenta}${text}${ANSI.reset}`),
    Match.orElse(() => text),
  );
};

const paint = (useColors: boolean, code: string, text: string): string =>
  useColors ? `${code}${text}${ANSI.reset}` : text;

const formatContextSegment = (
  annotations: Option.Option<ReadonlyMap<string, string>>,
  useColors: boolean,
): string =>
  Option.match(annotations, {
    onNone: () => "",
    onSome: (map) => {
      const route = Option.fromUndefinedOr(map.get("route_key"));
      const command = Option.fromUndefinedOr(map.get("command"));
      const trigger = Option.fromUndefinedOr(map.get("trigger"));

      const label = Option.orElse(command, () => route);

      return Option.match(label, {
        onNone: () => "",
        onSome: (value) => {
          const triggerSuffix = Option.match(trigger, {
            onNone: () => "",
            onSome: (t) => ` ${paint(useColors, ANSI.gray, `[${t}]`)}`,
          });

          return `${paint(useColors, ANSI.dim, "│")} ${paint(useColors, ANSI.cyan, value)}${triggerSuffix} `;
        },
      });
    },
  });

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
      const formatted = Logger.formatStructured.log(logOptions);
      const badge = levelBadge(logOptions.logLevel, useColors);
      const time = paint(useColors, ANSI.dim, formatClockTime(logOptions.date));
      const pipe = paint(useColors, ANSI.dim, "│");

      const annotations = collectRedactedAnnotations(
        logOptions.fiber.getRef(References.CurrentLogAnnotations),
        redactedKeys,
      );

      const contextSeg = formatContextSegment(annotations, useColors);

      const serviceSeg = Option.match(service, {
        onNone: () => "",
        onSome: (name) => `${paint(useColors, ANSI.magenta, name)} ${pipe} `,
      });

      const msg = levelMessageColor(logOptions.logLevel, String(formatted.message), useColors);

      const head = `${badge}${pipe} ${time} ${serviceSeg}${contextSeg}${paint(useColors, ANSI.dim, "└")} ${msg}`;

      if (verbosity === "concise") {
        return head;
      }

      const parentSpan = Context.getOption(logOptions.fiber.context, Tracer.ParentSpan);
      const metaParts: Array<string> = [`fiber=${String(logOptions.fiber.id)}`];

      Option.match(parentSpan, {
        onNone: () => {},
        onSome: (span) => {
          metaParts.push(`trace=${span.traceId}`, `span=${span.spanId}`);
        },
      });

      Option.match(annotations, {
        onNone: () => {},
        onSome: (map) => {
          for (const [key, value] of map) {
            metaParts.push(`${key}=${value}`);
          }
        },
      });

      return `${head}\n  ${paint(useColors, ANSI.dim, metaParts.join(" "))}`;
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
      const formatted = Logger.formatStructured.log(logOptions);
      const parentSpan = Context.getOption(logOptions.fiber.context, Tracer.ParentSpan);

      const payload: StructuredLogPayload = {
        time: logOptions.date.toISOString(),
        level: logOptions.logLevel,
        message: String(formatted.message),
      };

      Option.match(service, {
        onNone: () => {},
        onSome: (name) => {
          payload.service = name;
        },
      });

      Option.match(parentSpan, {
        onNone: () => {},
        onSome: (span) => {
          payload.trace_id = span.traceId;

          if (verbosity === "verbose") {
            payload.span_id = span.spanId;
          }
        },
      });

      if (verbosity === "verbose") {
        payload.fiber_id = String(logOptions.fiber.id);

        const annotations = collectRedactedAnnotations(
          logOptions.fiber.getRef(References.CurrentLogAnnotations),
          redactedKeys,
        );

        Option.match(annotations, {
          onNone: () => {},
          onSome: (map) => {
            payload.annotations = Object.fromEntries(map);
          },
        });
      }

      return JSON.stringify(payload);
    });
  },
} as const;

export const currentTraceId: Effect.Effect<Option.Option<string>> = Effect.serviceOption(
  Tracer.ParentSpan,
).pipe(Effect.map(Option.map((span) => span.traceId)));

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
} as const;

export const withCorrelation =
  (fields: CorrelationFields) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.annotateLogs(effect, Object.fromEntries(HashMap.entries(fields)));
