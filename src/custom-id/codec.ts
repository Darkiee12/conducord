import { Brand, Effect, Result, Schema, SchemaIssue, SchemaTransformation } from "effect";
import { CustomIdDecodeError, CustomIdOverflowError } from "#errors";

export const CUSTOM_ID_VERSION = "c1" as const;
export const CUSTOM_ID_MAX_LENGTH = 100 as const;

const CUSTOM_ID_SEPARATOR = ":";
const CUSTOM_ID_ESCAPE = "\\";
const BASE62_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE62_RADIX = 62n;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_UINT64 = 18446744073709551615n;
const ROUTE_HASH_LENGTH = 6;
const SNOWFLAKE_PATTERN = /^\d{1,20}$/;
const EMPTY_PARAMS: ReadonlyArray<string> = [];
const textEncoder = new TextEncoder();

const BASE62_DECODE_TABLE = (() => {
  const table = new Int8Array(128).fill(-1);

  for (let i = 0; i < BASE62_ALPHABET.length; i += 1) {
    table[BASE62_ALPHABET.charCodeAt(i)] = i;
  }

  return table;
})();

export interface DecodedCustomId {
  readonly version: typeof CUSTOM_ID_VERSION;
  readonly routeKey: string;
  readonly params: ReadonlyArray<string>;
}

const byteAt = (bytes: Uint8Array, index: number): bigint => BigInt(bytes[index] ?? 0);

export const encodeBase62 = (value: bigint): string => {
  if (value === 0n) {
    return "0";
  }

  if (value <= MAX_SAFE_BIGINT) {
    let current = Number(value);
    let out = "";

    while (current > 0) {
      const remainder = current % 62;
      out = (BASE62_ALPHABET[remainder] ?? "") + out;
      current = Math.floor(current / 62);
    }

    return out;
  }

  let current = value;
  let out = "";

  while (current > 0n) {
    const remainder = Number(current % BASE62_RADIX);
    out = (BASE62_ALPHABET[remainder] ?? "") + out;
    current /= BASE62_RADIX;
  }

  return out;
};

