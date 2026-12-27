import { Data, Effect, Option, Schema } from "effect";
import type { ChannelId } from "effecord/model/channel";
import type { Attachment } from "effecord/model/message";
import type { RoleId } from "effecord/model/role";
import type { UserId } from "effecord/model/user";
import type { ConducordTypeError } from "#bot/metadata";
import {
  decodeBase62,
  decodeSnowflakeBase62,
  encodeBase62,
  encodeSnowflakeBase62,
} from "#custom-id/codec";
import {
  checkNumericBounds,
  checkStringLengthBounds,
  decodeSharedStringOption,
} from "#internal/option-codec";

export type TreeParamError = Data.TaggedEnum<{
  readonly UnknownAction: {
    readonly input: string;
    readonly validActions: ReadonlyArray<string>;
  };
  readonly MissingRequired: {
    readonly action: string;
    readonly param: string;
    readonly expected: string;
  };
  readonly InvalidValue: {
    readonly action: string;
    readonly param: string;
    readonly input: string;
    readonly expected: string;
  };
  readonly OutOfRange: {
    readonly action: string;
    readonly param: string;
    readonly minValue?: number;
    readonly maxValue?: number;
  };
  readonly InvalidLength: {
    readonly action: string;
    readonly param: string;
    readonly minLength?: number;
    readonly maxLength?: number;
  };
  readonly InvalidChoice: {
    readonly action: string;
    readonly param: string;
    readonly choices: ReadonlyArray<string>;
  };
  readonly DraftExpired: {
    readonly wizardId: string;
  };
}>;

export const TreeParamError = Data.taggedEnum<TreeParamError>();

export type TreeParamKind =
  | "string"
  | "integer"
  | "number"
  | "boolean"
  | "choices"
  | "user"
  | "role"
  | "channel"
  | "mentionable"
  | "attachment"
  | "color"
  | "multiChoice";

export type InlineCompatibleParamKind = Exclude<
  TreeParamKind,
  "attachment" | "color" | "multiChoice"
>;

export type TreeSharedKind = InlineCompatibleParamKind;

export type CompactSharedKind =
  | "user"
  | "role"
  | "channel"
  | "mentionable"
  | "boolean"
  | "integer"
  | "choices";

export interface TreeChoiceOption<Value extends string = string> {
  readonly name: string;
  readonly value: Value;
  readonly description?: string;
}

declare const TreeParamValueVariance: unique symbol;

export interface TreeParamDescriptor<
  Name extends string = string,
  Kind extends TreeParamKind = TreeParamKind,
  Value = unknown,
  Required extends boolean = boolean,
  HasDefault extends boolean = boolean,
> {
  readonly _tag: "TreeParam";
  readonly name: Name;
  readonly kind: Kind;
  readonly description: string;
  readonly required: Required;
  readonly hasDefault: HasDefault;
  readonly defaultValue?: Value;
  readonly multiline?: boolean;
  readonly placeholder?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<TreeChoiceOption>;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly fileTypes?: ReadonlyArray<string>;
  readonly checkbox?: boolean;
  readonly [TreeParamValueVariance]?: () => Value;
}

export type AnyTreeParamDescriptor = TreeParamDescriptor<
  string,
  TreeParamKind,
  any,
  boolean,
  boolean
>;

export interface TreeSharedDescriptor<
  Name extends string = string,
  Kind extends TreeSharedKind = TreeSharedKind,
  Value = unknown,
  Required extends boolean = boolean,
  HasDefault extends boolean = boolean,
> {
  readonly _tag: "TreeShared";
  readonly name: Name;
  readonly kind: Kind;
  readonly description: string;
  readonly required: Required;
  readonly hasDefault: HasDefault;
  readonly defaultValue?: Value;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<TreeChoiceOption>;
  readonly [TreeParamValueVariance]?: () => Value;
}

export type AnyTreeSharedDescriptor = TreeSharedDescriptor<
  string,
  TreeSharedKind,
  any,
  boolean,
  boolean
