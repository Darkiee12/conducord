import { Array as Arr, Data, Effect, HashMap, Match, Option, Record as EffectRecord } from "effect";
import type {
  NumericOptionChoice,
  ResolvedAttachmentOption,
  ResolvedChannelOption,
  ResolvedMentionableOption,
  ResolvedRoleOption,
  ResolvedUserOption,
  StringOptionChoice,
} from "effecord/interactions";
import type { ChannelType } from "effecord/model/channel";
import {
  ApplicationCommandOptionType,
  type ApplicationCommandOption,
  type LocalizationMap,
} from "effecord/model/interaction";
import { SlashOptionValue, type SlashOptionMap } from "#bot/invocation";
import type {
  CommandDescription,
  ConducordTypeError,
  ValidCommandDescription,
} from "#bot/metadata";

export class SlashOptionError extends Data.TaggedError("SlashOptionError")<{
  readonly optionName: string;
  readonly expectedKind: AnyCommandOptionDescriptor["kind"];
  readonly reason: string;
}> {}

export interface BaseOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> {
  readonly description: Desc & ValidCommandDescription<Desc>;
  readonly required?: Required;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}

export type StringOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
  HasAutocomplete extends boolean = false,
> = BaseOptionConfig<Required, Desc> & {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly autocomplete?: HasAutocomplete;
} & (HasAutocomplete extends true
    ? {
        readonly choices?: never;
      }
    : {
        readonly choices?: ReadonlyArray<StringOptionChoice>;
      });

export type IntegerOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
  HasAutocomplete extends boolean = false,
> = BaseOptionConfig<Required, Desc> & {
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly autocomplete?: HasAutocomplete;
} & (HasAutocomplete extends true
    ? {
        readonly choices?: never;
      }
    : {
        readonly choices?: ReadonlyArray<NumericOptionChoice>;
      });

export type NumberOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
  HasAutocomplete extends boolean = false,
> = BaseOptionConfig<Required, Desc> & {
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly autocomplete?: HasAutocomplete;
} & (HasAutocomplete extends true
    ? {
        readonly choices?: never;
      }
    : {
        readonly choices?: ReadonlyArray<NumericOptionChoice>;
      });

export type BooleanOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> = BaseOptionConfig<Required, Desc>;

export type UserOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> = BaseOptionConfig<Required, Desc>;

export interface ChannelOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> extends BaseOptionConfig<Required, Desc> {
  readonly channelTypes?: ReadonlyArray<ChannelType>;
}

export type RoleOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> = BaseOptionConfig<Required, Desc>;

export type MentionableOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> = BaseOptionConfig<Required, Desc>;

export type AttachmentOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> = BaseOptionConfig<Required, Desc>;

export interface BaseOptionDescriptor<Required extends boolean> {
  readonly description: string;
  readonly required: Required;
  readonly nameLocalizations: Option.Option<LocalizationMap>;
  readonly descriptionLocalizations: Option.Option<LocalizationMap>;
}

export interface StringOptionDescriptor<
  Required extends boolean = false,
  HasAutocomplete extends boolean = false,
  Value extends string = string,
> extends BaseOptionDescriptor<Required> {
  readonly _value?: () => Value;
  readonly kind: "string";
  readonly minLength: Option.Option<number>;
  readonly maxLength: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<StringOptionChoice>>;
  readonly autocomplete: HasAutocomplete;
}

export interface IntegerOptionDescriptor<
  Required extends boolean = false,
  HasAutocomplete extends boolean = false,
  Value extends number = number,
> extends BaseOptionDescriptor<Required> {
  readonly _value?: () => Value;
  readonly kind: "integer";
  readonly minValue: Option.Option<number>;
  readonly maxValue: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<NumericOptionChoice>>;
  readonly autocomplete: HasAutocomplete;
}

export interface NumberOptionDescriptor<
  Required extends boolean = false,
  HasAutocomplete extends boolean = false,
  Value extends number = number,
> extends BaseOptionDescriptor<Required> {
  readonly _value?: () => Value;
  readonly kind: "number";
  readonly minValue: Option.Option<number>;
  readonly maxValue: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<NumericOptionChoice>>;
  readonly autocomplete: HasAutocomplete;
}

