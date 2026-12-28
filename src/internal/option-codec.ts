import { Effect, Option, Schema, SchemaTransformation } from "effect";
import { ChannelId } from "effecord/model/channel";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";

export const USER_MENTION_PATTERN = /^<@!?(\d+)>$/;
export const CHANNEL_MENTION_PATTERN = /^<#(\d+)>$/;
export const ROLE_MENTION_PATTERN = /^<@&(\d+)>$/;
export const MENTIONABLE_PATTERN = /^<@(?:!|&)?(\d+)>$/;

export const extractMentionOrId = (pattern: RegExp) =>
  SchemaTransformation.transform<string, string>({
    decode: (input) => {
      const trimmed = input.trim();
      const match = pattern.exec(trimmed);

      return match?.[1] ?? trimmed;
    },
    encode: (id) => id,
  });

export const NonEmptyTrimmedString = Schema.String.pipe(
  Schema.decodeTo(Schema.String, SchemaTransformation.trim()),
  Schema.check(Schema.isNonEmpty()),
);

export const BooleanToken = Schema.Literals(["true", "1", "yes", "on", "false", "0", "no", "off"]);

export const StringBooleanSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, SchemaTransformation.toLowerCase()),
  Schema.decodeTo(BooleanToken),
  Schema.decodeTo(
    Schema.Boolean,
    SchemaTransformation.transform<boolean, typeof BooleanToken.Type>({
      decode: (token) => token === "true" || token === "1" || token === "yes" || token === "on",
      encode: (value) => (value ? "true" : "false"),
    }),
  ),
);

export const StringUserIdSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, extractMentionOrId(USER_MENTION_PATTERN)),
  Schema.decodeTo(UserId),
);

export const StringChannelIdSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, extractMentionOrId(CHANNEL_MENTION_PATTERN)),
  Schema.decodeTo(ChannelId),
);

export const StringRoleIdSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, extractMentionOrId(ROLE_MENTION_PATTERN)),
  Schema.decodeTo(RoleId),
);

export const StringMentionableIdSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.String, extractMentionOrId(MENTIONABLE_PATTERN)),
  Schema.decodeTo(Schema.Union([UserId, RoleId])),
);

export const StringIntegerSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.FiniteFromString.check(Schema.isInt())),
);

export const StringNumberSchema = NonEmptyTrimmedString.pipe(
  Schema.decodeTo(Schema.FiniteFromString),
);

export const SHARED_STRING_OPTION_SCHEMAS = {
  string: NonEmptyTrimmedString,
  integer: StringIntegerSchema,
  number: StringNumberSchema,
  boolean: StringBooleanSchema,
  user: StringUserIdSchema,
  channel: StringChannelIdSchema,
  role: StringRoleIdSchema,
  mentionable: StringMentionableIdSchema,
} as const;

export type SharedStringOptionKind = keyof typeof SHARED_STRING_OPTION_SCHEMAS;

export interface NumericBounds {
  readonly minValue?: number;
  readonly maxValue?: number;
}

export interface StringLengthBounds {
  readonly minLength?: number;
  readonly maxLength?: number;
}

export const checkStringLengthBounds = (
  value: string,
  bounds: StringLengthBounds,
): Option.Option<{ readonly minLength?: number; readonly maxLength?: number }> => {
  if (bounds.minLength !== undefined && value.length < bounds.minLength) {
    return Option.some(bounds);
  }

  if (bounds.maxLength !== undefined && value.length > bounds.maxLength) {
    return Option.some(bounds);
  }

  return Option.none();
};

export const checkNumericBounds = (
  value: number,
  bounds: NumericBounds,
): Option.Option<{ readonly minValue?: number; readonly maxValue?: number }> => {
  if (bounds.minValue !== undefined && value < bounds.minValue) {
    return Option.some(bounds);
  }

  if (bounds.maxValue !== undefined && value > bounds.maxValue) {
    return Option.some(bounds);
  }

  return Option.none();
};

export const decodeSharedStringOption = <K extends SharedStringOptionKind>(
  kind: K,
  raw: string,
): Effect.Effect<(typeof SHARED_STRING_OPTION_SCHEMAS)[K]["Type"], Schema.SchemaError> =>
  Schema.decodeEffect(SHARED_STRING_OPTION_SCHEMAS[kind])(raw);
