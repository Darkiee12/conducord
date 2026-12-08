import { Data, Effect, HashMap, Option } from "effect";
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
}

export interface StringOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> extends BaseOptionConfig<Required, Desc> {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly choices?: ReadonlyArray<StringOptionChoice>;
  readonly autocomplete?: boolean;
}

export interface IntegerOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> extends BaseOptionConfig<Required, Desc> {
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}

export interface NumberOptionConfig<
  Required extends boolean = false,
  Desc extends string = CommandDescription,
> extends BaseOptionConfig<Required, Desc> {
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}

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
}

export interface StringOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "string";
  readonly minLength: Option.Option<number>;
  readonly maxLength: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<StringOptionChoice>>;
  readonly autocomplete: Option.Option<boolean>;
}

export interface IntegerOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "integer";
  readonly minValue: Option.Option<number>;
  readonly maxValue: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<NumericOptionChoice>>;
  readonly autocomplete: Option.Option<boolean>;
}

export interface NumberOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "number";
  readonly minValue: Option.Option<number>;
  readonly maxValue: Option.Option<number>;
  readonly choices: Option.Option<ReadonlyArray<NumericOptionChoice>>;
  readonly autocomplete: Option.Option<boolean>;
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
  | StringOptionDescriptor<boolean>
  | IntegerOptionDescriptor<boolean>
  | NumberOptionDescriptor<boolean>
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
  D extends StringOptionDescriptor<boolean>
    ? string
    : D extends IntegerOptionDescriptor<boolean>
      ? number
      : D extends NumberOptionDescriptor<boolean>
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

const normalizeRequired = (required: boolean | undefined): boolean =>
  Option.getOrElse(Option.fromUndefinedOr(required), () => false);

function makeStringOption<const Desc extends string>(
  config: StringOptionConfig<true, Desc> & { readonly required: true },
): StringOptionDescriptor<true>;
function makeStringOption<const Desc extends string>(
  config: StringOptionConfig<false, Desc>,
): StringOptionDescriptor<false>;
function makeStringOption<const Desc extends string>(
  config: StringOptionConfig<boolean, Desc>,
): StringOptionDescriptor<boolean>;
function makeStringOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly choices?: ReadonlyArray<StringOptionChoice>;
  readonly autocomplete?: boolean;
}): StringOptionDescriptor<boolean> {
  return {
    kind: "string",
    description: config.description,
    required: normalizeRequired(config.required),
    minLength: Option.fromUndefinedOr(config.minLength),
    maxLength: Option.fromUndefinedOr(config.maxLength),
    choices: Option.fromUndefinedOr(config.choices),
    autocomplete: Option.fromUndefinedOr(config.autocomplete),
  };
}

function makeIntegerOption<const Desc extends string>(
  config: IntegerOptionConfig<true, Desc> & { readonly required: true },
): IntegerOptionDescriptor<true>;
function makeIntegerOption<const Desc extends string>(
  config: IntegerOptionConfig<false, Desc>,
): IntegerOptionDescriptor<false>;
function makeIntegerOption<const Desc extends string>(
  config: IntegerOptionConfig<boolean, Desc>,
): IntegerOptionDescriptor<boolean>;
function makeIntegerOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}): IntegerOptionDescriptor<boolean> {
  return {
    kind: "integer",
    description: config.description,
    required: normalizeRequired(config.required),
    minValue: Option.fromUndefinedOr(config.minValue),
    maxValue: Option.fromUndefinedOr(config.maxValue),
    choices: Option.fromUndefinedOr(config.choices),
    autocomplete: Option.fromUndefinedOr(config.autocomplete),
  };
}