type SimpleOptionKind = "boolean" | "user" | "role" | "mentionable" | "attachment";

interface SimpleOptionDescriptor<
  Kind extends SimpleOptionKind,
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: Kind;
}

export type BooleanOptionDescriptor<Required extends boolean = false> = SimpleOptionDescriptor<
  "boolean",
  Required
>;

export type UserOptionDescriptor<Required extends boolean = false> = SimpleOptionDescriptor<
  "user",
  Required
>;

export interface ChannelOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "channel";
  readonly channelTypes: Option.Option<ReadonlyArray<ChannelType>>;
}

export type RoleOptionDescriptor<Required extends boolean = false> = SimpleOptionDescriptor<
  "role",
  Required
>;

export type MentionableOptionDescriptor<Required extends boolean = false> = SimpleOptionDescriptor<
  "mentionable",
  Required
>;

export type AttachmentOptionDescriptor<Required extends boolean = false> = SimpleOptionDescriptor<
  "attachment",
  Required
>;

export type AnyCommandOptionDescriptor =
  | StringOptionDescriptor<boolean, boolean>
  | IntegerOptionDescriptor<boolean, boolean>
  | NumberOptionDescriptor<boolean, boolean>
  | BooleanOptionDescriptor<boolean>
  | UserOptionDescriptor<boolean>
  | ChannelOptionDescriptor<boolean>
  | RoleOptionDescriptor<boolean>
  | MentionableOptionDescriptor<boolean>
  | AttachmentOptionDescriptor<boolean>;

export type CommandOptionsSchema = {
  readonly [K: string]: AnyCommandOptionDescriptor;
};

export type BaseOptionValue<D extends AnyCommandOptionDescriptor> =
  D extends StringOptionDescriptor<boolean, boolean, infer Value>
    ? Value
    : D extends IntegerOptionDescriptor<boolean, boolean, infer Value>
      ? Value
      : D extends NumberOptionDescriptor<boolean, boolean, infer Value>
        ? Value
        : D extends BooleanOptionDescriptor<boolean>
          ? boolean
          : D extends UserOptionDescriptor<boolean>
            ? ResolvedUserOption
            : D extends ChannelOptionDescriptor<boolean>
              ? ResolvedChannelOption
              : D extends RoleOptionDescriptor<boolean>
                ? ResolvedRoleOption
                : D extends MentionableOptionDescriptor<boolean>
                  ? ResolvedMentionableOption
                  : ResolvedAttachmentOption;

export type InferCommandOptions<Opts extends CommandOptionsSchema> = {
  readonly [K in keyof Opts]: Opts[K]["required"] extends true
    ? BaseOptionValue<Opts[K]>
    : Option.Option<BaseOptionValue<Opts[K]>>;
};

export type InferAutocompleteOptions<Opts extends CommandOptionsSchema> = {
  readonly [K in keyof Opts]: Option.Option<BaseOptionValue<Opts[K]>>;
};

export type AutocompleteOptionKeys<Opts extends CommandOptionsSchema> = {
  readonly [K in keyof Opts]: Opts[K] extends { readonly autocomplete: true } ? K : never;
}[keyof Opts];

export type AutocompleteFocusedValue<D extends AnyCommandOptionDescriptor> =
  D extends StringOptionDescriptor<boolean, boolean> ? string : string | number;

export type AutocompleteChoiceFor<D extends AnyCommandOptionDescriptor> =
  D extends StringOptionDescriptor<boolean, boolean> ? StringOptionChoice : NumericOptionChoice;

type ChoiceValue<Choices, Fallback> = [Choices] extends [undefined]
  ? Fallback
  : NonNullable<Choices> extends readonly []
    ? Fallback
    : NonNullable<Choices> extends ReadonlyArray<{ readonly value: infer V extends Fallback }>
      ? [V] extends [never]
        ? Fallback
        : V
      : Fallback;

type ValidAutocompleteChoices<
  HasAutocomplete extends boolean,
  Choices,
> = HasAutocomplete extends true
  ? [Choices] extends [undefined]
    ? {}
    : ConducordTypeError<"CommandOption cannot specify both 'autocomplete: true' and 'choices'">
  : {};

