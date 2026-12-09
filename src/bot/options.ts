import { Data, Effect, HashMap, Option, Record as EffectRecord } from "effect";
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
import type { CommandDescription, ValidCommandDescription } from "#bot/metadata";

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
} & (HasAutocomplete extends true
    ? {
        readonly autocomplete: true;
        readonly choices?: never;
      }
    : {
        readonly autocomplete?: false;
        readonly choices?: ReadonlyArray<StringOptionChoice>;
      });

export type IntegerOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
  HasAutocomplete extends boolean = false,
> = BaseOptionConfig<Required, Desc> & {
  readonly minValue?: number;
  readonly maxValue?: number;
} & (HasAutocomplete extends true
    ? {
        readonly autocomplete: true;
        readonly choices?: never;
      }
    : {
        readonly autocomplete?: false;
        readonly choices?: ReadonlyArray<NumericOptionChoice>;
      });

export type NumberOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
  HasAutocomplete extends boolean = false,
> = BaseOptionConfig<Required, Desc> & {
  readonly minValue?: number;
  readonly maxValue?: number;
} & (HasAutocomplete extends true
    ? {
        readonly autocomplete: true;
        readonly choices?: never;
      }
    : {
        readonly autocomplete?: false;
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
> extends BaseOptionDescriptor<Required> {
  readonly kind: "string";
  readonly minLength: Option.Option<number>;
  readonly maxLength: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<StringOptionChoice>>;
  readonly autocomplete: HasAutocomplete;
}

export interface IntegerOptionDescriptor<
  Required extends boolean = false,
  HasAutocomplete extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "integer";
  readonly minValue: Option.Option<number>;
  readonly maxValue: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<NumericOptionChoice>>;
  readonly autocomplete: HasAutocomplete;
}

export interface NumberOptionDescriptor<
  Required extends boolean = false,
  HasAutocomplete extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "number";
  readonly minValue: Option.Option<number>;
  readonly maxValue: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<NumericOptionChoice>>;
  readonly autocomplete: HasAutocomplete;
}

export interface BooleanOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "boolean";
}

export interface UserOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "user";
}

export interface ChannelOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "channel";
  readonly channelTypes: Option.Option<ReadonlyArray<ChannelType>>;
}

export interface RoleOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "role";
}

export interface MentionableOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "mentionable";
}

export interface AttachmentOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "attachment";
}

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
  D extends StringOptionDescriptor<boolean, boolean>
    ? string
    : D extends IntegerOptionDescriptor<boolean, boolean>
      ? number
      : D extends NumberOptionDescriptor<boolean, boolean>
        ? number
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

const normalizeRequired = (required: boolean | undefined): boolean =>
  Option.getOrElse(Option.fromUndefinedOr(required), () => false);

const normalizeAutocomplete = (autocomplete: boolean | undefined): boolean =>
  Option.getOrElse(Option.fromUndefinedOr(autocomplete), () => false);

const baseOptionFields = (config: {
  readonly description: string;
  readonly required?: boolean;
  readonly nameLocalizations?: LocalizationMap;
  readonly descriptionLocalizations?: LocalizationMap;
}): BaseOptionDescriptor<boolean> => ({
  description: config.description,
  required: normalizeRequired(config.required),
  nameLocalizations: Option.fromUndefinedOr(config.nameLocalizations),
  descriptionLocalizations: Option.fromUndefinedOr(config.descriptionLocalizations),
});

function makeStringOption<const Desc extends string>(
  config: StringOptionConfig<true, Desc, true> & {
    readonly required: true;
    readonly autocomplete: true;
  },
): StringOptionDescriptor<true, true>;
function makeStringOption<const Desc extends string>(
  config: StringOptionConfig<false, Desc, true> & { readonly autocomplete: true },
): StringOptionDescriptor<false, true>;
function makeStringOption<const Desc extends string>(
  config: StringOptionConfig<true, Desc, false> & { readonly required: true },
): StringOptionDescriptor<true, false>;
function makeStringOption<const Desc extends string>(
  config: StringOptionConfig<false, Desc, false>,
): StringOptionDescriptor<false, false>;
function makeStringOption<const Desc extends string>(
  config: StringOptionConfig<boolean, Desc, boolean>,
): StringOptionDescriptor<boolean, boolean>;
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
    autocomplete: normalizeAutocomplete(config.autocomplete),
  };
}

