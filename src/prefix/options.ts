import { Effect, Option, Schema } from "effect";
import type { ConducordTypeError } from "#bot/metadata";
import {
  NonEmptyTrimmedString,
  StringBooleanSchema,
  StringChannelIdSchema,
  StringIntegerSchema,
  StringNumberSchema,
  StringRoleIdSchema,
  StringUserIdSchema,
} from "#internal/option-codec";
import { PrefixArgumentError } from "./errors.ts";

const PREFIX_OPTION_SCHEMAS = {
  string: NonEmptyTrimmedString,
  integer: StringIntegerSchema,
  number: StringNumberSchema,
  boolean: StringBooleanSchema,
  user: StringUserIdSchema,
  channel: StringChannelIdSchema,
  role: StringRoleIdSchema,
  rest: NonEmptyTrimmedString,
} as const;

export type PrefixOptionKind = keyof typeof PREFIX_OPTION_SCHEMAS;

export type PrefixOptionBaseValue<K extends PrefixOptionKind> =
  (typeof PREFIX_OPTION_SCHEMAS)[K]["Type"];

export interface PrefixOptionConfig<Required extends boolean = true> {
  readonly required?: Required;
  readonly description?: string;
}

type ResolveRequired<Required extends boolean> = boolean extends Required ? true : Required;

declare const PrefixRequiredVariance: unique symbol;

export interface PrefixOptionDescriptor<
  Name extends string = string,
  Kind extends PrefixOptionKind = PrefixOptionKind,
  Required extends boolean = boolean,
> {
  readonly name: Name;
  readonly kind: Kind;
  readonly required: boolean;
  readonly description: Option.Option<string>;
  readonly [PrefixRequiredVariance]?: () => Required;
}

export type AnyPrefixOptionDescriptor = {
  readonly [K in PrefixOptionKind]: PrefixOptionDescriptor<string, K, boolean>;
}[PrefixOptionKind];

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
  readonly [Item in Args[number] as Item["name"]]: Item extends PrefixOptionDescriptor<
    string,
    infer Kind,
    infer Required
  >
    ? [Required] extends [true]
      ? PrefixOptionBaseValue<Kind>
      : Option.Option<PrefixOptionBaseValue<Kind>>
    : never;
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

const PREFIX_OPTION_DECODERS: Readonly<
  Record<
    PrefixOptionKind,
    (input: string) => Effect.Effect<PrefixOptionBaseValue<PrefixOptionKind>, Schema.SchemaError>
  >
> = {
  string: Schema.decodeEffect(PREFIX_OPTION_SCHEMAS.string),
  integer: Schema.decodeEffect(PREFIX_OPTION_SCHEMAS.integer),
  number: Schema.decodeEffect(PREFIX_OPTION_SCHEMAS.number),
  boolean: Schema.decodeEffect(PREFIX_OPTION_SCHEMAS.boolean),
  user: Schema.decodeEffect(PREFIX_OPTION_SCHEMAS.user),
  channel: Schema.decodeEffect(PREFIX_OPTION_SCHEMAS.channel),
  role: Schema.decodeEffect(PREFIX_OPTION_SCHEMAS.role),
  rest: Schema.decodeEffect(PREFIX_OPTION_SCHEMAS.rest),
};

export const decodePrefixOptionValue = (
  commandName: string,
  descriptor: AnyPrefixOptionDescriptor,
  raw: string,
): Effect.Effect<PrefixOptionBaseValue<PrefixOptionKind>, PrefixArgumentError> =>
  PREFIX_OPTION_DECODERS[descriptor.kind](raw).pipe(
    Effect.mapError(
      (error) =>
        new PrefixArgumentError({
          commandName,
          argName: descriptor.name,
          expected: descriptor.kind,
          raw: Option.some(raw),
          reason: String(error),
        }),
    ),
  );

const makeOption =
  <const Kind extends PrefixOptionKind>(kind: Kind) =>
  <const Name extends string, const Required extends boolean = true>(
    name: Name,
    config?: PrefixOptionConfig<Required>,
  ): PrefixOptionDescriptor<Name, Kind, ResolveRequired<Required>> => ({
    name,
    kind,
    required: config?.required ?? true,
    description: Option.fromUndefinedOr(config?.description),
  });

export const PrefixOption = {
  string: makeOption("string"),
  integer: makeOption("integer"),
  number: makeOption("number"),
  boolean: makeOption("boolean"),
  user: makeOption("user"),
  channel: makeOption("channel"),
  role: makeOption("role"),
  rest: makeOption("rest"),
} as const;
