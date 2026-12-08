import { Schema } from "effect";

const SLASH_NAME_PATTERN = /^[-_\p{L}\p{N}\p{sc=Deva}\p{sc=Thai}]{1,32}$/u;

export const SlashCommandName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(32),
  Schema.isLowercased(),
  Schema.isPattern(SLASH_NAME_PATTERN),
).pipe(Schema.brand("SlashCommandName"));

export type SlashCommandName = typeof SlashCommandName.Type;

export const ContextMenuCommandName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(32),
).pipe(Schema.brand("ContextMenuCommandName"));

export type ContextMenuCommandName = typeof ContextMenuCommandName.Type;

export const OptionName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(32),
  Schema.isLowercased(),
  Schema.isPattern(SLASH_NAME_PATTERN),
).pipe(Schema.brand("OptionName"));

export type OptionName = typeof OptionName.Type;

export const CommandDescription = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
).pipe(Schema.brand("CommandDescription"));

export type CommandDescription = typeof CommandDescription.Type;

export type CommandName = SlashCommandName | ContextMenuCommandName;

type WhitespaceChar = " " | "\t" | "\n" | "\r";

type InvalidAsciiPunctuation =
  | "!"
  | '"'
  | "#"
  | "$"
  | "%"
  | "&"
  | "'"
  | "("
  | ")"
  | "*"
  | "+"
  | ","
  | "."
  | "/"
  | ":"
  | ";"
  | "<"
  | "="
  | ">"
  | "?"
  | "@"
  | "["
  | "\\"
  | "]"
  | "^"
  | "`"
  | "{"
  | "|"
  | "}"
  | "~";

type ContainsWhitespace<S extends string> = S extends `${string}${WhitespaceChar}${string}`
  ? true
  : false;

type ContainsInvalidAsciiPunctuation<S extends string> =
  S extends `${string}${InvalidAsciiPunctuation}${string}` ? true : false;

type ExceedsMaxLength<
  S extends string,
  Max extends number,
  Acc extends ReadonlyArray<1> = [],
> = Acc["length"] extends Max
  ? S extends ""
    ? false
    : true
  : S extends `${string}${infer Tail}`
    ? ExceedsMaxLength<Tail, Max, readonly [...Acc, 1]>
    : false;

export type ValidSlashName<S extends string> = S extends SlashCommandName
  ? S
  : string extends S
    ? never
    : S extends ""
      ? never
      : ContainsWhitespace<S> extends true
        ? never
        : ContainsInvalidAsciiPunctuation<S> extends true
          ? never
          : S extends Lowercase<S>
            ? ExceedsMaxLength<S, 32> extends true
              ? never
              : S
            : never;

export type ValidContextMenuName<S extends string> = S extends ContextMenuCommandName
  ? S
  : string extends S
    ? never
    : S extends ""
      ? never
      : ExceedsMaxLength<S, 32> extends true
        ? never
        : S;

export type ValidCommandDescription<S extends string> = S extends CommandDescription
  ? S
  : string extends S
    ? never
    : S extends ""
      ? never
      : ExceedsMaxLength<S, 100> extends true
        ? never
        : S;

export type ValidOptionName<S extends string> = S extends OptionName
  ? S
  : string extends S
    ? never
    : S extends ""
      ? never
      : ContainsWhitespace<S> extends true
        ? never
        : ContainsInvalidAsciiPunctuation<S> extends true
          ? never
          : S extends Lowercase<S>
            ? ExceedsMaxLength<S, 32> extends true
              ? never
              : S
            : never;

export type ValidOptionsMap<Opts> = {
  readonly [K in keyof Opts]: K extends string
    ? ValidOptionName<K> extends never
      ? never
      : Opts[K]
    : Opts[K];
};
