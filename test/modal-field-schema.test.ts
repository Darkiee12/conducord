import { describe, expect, test } from "bun:test";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { ModalFields } from "effecord/interactions";
import { extractDeclaredModalFields } from "../src/bot/modal-field.ts";
import { Action, ModalField, ModalFieldDecodeError } from "../src/index.ts";
import { TestInvocation } from "../src/testing/index.ts";

const makeModalFields = (values: Record<string, string>): ModalFields => {
  const invocation = TestInvocation.modal({
    customId: "c1:modal-test",
    fields: values,
  });

  return ModalFields.from(invocation.interaction);
};

const PositiveIntFromString = Schema.Trim.pipe(
  Schema.decodeTo(Schema.FiniteFromString),
  Schema.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 60000 })),
);

describe("ModalField.text schema decoding (Pillar D)", () => {
  test("decodes required text field with schema to typed value", async () => {
    const fields = {
      timeout_ms: ModalField.text({
        required: true,
        schema: PositiveIntFromString,
      }),
      label: ModalField.text(),
    };

    const result = await Effect.runPromise(
      extractDeclaredModalFields(
        Option.some(fields),
        makeModalFields({ timeout_ms: "  1500  ", label: "hello" }),
        "modal:config",
      ),
    );

    const timeout: number = result.timeout_ms;
    const label: string = result.label;

    expect(timeout).toBe(1500);
    expect(label).toBe("hello");
  });

  test("fails with ModalFieldDecodeError when required schema field is invalid or empty", async () => {
    const fields = {
      timeout_ms: ModalField.text({
        required: true,
        schema: PositiveIntFromString,
      }),
    };

    const invalidExit = await Effect.runPromiseExit(
      extractDeclaredModalFields(
        Option.some(fields),
        makeModalFields({ timeout_ms: "not-a-number" }),
        "modal:config",
      ),
    );

    expect(Exit.isFailure(invalidExit)).toBe(true);

    if (Exit.isFailure(invalidExit)) {
      const errOption = Cause.findErrorOption(invalidExit.cause);

      expect(Option.isSome(errOption)).toBe(true);

      if (Option.isSome(errOption)) {
        const err = errOption.value;

        expect(ModalFieldDecodeError.is(err)).toBe(true);

        if (ModalFieldDecodeError.is(err)) {
          expect(err.field).toBe("timeout_ms");
          expect(err.routeKey).toBe("modal:config");
          expect(err.reason.length).toBeGreaterThan(0);
        }
      }
    }

    const emptyExit = await Effect.runPromiseExit(
      extractDeclaredModalFields(
        Option.some(fields),
        makeModalFields({ timeout_ms: "" }),
        "modal:config",
      ),
    );

    expect(Exit.isFailure(emptyExit)).toBe(true);
  });

  test("optional schema field bypasses schema on empty string or missing value", async () => {
    const fields = {
      port: ModalField.text({
        required: false,
        schema: PositiveIntFromString,
      }),
    };

    const emptyResult = await Effect.runPromise(
      extractDeclaredModalFields(Option.some(fields), makeModalFields({ port: "" }), "modal:cfg"),
    );

    const missingResult = await Effect.runPromise(
      extractDeclaredModalFields(Option.some(fields), makeModalFields({}), "modal:cfg"),
    );

    const someResult = await Effect.runPromise(
      extractDeclaredModalFields(
        Option.some(fields),
        makeModalFields({ port: "8080" }),
        "modal:cfg",
      ),
    );

    const portEmpty: Option.Option<number> = emptyResult.port;
    const portMissing: Option.Option<number> = missingResult.port;
    const portSome: Option.Option<number> = someResult.port;

    expect(Option.isNone(portEmpty)).toBe(true);
    expect(Option.isNone(portMissing)).toBe(true);
    expect(Option.getOrUndefined(portSome)).toBe(8080);
  });

  test("optional schema field fails with ModalFieldDecodeError on non-empty invalid value", async () => {
    const fields = {
      port: ModalField.text({
        required: false,
        schema: PositiveIntFromString,
      }),
    };

    const exit = await Effect.runPromiseExit(
      extractDeclaredModalFields(
        Option.some(fields),
        makeModalFields({ port: "abc" }),
        "modal:cfg",
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);

    if (Exit.isFailure(exit)) {
      const errOption = Cause.findErrorOption(exit.cause);

      expect(Option.isSome(errOption) && ModalFieldDecodeError.is(errOption.value)).toBe(true);
    }
  });

  test("preserves array shorthand backwards compatibility and Action.modal typing", async () => {
    const result = await Effect.runPromise(
      extractDeclaredModalFields(
        Option.some(["base_url", "note"] as const),
        makeModalFields({ base_url: "https://example.com", note: "ok" }),
        "modal:legacy",
      ),
    );

    expect(result.base_url).toBe("https://example.com");
    expect(result.note).toBe("ok");

    const route = Action.modal({
      id: "typed-schema-modal",
      fields: {
        timeout_ms: ModalField.text({ schema: PositiveIntFromString }),
        nickname: ModalField.text({ required: false, schema: Schema.Trim }),
      },
      handler: ({ fields }) =>
        Effect.sync(() => {
          const ms: number = fields.timeout_ms;
          const nick: Option.Option<string> = fields.nickname;

          expect(ms).toBeDefined();
          expect(nick).toBeDefined();
        }),
    });

    expect(String(route.fields.timeout_ms)).toBe("timeout_ms");
    expect(String(route.fields.nickname)).toBe("nickname");
  });
});