const baseOptionFields = (config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}): BaseOptionDescriptor<boolean> => ({
  description: config.description,
  required: config.required ?? false,
  nameLocalizations: Option.fromUndefinedOr(config.nameLocalizations),
  descriptionLocalizations: Option.fromUndefinedOr(config.descriptionLocalizations),
});

function makeStringOption<
  const Desc extends string,
  const Required extends boolean = false,
  const HasAutocomplete extends boolean = false,
  const Choices extends ReadonlyArray<StringOptionChoice> | undefined = undefined,
>(
  config: BaseOptionConfig<Required, Desc> & {
    readonly minLength?: number;
    readonly maxLength?: number;
    readonly autocomplete?: HasAutocomplete;
    readonly choices?: Choices;
  } & ValidAutocompleteChoices<HasAutocomplete, Choices>,
): StringOptionDescriptor<Required, HasAutocomplete, ChoiceValue<Choices, string>>;
function makeStringOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly choices?: ReadonlyArray<StringOptionChoice>;
  readonly autocomplete?: boolean;
}): StringOptionDescriptor<boolean, boolean> {
  return {
    kind: "string",
    ...baseOptionFields(config),
    minLength: Option.fromUndefinedOr(config.minLength),
    maxLength: Option.fromUndefinedOr(config.maxLength),
    choices: Option.fromUndefinedOr(config.choices),
    autocomplete: config.autocomplete ?? false,
  };
}

function makeIntegerOption<
  const Desc extends string,
  const Required extends boolean = false,
  const HasAutocomplete extends boolean = false,
  const Choices extends ReadonlyArray<NumericOptionChoice> | undefined = undefined,
>(
  config: BaseOptionConfig<Required, Desc> & {
    readonly minValue?: number;
    readonly maxValue?: number;
    readonly autocomplete?: HasAutocomplete;
    readonly choices?: Choices;
  } & ValidAutocompleteChoices<HasAutocomplete, Choices>,
): IntegerOptionDescriptor<Required, HasAutocomplete, ChoiceValue<Choices, number>>;
function makeIntegerOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}): IntegerOptionDescriptor<boolean, boolean> {
  return {
    kind: "integer",
    ...baseOptionFields(config),
    minValue: Option.fromUndefinedOr(config.minValue),
    maxValue: Option.fromUndefinedOr(config.maxValue),
    choices: Option.fromUndefinedOr(config.choices),
    autocomplete: config.autocomplete ?? false,
  };
}

function makeNumberOption<
  const Desc extends string,
  const Required extends boolean = false,
  const HasAutocomplete extends boolean = false,
  const Choices extends ReadonlyArray<NumericOptionChoice> | undefined = undefined,
>(
  config: BaseOptionConfig<Required, Desc> & {
    readonly minValue?: number;
    readonly maxValue?: number;
    readonly autocomplete?: HasAutocomplete;
    readonly choices?: Choices;
  } & ValidAutocompleteChoices<HasAutocomplete, Choices>,
): NumberOptionDescriptor<Required, HasAutocomplete, ChoiceValue<Choices, number>>;
function makeNumberOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}): NumberOptionDescriptor<boolean, boolean> {
  return {
    kind: "number",
    ...baseOptionFields(config),
    minValue: Option.fromUndefinedOr(config.minValue),
    maxValue: Option.fromUndefinedOr(config.maxValue),
    choices: Option.fromUndefinedOr(config.choices),
    autocomplete: config.autocomplete ?? false,
  };
}

function makeBooleanOption<const Desc extends string, const Required extends boolean = false>(
  config: BooleanOptionConfig<Required, Desc>,
): BooleanOptionDescriptor<Required>;
function makeBooleanOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}): BooleanOptionDescriptor<boolean> {
  return {
    kind: "boolean",
    ...baseOptionFields(config),
  };
}

function makeUserOption<const Desc extends string, const Required extends boolean = false>(
  config: UserOptionConfig<Required, Desc>,
): UserOptionDescriptor<Required>;
function makeUserOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}): UserOptionDescriptor<boolean> {
  return {
    kind: "user",
    ...baseOptionFields(config),
  };
}

function makeChannelOption<const Desc extends string, const Required extends boolean = false>(
  config: ChannelOptionConfig<Required, Desc>,
): ChannelOptionDescriptor<Required>;
function makeChannelOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
  readonly channelTypes?: ReadonlyArray<ChannelType>;
}): ChannelOptionDescriptor<boolean> {
  return {
    kind: "channel",
    ...baseOptionFields(config),
    channelTypes: Option.fromUndefinedOr(config.channelTypes),
  };
}

