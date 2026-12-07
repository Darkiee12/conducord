import { describe, expect, it } from "bun:test";
import { Effect, Logger, Option } from "effect";
import {
  Observability,
  currentTraceId,
  makeStructuredJsonLogger,
  withCorrelation,
} from "../src/observability/index";

describe("observability", () => {
  it("emits structured JSON with trace_id, span_id, service, and redacted annotations", async () => {
    const lines: Array<string> = [];

    const jsonLogger = makeStructuredJsonLogger({
      service: "conducord-test",
      redactKeys: ["token"],
    });

    const collector = Logger.make((options) => {
      lines.push(jsonLogger.log(options));
    });

    const program = Effect.logInfo("interaction handled").pipe(
      withCorrelation({
        guild_id: "1234567890",
        token: "super-secret-value",
      }),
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

  it("reads the active span traceId via currentTraceId and returns None outside a span", async () => {
    const outside = await Effect.runPromise(currentTraceId);
    expect(Option.isNone(outside)).toBe(true);

    const lines: Array<string> = [];
    const jsonLogger = makeStructuredJsonLogger({ service: "conducord-test" });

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
});