function makeIntegerOption<const Desc extends string>(
  config: IntegerOptionConfig<true, Desc, true> & {
    readonly required: true;
    readonly autocomplete: true;
  },
): IntegerOptionDescriptor<true, true>;
function makeIntegerOption<const Desc extends string>(
  config: IntegerOptionConfig<false, Desc, true> & { readonly autocomplete: true },
): IntegerOptionDescriptor<false, true>;
function makeIntegerOption<const Desc extends string>(
  config: IntegerOptionConfig<true, Desc, false> & { readonly required: true },
): IntegerOptionDescriptor<true, false>;
function makeIntegerOption<const Desc extends string>(
  config: IntegerOptionConfig<false, Desc, false>,
): IntegerOptionDescriptor<false, false>;
function makeIntegerOption<const Desc extends string>(
  config: IntegerOptionConfig<boolean, Desc, boolean>,
): IntegerOptionDescriptor<boolean, boolean>;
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
    autocomplete: normalizeAutocomplete(config.autocomplete),
  };
}

function makeNumberOption<const Desc extends string>(
  config: NumberOptionConfig<true, Desc, true> & {
    readonly required: true;
    readonly autocomplete: true;
  },
): NumberOptionDescriptor<true, true>;
function makeNumberOption<const Desc extends string>(
  config: NumberOptionConfig<false, Desc, true> & { readonly autocomplete: true },
): NumberOptionDescriptor<false, true>;
function makeNumberOption<const Desc extends string>(
  config: NumberOptionConfig<true, Desc, false> & { readonly required: true },
): NumberOptionDescriptor<true, false>;
function makeNumberOption<const Desc extends string>(
  config: NumberOptionConfig<false, Desc, false>,
): NumberOptionDescriptor<false, false>;
function makeNumberOption<const Desc extends string>(
  config: NumberOptionConfig<boolean, Desc, boolean>,
): NumberOptionDescriptor<boolean, boolean>;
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
    autocomplete: normalizeAutocomplete(config.autocomplete),
  };
}

function makeBooleanOption<const Desc extends string>(
  config: BooleanOptionConfig<true, Desc> & { readonly required: true },
): BooleanOptionDescriptor<true>;
function makeBooleanOption<const Desc extends string>(
  config: BooleanOptionConfig<false, Desc>,
): BooleanOptionDescriptor<false>;
function makeBooleanOption<const Desc extends string>(
  config: BooleanOptionConfig<boolean, Desc>,
): BooleanOptionDescriptor<boolean>;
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

function makeUserOption<const Desc extends string>(
  config: UserOptionConfig<true, Desc> & { readonly required: true },
): UserOptionDescriptor<true>;
function makeUserOption<const Desc extends string>(
  config: UserOptionConfig<false, Desc>,
): UserOptionDescriptor<false>;
function makeUserOption<const Desc extends string>(
  config: UserOptionConfig<boolean, Desc>,
): UserOptionDescriptor<boolean>;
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

function makeChannelOption<const Desc extends string>(
  config: ChannelOptionConfig<true, Desc> & { readonly required: true },
): ChannelOptionDescriptor<true>;
function makeChannelOption<const Desc extends string>(
  config: ChannelOptionConfig<false, Desc>,
): ChannelOptionDescriptor<false>;
function makeChannelOption<const Desc extends string>(
  config: ChannelOptionConfig<boolean, Desc>,
): ChannelOptionDescriptor<boolean>;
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

function makeRoleOption<const Desc extends string>(
  config: RoleOptionConfig<true, Desc> & { readonly required: true },
): RoleOptionDescriptor<true>;
function makeRoleOption<const Desc extends string>(
  config: RoleOptionConfig<false, Desc>,
): RoleOptionDescriptor<false>;
function makeRoleOption<const Desc extends string>(
  config: RoleOptionConfig<boolean, Desc>,
): RoleOptionDescriptor<boolean>;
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

