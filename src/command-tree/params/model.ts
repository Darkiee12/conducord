import type { Option } from "effect";
import type { ChannelId } from "effecord/model/channel";
import type { Attachment } from "effecord/model/message";
import type { RoleId } from "effecord/model/role";
import type { UserId } from "effecord/model/user";
import type { ConducordTypeError } from "#bot/metadata";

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

export type EntityParamKind = Extract<TreeParamKind, "user" | "role" | "channel" | "mentionable">;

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

interface TreeParamKindFields {
  readonly string: {
    readonly multiline?: boolean;
    readonly placeholder?: string;
    readonly minLength?: number;
    readonly maxLength?: number;
  };
  readonly integer: {
    readonly placeholder?: string;
    readonly minValue?: number;
    readonly maxValue?: number;
  };
  readonly number: {
    readonly placeholder?: string;
    readonly minValue?: number;
    readonly maxValue?: number;
  };
  readonly boolean: {
    readonly checkbox?: boolean;
  };
  readonly choices: {
    readonly choices: ReadonlyArray<TreeChoiceOption>;
    readonly placeholder?: string;
  };
  readonly user: object;
  readonly role: object;
  readonly channel: object;
  readonly mentionable: object;
  readonly attachment: {
    readonly minValues?: number;
    readonly maxValues?: number;
    readonly fileTypes?: ReadonlyArray<string>;
  };
  readonly color: object;
  readonly multiChoice: {
    readonly choices: ReadonlyArray<TreeChoiceOption>;
    readonly minValues?: number;
    readonly maxValues?: number;
  };
}

interface TreeSharedKindFields {
  readonly string: {
    readonly minLength?: number;
    readonly maxLength?: number;
  };
  readonly integer: {
    readonly minValue?: number;
    readonly maxValue?: number;
  };
  readonly number: {
    readonly minValue?: number;
    readonly maxValue?: number;
  };
  readonly boolean: object;
  readonly choices: {
    readonly choices: ReadonlyArray<TreeChoiceOption>;
  };
  readonly user: object;
  readonly role: object;
  readonly channel: object;
  readonly mentionable: object;
}

export type TreeParamDescriptor<
  Name extends string = string,
  Kind extends TreeParamKind = TreeParamKind,
  Value = unknown,
  Required extends boolean = boolean,
  HasDefault extends boolean = boolean,
> = {
  readonly descriptorKind: "TreeParam";
  readonly name: Name;
  readonly kind: Kind;
  readonly description: string;
  readonly required: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: Value;
  readonly [TreeParamValueVariance]?: () => Value;
  readonly [TreeParamRequiredVariance]?: () => Required;
  readonly [TreeParamHasDefaultVariance]?: () => HasDefault;
} & TreeParamKindFields[Kind];

type DistributeTreeParamDescriptor<K extends TreeParamKind> = K extends TreeParamKind
  ? TreeParamDescriptor<string, K, unknown, boolean, boolean>
  : never;

export type AnyTreeParamDescriptor = DistributeTreeParamDescriptor<TreeParamKind>;

export type TreeSharedDescriptor<
  Name extends string = string,
  Kind extends TreeSharedKind = TreeSharedKind,
  Value = unknown,
  Required extends boolean = boolean,
  HasDefault extends boolean = boolean,
> = {
  readonly descriptorKind: "TreeShared";
  readonly name: Name;
  readonly kind: Kind;
  readonly description: string;
  readonly required: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: Value;
  readonly [TreeParamValueVariance]?: () => Value;
  readonly [TreeParamRequiredVariance]?: () => Required;
  readonly [TreeParamHasDefaultVariance]?: () => HasDefault;
} & TreeSharedKindFields[Kind];

type DistributeTreeSharedDescriptor<K extends TreeSharedKind> = K extends TreeSharedKind
  ? TreeSharedDescriptor<string, K, unknown, boolean, boolean>
  : never;

export type AnyTreeSharedDescriptor = DistributeTreeSharedDescriptor<TreeSharedKind>;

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
  } & TreeParamKindFields[Kind],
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
  } & TreeSharedKindFields[Kind],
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