export const decodeBase62 = (encoded: string): Effect.Effect<bigint, CustomIdDecodeError> =>
  Effect.suspend(() => {
    const len = encoded.length;

    if (len === 0) {
      return Effect.fail(
        new CustomIdDecodeError({
          raw: encoded,
          reason: "Empty base62 string",
        }),
      );
    }

    if (len <= 8) {
      let acc = 0;

      for (let index = 0; index < len; index += 1) {
        const code = encoded.charCodeAt(index);
        const digit = code < 128 ? (BASE62_DECODE_TABLE[code] ?? -1) : -1;

        if (digit < 0) {
          return Effect.fail(
            new CustomIdDecodeError({
              raw: encoded,
              reason: `Invalid base62 character: ${encoded[index] ?? ""}`,
            }),
          );
        }

        acc = acc * 62 + digit;
      }

      return Effect.succeed(BigInt(acc));
    }

    let result = 0n;

    for (let index = 0; index < len; index += 1) {
      const code = encoded.charCodeAt(index);
      const digit = code < 128 ? (BASE62_DECODE_TABLE[code] ?? -1) : -1;

      if (digit < 0) {
        return Effect.fail(
          new CustomIdDecodeError({
            raw: encoded,
            reason: `Invalid base62 character: ${encoded[index] ?? ""}`,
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

const SHA256_K: ReadonlyArray<number> = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const rotr = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits));

const sha256Sync = (data: Uint8Array): Uint8Array => {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }

    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);

  return out;
};

export const hashRoutePathSync = (normalizedPath: string): string => {
  const data = textEncoder.encode(normalizedPath);
  const bytes = sha256Sync(data);
  const b0 = byteAt(bytes, 0);
  const b1 = byteAt(bytes, 1);
  const b2 = byteAt(bytes, 2);
  const b3 = byteAt(bytes, 3);
  const b4 = byteAt(bytes, 4);
  const bits36 = (b0 << 28n) | (b1 << 20n) | (b2 << 12n) | (b3 << 4n) | (b4 >> 4n);

  return encodeBase62(bits36).padStart(ROUTE_HASH_LENGTH, "0").slice(-ROUTE_HASH_LENGTH);
};

export const hashRoutePath = (normalizedPath: string): Effect.Effect<string> =>
  Effect.sync(() => hashRoutePathSync(normalizedPath));

export const escapeCustomIdSegment = (value: string): string => {
  const hasEscape = value.indexOf(CUSTOM_ID_ESCAPE) !== -1;
  const hasSeparator = value.indexOf(CUSTOM_ID_SEPARATOR) !== -1;

  if (!hasEscape && !hasSeparator) {
    return value;
  }

  let escaped = hasEscape
    ? value.replaceAll(CUSTOM_ID_ESCAPE, `${CUSTOM_ID_ESCAPE}${CUSTOM_ID_ESCAPE}`)
    : value;

  if (hasSeparator) {
    escaped = escaped.replaceAll(CUSTOM_ID_SEPARATOR, `${CUSTOM_ID_ESCAPE}${CUSTOM_ID_SEPARATOR}`);
  }

  return escaped;
};

export const unescapeCustomIdSegment = (
  value: string,
): Effect.Effect<string, CustomIdDecodeError> =>
  Effect.suspend(() => {
    let output = "";
    let index = 0;

    while (index < value.length) {
      const char = value[index];

      if (char === CUSTOM_ID_ESCAPE) {
        const next = value[index + 1];

        if (next === undefined) {
          return Effect.fail(
            new CustomIdDecodeError({
              raw: value,
              reason: "Trailing escape character in custom_id segment",
            }),
          );
        }

        output += next;
        index += 2;
      } else {
        output += char ?? "";
        index += 1;
      }
    }

    return Effect.succeed(output);
  });

const splitEscapedSegmentsSync = (
  raw: string,
): Result.Result<ReadonlyArray<string>, CustomIdDecodeError> => {
  if (!raw.includes(CUSTOM_ID_ESCAPE)) {
    return Result.succeed(raw.split(CUSTOM_ID_SEPARATOR));
  }

  const segments: Array<string> = [];
  let current = "";
  let index = 0;

  while (index < raw.length) {
    const char = raw[index];

    if (char === CUSTOM_ID_ESCAPE) {
      const next = raw[index + 1];

      if (next === undefined) {
        return Result.fail(
          new CustomIdDecodeError({
            raw,
            reason: "Trailing escape character in custom_id",
          }),
        );
      }

      current += next;
      index += 2;
    } else if (char === CUSTOM_ID_SEPARATOR) {
      segments.push(current);
      current = "";
      index += 1;
    } else {
      current += char ?? "";
      index += 1;
    }
  }

  segments.push(current);

  return Result.succeed(segments);
};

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

    const byteLength = textEncoder.encode(encoded).byteLength;

    if (byteLength > CUSTOM_ID_MAX_LENGTH) {
      return Effect.fail(
        new CustomIdOverflowError({
          routeKey,
          actualLength: byteLength,
          maxLength: CUSTOM_ID_MAX_LENGTH,
        }),
      );
    }

    return Effect.succeed(encoded);
  });

export const decodeCustomIdSync = (
  raw: string,
): Result.Result<DecodedCustomId, CustomIdDecodeError> => {
  const segmentsRes = splitEscapedSegmentsSync(raw);

  if (Result.isFailure(segmentsRes)) {
    return Result.fail(segmentsRes.failure);
  }

  const segments = segmentsRes.success;
  const version = segments[0];
  const routeKey = segments[1];

  if (version !== CUSTOM_ID_VERSION) {
    return Result.fail(
      new CustomIdDecodeError({
        raw,
        reason: `Unsupported custom_id version: ${version ?? ""}`,
      }),
    );
  }

  if (routeKey === undefined || routeKey.length === 0) {
    return Result.fail(
      new CustomIdDecodeError({
        raw,
        reason: "Missing routeKey in custom_id",
      }),
    );
  }

  return Result.succeed({
    version: CUSTOM_ID_VERSION,
    routeKey,
    params: segments.length > 2 ? segments.slice(2) : EMPTY_PARAMS,
  });
};

export const decodeCustomId = (raw: string): Effect.Effect<DecodedCustomId, CustomIdDecodeError> =>
  Effect.fromResult(decodeCustomIdSync(raw));

export const Base62 = {
  encode: encodeBase62,
  decode: decodeBase62,
} as const;

export const SelectKind = Schema.Literals(["string", "user", "role", "channel", "mentionable"]);

export type SelectKind = typeof SelectKind.Type;

export type ButtonCustomId = string & Brand.Brand<"ButtonCustomId">;

export type MenuItemCustomId = string & Brand.Brand<"MenuItemCustomId">;

export type SelectCustomId<Kind extends SelectKind = SelectKind> = string &
  Brand.Brand<`SelectCustomId:${Kind}`>;

export type ModalCustomId = string & Brand.Brand<"ModalCustomId">;

const brandButtonCustomId = Brand.nominal<ButtonCustomId>();

const brandMenuItemCustomId = Brand.nominal<MenuItemCustomId>();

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
  unsafeMenuItem: (id: string): MenuItemCustomId => brandMenuItemCustomId(id),
  unsafeSelect,
  unsafeModal: (id: string): ModalCustomId => brandModalCustomId(id),
} as const;
