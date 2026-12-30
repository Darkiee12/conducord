import { Predicate, type Cause, type Effect, type Option } from "effect";
import type { FollowupEditInput, MissingCommandTargetError } from "effecord/interactions";
import type { Interaction } from "effecord/model/interaction";
import type { Invocation } from "#bot/invocation";
import type { SlashOptionError } from "#bot/options";
import type { UiSerializable } from "#bot/ui-protocol";
import type {
  AckPolicyViolationError,
  CustomIdDecodeError,
  ModalFieldDecodeError,
  ResponderError,
  RouteNotFoundError,
  StaleInteractionError,
  UiValidationError,
} from "#errors";

export type LifecycleError =
  | RouteNotFoundError
  | CustomIdDecodeError
  | AckPolicyViolationError
  | ResponderError
  | SlashOptionError
  | StaleInteractionError
  | ModalFieldDecodeError
  | MissingCommandTargetError;

export const ErrorFormatterFallbackSymbol: unique symbol = Symbol.for(
  "conducord/ErrorFormatterFallback",
);

export interface ErrorFormatterFallback {
  readonly [ErrorFormatterFallbackSymbol]: true;
}

export const ERROR_FORMATTER_FALLBACK: ErrorFormatterFallback = {
  [ErrorFormatterFallbackSymbol]: true,
};

export const isErrorFormatterFallback = (value: unknown): value is ErrorFormatterFallback =>
  Predicate.isObject(value) && Predicate.hasProperty(value, ErrorFormatterFallbackSymbol);

export type ErrorFormatterResult = FollowupEditInput | UiSerializable | ErrorFormatterFallback;

export interface ErrorFormatterContext<E = never> {
  readonly cause: Cause.Cause<E | LifecycleError>;
  readonly traceId: Option.Option<string>;
  readonly interaction: Interaction;
  readonly routeKey: Option.Option<string>;
  readonly invocation: Option.Option<Invocation>;
  readonly locale: Option.Option<string>;
  readonly guildLocale: Option.Option<string>;
  readonly fallback: () => ErrorFormatterFallback;
}

export type ErrorFormatter<E = never, R = never> = (
  context: ErrorFormatterContext<E>,
) => ErrorFormatterResult | Effect.Effect<ErrorFormatterResult, UiValidationError, R>;

export interface StoredErrorFormatter<out R = never> {
  format(
    context: ErrorFormatterContext<unknown>,
  ): ErrorFormatterResult | Effect.Effect<ErrorFormatterResult, UiValidationError, R>;
}

interface BivariantErrorFormatter<E, out R> {
  format(
    context: ErrorFormatterContext<E>,
  ): ErrorFormatterResult | Effect.Effect<ErrorFormatterResult, UiValidationError, R>;
}

export const EMPTY_ERROR_FORMATTER_CHAIN: ReadonlyArray<StoredErrorFormatter<never>> = [];

export const eraseErrorFormatter = <E, R>(
  formatter: ErrorFormatter<E, R>,
): StoredErrorFormatter<R> => {
  const bivariant: BivariantErrorFormatter<E, R> = {
    format(context) {
      return formatter(context);
    },
  };

  return bivariant;
};

export const toStoredErrorFormatterChain = <E, R>(
  formatter: ErrorFormatter<E, R> | undefined,
): ReadonlyArray<StoredErrorFormatter<R>> =>
  formatter === undefined ? EMPTY_ERROR_FORMATTER_CHAIN : [eraseErrorFormatter(formatter)];