function makeMentionableOption<const Desc extends string>(
  config: MentionableOptionConfig<true, Desc> & { readonly required: true },
): MentionableOptionDescriptor<true>;
function makeMentionableOption<const Desc extends string>(
  config: MentionableOptionConfig<false, Desc>,
): MentionableOptionDescriptor<false>;
function makeMentionableOption<const Desc extends string>(
  config: MentionableOptionConfig<boolean, Desc>,
): MentionableOptionDescriptor<boolean>;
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

function makeAttachmentOption<const Desc extends string>(
  config: AttachmentOptionConfig<true, Desc> & { readonly required: true },
): AttachmentOptionDescriptor<true>;
function makeAttachmentOption<const Desc extends string>(
  config: AttachmentOptionConfig<false, Desc>,
): AttachmentOptionDescriptor<false>;
function makeAttachmentOption<const Desc extends string>(
  config: AttachmentOptionConfig<boolean, Desc>,
): AttachmentOptionDescriptor<boolean>;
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

interface MutableLocalizedCommandOption {
  nameLocalizations?: LocalizationMap;
  descriptionLocalizations?: LocalizationMap;
}

const applyOptionLocalizations = (
  target: MutableLocalizedCommandOption,
  descriptor: BaseOptionDescriptor<boolean>,
): void => {
  Option.match(descriptor.nameLocalizations, {
    onNone: () => {},
    onSome: (nameLocalizations) => {
      target.nameLocalizations = nameLocalizations;
    },
  });

  Option.match(descriptor.descriptionLocalizations, {
    onNone: () => {},
    onSome: (descriptionLocalizations) => {
      target.descriptionLocalizations = descriptionLocalizations;
    },
  });
};

interface MutableStringCommandOption extends MutableLocalizedCommandOption {
  type: typeof ApplicationCommandOptionType.enums.String;
  name: string;
  description: string;
  required: boolean;
  minLength?: number;
  maxLength?: number;
  choices?: ReadonlyArray<StringOptionChoice>;
  autocomplete?: boolean;
}

interface MutableNumericCommandOption extends MutableLocalizedCommandOption {
  type:
    | typeof ApplicationCommandOptionType.enums.Integer
    | typeof ApplicationCommandOptionType.enums.Number;
  name: string;
  description: string;
  required: boolean;
  minValue?: number;
  maxValue?: number;
  choices?: ReadonlyArray<NumericOptionChoice>;
  autocomplete?: boolean;
}

interface MutableChannelCommandOption extends MutableLocalizedCommandOption {
  type: typeof ApplicationCommandOptionType.enums.Channel;
  name: string;
  description: string;
  required: boolean;
  channelTypes?: ReadonlyArray<ChannelType>;
}

const compileStringOption = (
  name: string,
  descriptor: StringOptionDescriptor<boolean, boolean>,
): ApplicationCommandOption => {
  const option: MutableStringCommandOption = {
    type: ApplicationCommandOptionType.enums.String,
    name,
    description: descriptor.description,
    required: descriptor.required,
  };

  Option.match(descriptor.minLength, {
    onNone: () => {},
    onSome: (minLength) => {
      option.minLength = minLength;
    },
  });

  Option.match(descriptor.maxLength, {
    onNone: () => {},
    onSome: (maxLength) => {
      option.maxLength = maxLength;
    },
  });

  Option.match(descriptor.choices, {
    onNone: () => {},
    onSome: (choices) => {
      option.choices = choices;
    },
  });

  if (descriptor.autocomplete) {
    option.autocomplete = true;
  }

  applyOptionLocalizations(option, descriptor);

  return option;
};

const compileNumericOption = (
  name: string,
  descriptor: IntegerOptionDescriptor<boolean, boolean> | NumberOptionDescriptor<boolean, boolean>,
): ApplicationCommandOption => {
  const option: MutableNumericCommandOption = {
    type:
      descriptor.kind === "integer"
        ? ApplicationCommandOptionType.enums.Integer
        : ApplicationCommandOptionType.enums.Number,
    name,
    description: descriptor.description,
    required: descriptor.required,
  };

  Option.match(descriptor.minValue, {
    onNone: () => {},
    onSome: (minValue) => {
      option.minValue = minValue;
    },
  });

  Option.match(descriptor.maxValue, {
    onNone: () => {},
    onSome: (maxValue) => {
      option.maxValue = maxValue;
    },
  });

  Option.match(descriptor.choices, {
    onNone: () => {},
    onSome: (choices) => {
      option.choices = choices;
    },
  });

  if (descriptor.autocomplete) {
    option.autocomplete = true;
  }

  applyOptionLocalizations(option, descriptor);

  return option;
};

