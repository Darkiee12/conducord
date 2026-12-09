import {
  Array as Arr,
  Brand,
  Effect,
  Option,
  Schema,
  SchemaIssue,
  SchemaTransformation,
} from "effect";
import { CustomIdDecodeError, CustomIdOverflowError } from "#errors";

export const CUSTOM_ID_VERSION = "c1" as const;
export const CUSTOM_ID_MAX_LENGTH = 100 as const;

const CUSTOM_ID_SEPARATOR = ":";
const CUSTOM_ID_ESCAPE = "\\";
const BASE62_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE62_RADIX = 62n;
const MAX_UINT64 = 18446744073709551615n;
const ROUTE_HASH_LENGTH = 6;
const SNOWFLAKE_PATTERN = /^\d{1,20}$/;
const textEncoder = new TextEncoder();

export interface DecodedCustomId {
  readonly version: typeof CUSTOM_ID_VERSION;
  readonly routeKey: string;
  readonly params: ReadonlyArray<string>;
}

const byteAt = (bytes: Uint8Array, index: number): bigint =>
  BigInt(Option.getOrElse(Option.fromUndefinedOr(bytes[index]), () => 0));

export const encodeBase62 = (value: bigint): string => {
  if (value === 0n) {
    return "0";
  }

  let current = value;
  const digits: Array<string> = [];

  while (current > 0n) {
    const remainder = Number(current % BASE62_RADIX);

    Option.match(Option.fromUndefinedOr(BASE62_ALPHABET[remainder]), {
      onNone: () => {},
      onSome: (char) => {
        digits.push(char);
      },
    });

    current /= BASE62_RADIX;
  }

  return digits.reverse().join("");
};

export const decodeBase62 = (encoded: string): Effect.Effect<bigint, CustomIdDecodeError> =>
  Effect.suspend(() => {
    if (encoded.length === 0) {
      return Effect.fail(
        new CustomIdDecodeError({
          raw: encoded,
          reason: "Empty base62 string",
        }),
      );
    }

    let result = 0n;

    for (let index = 0; index < encoded.length; index += 1) {
      const charOption = Option.fromUndefinedOr(encoded[index]);

      if (Option.isNone(charOption)) {
        return Effect.fail(
          new CustomIdDecodeError({
            raw: encoded,
            reason: "Unexpected end of base62 string",
          }),
        );
      }

      const digit = BASE62_ALPHABET.indexOf(charOption.value);

      if (digit < 0) {
        return Effect.fail(
          new CustomIdDecodeError({
            raw: encoded,
            reason: `Invalid base62 character: ${charOption.value}`,
          }),
        );
      }

      result = result * BASE62_RADIX + BigInt(digit);
    }

    return Effect.succeed(result);
  });

export const encodeSnowflakeBase62 = (
  snowflake: string,
): Effect.Effect<string, CustomIdDecodeError> =>
  Effect.suspend(() => {
    if (!SNOWFLAKE_PATTERN.test(snowflake)) {
      return Effect.fail(
        new CustomIdDecodeError({
          raw: snowflake,
          reason: "Invalid decimal snowflake",
        }),
      );
    }

    const parsed = BigInt(snowflake);

    if (parsed > MAX_UINT64) {
      return Effect.fail(
        new CustomIdDecodeError({
          raw: snowflake,
          reason: "Snowflake exceeds uint64 range",
        }),
      );
    }

    return Effect.succeed(encodeBase62(parsed));
  });

export const decodeSnowflakeBase62 = (
  encoded: string,
): Effect.Effect<string, CustomIdDecodeError> =>
  decodeBase62(encoded).pipe(
    Effect.flatMap((value) =>
      value > MAX_UINT64
        ? Effect.fail(
            new CustomIdDecodeError({
              raw: encoded,
              reason: "Decoded integer exceeds uint64 range",
            }),
          )
        : Effect.succeed(value.toString(10)),
    ),
  );

export const SnowflakeBase62: Schema.Codec<string, string> = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transformEffect({
      decode: (encoded, options) =>
        decodeSnowflakeBase62(encoded).pipe(
          Effect.mapError(
            (err) => new SchemaIssue.InvalidValue({ message: err.reason }, encoded, options),
          ),
        ),
      encode: (snowflake, options) =>
        encodeSnowflakeBase62(snowflake).pipe(
          Effect.mapError(
            (err) => new SchemaIssue.InvalidValue({ message: err.reason }, snowflake, options),
          ),
        ),
    }),
  ),
);

export const hashRoutePath = (normalizedPath: string): Effect.Effect<string> =>
  Effect.promise(async () => {
    const data = textEncoder.encode(normalizedPath);
    const digestBuffer = await crypto.subtle.digest("SHA-256", data);
    const bytes = new Uint8Array(digestBuffer);
    const b0 = byteAt(bytes, 0);
    const b1 = byteAt(bytes, 1);
    const b2 = byteAt(bytes, 2);
    const b3 = byteAt(bytes, 3);
    const b4 = byteAt(bytes, 4);
    const bits36 = (b0 << 28n) | (b1 << 20n) | (b2 << 12n) | (b3 << 4n) | (b4 >> 4n);

    return encodeBase62(bits36).padStart(ROUTE_HASH_LENGTH, "0").slice(-ROUTE_HASH_LENGTH);
  });

export const escapeCustomIdSegment = (value: string): string =>
  value
    .replaceAll(CUSTOM_ID_ESCAPE, `${CUSTOM_ID_ESCAPE}${CUSTOM_ID_ESCAPE}`)
    .replaceAll(CUSTOM_ID_SEPARATOR, `${CUSTOM_ID_ESCAPE}${CUSTOM_ID_SEPARATOR}`);

