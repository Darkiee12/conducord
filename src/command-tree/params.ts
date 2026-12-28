import type { DraftFieldPrimitive, DraftFieldValue } from "./draft-store.ts";
import { Data, Effect, Option, Predicate, Schema } from "effect";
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
declare const TreeParamRequiredVariance: unique symbol;
declare const TreeParamHasDefaultVariance: unique symbol;

export interface TreeParamDescriptor<
  Name extends string = string,
  Kind extends TreeParamKind = TreeParamKind,
  Value = unknown,
  Required extends boolean = boolean,
  HasDefault extends boolean = boolean,
> {
  readonly descriptorKind: "TreeParam";
  readonly name: Name;
  readonly kind: Kind;
  readonly description: string;
  readonly required: boolean;
  readonly hasDefault: boolean;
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
  readonly [TreeParamRequiredVariance]?: () => Required;
  readonly [TreeParamHasDefaultVariance]?: () => HasDefault;
}

export type AnyTreeParamDescriptor = TreeParamDescriptor<
  string,
  TreeParamKind,
  unknown,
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
  readonly descriptorKind: "TreeShared";
  readonly name: Name;
  readonly kind: Kind;
  readonly description: string;
  readonly required: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: Value;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly choices?: ReadonlyArray<TreeChoiceOption>;
  readonly [TreeParamValueVariance]?: () => Value;
  readonly [TreeParamRequiredVariance]?: () => Required;
  readonly [TreeParamHasDefaultVariance]?: () => HasDefault;
}

export type AnyTreeSharedDescriptor = TreeSharedDescriptor<
  string,
  TreeSharedKind,
  unknown,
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
> => ({
  ...config,
  descriptorKind: "TreeParam",
  name,
  kind,
  description: config.description,
  required: config.required ?? false,
  hasDefault: config.defaultValue !== undefined,
});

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
> => ({
  ...config,
  descriptorKind: "TreeShared",
  name,
  kind,
  description: config.description,
  required: config.required ?? false,
  hasDefault: config.defaultValue !== undefined,
});

type ExactConfig<Allowed, Config> = Config & {
  readonly [K in Exclude<keyof Config, keyof Allowed>]: never;
};

