import { Effect, Option, Predicate, Schema } from "effect";
import {
  decodeBase62,
  decodeSnowflakeBase62,
  encodeBase62,
  encodeSnowflakeBase62,
} from "#custom-id/codec";
import {
  checkNumericBounds,
  checkStringLengthBounds,
  decodeSharedStringOption,
} from "#internal/option-codec";
import {
  type DraftFieldPrimitive,
  type DraftFieldValue,
  toDefaultDraftValue,
  wrapDraftValueForDescriptor,
} from "#command-tree/draft/index";
import type { TreeValueRecord } from "#command-tree/types";
import { TreeParamError } from "./error.ts";
import type { AnyTreeParamDescriptor, AnyTreeSharedDescriptor } from "./model.ts";

export * from "./error.ts";

export * from "./model.ts";

export const encodeZigzagBase62 = (value: number): string => {
  const big = BigInt(Math.trunc(value));
  const zigzag = big >= 0n ? big * 2n : -big * 2n - 1n;

  return encodeBase62(zigzag);
};

export const decodeZigzagBase62 = (raw: string): Option.Option<number> => {
  const decoded = Effect.runSync(Effect.option(decodeBase62(raw)));

  if (Option.isNone(decoded)) {
    return Option.none();
  }

  const zigzag = decoded.value;
  const signed = (zigzag & 1n) === 0n ? zigzag >> 1n : -((zigzag + 1n) >> 1n);
  const asNum = Number(signed);

  return Number.isSafeInteger(asNum) ? Option.some(asNum) : Option.none();
};

const encodeSnowflakeValue = (value: DraftFieldPrimitive): string => {
  const snowflakeStr =
    Predicate.isString(value) || Predicate.isBigInt(value) || Predicate.isNumber(value)
      ? String(value)
      : "";

  if (snowflakeStr.length === 0) {
    return "";
  }

  const encoded = Effect.runSync(Effect.option(encodeSnowflakeBase62(snowflakeStr)));

  return Option.getOrElse(encoded, () => "");
};

export const encodeCompactSharedValue = (
  descriptor: AnyTreeSharedDescriptor,
  value: DraftFieldValue | undefined,
): string => {
  if (value === undefined) {
    return "";
  }

  if (Option.isOption(value)) {
    return Option.isSome(value) ? encodeCompactSharedValue(descriptor, value.value) : "";
  }

  switch (descriptor.kind) {
    case "user":
    case "role":
    case "channel":
    case "mentionable":
      return encodeSnowflakeValue(value);

    case "boolean":
      return Predicate.isBoolean(value) && value ? "1" : "0";

    case "integer":
      return Predicate.isNumber(value) ? encodeZigzagBase62(value) : "";

    case "choices": {
      const index = descriptor.choices.findIndex((c) => c.value === value);

      return index >= 0 ? encodeBase62(BigInt(index)) : "";
    }

    case "string":
    case "number":
      return "";
  }
};

export const decodeCompactSharedValue = (
  descriptor: AnyTreeSharedDescriptor,
  raw: string,
): Option.Option<DraftFieldValue> => {
  if (raw.length === 0) {
    return Option.none();
  }

  switch (descriptor.kind) {
    case "user":
    case "role":
    case "channel":
    case "mentionable": {
      const decoded = Effect.runSync(Effect.option(decodeSnowflakeBase62(raw)));

      if (Option.isNone(decoded)) {
        return Option.none();
      }

      return Option.some(BigInt(decoded.value));
    }

    case "boolean":
      if (raw === "1") {
        return Option.some(true);
      }

      if (raw === "0") {
        return Option.some(false);
      }

      return Option.none();

    case "integer":
      return decodeZigzagBase62(raw);

    case "choices": {
      const idx = Effect.runSync(Effect.option(decodeBase62(raw)));

      if (Option.isNone(idx)) {
        return Option.none();
      }

      const choice = descriptor.choices[Number(idx.value)];

      return choice !== undefined ? Option.some(choice.value) : Option.none();
    }

    case "string":
    case "number":
      return Option.none();
  }
};

export const expectedLabelForParam = (descriptor: AnyTreeParamDescriptor): string => {
  if (descriptor.kind === "choices" || descriptor.kind === "multiChoice") {
    const values = descriptor.choices.map((c) => c.value);

    if (values.length > 0) {
      return values.slice(0, 5).join(", ");
    }

    return descriptor.kind === "multiChoice" ? "one or more choices" : "choice";
  }

  if (descriptor.kind === "mentionable") {
    return "user or role";
  }

  return descriptor.kind;
};

const makeLengthError = (
  action: string,
  param: string,
  bounds: { readonly minLength?: number; readonly maxLength?: number },
): TreeParamError => {
  if (bounds.minLength !== undefined && bounds.maxLength !== undefined) {
    return TreeParamError.InvalidLength({
      action,
      param,
      minLength: bounds.minLength,
      maxLength: bounds.maxLength,
    });
  }

  if (bounds.minLength !== undefined) {
    return TreeParamError.InvalidLength({ action, param, minLength: bounds.minLength });
  }

  if (bounds.maxLength !== undefined) {
    return TreeParamError.InvalidLength({ action, param, maxLength: bounds.maxLength });
  }

  return TreeParamError.InvalidLength({ action, param });
};

