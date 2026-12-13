import { Effect, Schema } from "effect";
import { Action, Base62, CustomId, SnowflakeBase62, UpdateResponder } from "../../src/index.ts";
import { bench, defineSuite } from "../harness.ts";

const SNOWFLAKE = "1289456123456789012";
const SNOWFLAKE_BIGINT = 1289456123456789012n;

const encodeSnowflake = Schema.encodeSync(SnowflakeBase62);
const decodeSnowflake = Schema.decodeSync(SnowflakeBase62);

const PLAIN_CUSTOM_ID = Effect.runSync(CustomId.encode("aB3x9Q", ["42", SNOWFLAKE]));
const ESCAPED_PARAMS = ["guild:123\\abc", "user:456\\def", "page:99\\ok"] as const;
const ESCAPED_CUSTOM_ID = Effect.runSync(CustomId.encode("aB3x9Q", ESCAPED_PARAMS));
const BASE62_SNOWFLAKE = encodeSnowflake(SNOWFLAKE);

const explicitButton = Action.button({
  id: "vote",
  params: [SnowflakeBase62, Schema.FiniteFromString] as const,
  ackPolicy: "Immediate",
  handler: () => Effect.flatMap(UpdateResponder, (r) => r.update("ok")),
});

const hashedButton = Action.bindPath(
  Action.button({
    params: [SnowflakeBase62, Schema.FiniteFromString] as const,
    ackPolicy: "Immediate",
    handler: () => Effect.flatMap(UpdateResponder, (r) => r.update("ok")),
  }),
  "actions/poll/vote",
);

const linkedVote = Action.link<typeof hashedButton>(
  "actions/poll/vote",
  Effect.runSync(CustomId.hashRoutePath("actions/poll/vote")),
);

export const customIdSuite = defineSuite({
  name: "custom-id",
  cases: [
    bench("CustomId.encode (plain)", () =>
      Effect.runSync(CustomId.encode("aB3x9Q", ["42", SNOWFLAKE]))),
    bench("CustomId.decode (plain)", () => Effect.runSync(CustomId.decode(PLAIN_CUSTOM_ID))),
    bench("CustomId.encode (escaped)", () =>
      Effect.runSync(CustomId.encode("aB3x9Q", ESCAPED_PARAMS))),
    bench("CustomId.decode (escaped)", () => Effect.runSync(CustomId.decode(ESCAPED_CUSTOM_ID))),
    bench("Base62.encode + decode (uint64)", () => {
      const encoded = Base62.encode(SNOWFLAKE_BIGINT);
      return Effect.runSync(Base62.decode(encoded));
    }),
    bench("SnowflakeBase62 encode + decode", () => {
      const enc = encodeSnowflake(SNOWFLAKE);
      return decodeSnowflake(enc) + BASE62_SNOWFLAKE.length;
    }),
    bench("CustomId.hashRoutePath", () =>
      Effect.runSync(CustomId.hashRoutePath("actions/poll/vote"))),
    bench("Action.button(id).customId x25 buttons", () => {
      let last = "";
      for (let i = 0; i < 25; i++) {
        last = Effect.runSync(explicitButton.customId([SNOWFLAKE, i]));
      }
      return last;
    }),
    bench("Action.button(hashed).customId x25 buttons", () => {
      let last = "";
      for (let i = 0; i < 25; i++) {
        last = Effect.runSync(hashedButton.customId([SNOWFLAKE, i]));
      }
      return last;
    }),
    bench("Action.link (bound) x25 buttons", () => {
      let last = "";
      for (let i = 0; i < 25; i++) {
        last = linkedVote(SNOWFLAKE, i);
      }
      return last;
    }),
  ],
});