>;

type ExtractDescriptorValue<D> =
  D extends TreeParamDescriptor<string, TreeParamKind, infer V, boolean, boolean>
    ? V
    : D extends TreeSharedDescriptor<string, TreeSharedKind, infer V, boolean, boolean>
      ? V
      : never;

type ExtractDescriptorRequired<D> =
  D extends TreeParamDescriptor<string, TreeParamKind, unknown, infer Req, boolean>
    ? Req
    : D extends TreeSharedDescriptor<string, TreeSharedKind, unknown, infer Req, boolean>
      ? Req
      : false;

type ExtractDescriptorHasDefault<D> =
  D extends TreeParamDescriptor<string, TreeParamKind, unknown, boolean, infer HasDef>
    ? HasDef
    : D extends TreeSharedDescriptor<string, TreeSharedKind, unknown, boolean, infer HasDef>
      ? HasDef
      : false;

export type InferTreeParams<Params extends ReadonlyArray<AnyTreeParamDescriptor>> = {
  readonly [P in Params[number] as P["name"]]: [ExtractDescriptorRequired<P>] extends [true]
    ? ExtractDescriptorValue<P>
    : [ExtractDescriptorHasDefault<P>] extends [true]
      ? ExtractDescriptorValue<P>
      : Option.Option<ExtractDescriptorValue<P>>;
};

export type InferTreeShared<Shared extends ReadonlyArray<AnyTreeSharedDescriptor>> = {
  readonly [S in Shared[number] as S["name"]]: [ExtractDescriptorRequired<S>] extends [true]
    ? ExtractDescriptorValue<S>
    : [ExtractDescriptorHasDefault<S>] extends [true]
      ? ExtractDescriptorValue<S>
      : Option.Option<ExtractDescriptorValue<S>>;
};

export type ValidInlineCount =
  | 0
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16
  | 17
  | 18
  | 19
  | 20
  | 21
  | 22
  | 23
  | 24;

export type ValidModalCount = ValidInlineCount | 25;

export type ValidStatelessModalCount = 0 | 1 | 2 | 3 | 4 | 5;

export type ValidCompactSharedCount = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type ValidDiscordChildCount = ValidModalCount;

export type HasDuplicateName<
  Tuple extends ReadonlyArray<{ readonly name: string }>,
  Seen extends string = never,
> = Tuple extends readonly [
  infer Head extends { readonly name: string },
  ...infer Tail extends ReadonlyArray<{ readonly name: string }>,
]
  ? string extends Head["name"]
    ? true
    : Head["name"] extends Seen
      ? true
      : HasDuplicateName<Tail, Seen | Head["name"]>
  : false;

export type ValidateNoDuplicateNames<
  Tuple extends ReadonlyArray<{ readonly name: string }>,
  Message extends string,
> = HasDuplicateName<Tuple> extends true ? ConducordTypeError<Message> : Tuple;

interface BaseParamConfig<Value, Required extends boolean = false> {
  readonly description: string;
  readonly required?: Required;
  readonly defaultValue?: Value;
  readonly placeholder?: string;
}

interface StringParamConfig<Required extends boolean = false> extends BaseParamConfig<
  string,
  Required
> {
  readonly multiline?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
}

interface NumberParamConfig<Required extends boolean = false> extends BaseParamConfig<
  number,
  Required
> {
  readonly minValue?: number;
  readonly maxValue?: number;
}

interface BooleanParamConfig<Required extends boolean = false> extends BaseParamConfig<
  boolean,
  Required
> {
  readonly checkbox?: boolean;
}

interface ChoicesParamConfig<
  Choices extends ReadonlyArray<TreeChoiceOption>,
  Required extends boolean = false,
> extends BaseParamConfig<Choices[number]["value"], Required> {
  readonly choices: Choices;
}

