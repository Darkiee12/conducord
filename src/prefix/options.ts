import { Effect, Option, Schema, SchemaTransformation } from "effect";
import { ChannelId } from "effecord/model/channel";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";
import type { ConducordTypeError } from "#bot/metadata";
import { PrefixArgumentError } from "./errors.js";

export type PrefixOptionKind =
  | "string"
  | "integer"
  | "number"
  | "boolean"
  | "user"
  | "channel"
  | "role"
  | "rest";

export type PrefixOptionBaseValue<K extends PrefixOptionKind> = K extends "string" | "rest"
  ? string
  : K extends "integer" | "number"
    ? number
    : K extends "boolean"
      ? boolean
      : K extends "user"
        ? UserId
        : K extends "channel"
          ? ChannelId
          : RoleId;

export interface PrefixOptionConfig<Required extends boolean = true> {
  readonly required?: Required;
  readonly description?: string;
}

type ResolveRequired<Required extends boolean> = boolean extends Required ? true : Required;

export interface PrefixOptionDescriptor<
  Name extends string = string,
  Kind extends PrefixOptionKind = PrefixOptionKind,
  Required extends boolean = boolean,
> {
  readonly name: Name;
  readonly kind: Kind;
  readonly required: Required;
  readonly description: Option.Option<string>;
}

export type AnyPrefixOptionDescriptor =
  | PrefixOptionDescriptor<string, "string", boolean>
  | PrefixOptionDescriptor<string, "integer", boolean>
  | PrefixOptionDescriptor<string, "number", boolean>
  | PrefixOptionDescriptor<string, "boolean", boolean>
  | PrefixOptionDescriptor<string, "user", boolean>
  | PrefixOptionDescriptor<string, "channel", boolean>
  | PrefixOptionDescriptor<string, "role", boolean>
  | PrefixOptionDescriptor<string, "rest", boolean>;

export type ValidatePrefixArgs<Args extends ReadonlyArray<AnyPrefixOptionDescriptor>> =
  Args extends readonly []
    ? Args
    : Args extends readonly [
          infer Head,
          ...infer Tail extends ReadonlyArray<AnyPrefixOptionDescriptor>,
        ]
      ? Head extends { readonly kind: "rest" }
        ? Tail extends readonly []
          ? Args
          : ConducordTypeError<"PrefixOption.rest must be the final argument">
        : ValidatePrefixArgs<Tail> extends ConducordTypeError<infer Msg>
          ? ConducordTypeError<Msg>
          : Args
      : Args;

export type InferPrefixArgs<Args extends ReadonlyArray<AnyPrefixOptionDescriptor>> = {
  readonly [Item in Args[number] as Item["name"]]: Item["required"] extends true
    ? PrefixOptionBaseValue<Item["kind"]>
    : Option.Option<PrefixOptionBaseValue<Item["kind"]>>;
};

export const validatePrefixArgs = (args: ReadonlyArray<AnyPrefixOptionDescriptor>): void => {
  const lastIndex = args.length - 1;

  for (let i = 0; i < lastIndex; i += 1) {
    const arg = args[i];

    if (arg !== undefined && arg.kind === "rest") {
      throw new Error(`PrefixOption.rest ("${arg.name}") must be the final argument.`);
    }
  }
};

const USER_MENTION_PATTERN = /^<@!?(\d+)>$/;
const CHANNEL_MENTION_PATTERN = /^<#(\d+)>$/;
const ROLE_MENTION_PATTERN = /^<@&(\d+)>$/;

const extractMentionOrId = (pattern: RegExp) =>
  SchemaTransformation.transform<string, string>({
    decode: (input) => {
      const trimmed = input.trim();
      const match = pattern.exec(trimmed);

      return match?.[1] ?? trimmed;
    },
    encode: (id) => id,
  });

const NonEmptyTrimmedString = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty());

const PrefixStringSchema = NonEmptyTrimmedString;

const PrefixNumberSchema = NonEmptyTrimmedString.pipe(Schema.decodeTo(Schema.FiniteFromString));

const PrefixIntegerSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.FiniteFromString.check(Schema.isInt())),
);

const BooleanToken = Schema.Literals(["true", "1", "yes", "on", "false", "0", "no", "off"]);

