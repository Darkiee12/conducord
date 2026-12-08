import type { NumericOptionChoice, StringOptionChoice } from "effecord/interactions";
import type { ChannelType } from "effecord/model/channel";
import {
  ApplicationCommandOptionType,
  type ApplicationCommandOption,
} from "effecord/model/interaction";
import type { SlashOptionRecord, SlashOptionValue } from "./invocation";

export interface BaseOptionDescriptor<Required extends boolean> {
  readonly description: string;
  readonly required?: Required;
}

export interface StringOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "string";
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly choices?: ReadonlyArray<StringOptionChoice>;
  readonly autocomplete?: boolean;
}

export interface IntegerOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "integer";
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
}

export interface NumberOptionDescriptor<
  Required extends boolean = false,
> extends BaseOptionDescriptor<Required> {
  readonly kind: "number";
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<NumericOptionChoice>;
  readonly autocomplete?: boolean;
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
  readonly channelTypes?: ReadonlyArray<ChannelType>;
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

export type CommandOptionsSchema = Readonly<Record<string, AnyCommandOptionDescriptor>>;

type BaseOptionValue<D extends AnyCommandOptionDescriptor> =
  D extends StringOptionDescriptor<boolean>
    ? string
    : D extends IntegerOptionDescriptor<boolean>
      ? number
      : D extends NumberOptionDescriptor<boolean>
        ? number
        : D extends BooleanOptionDescriptor<boolean>
          ? boolean
          : bigint;

export type InferCommandOptions<Opts extends CommandOptionsSchema> = {
  readonly [K in keyof Opts]: Opts[K]["required"] extends true
    ? BaseOptionValue<Opts[K]>
    : BaseOptionValue<Opts[K]> | undefined;
};

export const CommandOption = {
  string: <Required extends boolean = false>(
    config: Omit<StringOptionDescriptor<Required>, "kind">,
  ): StringOptionDescriptor<Required> => ({
    kind: "string",
    ...config,
  }),

  integer: <Required extends boolean = false>(
    config: Omit<IntegerOptionDescriptor<Required>, "kind">,
  ): IntegerOptionDescriptor<Required> => ({
    kind: "integer",
    ...config,
  }),

  number: <Required extends boolean = false>(
    config: Omit<NumberOptionDescriptor<Required>, "kind">,
  ): NumberOptionDescriptor<Required> => ({
    kind: "number",
    ...config,
  }),

  boolean: <Required extends boolean = false>(
    config: Omit<BooleanOptionDescriptor<Required>, "kind">,
  ): BooleanOptionDescriptor<Required> => ({
    kind: "boolean",
    ...config,
  }),

  user: <Required extends boolean = false>(
    config: Omit<UserOptionDescriptor<Required>, "kind">,
  ): UserOptionDescriptor<Required> => ({
    kind: "user",
    ...config,
  }),

  channel: <Required extends boolean = false>(
    config: Omit<ChannelOptionDescriptor<Required>, "kind">,
  ): ChannelOptionDescriptor<Required> => ({
    kind: "channel",
    ...config,
  }),

  role: <Required extends boolean = false>(
    config: Omit<RoleOptionDescriptor<Required>, "kind">,
  ): RoleOptionDescriptor<Required> => ({
    kind: "role",
    ...config,
  }),

  mentionable: <Required extends boolean = false>(
    config: Omit<MentionableOptionDescriptor<Required>, "kind">,
  ): MentionableOptionDescriptor<Required> => ({
    kind: "mentionable",
    ...config,
  }),

  attachment: <Required extends boolean = false>(
    config: Omit<AttachmentOptionDescriptor<Required>, "kind">,
  ): AttachmentOptionDescriptor<Required> => ({
    kind: "attachment",
    ...config,
  }),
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
  required: boolean,
): ApplicationCommandOption => {
  const option: MutableStringCommandOption = {
    type: ApplicationCommandOptionType.enums.String,
    name,
    description: descriptor.description,
    required,
  };

  if (descriptor.minLength !== undefined) {
    option.minLength = descriptor.minLength;
  }

  if (descriptor.maxLength !== undefined) {
    option.maxLength = descriptor.maxLength;
  }

  if (descriptor.choices !== undefined) {
    option.choices = descriptor.choices;
  }

  if (descriptor.autocomplete !== undefined) {
    option.autocomplete = descriptor.autocomplete;
  }

  return option;
};

const compileNumericOption = (
  name: string,
  descriptor: IntegerOptionDescriptor<boolean> | NumberOptionDescriptor<boolean>,
  required: boolean,
): ApplicationCommandOption => {
  const option: MutableNumericCommandOption = {
    type:
      descriptor.kind === "integer"
        ? ApplicationCommandOptionType.enums.Integer
        : ApplicationCommandOptionType.enums.Number,
    name,
    description: descriptor.description,
    required,
  };

  if (descriptor.minValue !== undefined) {
    option.minValue = descriptor.minValue;
  }

  if (descriptor.maxValue !== undefined) {
    option.maxValue = descriptor.maxValue;
  }

  if (descriptor.choices !== undefined) {
    option.choices = descriptor.choices;
  }

  if (descriptor.autocomplete !== undefined) {
    option.autocomplete = descriptor.autocomplete;
  }

  return option;
};

const compileChannelOption = (
  name: string,
  descriptor: ChannelOptionDescriptor<boolean>,
  required: boolean,
): ApplicationCommandOption => {
  const option: MutableChannelCommandOption = {
    type: ApplicationCommandOptionType.enums.Channel,
    name,
    description: descriptor.description,
    required,
  };

  if (descriptor.channelTypes !== undefined) {
    option.channelTypes = descriptor.channelTypes;
  }

  return option;
};

const compileSingleOption = (
  name: string,
  descriptor: AnyCommandOptionDescriptor,
): ApplicationCommandOption => {
  const required = descriptor.required === true;

  switch (descriptor.kind) {
    case "string":
      return compileStringOption(name, descriptor, required);
    case "integer":
    case "number":
      return compileNumericOption(name, descriptor, required);
    case "boolean":
      return {
        type: ApplicationCommandOptionType.enums.Boolean,
        name,
        description: descriptor.description,
        required,
      };
    case "user":
      return {
        type: ApplicationCommandOptionType.enums.User,
        name,
        description: descriptor.description,
        required,
      };
    case "channel":
      return compileChannelOption(name, descriptor, required);
    case "role":
      return {
        type: ApplicationCommandOptionType.enums.Role,
        name,
        description: descriptor.description,
        required,
      };
    case "mentionable":
      return {
        type: ApplicationCommandOptionType.enums.Mentionable,
        name,
        description: descriptor.description,
        required,
      };
    case "attachment":
      return {
        type: ApplicationCommandOptionType.enums.Attachment,
        name,
        description: descriptor.description,
        required,
      };
  }
};

export const compileCommandOptions = (
  options: CommandOptionsSchema | undefined,
): ReadonlyArray<ApplicationCommandOption> => {
  if (options === undefined) {
    return [];
  }

  const compiled: Array<ApplicationCommandOption> = [];

  for (const [name, descriptor] of Object.entries(options)) {
    compiled.push(compileSingleOption(name, descriptor));
  }

  return compiled;
};

export const extractSlashOptions = (
  rawOptions: SlashOptionRecord,
  schema: CommandOptionsSchema | undefined,
): SlashOptionRecord => {
  if (schema === undefined) {
    return rawOptions;
  }

  const extracted: Record<string, SlashOptionValue> = {};

  for (const name of Object.keys(schema)) {
    extracted[name] = rawOptions[name];
  }

  return extracted;
};