function makeRoleOption<const Desc extends string, const Required extends boolean = false>(
  config: RoleOptionConfig<Required, Desc>,
): RoleOptionDescriptor<Required>;
function makeRoleOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}): RoleOptionDescriptor<boolean> {
  return {
    kind: "role",
    ...baseOptionFields(config),
  };
}

function makeMentionableOption<const Desc extends string, const Required extends boolean = false>(
  config: MentionableOptionConfig<Required, Desc>,
): MentionableOptionDescriptor<Required>;
function makeMentionableOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}): MentionableOptionDescriptor<boolean> {
  return {
    kind: "mentionable",
    ...baseOptionFields(config),
  };
}

function makeAttachmentOption<const Desc extends string, const Required extends boolean = false>(
  config: AttachmentOptionConfig<Required, Desc>,
): AttachmentOptionDescriptor<Required>;
function makeAttachmentOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}): AttachmentOptionDescriptor<boolean> {
  return {
    kind: "attachment",
    ...baseOptionFields(config),
  };
}

const localizationFields = (descriptor: BaseOptionDescriptor<boolean>) => ({
  ...Option.match(descriptor.nameLocalizations, {
    onNone: () => ({}),
    onSome: (nameLocalizations) => ({ nameLocalizations }),
  }),
  ...Option.match(descriptor.descriptionLocalizations, {
    onNone: () => ({}),
    onSome: (descriptionLocalizations) => ({ descriptionLocalizations }),
  }),
});

const autocompleteField = (autocomplete: boolean) =>
  Option.match(autocomplete ? Option.some(true as const) : Option.none(), {
    onNone: () => ({}),
    onSome: (value) => ({ autocomplete: value }),
  });

const compileStringOption = (
  name: string,
  descriptor: StringOptionDescriptor<boolean, boolean>,
): ApplicationCommandOption => ({
  type: ApplicationCommandOptionType.enums.String,
  name,
  description: descriptor.description,
  required: descriptor.required,
  ...Option.match(descriptor.minLength, {
    onNone: () => ({}),
    onSome: (minLength) => ({ minLength }),
  }),
  ...Option.match(descriptor.maxLength, {
    onNone: () => ({}),
    onSome: (maxLength) => ({ maxLength }),
  }),
  ...Option.match(descriptor.choices, {
    onNone: () => ({}),
    onSome: (choices) => ({ choices }),
  }),
  ...autocompleteField(descriptor.autocomplete),
  ...localizationFields(descriptor),
});

const compileNumericOption = (
  name: string,
  descriptor: IntegerOptionDescriptor<boolean, boolean> | NumberOptionDescriptor<boolean, boolean>,
): ApplicationCommandOption => ({
  type:
    descriptor.kind === "integer"
      ? ApplicationCommandOptionType.enums.Integer
      : ApplicationCommandOptionType.enums.Number,
  name,
  description: descriptor.description,
  required: descriptor.required,
  ...Option.match(descriptor.minValue, {
    onNone: () => ({}),
    onSome: (minValue) => ({ minValue }),
  }),
  ...Option.match(descriptor.maxValue, {
    onNone: () => ({}),
    onSome: (maxValue) => ({ maxValue }),
  }),
  ...Option.match(descriptor.choices, {
    onNone: () => ({}),
    onSome: (choices) => ({ choices }),
  }),
  ...autocompleteField(descriptor.autocomplete),
  ...localizationFields(descriptor),
});

const compileChannelOption = (
  name: string,
  descriptor: ChannelOptionDescriptor<boolean>,
): ApplicationCommandOption => ({
  type: ApplicationCommandOptionType.enums.Channel,
  name,
  description: descriptor.description,
  required: descriptor.required,
  ...Option.match(descriptor.channelTypes, {
    onNone: () => ({}),
    onSome: (channelTypes) => ({ channelTypes }),
  }),
  ...localizationFields(descriptor),
});

