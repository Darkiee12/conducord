import { Data, Effect, Option } from "effect";
import type { UserId } from "effecord/model/user";
import { PrefixArgumentError } from "./errors.js";
import {
  decodePrefixOptionValue,
  type AnyPrefixOptionDescriptor,
  type InferPrefixArgs,
  type PrefixOptionBaseValue,
  type PrefixOptionKind,
} from "./options.js";
import type { PrefixResolverResult } from "./types.js";

export type MentionMatch = Data.TaggedEnum<{
  readonly MentionOnly: { readonly matchedPrefix: string };
  readonly MentionCommand: { readonly matchedPrefix: string; readonly rest: string };
}>;

export const MentionMatch = Data.taggedEnum<MentionMatch>();

export interface CustomPrefixMatch {
  readonly matchedPrefix: string;
  readonly rest: string;
}

export interface TokenSpan {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface ParsedCommandLine {
  readonly commandName: string;
  readonly argsSlice: string;
  readonly tokens: ReadonlyArray<TokenSpan>;
  readonly rawArgs: ReadonlyArray<string>;
}

const isWhitespace = (char: string): boolean => char.trim().length === 0;

export const matchBotMention = (
  content: string,
  botUserId: UserId,
): Option.Option<MentionMatch> => {
  const trimmed = content.trim();
  const standardMention = `<@${botUserId}>`;
  const nicknameMention = `<@!${botUserId}>`;

  if (trimmed === standardMention || trimmed === nicknameMention) {
    return Option.some(MentionMatch.MentionOnly({ matchedPrefix: trimmed }));
  }

  const leadingTrimmed = content.trimStart();

  const matchedPrefix = leadingTrimmed.startsWith(standardMention)
    ? standardMention
    : leadingTrimmed.startsWith(nicknameMention)
      ? nicknameMention
      : undefined;

  if (matchedPrefix === undefined) {
    return Option.none();
  }

  const afterMention = leadingTrimmed.slice(matchedPrefix.length);
  const firstChar = afterMention[0];

  if (firstChar === undefined || !isWhitespace(firstChar)) {
    return Option.none();
  }

  const rest = afterMention.trimStart();

  if (rest.length === 0) {
    return Option.some(MentionMatch.MentionOnly({ matchedPrefix }));
  }

  return Option.some(MentionMatch.MentionCommand({ matchedPrefix, rest }));
};

export const normalizePrefixes = (result: PrefixResolverResult): ReadonlyArray<string> => {
  const list = Option.isOption(result)
    ? Option.match(result, {
        onNone: () => [],
        onSome: (prefix) => [prefix],
      })
    : result;

  const nonEmpty: Array<string> = [];

  for (const prefix of list) {
    if (prefix.length > 0) {
      nonEmpty.push(prefix);
    }
  }

  nonEmpty.sort((a, b) => b.length - a.length);

  return nonEmpty;
};

export const matchCustomPrefix = (
  content: string,
  result: PrefixResolverResult,
): Option.Option<CustomPrefixMatch> => {
  const prefixes = normalizePrefixes(result);

  for (const prefix of prefixes) {
    if (content.startsWith(prefix)) {
      const rest = content.slice(prefix.length).trimStart();

      if (rest.length === 0) {
        return Option.none();
      }

      return Option.some({ matchedPrefix: prefix, rest });
    }
  }

  return Option.none();
};

export const tokenizeWithSpans = (input: string): ReadonlyArray<TokenSpan> => {
  const tokens: Array<TokenSpan> = [];
  let index = 0;

  while (index < input.length) {
    while (index < input.length) {
      const char = input[index];

      if (char === undefined || !isWhitespace(char)) {
        break;
      }

      index += 1;
    }

    if (index >= input.length) {
      break;
    }

    const start = index;

    while (index < input.length) {
      const char = input[index];

      if (char === undefined || isWhitespace(char)) {
        break;
      }

      index += 1;
    }

    tokens.push({
      text: input.slice(start, index),
      start,
      end: index,
    });
  }

  return tokens;
};

export const parseCommandLine = (rest: string): Option.Option<ParsedCommandLine> => {
  const trimmed = rest.trimStart();

  if (trimmed.length === 0) {
    return Option.none();
  }

  let endOfCommand = 0;

  while (endOfCommand < trimmed.length) {
    const char = trimmed[endOfCommand];

    if (char === undefined || isWhitespace(char)) {
      break;
    }

    endOfCommand += 1;
  }

  const commandName = trimmed.slice(0, endOfCommand);
  const argsSlice = trimmed.slice(endOfCommand).trimStart();
  const tokens = tokenizeWithSpans(argsSlice);
  const rawArgs = tokens.map((token) => token.text);

  return Option.some({
    commandName,
    argsSlice,
    tokens,
    rawArgs,
  });
};

type ParsedValue =
  | PrefixOptionBaseValue<PrefixOptionKind>
  | Option.Option<PrefixOptionBaseValue<PrefixOptionKind>>;

export function parsePositionalArgs<const Args extends ReadonlyArray<AnyPrefixOptionDescriptor>>(
  commandName: string,
  descriptors: Args,
  argsSlice: string,
  tokens: ReadonlyArray<TokenSpan>,
): Effect.Effect<InferPrefixArgs<Args>, PrefixArgumentError>;
export function parsePositionalArgs(
  commandName: string,
  descriptors: ReadonlyArray<AnyPrefixOptionDescriptor>,
  argsSlice: string,
  tokens: ReadonlyArray<TokenSpan>,
): Effect.Effect<Record<string, ParsedValue>, PrefixArgumentError> {
  return Effect.gen(function* () {
    const parsed: Record<string, ParsedValue> = {};

    for (let i = 0; i < descriptors.length; i += 1) {
      const descriptor = descriptors[i];

      if (descriptor === undefined) {
        continue;
      }

      const token = tokens[i];

      if (descriptor.kind === "rest") {
        const restValue = token === undefined ? "" : argsSlice.slice(token.start).trimEnd();

        if (restValue.length === 0) {
          if (descriptor.required) {
            return yield* new PrefixArgumentError({
              commandName,
              argName: descriptor.name,
              expected: descriptor.kind,
              raw: Option.none(),
              reason: `Missing required argument "${descriptor.name}".`,
            });
          }

          parsed[descriptor.name] = Option.none();
          continue;
        }

        const decoded = yield* decodePrefixOptionValue(commandName, descriptor, restValue);

        parsed[descriptor.name] = descriptor.required ? decoded : Option.some(decoded);
        continue;
      }

      if (token === undefined) {
        if (descriptor.required) {
          return yield* new PrefixArgumentError({
            commandName,
            argName: descriptor.name,
            expected: descriptor.kind,
            raw: Option.none(),
            reason: `Missing required argument "${descriptor.name}".`,
          });
        }

        parsed[descriptor.name] = Option.none();
        continue;
      }

      const decoded = yield* decodePrefixOptionValue(commandName, descriptor, token.text);

      parsed[descriptor.name] = descriptor.required ? decoded : Option.some(decoded);
    }

    return parsed;
  });
}