const LowerCaseTransform = SchemaTransformation.transform<string, string>({
  decode: (input) => input.toLowerCase(),
  encode: (value) => value,
});

const PrefixBooleanSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, LowerCaseTransform),
  Schema.decodeTo(BooleanToken),
  Schema.decodeTo(
    Schema.Boolean,
    SchemaTransformation.transform<boolean, typeof BooleanToken.Type>({
      decode: (token) => token === "true" || token === "1" || token === "yes" || token === "on",
      encode: (value) => (value ? "true" : "false"),
    }),
  ),
);

const PrefixUserSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, extractMentionOrId(USER_MENTION_PATTERN)),
  Schema.decodeTo(UserId),
);

const PrefixChannelSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, extractMentionOrId(CHANNEL_MENTION_PATTERN)),
  Schema.decodeTo(ChannelId),
);

const PrefixRoleSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, extractMentionOrId(ROLE_MENTION_PATTERN)),
  Schema.decodeTo(RoleId),
);

const decodeString = Schema.decodeUnknownEffect(PrefixStringSchema);
const decodeInteger = Schema.decodeUnknownEffect(PrefixIntegerSchema);
const decodeNumber = Schema.decodeUnknownEffect(PrefixNumberSchema);
const decodeBoolean = Schema.decodeUnknownEffect(PrefixBooleanSchema);
const decodeUser = Schema.decodeUnknownEffect(PrefixUserSchema);
const decodeChannel = Schema.decodeUnknownEffect(PrefixChannelSchema);
const decodeRole = Schema.decodeUnknownEffect(PrefixRoleSchema);

function makeOption<
  const Name extends string,
  const Kind extends PrefixOptionKind,
  const Required extends boolean = true,
>(
  name: Name,
  kind: Kind,
  config?: PrefixOptionConfig<Required>,
): PrefixOptionDescriptor<Name, Kind, ResolveRequired<Required>>;
function makeOption(
  name: string,
  kind: PrefixOptionKind,
  config?: PrefixOptionConfig<boolean>,
): PrefixOptionDescriptor<string, PrefixOptionKind, boolean> {
  return {
    name,
    kind,
    required: config?.required ?? true,
    description: Option.fromUndefinedOr(config?.description),
  };
}

export const decodePrefixOptionValue = (
  commandName: string,
  descriptor: AnyPrefixOptionDescriptor,
  raw: string,
): Effect.Effect<PrefixOptionBaseValue<PrefixOptionKind>, PrefixArgumentError> => {
  const mapFailure = (error: Schema.SchemaError): PrefixArgumentError =>
    new PrefixArgumentError({
      commandName,
      argName: descriptor.name,
      expected: descriptor.kind,
      raw: Option.some(raw),
      reason: String(error),
    });

  switch (descriptor.kind) {
    case "string":
    case "rest":
      return decodeString(raw).pipe(Effect.mapError(mapFailure));
    case "integer":
      return decodeInteger(raw).pipe(Effect.mapError(mapFailure));
    case "number":
      return decodeNumber(raw).pipe(Effect.mapError(mapFailure));
    case "boolean":
      return decodeBoolean(raw).pipe(Effect.mapError(mapFailure));
    case "user":
      return decodeUser(raw).pipe(Effect.mapError(mapFailure));
    case "channel":
      return decodeChannel(raw).pipe(Effect.mapError(mapFailure));
    case "role":
      return decodeRole(raw).pipe(Effect.mapError(mapFailure));
  }
};

export const PrefixOption = {
  string: <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, "string", ResolveRequired<Required>> =>
    makeOption(name, "string", config),

  integer: <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, "integer", ResolveRequired<Required>> =>
    makeOption(name, "integer", config),

  number: <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, "number", ResolveRequired<Required>> =>
    makeOption(name, "number", config),

  boolean: <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, "boolean", ResolveRequired<Required>> =>
    makeOption(name, "boolean", config),

  user: <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, "user", ResolveRequired<Required>> =>
    makeOption(name, "user", config),

  channel: <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, "channel", ResolveRequired<Required>> =>
    makeOption(name, "channel", config),

  role: <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, "role", ResolveRequired<Required>> =>
    makeOption(name, "role", config),

  rest: <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, "rest", ResolveRequired<Required>> =>
    makeOption(name, "rest", config),
} as const;