type SimpleOptionType =
  | typeof ApplicationCommandOptionType.enums.Boolean
  | typeof ApplicationCommandOptionType.enums.User
  | typeof ApplicationCommandOptionType.enums.Role
  | typeof ApplicationCommandOptionType.enums.Mentionable
  | typeof ApplicationCommandOptionType.enums.Attachment;

const compileSimpleOption = (
  type: SimpleOptionType,
  name: string,
  descriptor: BaseOptionDescriptor<boolean>,
): ApplicationCommandOption => ({
  type,
  name,
  description: descriptor.description,
  required: descriptor.required,
  ...localizationFields(descriptor),
});

const compileSingleOption = (
  name: string,
  descriptor: AnyCommandOptionDescriptor,
): ApplicationCommandOption =>
  Match.value(descriptor).pipe(
    Match.discriminatorsExhaustive("kind")({
      string: (d) => compileStringOption(name, d),
      integer: (d) => compileNumericOption(name, d),
      number: (d) => compileNumericOption(name, d),
      boolean: (d) => compileSimpleOption(ApplicationCommandOptionType.enums.Boolean, name, d),
      user: (d) => compileSimpleOption(ApplicationCommandOptionType.enums.User, name, d),
      channel: (d) => compileChannelOption(name, d),
      role: (d) => compileSimpleOption(ApplicationCommandOptionType.enums.Role, name, d),
      mentionable: (d) =>
        compileSimpleOption(ApplicationCommandOptionType.enums.Mentionable, name, d),
      attachment: (d) =>
        compileSimpleOption(ApplicationCommandOptionType.enums.Attachment, name, d),
    }),
  );

export interface CompiledCommandOptionEntry {
  readonly name: string;
  readonly descriptor: AnyCommandOptionDescriptor;
  readonly discordOption: ApplicationCommandOption;
}

export interface CompiledCommandOptions<Opts extends CommandOptionsSchema = CommandOptionsSchema> {
  readonly _schema?: Opts;
  readonly entries: ReadonlyArray<CompiledCommandOptionEntry>;
  readonly discordOptions: ReadonlyArray<ApplicationCommandOption>;
}

const EMPTY_ENTRIES: ReadonlyArray<CompiledCommandOptionEntry> = [];
const EMPTY_DISCORD_OPTIONS: ReadonlyArray<ApplicationCommandOption> = [];

export const emptyCompiledCommandOptions = <
  Opts extends CommandOptionsSchema = CommandOptionsSchema,
>(): CompiledCommandOptions<Opts> => ({
  entries: EMPTY_ENTRIES,
  discordOptions: EMPTY_DISCORD_OPTIONS,
});

export const compileOptionsSchema = <Opts extends CommandOptionsSchema>(
  options: Option.Option<Opts>,
): CompiledCommandOptions<Opts> =>
  Option.match(options, {
    onNone: () => emptyCompiledCommandOptions<Opts>(),
    onSome: (schema) => {
      const entries = Arr.map(EffectRecord.toEntries(schema), ([name, descriptor]) => ({
        name,
        descriptor,
        discordOption: compileSingleOption(name, descriptor),
      }));

      return {
        entries,
        discordOptions: Arr.map(entries, (entry) => entry.discordOption),
      };
    },
  });

export const compileCommandOptions = (
  options: Option.Option<CommandOptionsSchema>,
): ReadonlyArray<ApplicationCommandOption> => compileOptionsSchema(options).discordOptions;

type AnyBaseOptionValue =
  | string
  | number
  | boolean
  | ResolvedUserOption
  | ResolvedChannelOption
  | ResolvedRoleOption
  | ResolvedMentionableOption
  | ResolvedAttachmentOption;

type ExtractedOptionValue = AnyBaseOptionValue | Option.Option<AnyBaseOptionValue>;

const matchOptionValue = (
  descriptor: AnyCommandOptionDescriptor,
  raw: SlashOptionValue,
): Option.Option<AnyBaseOptionValue> =>
  SlashOptionValue.$match(raw, {
    String: ({ value }) => (descriptor.kind === "string" ? Option.some(value) : Option.none()),
    Integer: ({ value }) => (descriptor.kind === "integer" ? Option.some(value) : Option.none()),
    Number: ({ value }) => (descriptor.kind === "number" ? Option.some(value) : Option.none()),
    Boolean: ({ value }) => (descriptor.kind === "boolean" ? Option.some(value) : Option.none()),
    User: ({ value }) => (descriptor.kind === "user" ? Option.some(value) : Option.none()),
    Channel: ({ value }) => (descriptor.kind === "channel" ? Option.some(value) : Option.none()),
    Role: ({ value }) => (descriptor.kind === "role" ? Option.some(value) : Option.none()),
    Mentionable: ({ value }) =>
      descriptor.kind === "mentionable" ? Option.some(value) : Option.none(),
    Attachment: ({ value }) =>
      descriptor.kind === "attachment" ? Option.some(value) : Option.none(),
  });

