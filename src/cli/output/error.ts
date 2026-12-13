import { Cause, Option, Schema } from "effect";
import { CliError } from "effect/cli";

const ReasonErrorSchema = Schema.Struct({
  reason: Schema.String,
});

const TaggedReasonErrorSchema = Schema.Struct({
  _tag: Schema.String,
  reason: Schema.String,
});

const isReasonError = Schema.is(ReasonErrorSchema);
const isTaggedReasonError = Schema.is(TaggedReasonErrorSchema);

export const extractCauseMessage = <E>(cause: Cause.Cause<E>): string => {
  const failure = Cause.findErrorOption(cause);

  if (Option.isSome(failure)) {
    const err = failure.value;

    if (err instanceof CliError.ShowHelp) {
      if (err.errors.length > 0) {
        return err.errors.map((entry) => entry.message).join("; ");
      }

      return err.message;
    }

    if (CliError.isCliError(err)) {
      return err.message;
    }

    if (isTaggedReasonError(err)) {
      return `${err._tag}: ${err.reason}`;
    }

    if (isReasonError(err)) {
      return err.reason;
    }
  }

  return Cause.pretty(cause);
};
