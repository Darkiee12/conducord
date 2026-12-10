import { Predicate, Schema } from "effect";
import { ApplicationIntegrationType } from "effecord/model/application";
import { InteractionContextType } from "effecord/model/interaction";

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

type ValidIdentifierName<S extends string, Brand extends string> = S extends Brand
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

export type ValidSlashName<S extends string> = ValidIdentifierName<S, SlashCommandName>;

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

export type ValidOptionName<S extends string> = ValidIdentifierName<S, OptionName>;

export type ValidOptionsMap<Opts> = {
  readonly [K in keyof Opts]: K extends string
    ? ValidOptionName<K> extends never
      ? never
      : Opts[K]
    : Opts[K];
};