export function extractCompiledSlashOptions<Opts extends CommandOptionsSchema>(
  rawOptions: SlashOptionMap,
  compiled: CompiledCommandOptions<Opts>,
): Effect.Effect<InferCommandOptions<Opts>, SlashOptionError>;
export function extractCompiledSlashOptions(
  rawOptions: SlashOptionMap,
  compiled: CompiledCommandOptions,
): Effect.Effect<{ readonly [K: string]: ExtractedOptionValue }, SlashOptionError> {
  if (compiled.entries.length === 0) {
    return Effect.succeed({});
  }

  return Effect.suspend(() => {
    const extracted = EffectRecord.empty<string, ExtractedOptionValue>();

    for (const { name, descriptor } of compiled.entries) {
      const rawOption = HashMap.get(rawOptions, name);
      const matched = Option.flatMap(rawOption, (raw) => matchOptionValue(descriptor, raw));

      if (descriptor.required) {
        if (Option.isNone(matched)) {
          return Effect.fail(
            new SlashOptionError({
              optionName: name,
              expectedKind: descriptor.kind,
              reason: Option.isNone(rawOption)
                ? `Missing required slash option: ${name}`
                : `Slash option ${name} did not match expected type ${descriptor.kind}`,
            }),
          );
        }

        extracted[name] = matched.value;
      } else {
        if (Option.isSome(rawOption) && Option.isNone(matched)) {
          return Effect.fail(
            new SlashOptionError({
              optionName: name,
              expectedKind: descriptor.kind,
              reason: `Slash option ${name} did not match expected type ${descriptor.kind}`,
            }),
          );
        }

        extracted[name] = matched;
      }
    }

    return Effect.succeed(extracted);
  });
}

export const extractSlashOptions = <Opts extends CommandOptionsSchema>(
  rawOptions: SlashOptionMap,
  schema: Option.Option<Opts>,
): Effect.Effect<InferCommandOptions<Opts>, SlashOptionError> =>
  extractCompiledSlashOptions(rawOptions, compileOptionsSchema(schema));

type ExtractedAutocompleteOptionsMap = {
  readonly [K: string]: Option.Option<AnyBaseOptionValue>;
};

export function extractCompiledAutocompleteOptions<Opts extends CommandOptionsSchema>(
  rawOptions: SlashOptionMap,
  compiled: CompiledCommandOptions<Opts>,
): InferAutocompleteOptions<Opts>;
export function extractCompiledAutocompleteOptions(
  rawOptions: SlashOptionMap,
  compiled: CompiledCommandOptions,
): ExtractedAutocompleteOptionsMap {
  if (compiled.entries.length === 0) {
    return {};
  }

  return EffectRecord.fromIterableWith(compiled.entries, ({ name, descriptor }) => [
    name,
    Option.flatMap(HashMap.get(rawOptions, name), (raw) => matchOptionValue(descriptor, raw)),
  ]);
}

export const extractAutocompleteOptions = <Opts extends CommandOptionsSchema>(
  rawOptions: SlashOptionMap,
  schema: Option.Option<Opts>,
): InferAutocompleteOptions<Opts> =>
  extractCompiledAutocompleteOptions(rawOptions, compileOptionsSchema(schema));

export const CommandOption = {
  string: makeStringOption,
  integer: makeIntegerOption,
  number: makeNumberOption,
  boolean: makeBooleanOption,
  user: makeUserOption,
  channel: makeChannelOption,
  role: makeRoleOption,
  mentionable: makeMentionableOption,
  attachment: makeAttachmentOption,
  compile: compileCommandOptions,
  extract: extractSlashOptions,
  extractAutocomplete: extractAutocompleteOptions,
} as const;
