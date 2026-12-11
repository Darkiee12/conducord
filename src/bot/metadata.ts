import { Predicate, Schema } from "effect";
import { ApplicationIntegrationType } from "effecord/model/application";
import { InteractionContextType } from "effecord/model/interaction";

declare const ConducordTypeErrorBrand: unique symbol;

export interface ConducordTypeError<Message extends string> {
  readonly [ConducordTypeErrorBrand]: Message;
}

export const IntegrationTypeName = Schema.Literals(["guild", "user"]);

export type IntegrationTypeName = typeof IntegrationTypeName.Type;

export const InteractionContextName = Schema.Literals(["guild", "bot-dm", "private-channel"]);

export type InteractionContextName = typeof InteractionContextName.Type;

export type IntegrationTypeInput = ApplicationIntegrationType | IntegrationTypeName;

export type InteractionContextInput = InteractionContextType | InteractionContextName;

const INTEGRATION_TYPE_MAP: Readonly<Record<IntegrationTypeName, ApplicationIntegrationType>> = {
  guild: ApplicationIntegrationType.enums.GuildInstall,
  user: ApplicationIntegrationType.enums.UserInstall,
};

const INTERACTION_CONTEXT_MAP: Readonly<Record<InteractionContextName, InteractionContextType>> = {
  guild: InteractionContextType.enums.Guild,
  "bot-dm": InteractionContextType.enums.BotDm,
  "private-channel": InteractionContextType.enums.PrivateChannel,
};

export const encodeIntegrationType = (input: IntegrationTypeInput): ApplicationIntegrationType =>
  Predicate.isString(input) ? INTEGRATION_TYPE_MAP[input] : input;

export const encodeIntegrationTypes = (
  inputs: ReadonlyArray<IntegrationTypeInput>,
): ReadonlyArray<ApplicationIntegrationType> => inputs.map(encodeIntegrationType);

export const encodeInteractionContext = (input: InteractionContextInput): InteractionContextType =>
  Predicate.isString(input) ? INTERACTION_CONTEXT_MAP[input] : input;

export const encodeInteractionContexts = (
  inputs: ReadonlyArray<InteractionContextInput>,
): ReadonlyArray<InteractionContextType> => inputs.map(encodeInteractionContext);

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

type ValidIdentifierName<
  S extends string,
  Brand extends string,
  Label extends string,
> = S extends Brand
  ? S
  : string extends S
    ? ConducordTypeError<`${Label} must be a string literal or branded ${Label}`>
    : S extends ""
      ? ConducordTypeError<`${Label} must not be empty (1-32 characters)`>
      : ContainsWhitespace<S> extends true
        ? ConducordTypeError<`${Label} must not contain whitespace`>
        : ContainsInvalidAsciiPunctuation<S> extends true
          ? ConducordTypeError<`${Label} must only contain lowercase letters, numbers, '-' or '_'`>
          : S extends Lowercase<S>
            ? ExceedsMaxLength<S, 32> extends true
              ? ConducordTypeError<`${Label} must be at most 32 characters`>
              : S
            : ConducordTypeError<`${Label} must be lowercase`>;

export type ValidSlashName<S extends string> = ValidIdentifierName<
  S,
  SlashCommandName,
  "Slash command name"
>;

export type ValidContextMenuName<S extends string> = S extends ContextMenuCommandName
  ? S
  : string extends S
    ? ConducordTypeError<"Context menu command name must be a string literal or branded ContextMenuCommandName">
    : S extends ""
      ? ConducordTypeError<"Context menu command name must not be empty (1-32 characters)">
      : ExceedsMaxLength<S, 32> extends true
        ? ConducordTypeError<"Context menu command name must be at most 32 characters">
        : S;

export type ValidCommandDescription<S extends string> = S extends CommandDescription
  ? S
  : string extends S
    ? ConducordTypeError<"Command description must be a string literal or branded CommandDescription">
    : S extends ""
      ? ConducordTypeError<"Command description must not be empty (1-100 characters)">
      : ExceedsMaxLength<S, 100> extends true
        ? ConducordTypeError<"Command description must be at most 100 characters">
        : S;

export type ValidOptionName<S extends string> = ValidIdentifierName<S, OptionName, "Option name">;

export type ValidOptionsMap<Opts> = {
  readonly [K in keyof Opts]: K extends string
    ? ValidOptionName<K> extends ConducordTypeError<infer Msg>
      ? ConducordTypeError<Msg>
      : Opts[K]
    : Opts[K];
};
