import { describe, expect, test } from "bun:test";
import { CONDUCORD_VERSION } from "../src/index.ts";

describe("conducord", () => {
  test("exports version", () => {
    expect(CONDUCORD_VERSION).toBe("0.1.0-alpha.0");
  });
});