interface MultiChoiceParamConfig<
  Choices extends ReadonlyArray<TreeChoiceOption>,
  Required extends boolean = false,
> extends BaseParamConfig<ReadonlyArray<Choices[number]["value"]>, Required> {
  readonly choices: Choices;
  readonly minValues?: number;
  readonly maxValues?: number;
}

interface AttachmentParamConfig<Required extends boolean = false> extends BaseParamConfig<
  ReadonlyArray<Attachment>,
  Required
> {
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly fileTypes?: ReadonlyArray<string>;
}

export type ResolveReq<Required extends boolean> = boolean extends Required ? false : Required;

export type ResolveHasDefault<Config> = Config extends { readonly defaultValue: infer V }
  ? [V] extends [undefined]
    ? false
    : true
  : false;

const makeParamDescriptor = <
  const Name extends string,
  const Kind extends TreeParamKind,
  Value,
  const Config extends {
    readonly description: string;
    readonly required?: boolean;
    readonly defaultValue?: Value;
  },
>(
  kind: Kind,
  name: Name,
  config: Config,
): TreeParamDescriptor<
  Name,
  Kind,
  Value,
  ResolveReq<Config["required"] extends boolean ? Config["required"] : false>,
  ResolveHasDefault<Config>
> =>
  ({
    ...config,
    _tag: "TreeParam",
    name,
    kind,
    description: config.description,
    required: (config.required ?? false) as ResolveReq<
      Config["required"] extends boolean ? Config["required"] : false
    >,
    hasDefault: (config.defaultValue !== undefined) as ResolveHasDefault<Config>,
  }) as TreeParamDescriptor<
    Name,
    Kind,
    Value,
    ResolveReq<Config["required"] extends boolean ? Config["required"] : false>,
    ResolveHasDefault<Config>
  >;

const makeSharedDescriptor = <
  const Name extends string,
  const Kind extends TreeSharedKind,
  Value,
  const Config extends {
    readonly description: string;
    readonly required?: boolean;
    readonly defaultValue?: Value;
  },
>(
  kind: Kind,
  name: Name,
  config: Config,
): TreeSharedDescriptor<
  Name,
  Kind,
  Value,
  ResolveReq<Config["required"] extends boolean ? Config["required"] : false>,
  ResolveHasDefault<Config>
> =>
  ({
    ...config,
    _tag: "TreeShared",
    name,
    kind,
    description: config.description,
    required: (config.required ?? false) as ResolveReq<
      Config["required"] extends boolean ? Config["required"] : false
    >,
    hasDefault: (config.defaultValue !== undefined) as ResolveHasDefault<Config>,
  }) as TreeSharedDescriptor<
    Name,
    Kind,
    Value,
    ResolveReq<Config["required"] extends boolean ? Config["required"] : false>,
    ResolveHasDefault<Config>
  >;

