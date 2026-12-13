import { Effect, Option, Schema } from "effect";
import { UserId } from "effecord/model/user";
import {
  PrefixOption,
  matchBotMention,
  matchCustomPrefix,
  parseCommandLine,
  parsePositionalArgs,
  tokenizeWithSpans,
} from "../../src/prefix/index.ts";
import { bench, defineSuite } from "../harness.ts";

const decodeUserId = Schema.decodeUnknownSync(UserId);
const BOT_USER_ID = decodeUserId("100000000000000001");

const SHORT_CMD = "ban <@123456789012345678> 7";
const LONG_CMD =
  'announce "Release v0.4.2" --silent true "New Starlight docs, TypeDoc API reference, and benchmark suite are live across all shards!"';

const argDefs = [
  PrefixOption.user("target"),
  PrefixOption.integer("days"),
  PrefixOption.boolean("silent", { required: false }),
  PrefixOption.rest("reason", { required: false }),
] as const;

const parsedLongArgs = Option.getOrThrow(
  parseCommandLine("ban <@123456789012345678> 7 true Repeated spam across channels"),
);

const singlePrefix = ["!"] as const;
const fivePrefixes = ["!", "?", "c!", "bot ", ">>"] as const;

export const prefixSuite = defineSuite({
  name: "prefix",
  cases: [
    bench("tokenizeWithSpans (short, 3 tokens)", () => tokenizeWithSpans(SHORT_CMD)),
    bench("tokenizeWithSpans (long, quoted + 18 tokens)", () => tokenizeWithSpans(LONG_CMD)),
    bench("parseCommandLine (short)", () => parseCommandLine(SHORT_CMD)),
    bench("parseCommandLine (long)", () => parseCommandLine(LONG_CMD)),
    bench("matchCustomPrefix (1 prefix, hit)", () => matchCustomPrefix("!ping", singlePrefix)),
    bench("matchCustomPrefix (5 prefixes, hit)", () => matchCustomPrefix("bot ping", fivePrefixes)),
    bench("matchCustomPrefix (5 prefixes, miss)", () =>
      matchCustomPrefix("just a regular chat message in guild", fivePrefixes)),
    bench("matchBotMention (hit)", () =>
      matchBotMention("<@100000000000000001> ping", BOT_USER_ID)),
    bench("matchBotMention (miss)", () =>
      matchBotMention("hello everyone how is it going", BOT_USER_ID)),
    bench("parsePositionalArgs (user + int + bool + rest)", () =>
      Effect.runSync(
        parsePositionalArgs("ban", argDefs, parsedLongArgs.argsSlice, parsedLongArgs.tokens),
      )),
  ],
});
