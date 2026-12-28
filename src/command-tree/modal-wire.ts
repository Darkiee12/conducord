import { Data, Effect, Option, Predicate } from "effect";
import type { UserId } from "effecord/model/user";
import { Guards } from "#bot/guards";
import { Invocation } from "#bot/invocation";
import { decodeSnowflakeBase62, encodeSnowflakeBase62 } from "#custom-id/codec";
import type { GuardError } from "#errors";
import type { DraftFieldPrimitive, DraftFieldValue } from "./draft-store.ts";
import {
  type AnyTreeParamDescriptor,
  type AnyTreeSharedDescriptor,
  decodeCompactSharedValue,
  encodeCompactSharedValue,
} from "./params.ts";
import type { TreeValueRecord } from "./types.ts";

export const PAGE_SIZE = 25;
export const MODAL_FIELD_LIMIT = 5;

export const sliceModalPage = <T>(params: ReadonlyArray<T>, page: number): ReadonlyArray<T> =>
  params.slice(page * MODAL_FIELD_LIMIT, (page + 1) * MODAL_FIELD_LIMIT);

export const modalPageCount = (paramCount: number): number =>
  Math.ceil(paramCount / MODAL_FIELD_LIMIT);

export type WizardButtonOp = Data.TaggedEnum<{
  readonly Open: { readonly page: number };
  readonly Clear: { readonly fieldName: string };
  readonly Submit: {};
  readonly Cancel: {};
}>;

export const WizardButtonOp = Data.taggedEnum<WizardButtonOp>();

export interface ParsedSelectCustomId {
  readonly ownerB62: string;
  readonly sharedRaw: ReadonlyArray<string>;
}

export interface ParsedModalCustomId {
  readonly nodeIdx: number;
  readonly ownerB62: string;
  readonly sharedRaw: ReadonlyArray<string>;
}

export interface ParsedWizardModalCustomId {
  readonly nodeIdx: number;
  readonly ownerB62: string;
  readonly wizardId: string;
  readonly page: number;
}

export interface ParsedWizardButtonCustomId {
  readonly nodeIdx: number;
  readonly ownerB62: string;
  readonly wizardId: string;
  readonly op: WizardButtonOp;
}

const NON_NEGATIVE_INT_PATTERN = /^\d+$/;

export const parseNonNegativeInt = (raw: string | undefined): Option.Option<number> => {
  if (raw === undefined || !NON_NEGATIVE_INT_PATTERN.test(raw)) {
    return Option.none();
  }

  const parsed = Number(raw);

  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return Option.none();
  }

  return Option.some(parsed);
};

export const parseSelectCustomId = (customId: string): ParsedSelectCustomId => {
  const parts = customId.split(":");

  return {
    ownerB62: parts[3] ?? "",
    sharedRaw: parts.slice(4),
  };
};

export const parseModalCustomId = (customId: string): Option.Option<ParsedModalCustomId> => {
  const parts = customId.split(":");
  const nodeIdx = parseNonNegativeInt(parts[2]);

  if (Option.isNone(nodeIdx)) {
    return Option.none();
  }

  return Option.some({
    nodeIdx: nodeIdx.value,
    ownerB62: parts[3] ?? "",
    sharedRaw: parts.slice(4),
  });
};

export const parseWizardModalCustomId = (
  customId: string,
): Option.Option<ParsedWizardModalCustomId> => {
  const parts = customId.split(":");
  const nodeIdx = parseNonNegativeInt(parts[2]);
  const page = parseNonNegativeInt(parts[5]);
  const wizardId = parts[4] ?? "";

  if (Option.isNone(nodeIdx) || Option.isNone(page) || wizardId.length === 0) {
    return Option.none();
  }

  return Option.some({
    nodeIdx: nodeIdx.value,
    ownerB62: parts[3] ?? "",
    wizardId,
    page: page.value,
  });
};

const parseWizardButtonOp = (
  rawOp: string | undefined,
  rawArg: string | undefined,
): Option.Option<WizardButtonOp> => {
  if (rawOp === undefined) {
    return Option.none();
  }

  switch (rawOp) {
    case "submit":
      return Option.some(WizardButtonOp.Submit());

    case "cancel":
      return Option.some(WizardButtonOp.Cancel());

    case "clear": {
      if (rawArg === undefined || rawArg.length === 0) {
        return Option.none();
      }

      try {
        return Option.some(WizardButtonOp.Clear({ fieldName: decodeURIComponent(rawArg) }));
      } catch {
        return Option.none();
      }
    }

    case "open": {
      const page = parseNonNegativeInt(rawArg);

      return Option.map(page, (p) => WizardButtonOp.Open({ page: p }));
    }

    default:
      return Option.none();
  }
};