export const TreeParam = {
  string: <
    const Name extends string,
    const Config extends StringParamConfig<boolean> = StringParamConfig<false>,
  >(
    name: Name,
    config: Config,
  ) => makeParamDescriptor<Name, "string", string, Config>("string", name, config),

  integer: <
    const Name extends string,
    const Config extends NumberParamConfig<boolean> = NumberParamConfig<false>,
  >(
    name: Name,
    config: Config,
  ) => makeParamDescriptor<Name, "integer", number, Config>("integer", name, config),

  number: <
    const Name extends string,
    const Config extends NumberParamConfig<boolean> = NumberParamConfig<false>,
  >(
    name: Name,
    config: Config,
  ) => makeParamDescriptor<Name, "number", number, Config>("number", name, config),

  boolean: <
    const Name extends string,
    const Config extends BooleanParamConfig<boolean> = BooleanParamConfig<false>,
  >(
    name: Name,
    config: Config,
  ) => makeParamDescriptor<Name, "boolean", boolean, Config>("boolean", name, config),

  choices: <
    const Name extends string,
    const Choices extends readonly [TreeChoiceOption, ...ReadonlyArray<TreeChoiceOption>],
    const Config extends ChoicesParamConfig<Choices, boolean>,
  >(
    name: Name,
    config: Config,
  ) =>
    makeParamDescriptor<Name, "choices", Choices[number]["value"], Config>("choices", name, config),

  user: <
    const Name extends string,
    const Config extends BaseParamConfig<UserId, boolean> = BaseParamConfig<UserId, false>,
  >(
    name: Name,
    config: Config,
  ) => makeParamDescriptor<Name, "user", UserId, Config>("user", name, config),

  role: <
    const Name extends string,
    const Config extends BaseParamConfig<RoleId, boolean> = BaseParamConfig<RoleId, false>,
  >(
    name: Name,
    config: Config,
  ) => makeParamDescriptor<Name, "role", RoleId, Config>("role", name, config),

  channel: <
    const Name extends string,
    const Config extends BaseParamConfig<ChannelId, boolean> = BaseParamConfig<ChannelId, false>,
  >(
    name: Name,
    config: Config,
  ) => makeParamDescriptor<Name, "channel", ChannelId, Config>("channel", name, config),

  mentionable: <
    const Name extends string,
    const Config extends BaseParamConfig<UserId | RoleId, boolean> = BaseParamConfig<
      UserId | RoleId,
      false
    >,
  >(
    name: Name,
    config: Config,
  ) =>
    makeParamDescriptor<Name, "mentionable", UserId | RoleId, Config>("mentionable", name, config),

  attachment: <
    const Name extends string,
    const Config extends AttachmentParamConfig<boolean> = AttachmentParamConfig<false>,
  >(
    name: Name,
    config: Config,
  ): TreeParamDescriptor<
    Name,
    "attachment",
    ReadonlyArray<Attachment>,
    ResolveReq<Config["required"] extends boolean ? Config["required"] : false>,
    ResolveHasDefault<Config>
  > =>
    makeParamDescriptor<Name, "attachment", ReadonlyArray<Attachment>, Config>(
      "attachment",
      name,
      config,
    ),

  color: <
    const Name extends string,
    const Config extends BaseParamConfig<number, boolean> = BaseParamConfig<number, false>,
  >(
    name: Name,
    config: Config,
  ) => makeParamDescriptor<Name, "color", number, Config>("color", name, config),

  multiChoice: <
    const Name extends string,
    const Choices extends readonly [TreeChoiceOption, ...ReadonlyArray<TreeChoiceOption>],
    const Config extends MultiChoiceParamConfig<Choices, boolean>,
  >(
    name: Name,
    config: Config,
  ) =>
    makeParamDescriptor<Name, "multiChoice", ReadonlyArray<Choices[number]["value"]>, Config>(
      "multiChoice",
      name,
      config,
    ),
} as const;

