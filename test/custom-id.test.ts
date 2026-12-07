import { describe, expect, it } from "bun:test";
import { Effect, Exit } from "effect";
import {
  decodeBase62,
  decodeCustomId,
  decodeSnowflakeBase62,
  encodeBase62,
  encodeCustomId,
  encodeSnowflakeBase62,
  hashRoutePath,
} from "../src/custom-id/codec";

describe("custom-id codec", () => {
  it("round-trips base62 values and 20-digit uint64 max snowflakes in <= 11 chars", async () => {
    expect(encodeBase62(0n)).toBe("0");
    expect(await Effect.runPromise(decodeBase62("0"))).toBe(0n);

    const maxSnowflake = "18446744073709551615";
    const encoded = await Effect.runPromise(encodeSnowflakeBase62(maxSnowflake));
    const decoded = await Effect.runPromise(decodeSnowflakeBase62(encoded));

    expect(encoded.length).toBeLessThanOrEqual(11);
    expect(decoded).toBe(maxSnowflake);
  });

  it("hashes route paths deterministically into 6 base62 characters", async () => {
    const first = await Effect.runPromise(hashRoutePath("/tickets/close"));
    const second = await Effect.runPromise(hashRoutePath("/tickets/close"));
    const other = await Effect.runPromise(hashRoutePath("/tickets/claim"));

    expect(first).toHaveLength(6);
    expect(first).toBe(second);
    expect(first).not.toBe(other);
  });

  it("encodes and decodes c1 custom_id payloads with escaped delimiters and empty slots", async () => {
    const raw = await Effect.runPromise(encodeCustomId("tk_close", ["a:b", "", "c\\d"]));
    const decoded = await Effect.runPromise(decodeCustomId(raw));

    expect(raw).toBe("c1:tk_close:a\\:b::c\\\\d");
    expect(decoded).toEqual({
      version: "c1",
      routeKey: "tk_close",
      params: ["a:b", "", "c\\d"],
    });
  });

  it("fails with CustomIdOverflowError when post-escape length exceeds 100 characters", async () => {
    const exit = await Effect.runPromiseExit(encodeCustomId("tk", ["a".repeat(95)]));

    expect(Exit.isFailure(exit)).toBe(true);
  });
});
