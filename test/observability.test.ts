import { describe, expect, it } from "bun:test";
import { Cause, Effect, HashMap, Logger, Option } from "effect";
import {
  ConsoleLogger,
  Observability,
  StructuredJsonLogger,
  currentTraceId,
  withCorrelation,
} from "../src/observability/index";

describe("observability", () => {
  it("emits verbose structured JSON with trace_id, span_id, service, and redacted annotations", async () => {
    const lines: Array<string> = [];

    const jsonLogger = StructuredJsonLogger.make({
      service: "conducord-test",
      verbosity: "verbose",
      redactKeys: ["token"],
    });

    const collector = Logger.make((options) => {
      lines.push(jsonLogger.log(options));
    });

    const program = Effect.logInfo("interaction handled").pipe(
      withCorrelation(HashMap.make(["guild_id", "1234567890"], ["token", "super-secret-value"])),
      Effect.withSpan("conducord.interaction"),
      Effect.provide(Logger.layer([collector])),
    );

    await Effect.runPromise(program);

    expect(lines).toHaveLength(1);
    const firstLine = lines[0];
    expect(firstLine).toBeDefined();

    if (firstLine !== undefined) {
      expect(firstLine).toContain('"service":"conducord-test"');
      expect(firstLine).toContain('"trace_id":');
      expect(firstLine).toContain('"span_id":');
      expect(firstLine).toContain('"guild_id":"1234567890"');
      expect(firstLine).toContain('"token":"[REDACTED]"');
      expect(firstLine).not.toContain("super-secret-value");
    }
  });

  it("emits concise structured JSON without fiber_id, span_id, or annotations", async () => {
    const lines: Array<string> = [];

    const jsonLogger = StructuredJsonLogger.make({
      service: "conducord-test",
      verbosity: "concise",
    });

    const collector = Logger.make((options) => {
      lines.push(jsonLogger.log(options));
    });

    const program = Effect.logInfo("concise json").pipe(
      withCorrelation(HashMap.make(["guild_id", "1234567890"])),
      Effect.withSpan("conducord.interaction"),
      Effect.provide(Logger.layer([collector])),
    );

    await Effect.runPromise(program);

    expect(lines).toHaveLength(1);
    const firstLine = lines[0];
    expect(firstLine).toBeDefined();

    if (firstLine !== undefined) {
      expect(firstLine).toContain('"service":"conducord-test"');
      expect(firstLine).toContain('"trace_id":');
      expect(firstLine).not.toContain('"span_id":');
      expect(firstLine).not.toContain('"fiber_id":');
      expect(firstLine).not.toContain('"annotations":');
    }
  });

  it("formats concise and verbose console logs with CommandKit-style context and redaction", async () => {
    const conciseLines: Array<string> = [];
    const verboseLines: Array<string> = [];

    const conciseLogger = ConsoleLogger.make({
      service: "conducord-dev",
      verbosity: "concise",
      colors: false,
      redactKeys: ["secret"],
    });

    const verboseLogger = ConsoleLogger.make({
      service: "conducord-dev",
      verbosity: "verbose",
      colors: true,
      redactKeys: ["secret"],
    });

    const program = (logger: Logger.Logger<unknown, string>, out: Array<string>) =>
      Effect.logInfo("slash ready").pipe(
        withCorrelation(
          HashMap.make(["route_key", "slash:ping"], ["trigger", "slash"], ["secret", "abc"]),
        ),
        Effect.withSpan("conducord.interaction"),
        Effect.provide(
          Logger.layer([
            Logger.make((options) => {
              out.push(logger.log(options));
            }),
          ]),
        ),
      );

    await Effect.runPromise(program(conciseLogger, conciseLines));
    await Effect.runPromise(program(verboseLogger, verboseLines));

    expect(conciseLines[0]).toContain("[INFO]");
    expect(conciseLines[0]).toContain("conducord-dev");
    expect(conciseLines[0]).toContain("slash:ping [slash]");
    expect(conciseLines[0]).toContain("slash ready");
    expect(conciseLines[0]).not.toContain("trace=");

    expect(verboseLines[0]).toContain("\u001b[");
    expect(verboseLines[0]).toContain("trace=");
    expect(verboseLines[0]).toContain("secret=[REDACTED]");
    expect(verboseLines[0]).not.toContain("abc");
  });

  it("emits cause details on logError and formats object messages cleanly", async () => {
    const jsonLines: Array<string> = [];
    const consoleLines: Array<string> = [];

    const jsonLogger = StructuredJsonLogger.make({ service: "conducord-test" });

    const consoleLogger = ConsoleLogger.make({
      service: "conducord-dev",
      verbosity: "concise",
      colors: false,
    });

    const program = Effect.logError({ event: "crash", code: 500 }, Cause.fail("boom-reason")).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make((options) => {
            jsonLines.push(jsonLogger.log(options));
          }),
          Logger.make((options) => {
            consoleLines.push(consoleLogger.log(options));
          }),
        ]),
      ),
    );

    await Effect.runPromise(program);

    expect(jsonLines[0]).toContain("boom-reason");
    expect(jsonLines[0]).not.toContain("[object Object]");
    expect(consoleLines[0]).toContain("boom-reason");
    expect(consoleLines[0]).not.toContain("[object Object]");
  });

  it("reads the active span traceId via currentTraceId and returns None outside a span", async () => {
    const outside = await Effect.runPromise(currentTraceId);
    expect(Option.isNone(outside)).toBe(true);

    const lines: Array<string> = [];
    const jsonLogger = StructuredJsonLogger.make({ service: "conducord-test" });

    const collector = Logger.make((options) => {
      lines.push(jsonLogger.log(options));
    });

    const inside = await Effect.runPromise(
      Effect.gen(function* () {
        const traceId = yield* Observability.currentTraceId;
        yield* Effect.logInfo("traced");

        return traceId;
      }).pipe(Effect.withSpan("conducord.trace-check"), Effect.provide(Logger.layer([collector]))),
    );

    expect(Option.isSome(inside)).toBe(true);

    if (Option.isSome(inside)) {
      expect(inside.value.length).toBeGreaterThan(0);
      expect(lines[0]).toContain(`"trace_id":"${inside.value}"`);
    }
  });

  it("redacts default sensitive keys automatically and merges custom redactKeys", async () => {
    const defaultLines: Array<string> = [];
    const mergedLines: Array<string> = [];

    const defaultLogger = StructuredJsonLogger.make({
      service: "conducord-test",
      verbosity: "verbose",
    });

    const mergedLogger = StructuredJsonLogger.make({
      service: "conducord-test",
      verbosity: "verbose",
      redactKeys: ["custom_key"],
    });

    const runWith = (logger: Logger.Logger<unknown, string>, out: Array<string>) =>
      Effect.logInfo("sensitive check").pipe(
        withCorrelation(
          HashMap.make(
            ["Authorization", "Bearer raw-secret"],
            ["interaction_token", "int-tok-123"],
            ["custom_key", "custom-secret"],
            ["guild_id", "999"],
          ),
        ),
        Effect.provide(
          Logger.layer([
            Logger.make((options) => {
              out.push(logger.log(options));
            }),
          ]),
        ),
      );

    await Effect.runPromise(runWith(defaultLogger, defaultLines));
    await Effect.runPromise(runWith(mergedLogger, mergedLines));

    expect(defaultLines[0]).toContain('"Authorization":"[REDACTED]"');
    expect(defaultLines[0]).toContain('"interaction_token":"[REDACTED]"');
    expect(defaultLines[0]).toContain('"guild_id":"999"');
    expect(defaultLines[0]).not.toContain("Bearer raw-secret");
    expect(defaultLines[0]).not.toContain("int-tok-123");

    expect(mergedLines[0]).toContain('"Authorization":"[REDACTED]"');
    expect(mergedLines[0]).toContain('"custom_key":"[REDACTED]"');
    expect(mergedLines[0]).not.toContain("custom-secret");
  });
});