export const TreeShared = {
  string: <
    const Name extends string,
    const Config extends StringParamConfig<boolean> = StringParamConfig<false>,
  >(
    name: Name,
    config: Config,
  ) => makeSharedDescriptor<Name, "string", string, Config>("string", name, config),

  integer: <
    const Name extends string,
    const Config extends NumberParamConfig<boolean> = NumberParamConfig<false>,
  >(
    name: Name,
    config: Config,
  ) => makeSharedDescriptor<Name, "integer", number, Config>("integer", name, config),

  number: <
    const Name extends string,
    const Config extends NumberParamConfig<boolean> = NumberParamConfig<false>,
  >(
    name: Name,
    config: Config,
  ) => makeSharedDescriptor<Name, "number", number, Config>("number", name, config),

  boolean: <
    const Name extends string,
    const Config extends BaseParamConfig<boolean, boolean> = BaseParamConfig<boolean, false>,
  >(
    name: Name,
    config: Config,
  ) => makeSharedDescriptor<Name, "boolean", boolean, Config>("boolean", name, config),

  choices: <
    const Name extends string,
    const Choices extends readonly [TreeChoiceOption, ...ReadonlyArray<TreeChoiceOption>],
    const Config extends ChoicesParamConfig<Choices, boolean>,
  >(
    name: Name,
    config: Config,
  ) =>
    makeSharedDescriptor<Name, "choices", Choices[number]["value"], Config>(
      "choices",
      name,
      config,
    ),

  user: <
    const Name extends string,
    const Config extends BaseParamConfig<UserId, boolean> = BaseParamConfig<UserId, false>,
  >(
    name: Name,
    config: Config,
  ) => makeSharedDescriptor<Name, "user", UserId, Config>("user", name, config),

  role: <
    const Name extends string,
    const Config extends BaseParamConfig<RoleId, boolean> = BaseParamConfig<RoleId, false>,
  >(
    name: Name,
    config: Config,
  ) => makeSharedDescriptor<Name, "role", RoleId, Config>("role", name, config),

  channel: <
    const Name extends string,
    const Config extends BaseParamConfig<ChannelId, boolean> = BaseParamConfig<ChannelId, false>,
  >(
    name: Name,
    config: Config,
  ) => makeSharedDescriptor<Name, "channel", ChannelId, Config>("channel", name, config),

  mentionable: <
    const Name extends string,
    const Config extends BaseParamConfig<UserId | RoleId, boolean> = BaseParamConfig<
      UserId | RoleId,
      false
    >,
  >(
    name: Name,
    config: Config,
  ) =>
    makeSharedDescriptor<Name, "mentionable", UserId | RoleId, Config>("mentionable", name, config),
} as const;

export const encodeZigzagBase62 = (value: number): string => {
  const big = BigInt(Math.trunc(value));
  const zigzag = big >= 0n ? big * 2n : -big * 2n - 1n;

  return encodeBase62(zigzag);
};

export const decodeZigzagBase62 = (raw: string): Option.Option<number> => {
  const decoded = Effect.runSync(Effect.option(decodeBase62(raw)));

  if (Option.isNone(decoded)) {
    return Option.none();
  }

  const zigzag = decoded.value;
  const signed = (zigzag & 1n) === 0n ? zigzag >> 1n : -((zigzag + 1n) >> 1n);
  const asNum = Number(signed);

  return Number.isSafeInteger(asNum) ? Option.some(asNum) : Option.none();
};

export const encodeCompactSharedValue = (
  descriptor: AnyTreeSharedDescriptor,
  value: unknown,
): string => {
  if (value === undefined || Option.isOption(value)) {
    if (Option.isOption(value) && Option.isSome(value)) {
      return encodeCompactSharedValue(descriptor, value.value);
    }

    return "";
  }

  switch (descriptor.kind) {
    case "user":
    case "role":
    case "channel":
    case "mentionable": {
      const encoded = Effect.runSync(Effect.option(encodeSnowflakeBase62(String(value))));

      return Option.getOrElse(encoded, () => "");
    }
    case "boolean":
      return value === true ? "1" : "0";
    case "integer":
      return typeof value === "number" ? encodeZigzagBase62(value) : "";
    case "choices": {
      const choices = descriptor.choices ?? [];
      const index = choices.findIndex((c) => c.value === value);

      return index >= 0 ? encodeBase62(BigInt(index)) : "";
    }
    case "string":
    case "number":
      return "";
  }
};

export const decodeCompactSharedValue = (
  descriptor: AnyTreeSharedDescriptor,
  raw: string,
): Option.Option<unknown> => {
  if (raw.length === 0) {
    return Option.none();
  }

  switch (descriptor.kind) {
    case "user":
    case "role":
    case "channel":
    case "mentionable": {
      const decoded = Effect.runSync(Effect.option(decodeSnowflakeBase62(raw)));

      if (Option.isNone(decoded)) {
        return Option.none();
      }

      return Option.some(BigInt(decoded.value));
    }
    case "boolean":
      if (raw === "1") {
        return Option.some(true);
      }

      if (raw === "0") {
        return Option.some(false);
      }

      return Option.none();
    case "integer":
      return decodeZigzagBase62(raw);
    case "choices": {
      const idx = Effect.runSync(Effect.option(decodeBase62(raw)));

      if (Option.isNone(idx)) {
        return Option.none();
      }

      const choice = descriptor.choices?.[Number(idx.value)];

      return choice !== undefined ? Option.some(choice.value) : Option.none();
    }
    case "string":
    case "number":
      return Option.none();
  }
};

