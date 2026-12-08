import { HashMap, Option } from "effect";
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

export interface BaseOptionConfig<Required extends boolean = false> {
  readonly description: string;
  readonly required?: Required;
}

export interface StringOptionConfig<
  Required extends boolean = false,
> extends BaseOptionConfig<Required> {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly choices?: ReadonlyArray<StringOptionChoice>;
  readonly autocomplete?: boolean;
}

export interface IntegerOptionConfig<
  Required extends boolean = false,
> extends BaseOptionConfig<Required> {
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}

export interface NumberOptionConfig<
  Required extends boolean = false,
> extends BaseOptionConfig<Required> {
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}

export type BooleanOptionConfig<Required extends boolean = false> = BaseOptionConfig<Required>;

export type UserOptionConfig<Required extends boolean = false> = BaseOptionConfig<Required>;

export interface ChannelOptionConfig<
  Required extends boolean = false,
> extends BaseOptionConfig<Required> {
  readonly channelTypes?: ReadonlyArray<ChannelType>;
}

export type RoleOptionConfig<Required extends boolean = false> = BaseOptionConfig<Required>;

export type MentionableOptionConfig<Required extends boolean = false> = BaseOptionConfig<Required>;

export type AttachmentOptionConfig<Required extends boolean = false> = BaseOptionConfig<Required>;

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

function makeStringOption(
  config: StringOptionConfig<true> & { readonly required: true },
): StringOptionDescriptor<true>;
function makeStringOption(config: StringOptionConfig<false>): StringOptionDescriptor<false>;
function makeStringOption(config: StringOptionConfig<boolean>): StringOptionDescriptor<boolean>;
function makeStringOption(config: StringOptionConfig<boolean>): StringOptionDescriptor<boolean> {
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

function makeIntegerOption(
  config: IntegerOptionConfig<true> & { readonly required: true },
): IntegerOptionDescriptor<true>;
function makeIntegerOption(config: IntegerOptionConfig<false>): IntegerOptionDescriptor<false>;
function makeIntegerOption(config: IntegerOptionConfig<boolean>): IntegerOptionDescriptor<boolean>;
function makeIntegerOption(config: IntegerOptionConfig<boolean>): IntegerOptionDescriptor<boolean> {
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

function makeNumberOption(
  config: NumberOptionConfig<true> & { readonly required: true },
): NumberOptionDescriptor<true>;
function makeNumberOption(config: NumberOptionConfig<false>): NumberOptionDescriptor<false>;
function makeNumberOption(config: NumberOptionConfig<boolean>): NumberOptionDescriptor<boolean>;
function makeNumberOption(config: NumberOptionConfig<boolean>): NumberOptionDescriptor<boolean> {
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

function makeBooleanOption(
  config: BooleanOptionConfig<true> & { readonly required: true },
): BooleanOptionDescriptor<true>;
function makeBooleanOption(config: BooleanOptionConfig<false>): BooleanOptionDescriptor<false>;
function makeBooleanOption(config: BooleanOptionConfig<boolean>): BooleanOptionDescriptor<boolean>;
function makeBooleanOption(config: BooleanOptionConfig<boolean>): BooleanOptionDescriptor<boolean> {
  return {
    kind: "boolean",
    description: config.description,
    required: normalizeRequired(config.required),
  };
}

function makeUserOption(
  config: UserOptionConfig<true> & { readonly required: true },
): UserOptionDescriptor<true>;
function makeUserOption(config: UserOptionConfig<false>): UserOptionDescriptor<false>;
function makeUserOption(config: UserOptionConfig<boolean>): UserOptionDescriptor<boolean>;
function makeUserOption(config: UserOptionConfig<boolean>): UserOptionDescriptor<boolean> {
  return {
    kind: "user",
    description: config.description,
    required: normalizeRequired(config.required),
  };
}

function makeChannelOption(
  config: ChannelOptionConfig<true> & { readonly required: true },
): ChannelOptionDescriptor<true>;
function makeChannelOption(config: ChannelOptionConfig<false>): ChannelOptionDescriptor<false>;
function makeChannelOption(config: ChannelOptionConfig<boolean>): ChannelOptionDescriptor<boolean>;
function makeChannelOption(config: ChannelOptionConfig<boolean>): ChannelOptionDescriptor<boolean> {
  return {
    kind: "channel",
    description: config.description,
    required: normalizeRequired(config.required),
    channelTypes: Option.fromUndefinedOr(config.channelTypes),
  };
}

function makeRoleOption(
  config: RoleOptionConfig<true> & { readonly required: true },
): RoleOptionDescriptor<true>;
function makeRoleOption(config: RoleOptionConfig<false>): RoleOptionDescriptor<false>;
function makeRoleOption(config: RoleOptionConfig<boolean>): RoleOptionDescriptor<boolean>;
function makeRoleOption(config: RoleOptionConfig<boolean>): RoleOptionDescriptor<boolean> {
  return {
    kind: "role",
    description: config.description,
    required: normalizeRequired(config.required),
  };
}

function makeMentionableOption(
  config: MentionableOptionConfig<true> & { readonly required: true },
): MentionableOptionDescriptor<true>;
function makeMentionableOption(
  config: MentionableOptionConfig<false>,
): MentionableOptionDescriptor<false>;
function makeMentionableOption(
  config: MentionableOptionConfig<boolean>,
): MentionableOptionDescriptor<boolean>;
function makeMentionableOption(
  config: MentionableOptionConfig<boolean>,
): MentionableOptionDescriptor<boolean> {
  return {
    kind: "mentionable",
    description: config.description,
    required: normalizeRequired(config.required),
  };
}

function makeAttachmentOption(
  config: AttachmentOptionConfig<true> & { readonly required: true },
): AttachmentOptionDescriptor<true>;
function makeAttachmentOption(
  config: AttachmentOptionConfig<false>,
): AttachmentOptionDescriptor<false>;
function makeAttachmentOption(
  config: AttachmentOptionConfig<boolean>,
): AttachmentOptionDescriptor<boolean>;
function makeAttachmentOption(
  config: AttachmentOptionConfig<boolean>,
): AttachmentOptionDescriptor<boolean> {
  return {
    kind: "attachment",
    description: config.description,
    required: normalizeRequired(config.required),
  };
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
} as const;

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
): InferCommandOptions<Opts>;
export function extractSlashOptions(
  rawOptions: SlashOptionMap,
  schema: Option.Option<CommandOptionsSchema>,
): { readonly [K: string]: ExtractedOptionValue } {
  return Option.match(schema, {
    onNone: () => ({}),
    onSome: (opts) => {
      const entries: Array<[string, ExtractedOptionValue]> = [];

      for (const [name, descriptor] of Object.entries(opts)) {
        const matched = Option.flatMap(HashMap.get(rawOptions, name), (raw) =>
          matchOptionValue(descriptor, raw),
        );

        if (descriptor.required) {
          Option.match(matched, {
            onNone: () => {},
            onSome: (value) => {
              entries.push([name, value]);
            },
          });
        } else {
          entries.push([name, matched]);
        }
      }

      return Object.fromEntries(entries);
    },
  });
}