const makeRangeError = (
  action: string,
  param: string,
  bounds: { readonly minValue?: number; readonly maxValue?: number },
): TreeParamError => {
  if (bounds.minValue !== undefined && bounds.maxValue !== undefined) {
    return TreeParamError.OutOfRange({
      action,
      param,
      minValue: bounds.minValue,
      maxValue: bounds.maxValue,
    });
  }

  if (bounds.minValue !== undefined) {
    return TreeParamError.OutOfRange({ action, param, minValue: bounds.minValue });
  }

  if (bounds.maxValue !== undefined) {
    return TreeParamError.OutOfRange({ action, param, maxValue: bounds.maxValue });
  }

  return TreeParamError.OutOfRange({ action, param });
};

interface StringLengthBounds {
  readonly minLength?: number;
  readonly maxLength?: number;
}

interface NumericBounds {
  readonly minValue?: number;
  readonly maxValue?: number;
}

const toStringLengthBounds = (
  descriptor: Extract<AnyTreeParamDescriptor, { readonly kind: "string" }>,
): StringLengthBounds => {
  if (descriptor.minLength !== undefined && descriptor.maxLength !== undefined) {
    return { minLength: descriptor.minLength, maxLength: descriptor.maxLength };
  }

  if (descriptor.minLength !== undefined) {
    return { minLength: descriptor.minLength };
  }

  if (descriptor.maxLength !== undefined) {
    return { maxLength: descriptor.maxLength };
  }

  return {};
};

const toNumericBounds = (
  descriptor: Extract<AnyTreeParamDescriptor, { readonly kind: "integer" | "number" }>,
): NumericBounds => {
  if (descriptor.minValue !== undefined && descriptor.maxValue !== undefined) {
    return { minValue: descriptor.minValue, maxValue: descriptor.maxValue };
  }

  if (descriptor.minValue !== undefined) {
    return { minValue: descriptor.minValue };
  }

  if (descriptor.maxValue !== undefined) {
    return { maxValue: descriptor.maxValue };
  }

  return {};
};

export const decodeInlineParamValue = (
  action: string,
  descriptor: AnyTreeParamDescriptor,
  raw: string,
): Effect.Effect<DraftFieldPrimitive, TreeParamError> => {
  const expected = expectedLabelForParam(descriptor);

  switch (descriptor.kind) {
    case "string":
      return decodeSharedStringOption("string", raw).pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
        Effect.flatMap((value) => {
          const violated = checkStringLengthBounds(value, toStringLengthBounds(descriptor));

          return Option.isSome(violated)
            ? Effect.fail(makeLengthError(action, descriptor.name, violated.value))
            : Effect.succeed(value);
        }),
      );

    case "integer":
    case "number":
      return decodeSharedStringOption(descriptor.kind, raw).pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
        Effect.flatMap((value) => {
          const violated = checkNumericBounds(value, toNumericBounds(descriptor));

          return Option.isSome(violated)
            ? Effect.fail(makeRangeError(action, descriptor.name, violated.value))
            : Effect.succeed(value);
        }),
      );

    case "boolean":
    case "user":
    case "role":
    case "channel":
    case "mentionable":
      return decodeSharedStringOption(descriptor.kind, raw).pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
      );

    case "choices": {
      const trimmed = raw.trim();
      const matched = descriptor.choices.find((c) => c.value === trimmed);

      return matched !== undefined
        ? Effect.succeed(matched.value)
        : Effect.fail(
            TreeParamError.InvalidChoice({
              action,
              param: descriptor.name,
              choices: descriptor.choices.map((c) => c.value),
            }),
          );
    }

    case "color": {
      const parsed = Schema.decodeEffect(
        Schema.FiniteFromString.check(
          Schema.isInt(),
          Schema.isBetween({ minimum: 0, maximum: 0xffffff }),
        ),
      )(raw.trim());

      return parsed.pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
      );
    }

    case "attachment":
    case "multiChoice":
      return Effect.fail(
        TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
      );
  }
};

export const packCompactShared = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  sharedValues: TreeValueRecord,
): ReadonlyArray<string> =>
  sharedOptions.map((desc) => encodeCompactSharedValue(desc, sharedValues[desc.name]));

export const unpackCompactShared = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  rawSegments: ReadonlyArray<string>,
): TreeValueRecord => {
  const result: Record<string, DraftFieldValue> = {};

  for (let i = 0; i < sharedOptions.length; i += 1) {
    const desc = sharedOptions[i];

    if (desc === undefined) {
      continue;
    }

    const raw = rawSegments[i] ?? "";
    const decoded = decodeCompactSharedValue(desc, raw);

    if (Option.isSome(decoded)) {
      result[desc.name] = wrapDraftValueForDescriptor(desc, decoded.value);
    } else if (desc.hasDefault) {
      result[desc.name] = toDefaultDraftValue(desc);
    } else if (!desc.required) {
      result[desc.name] = Option.none();
    }
  }

  return result;
};