export const expectedLabelForParam = (descriptor: AnyTreeParamDescriptor): string => {
  switch (descriptor.kind) {
    case "choices":
    case "multiChoice": {
      const values = (descriptor.choices ?? []).map((c) => c.value);

      return values.length > 0 ? values.slice(0, 5).join(" | ") : descriptor.kind;
    }
    default:
      return descriptor.kind;
  }
};

const makeLengthError = (
  action: string,
  param: string,
  bounds: { readonly minLength?: number; readonly maxLength?: number },
): TreeParamError =>
  TreeParamError.InvalidLength({
    action,
    param,
    ...(bounds.minLength !== undefined ? { minLength: bounds.minLength } : {}),
    ...(bounds.maxLength !== undefined ? { maxLength: bounds.maxLength } : {}),
  });

const makeRangeError = (
  action: string,
  param: string,
  bounds: { readonly minValue?: number; readonly maxValue?: number },
): TreeParamError =>
  TreeParamError.OutOfRange({
    action,
    param,
    ...(bounds.minValue !== undefined ? { minValue: bounds.minValue } : {}),
    ...(bounds.maxValue !== undefined ? { maxValue: bounds.maxValue } : {}),
  });

export const decodeInlineParamValue = (
  action: string,
  descriptor: AnyTreeParamDescriptor,
  raw: string,
): Effect.Effect<unknown, TreeParamError> => {
  const expected = expectedLabelForParam(descriptor);

  switch (descriptor.kind) {
    case "string":
      return decodeSharedStringOption("string", raw).pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
        Effect.flatMap((value) => {
          const violated = checkStringLengthBounds(value, {
            ...(descriptor.minLength !== undefined ? { minLength: descriptor.minLength } : {}),
            ...(descriptor.maxLength !== undefined ? { maxLength: descriptor.maxLength } : {}),
          });

          return Option.isSome(violated)
            ? Effect.fail(makeLengthError(action, descriptor.name, violated.value))
            : Effect.succeed(value);
        }),
      );
    case "integer":
    case "number":
      return decodeSharedStringOption(descriptor.kind, raw).pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
        Effect.flatMap((value) => {
          const violated = checkNumericBounds(value, {
            ...(descriptor.minValue !== undefined ? { minValue: descriptor.minValue } : {}),
            ...(descriptor.maxValue !== undefined ? { maxValue: descriptor.maxValue } : {}),
          });

          return Option.isSome(violated)
            ? Effect.fail(makeRangeError(action, descriptor.name, violated.value))
            : Effect.succeed(value);
        }),
      );
    case "boolean":
    case "user":
    case "role":
    case "channel":
    case "mentionable":
      return decodeSharedStringOption(descriptor.kind, raw).pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
      );
    case "choices": {
      const choices = descriptor.choices ?? [];
      const trimmed = raw.trim();
      const matched = choices.find((c) => c.value === trimmed);

      return matched !== undefined
        ? Effect.succeed(matched.value)
        : Effect.fail(
            TreeParamError.InvalidChoice({
              action,
              param: descriptor.name,
              choices: choices.map((c) => c.value),
            }),
          );
    }
    case "color": {
      const parsed = Schema.decodeEffect(Schema.FiniteFromString.check(Schema.isInt()))(raw.trim());

      return parsed.pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
      );
    }
    case "attachment":
    case "multiChoice":
      return Effect.fail(
        TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
      );
  }
};