export const unescapeCustomIdSegment = (
  value: string,
): Effect.Effect<string, CustomIdDecodeError> =>
  Effect.suspend(() => {
    let output = "";
    let index = 0;

    while (index < value.length) {
      const char = value[index];

      if (char === CUSTOM_ID_ESCAPE) {
        const nextOption = Option.fromUndefinedOr(value[index + 1]);

        if (Option.isNone(nextOption)) {
          return Effect.fail(
            new CustomIdDecodeError({
              raw: value,
              reason: "Trailing escape character in custom_id segment",
            }),
          );
        }

        output += nextOption.value;
        index += 2;
      } else {
        output += Option.getOrElse(Option.fromUndefinedOr(char), () => "");
        index += 1;
      }
    }

    return Effect.succeed(output);
  });

const splitEscapedSegments = (
  raw: string,
): Effect.Effect<ReadonlyArray<string>, CustomIdDecodeError> =>
  Effect.suspend(() => {
    const segments: Array<string> = [];
    let current = "";
    let index = 0;

    while (index < raw.length) {
      const char = raw[index];

      if (char === CUSTOM_ID_ESCAPE) {
        const nextOption = Option.fromUndefinedOr(raw[index + 1]);

        if (Option.isNone(nextOption)) {
          return Effect.fail(
            new CustomIdDecodeError({
              raw,
              reason: "Trailing escape character in custom_id",
            }),
          );
        }

        current += nextOption.value;
        index += 2;
      } else if (char === CUSTOM_ID_SEPARATOR) {
        segments.push(current);
        current = "";
        index += 1;
      } else {
        current += Option.getOrElse(Option.fromUndefinedOr(char), () => "");
        index += 1;
      }
    }

    segments.push(current);

    return Effect.succeed(segments);
  });

export const encodeCustomId = (
  routeKey: string,
  params: ReadonlyArray<string> = [],
): Effect.Effect<string, CustomIdOverflowError> =>
  Effect.suspend(() => {
    const escapedKey = escapeCustomIdSegment(routeKey);
    const parts = [CUSTOM_ID_VERSION, escapedKey];

    for (const param of params) {
      parts.push(escapeCustomIdSegment(param));
    }

    const encoded = parts.join(CUSTOM_ID_SEPARATOR);

    if (encoded.length > CUSTOM_ID_MAX_LENGTH) {
      return Effect.fail(
        new CustomIdOverflowError({
          routeKey,
          actualLength: encoded.length,
          maxLength: CUSTOM_ID_MAX_LENGTH,
        }),
      );
    }

    return Effect.succeed(encoded);
  });

export const decodeCustomId = (raw: string): Effect.Effect<DecodedCustomId, CustomIdDecodeError> =>
  splitEscapedSegments(raw).pipe(
    Effect.flatMap((segments) => {
      const version = Arr.get(segments, 0);
      const routeKeyOption = Arr.get(segments, 1);

      if (!Option.contains(version, CUSTOM_ID_VERSION)) {
        return Effect.fail(
          new CustomIdDecodeError({
            raw,
            reason: `Unsupported custom_id version: ${Option.getOrElse(version, () => "")}`,
          }),
        );
      }

      if (Option.isNone(routeKeyOption) || routeKeyOption.value.length === 0) {
        return Effect.fail(
          new CustomIdDecodeError({
            raw,
            reason: "Missing routeKey in custom_id",
          }),
        );
      }

      return Effect.succeed({
        version: CUSTOM_ID_VERSION,
        routeKey: routeKeyOption.value,
        params: segments.slice(2),
      });
    }),
  );

export const Base62 = {
  encode: encodeBase62,
  decode: decodeBase62,
} as const;

export const SelectKind = Schema.Literals(["string", "user", "role", "channel", "mentionable"]);

export type SelectKind = typeof SelectKind.Type;

export type ButtonCustomId = string & Brand.Brand<"ButtonCustomId">;

export type SelectCustomId<Kind extends SelectKind = SelectKind> = string &
  Brand.Brand<`SelectCustomId:${Kind}`>;

export type ModalCustomId = string & Brand.Brand<"ModalCustomId">;

const brandButtonCustomId = Brand.nominal<ButtonCustomId>();

type AnySelectCustomIdBrand = string &
  Brand.Brand<"SelectCustomId:string"> &
  Brand.Brand<"SelectCustomId:user"> &
  Brand.Brand<"SelectCustomId:role"> &
  Brand.Brand<"SelectCustomId:channel"> &
  Brand.Brand<"SelectCustomId:mentionable">;

const brandSelectCustomId = Brand.nominal<AnySelectCustomIdBrand>();

const brandModalCustomId = Brand.nominal<ModalCustomId>();

function unsafeSelect<Kind extends SelectKind>(id: string): SelectCustomId<Kind>;
function unsafeSelect(id: string): AnySelectCustomIdBrand {
  return brandSelectCustomId(id);
}

export const CustomId = {
  encode: encodeCustomId,
  decode: decodeCustomId,
  hashRoutePath,
  escape: escapeCustomIdSegment,
  unescape: unescapeCustomIdSegment,
  unsafeButton: (id: string): ButtonCustomId => brandButtonCustomId(id),
  unsafeSelect,
  unsafeModal: (id: string): ModalCustomId => brandModalCustomId(id),
} as const;