function makeNumberOption<const Desc extends string>(
  config: NumberOptionConfig<true, Desc> & { readonly required: true },
): NumberOptionDescriptor<true>;
function makeNumberOption<const Desc extends string>(
  config: NumberOptionConfig<false, Desc>,
): NumberOptionDescriptor<false>;
function makeNumberOption<const Desc extends string>(
  config: NumberOptionConfig<boolean, Desc>,
): NumberOptionDescriptor<boolean>;
function makeNumberOption(config: {
  readonly description: string;
  readonly required?: boolean;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}): NumberOptionDescriptor<boolean> {
  return {
    kind: "number",
    description: config.description,
    required: normalizeRequired(config.required),
    minValue: Option.fromUndefinedOr(config.minValue),
    maxValue: Option.fromUndefinedOr(config.maxValue),
    choices: Option.fromUndefinedOr(config.choices),
    autocomplete: Option.fromUndefinedOr(config.autocomplete),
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
}): BooleanOptionDescriptor<boolean> {
  return {
    kind: "boolean",
    description: config.description,
    required: normalizeRequired(config.required),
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
}): UserOptionDescriptor<boolean> {
  return {
    kind: "user",
    description: config.description,
    required: normalizeRequired(config.required),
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
  readonly channelTypes?: ReadonlyArray<ChannelType>;
}): ChannelOptionDescriptor<boolean> {
  return {
    kind: "channel",
    description: config.description,
    required: normalizeRequired(config.required),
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
}): RoleOptionDescriptor<boolean> {
  return {
    kind: "role",
    description: config.description,
    required: normalizeRequired(config.required),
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
}): MentionableOptionDescriptor<boolean> {
  return {
    kind: "mentionable",
    description: config.description,
    required: normalizeRequired(config.required),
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
}): AttachmentOptionDescriptor<boolean> {
  return {
    kind: "attachment",
    description: config.description,
    required: normalizeRequired(config.required),
  };
}

interface MutableStringCommandOption {
  type: typeof ApplicationCommandOptionType.enums.String;
  name: string;
  description: string;
  required: boolean;
  minLength?: number;
  maxLength?: number;
  choices?: ReadonlyArray<StringOptionChoice>;
  autocomplete?: boolean;
}

interface MutableNumericCommandOption {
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

interface MutableChannelCommandOption {
  type: typeof ApplicationCommandOptionType.enums.Channel;
  name: string;
  description: string;
  required: boolean;
  channelTypes?: ReadonlyArray<ChannelType>;
}

const compileStringOption = (
  name: string,
  descriptor: StringOptionDescriptor<boolean>,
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

  Option.match(descriptor.autocomplete, {
    onNone: () => {},
    onSome: (autocomplete) => {
      option.autocomplete = autocomplete;
    },
  });

  return option;
};

const compileNumericOption = (
  name: string,
  descriptor: IntegerOptionDescriptor<boolean> | NumberOptionDescriptor<boolean>,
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

  Option.match(descriptor.autocomplete, {
    onNone: () => {},
    onSome: (autocomplete) => {
      option.autocomplete = autocomplete;
    },
  });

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
      return {
        type: ApplicationCommandOptionType.enums.Boolean,
        name,
        description: descriptor.description,
        required: descriptor.required,
      };
    case "user":
      return {
        type: ApplicationCommandOptionType.enums.User,
        name,
        description: descriptor.description,
        required: descriptor.required,
      };
    case "channel":
      return compileChannelOption(name, descriptor);
    case "role":
      return {
        type: ApplicationCommandOptionType.enums.Role,
        name,
        description: descriptor.description,
        required: descriptor.required,
      };
    case "mentionable":
      return {
        type: ApplicationCommandOptionType.enums.Mentionable,
        name,
        description: descriptor.description,
        required: descriptor.required,
      };
    case "attachment":
      return {
        type: ApplicationCommandOptionType.enums.Attachment,
        name,
        description: descriptor.description,
        required: descriptor.required,
      };
  }
};

export const compileCommandOptions = (
  options: Option.Option<CommandOptionsSchema>,
): ReadonlyArray<ApplicationCommandOption> =>
  Option.match(options, {
    onNone: () => [],
    onSome: (schema) => {
      const compiled: Array<ApplicationCommandOption> = [];

      for (const [name, descriptor] of Object.entries(schema)) {
        compiled.push(compileSingleOption(name, descriptor));
      }

      return compiled;
    },
  });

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

export function extractSlashOptions<Opts extends CommandOptionsSchema>(
  rawOptions: SlashOptionMap,
  schema: Option.Option<Opts>,
): Effect.Effect<InferCommandOptions<Opts>, SlashOptionError>;
export function extractSlashOptions(
  rawOptions: SlashOptionMap,
  schema: Option.Option<CommandOptionsSchema>,
): Effect.Effect<{ readonly [K: string]: ExtractedOptionValue }, SlashOptionError> {
  return Option.match(schema, {
    onNone: () => Effect.succeed({}),
    onSome: (opts) =>
      Effect.suspend(() => {
        const entries: Array<[string, ExtractedOptionValue]> = [];

        for (const [name, descriptor] of Object.entries(opts)) {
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

            entries.push([name, matched.value]);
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

            entries.push([name, matched]);
          }
        }

        return Effect.succeed(Object.fromEntries(entries));
      }),
  });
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
} as const;
