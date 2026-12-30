import { Data, Match } from "effect";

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

export const formatTreeParamErrorMessage = (error: TreeParamError): string =>
  Match.valueTags(error, {
    UnknownAction: ({ input, validActions }) =>
      `Unknown action \`${input}\`. Available actions: ${validActions.slice(0, 10).join(", ")}.`,
    MissingRequired: ({ action, param, expected }) =>
      `Missing required parameter \`${param}\` (${expected}) for \`${action}\`.`,
    InvalidValue: ({ action, param, input, expected }) =>
      `Invalid value \`${input}\` for \`${param}\` in \`${action}\` (expected ${expected}).`,
    OutOfRange: ({ action, param, minValue, maxValue }) => {
      const bounds = [
        minValue !== undefined ? `at least ${String(minValue)}` : undefined,
        maxValue !== undefined ? `at most ${String(maxValue)}` : undefined,
      ]
        .filter((b): b is string => b !== undefined)
        .join(", ");

      return `Parameter \`${param}\` in \`${action}\` is out of range (${bounds}).`;
    },
    InvalidLength: ({ action, param, minLength, maxLength }) => {
      const bounds = [
        minLength !== undefined ? `at least ${String(minLength)} characters` : undefined,
        maxLength !== undefined ? `at most ${String(maxLength)} characters` : undefined,
      ]
        .filter((b): b is string => b !== undefined)
        .join(", ");

      return `Parameter \`${param}\` in \`${action}\` has invalid length (${bounds}).`;
    },
    InvalidChoice: ({ action, param, choices }) =>
      `Invalid choice for \`${param}\` in \`${action}\`. Valid options: ${choices.slice(0, 10).join(", ")}.`,
    DraftExpired: () => "This form session expired after 15 minutes.",
  });