export const parseWizardButtonCustomId = (
  customId: string,
): Option.Option<ParsedWizardButtonCustomId> => {
  const parts = customId.split(":");
  const nodeIdx = parseNonNegativeInt(parts[2]);
  const wizardId = parts[4] ?? "";
  const op = parseWizardButtonOp(parts[5], parts[6]);

  if (Option.isNone(nodeIdx) || Option.isNone(op) || wizardId.length === 0) {
    return Option.none();
  }

  return Option.some({
    nodeIdx: nodeIdx.value,
    ownerB62: parts[3] ?? "",
    wizardId,
    op: op.value,
  });
};

export const encodeSelectCustomId = (
  routeKey: string,
  ownerB62: string,
  packedShared: ReadonlyArray<string>,
): string => ["c1", routeKey, "0", ownerB62, ...packedShared].join(":");

export const encodeModalCustomId = (
  routeKey: string,
  nodeIdx: number,
  ownerB62: string,
  packedShared: ReadonlyArray<string>,
): string => ["c1", routeKey, String(nodeIdx), ownerB62, ...packedShared].join(":");

export const encodeWizardModalCustomId = (
  routeKey: string,
  nodeIdx: number,
  ownerB62: string,
  wizardId: string,
  page: number,
): string => ["c1", routeKey, String(nodeIdx), ownerB62, wizardId, String(page)].join(":");

export const encodeWizardButtonCustomId = (
  routeKey: string,
  nodeIdx: number,
  ownerB62: string,
  wizardId: string,
  op: WizardButtonOp,
): string => {
  const base = ["c1", routeKey, String(nodeIdx), ownerB62, wizardId];

  return WizardButtonOp.$match(op, {
    Open: ({ page }) => [...base, "open", String(page)].join(":"),
    Clear: ({ fieldName }) => [...base, "clear", encodeURIComponent(fieldName)].join(":"),
    Submit: () => [...base, "submit"].join(":"),
    Cancel: () => [...base, "cancel"].join(":"),
  });
};

export const verifyOwner = (
  invocation: Invocation,
  ownerB62: string,
): Effect.Effect<UserId, GuardError> =>
  Effect.gen(function* () {
    const userId = Invocation.userId(invocation);

    if (Option.isNone(userId)) {
      return yield* Guards.deny(
        "NOT_INVOKER",
        "Only the user who opened this menu can interact with it.",
      );
    }

    const decodedOwner = yield* Effect.option(decodeSnowflakeBase62(ownerB62));

    if (Option.isNone(decodedOwner) || BigInt(decodedOwner.value) !== userId.value) {
      return yield* Guards.deny(
        "NOT_INVOKER",
        "Only the user who opened this menu can interact with it.",
      );
    }

    return userId.value;
  });

export const encodeOwnerB62 = (invocation: Invocation): Effect.Effect<string> =>
  Effect.gen(function* () {
    const userId = Invocation.userId(invocation);

    if (Option.isNone(userId)) {
      return "";
    }

    const encoded = yield* Effect.option(encodeSnowflakeBase62(String(userId.value)));

    return Option.getOrElse(encoded, () => "");
  });

export const toDefaultDraftValue = (
  desc: AnyTreeSharedDescriptor | AnyTreeParamDescriptor,
): DraftFieldValue => {
  const val = desc.defaultValue;

  if (
    Predicate.isString(val) ||
    Predicate.isNumber(val) ||
    Predicate.isBoolean(val) ||
    Predicate.isBigInt(val)
  ) {
    return val;
  }

  if (Array.isArray(val) && val.every(Predicate.isString)) {
    return val;
  }

  return Option.none();
};

export const wrapDraftValueForDescriptor = (
  desc: AnyTreeSharedDescriptor | AnyTreeParamDescriptor,
  value: DraftFieldValue,
): DraftFieldValue => {
  if (desc.required || desc.hasDefault) {
    return value;
  }

  if (Option.isOption(value)) {
    return value;
  }

  return Option.some(value);
};

export const packCompactShared = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  sharedValues: TreeValueRecord,
): ReadonlyArray<string> =>
  sharedOptions.map((desc) => encodeCompactSharedValue(desc, sharedValues[desc.name]));

export const unpackCompactShared = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  rawSegments: ReadonlyArray<string>,
): TreeValueRecord => {
  const result: Record<string, DraftFieldValue> = {};

  for (let i = 0; i < sharedOptions.length; i += 1) {
    const desc = sharedOptions[i];

    if (desc === undefined) {
      continue;
    }

    const raw = rawSegments[i] ?? "";
    const decoded = decodeCompactSharedValue(desc, raw);

    if (Option.isSome(decoded)) {
      result[desc.name] = wrapDraftValueForDescriptor(desc, decoded.value);
    } else if (desc.hasDefault) {
      result[desc.name] = toDefaultDraftValue(desc);
    } else if (!desc.required) {
      result[desc.name] = Option.none();
    }
  }

  return result;
};

export const unwrapDraftFieldValue = (
  saved: DraftFieldValue | undefined,
): DraftFieldPrimitive | undefined => {
  if (saved === undefined) {
    return undefined;
  }

  return Option.isOption(saved) ? Option.getOrUndefined(saved) : saved;
};