export const TreeParam = {
  string: <
    const Name extends string,
    const Config extends StringParamConfig<boolean> = StringParamConfig<false>,
  >(
    name: Name,
    config: ExactConfig<StringParamConfig<boolean>, Config>,
  ) => makeParamDescriptor<Name, "string", string, Config>("string", name, config),

  integer: <
    const Name extends string,
    const Config extends NumberParamConfig<boolean> = NumberParamConfig<false>,
  >(
    name: Name,
    config: ExactConfig<NumberParamConfig<boolean>, Config>,
  ) => makeParamDescriptor<Name, "integer", number, Config>("integer", name, config),

  number: <
    const Name extends string,
    const Config extends NumberParamConfig<boolean> = NumberParamConfig<false>,
  >(
    name: Name,
    config: ExactConfig<NumberParamConfig<boolean>, Config>,
  ) => makeParamDescriptor<Name, "number", number, Config>("number", name, config),

  boolean: <
    const Name extends string,
    const Config extends BooleanParamConfig<boolean> = BooleanParamConfig<false>,
  >(
    name: Name,
    config: ExactConfig<BooleanParamConfig<boolean>, Config>,
  ) => makeParamDescriptor<Name, "boolean", boolean, Config>("boolean", name, config),

  choices: <
    const Name extends string,
    const Choices extends readonly [TreeChoiceOption, ...ReadonlyArray<TreeChoiceOption>],
    const Config extends ChoicesParamConfig<Choices, boolean>,
  >(
    name: Name,
    config: ExactConfig<ChoicesParamConfig<Choices, boolean>, Config>,
  ) =>
    makeParamDescriptor<Name, "choices", Choices[number]["value"], Config>("choices", name, config),

  user: <
    const Name extends string,
    const Config extends BaseParamConfig<UserId, boolean> = BaseParamConfig<UserId, false>,
  >(
    name: Name,
    config: ExactConfig<BaseParamConfig<UserId, boolean>, Config>,
  ) => makeParamDescriptor<Name, "user", UserId, Config>("user", name, config),

  role: <
    const Name extends string,
    const Config extends BaseParamConfig<RoleId, boolean> = BaseParamConfig<RoleId, false>,
  >(
    name: Name,
    config: ExactConfig<BaseParamConfig<RoleId, boolean>, Config>,
  ) => makeParamDescriptor<Name, "role", RoleId, Config>("role", name, config),

  channel: <
    const Name extends string,
    const Config extends BaseParamConfig<ChannelId, boolean> = BaseParamConfig<ChannelId, false>,
  >(
    name: Name,
    config: ExactConfig<BaseParamConfig<ChannelId, boolean>, Config>,
  ) => makeParamDescriptor<Name, "channel", ChannelId, Config>("channel", name, config),

  mentionable: <
    const Name extends string,
    const Config extends BaseParamConfig<UserId | RoleId, boolean> = BaseParamConfig<
      UserId | RoleId,
      false
    >,
  >(
    name: Name,
    config: ExactConfig<BaseParamConfig<UserId | RoleId, boolean>, Config>,
  ) =>
    makeParamDescriptor<Name, "mentionable", UserId | RoleId, Config>("mentionable", name, config),

  attachment: <
    const Name extends string,
    const Config extends AttachmentParamConfig<boolean> = AttachmentParamConfig<false>,
  >(
    name: Name,
    config: ExactConfig<AttachmentParamConfig<boolean>, Config>,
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
    config: ExactConfig<BaseParamConfig<number, boolean>, Config>,
  ) => makeParamDescriptor<Name, "color", number, Config>("color", name, config),

  multiChoice: <
    const Name extends string,
    const Choices extends readonly [TreeChoiceOption, ...ReadonlyArray<TreeChoiceOption>],
    const Config extends MultiChoiceParamConfig<Choices, boolean>,
  >(
    name: Name,
    config: ExactConfig<MultiChoiceParamConfig<Choices, boolean>, Config>,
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
    config: ExactConfig<StringParamConfig<boolean>, Config>,
  ) => makeSharedDescriptor<Name, "string", string, Config>("string", name, config),

  integer: <
    const Name extends string,
    const Config extends NumberParamConfig<boolean> = NumberParamConfig<false>,
  >(
    name: Name,
    config: ExactConfig<NumberParamConfig<boolean>, Config>,
  ) => makeSharedDescriptor<Name, "integer", number, Config>("integer", name, config),

  number: <
    const Name extends string,
    const Config extends NumberParamConfig<boolean> = NumberParamConfig<false>,
  >(
    name: Name,
    config: ExactConfig<NumberParamConfig<boolean>, Config>,
  ) => makeSharedDescriptor<Name, "number", number, Config>("number", name, config),

  boolean: <
    const Name extends string,
    const Config extends BaseParamConfig<boolean, boolean> = BaseParamConfig<boolean, false>,
  >(
    name: Name,
    config: ExactConfig<BaseParamConfig<boolean, boolean>, Config>,
  ) => makeSharedDescriptor<Name, "boolean", boolean, Config>("boolean", name, config),

  choices: <
    const Name extends string,
    const Choices extends readonly [TreeChoiceOption, ...ReadonlyArray<TreeChoiceOption>],
    const Config extends ChoicesParamConfig<Choices, boolean>,
  >(
    name: Name,
    config: ExactConfig<ChoicesParamConfig<Choices, boolean>, Config>,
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
    config: ExactConfig<BaseParamConfig<UserId, boolean>, Config>,
  ) => makeSharedDescriptor<Name, "user", UserId, Config>("user", name, config),

  role: <
    const Name extends string,
    const Config extends BaseParamConfig<RoleId, boolean> = BaseParamConfig<RoleId, false>,
  >(
    name: Name,
    config: ExactConfig<BaseParamConfig<RoleId, boolean>, Config>,
  ) => makeSharedDescriptor<Name, "role", RoleId, Config>("role", name, config),

  channel: <
    const Name extends string,
    const Config extends BaseParamConfig<ChannelId, boolean> = BaseParamConfig<ChannelId, false>,
  >(
    name: Name,
    config: ExactConfig<BaseParamConfig<ChannelId, boolean>, Config>,
  ) => makeSharedDescriptor<Name, "channel", ChannelId, Config>("channel", name, config),

  mentionable: <
    const Name extends string,
    const Config extends BaseParamConfig<UserId | RoleId, boolean> = BaseParamConfig<
      UserId | RoleId,
      false
    >,
  >(
    name: Name,
    config: ExactConfig<BaseParamConfig<UserId | RoleId, boolean>, Config>,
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

const encodeSnowflakeValue = (value: DraftFieldPrimitive): string => {
  const snowflakeStr =
    Predicate.isString(value) || Predicate.isBigInt(value) || Predicate.isNumber(value)
      ? String(value)
      : "";

  if (snowflakeStr.length === 0) {
    return "";
  }

  const encoded = Effect.runSync(Effect.option(encodeSnowflakeBase62(snowflakeStr)));

  return Option.getOrElse(encoded, () => "");
};

export const encodeCompactSharedValue = (
  descriptor: AnyTreeSharedDescriptor,
  value: DraftFieldValue | undefined,
): string => {
  if (value === undefined) {
    return "";
  }

  if (Option.isOption(value)) {
    return Option.isSome(value) ? encodeCompactSharedValue(descriptor, value.value) : "";
  }

  switch (descriptor.kind) {
    case "user":
    case "role":
    case "channel":
    case "mentionable":
      return encodeSnowflakeValue(value);

    case "boolean":
      return value === true ? "1" : "0";

    case "integer":
      return Predicate.isNumber(value) ? encodeZigzagBase62(value) : "";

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
): Option.Option<DraftFieldValue> => {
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
  if (descriptor.kind === "choices" || descriptor.kind === "multiChoice") {
    const values = (descriptor.choices ?? []).map((c) => c.value);

    if (values.length > 0) {
      return values.slice(0, 5).join(", ");
    }

    return descriptor.kind === "multiChoice" ? "one or more choices" : "choice";
  }

  if (descriptor.kind === "mentionable") {
    return "user or role";
  }

  return descriptor.kind;
};

const makeLengthError = (
  action: string,
  param: string,
  bounds: { readonly minLength?: number; readonly maxLength?: number },
): TreeParamError => {
  if (bounds.minLength !== undefined && bounds.maxLength !== undefined) {
    return TreeParamError.InvalidLength({
      action,
      param,
      minLength: bounds.minLength,
      maxLength: bounds.maxLength,
    });
  }

  if (bounds.minLength !== undefined) {
    return TreeParamError.InvalidLength({ action, param, minLength: bounds.minLength });
  }

  if (bounds.maxLength !== undefined) {
    return TreeParamError.InvalidLength({ action, param, maxLength: bounds.maxLength });
  }

  return TreeParamError.InvalidLength({ action, param });
};

const makeRangeError = (
  action: string,
  param: string,
  bounds: { readonly minValue?: number; readonly maxValue?: number },
): TreeParamError => {
  if (bounds.minValue !== undefined && bounds.maxValue !== undefined) {
    return TreeParamError.OutOfRange({
      action,
      param,
      minValue: bounds.minValue,
      maxValue: bounds.maxValue,
    });
  }

  if (bounds.minValue !== undefined) {
    return TreeParamError.OutOfRange({ action, param, minValue: bounds.minValue });
  }

  if (bounds.maxValue !== undefined) {
    return TreeParamError.OutOfRange({ action, param, maxValue: bounds.maxValue });
  }

  return TreeParamError.OutOfRange({ action, param });
};

interface StringLengthBounds {
  readonly minLength?: number;
  readonly maxLength?: number;
}

interface NumericBounds {
  readonly minValue?: number;
  readonly maxValue?: number;
}

const toStringLengthBounds = (descriptor: AnyTreeParamDescriptor): StringLengthBounds => {
  if (descriptor.minLength !== undefined && descriptor.maxLength !== undefined) {
    return { minLength: descriptor.minLength, maxLength: descriptor.maxLength };
  }

  if (descriptor.minLength !== undefined) {
    return { minLength: descriptor.minLength };
  }

  if (descriptor.maxLength !== undefined) {
    return { maxLength: descriptor.maxLength };
  }

  return {};
};

const toNumericBounds = (descriptor: AnyTreeParamDescriptor): NumericBounds => {
  if (descriptor.minValue !== undefined && descriptor.maxValue !== undefined) {
    return { minValue: descriptor.minValue, maxValue: descriptor.maxValue };
  }

  if (descriptor.minValue !== undefined) {
    return { minValue: descriptor.minValue };
  }

  if (descriptor.maxValue !== undefined) {
    return { maxValue: descriptor.maxValue };
  }

  return {};
};

export const decodeInlineParamValue = (
  action: string,
  descriptor: AnyTreeParamDescriptor,
  raw: string,
): Effect.Effect<DraftFieldPrimitive, TreeParamError> => {
  const expected = expectedLabelForParam(descriptor);

  switch (descriptor.kind) {
    case "string":
      return decodeSharedStringOption("string", raw).pipe(
        Effect.mapError(() =>
          TreeParamError.InvalidValue({ action, param: descriptor.name, input: raw, expected }),
        ),
        Effect.flatMap((value) => {
          const violated = checkStringLengthBounds(value, toStringLengthBounds(descriptor));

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
          const violated = checkNumericBounds(value, toNumericBounds(descriptor));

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
      const parsed = Schema.decodeEffect(
        Schema.FiniteFromString.check(
          Schema.isInt(),
          Schema.isBetween({ minimum: 0, maximum: 0xffffff }),
        ),
      )(raw.trim());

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