const compileChannelOption = (
  name: string,
  descriptor: ChannelOptionDescriptor<boolean>,
): ApplicationCommandOption => {
  const option: MutableChannelCommandOption = {
    type: ApplicationCommandOptionType.enums.Channel,
    name,
    description: descriptor.description,
    required: descriptor.required,
  };

  Option.match(descriptor.channelTypes, {
    onNone: () => {},
    onSome: (channelTypes) => {
      option.channelTypes = channelTypes;
    },
  });

  applyOptionLocalizations(option, descriptor);

  return option;
};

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
): ApplicationCommandOption => {
  const option: MutableLocalizedCommandOption & {
    type: SimpleOptionType;
    name: string;
    description: string;
    required: boolean;
  } = {
    type,
    name,
    description: descriptor.description,
    required: descriptor.required,
  };

  applyOptionLocalizations(option, descriptor);

  return option;
};

const compileSingleOption = (
  name: string,
  descriptor: AnyCommandOptionDescriptor,
): ApplicationCommandOption => {
  switch (descriptor.kind) {
    case "string":
      return compileStringOption(name, descriptor);
    case "integer":
    case "number":
      return compileNumericOption(name, descriptor);
    case "boolean":
      return compileSimpleOption(ApplicationCommandOptionType.enums.Boolean, name, descriptor);
    case "user":
      return compileSimpleOption(ApplicationCommandOptionType.enums.User, name, descriptor);
    case "channel":
      return compileChannelOption(name, descriptor);
    case "role":
      return compileSimpleOption(ApplicationCommandOptionType.enums.Role, name, descriptor);
    case "mentionable":
      return compileSimpleOption(ApplicationCommandOptionType.enums.Mentionable, name, descriptor);
    case "attachment":
      return compileSimpleOption(ApplicationCommandOptionType.enums.Attachment, name, descriptor);
  }
};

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
      const entries: Array<CompiledCommandOptionEntry> = [];
      const discordOptions: Array<ApplicationCommandOption> = [];

      for (const [name, descriptor] of EffectRecord.toEntries(schema)) {
        const discordOption = compileSingleOption(name, descriptor);

        entries.push({ name, descriptor, discordOption });
        discordOptions.push(discordOption);
      }

      return { entries, discordOptions };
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

export function extractSlashOptions<Opts extends CommandOptionsSchema>(
  rawOptions: SlashOptionMap,
  schema: Option.Option<Opts>,
): Effect.Effect<InferCommandOptions<Opts>, SlashOptionError>;
export function extractSlashOptions(
  rawOptions: SlashOptionMap,
  schema: Option.Option<CommandOptionsSchema>,
): Effect.Effect<{ readonly [K: string]: ExtractedOptionValue }, SlashOptionError> {
  return extractCompiledSlashOptions(rawOptions, compileOptionsSchema(schema));
}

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

  const extracted = EffectRecord.empty<string, Option.Option<AnyBaseOptionValue>>();

  for (const { name, descriptor } of compiled.entries) {
    extracted[name] = Option.flatMap(HashMap.get(rawOptions, name), (raw) =>
      matchOptionValue(descriptor, raw),
    );
  }

  return extracted;
}

export function extractAutocompleteOptions<Opts extends CommandOptionsSchema>(
  rawOptions: SlashOptionMap,
  schema: Option.Option<Opts>,
): InferAutocompleteOptions<Opts>;
export function extractAutocompleteOptions(
  rawOptions: SlashOptionMap,
  schema: Option.Option<CommandOptionsSchema>,
): { readonly [K: string]: Option.Option<AnyBaseOptionValue> } {
  return extractCompiledAutocompleteOptions(rawOptions, compileOptionsSchema(schema));
}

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
