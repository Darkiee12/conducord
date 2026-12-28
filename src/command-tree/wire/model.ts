import { type Brand, Data, Option, Schema } from "effect";
import type { UserId } from "effecord/model/user";

export const PAGE_SIZE = 25;

const NON_NEGATIVE_INT_PATTERN = /^\d+$/;

const NonNegativeIntSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const LeafIndexSchema = NonNegativeIntSchema.pipe(Schema.brand("CommandTreeLeafIndex"));

export type LeafIndex = Brand.Branded<number, "CommandTreeLeafIndex">;

export const WizardPageSchema = NonNegativeIntSchema.pipe(Schema.brand("CommandTreeWizardPage"));

export type WizardPage = Brand.Branded<number, "CommandTreeWizardPage">;

export const WizardIdSchema = Schema.String.check(Schema.isNonEmpty()).pipe(
  Schema.brand("CommandTreeWizardId"),
);

export type WizardId = Brand.Branded<string, "CommandTreeWizardId">;

const decodeLeafIndexSync = Schema.decodeSync(LeafIndexSchema);

const decodeWizardPageSync = Schema.decodeSync(WizardPageSchema);

const decodeWizardIdSync = Schema.decodeSync(WizardIdSchema);

const decodeWizardIdOption = Schema.decodeOption(WizardIdSchema);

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

export const LeafIndex = {
  make: (value: number): LeafIndex => decodeLeafIndexSync(value),
  decodeString: (raw: string | undefined): Option.Option<LeafIndex> =>
    Option.map(parseNonNegativeInt(raw), decodeLeafIndexSync),
} as const;

export const WizardPage = {
  make: (value: number): WizardPage => decodeWizardPageSync(value),
  decodeString: (raw: string | undefined): Option.Option<WizardPage> =>
    Option.map(parseNonNegativeInt(raw), decodeWizardPageSync),
} as const;

export const WizardId = {
  make: (value: string): WizardId => decodeWizardIdSync(value),
  decodeString: (raw: string | undefined): Option.Option<WizardId> =>
    raw === undefined ? Option.none() : decodeWizardIdOption(raw),
} as const;

export type WizardButtonOp = Data.TaggedEnum<{
  readonly Open: { readonly page: WizardPage };
  readonly Clear: { readonly fieldName: string };
  readonly Submit: {};
  readonly Cancel: {};
}>;

export const WizardButtonOp = Data.taggedEnum<WizardButtonOp>();

export type ModalWireFrame = Data.TaggedEnum<{
  readonly Select: {
    readonly ownerId: UserId;
    readonly sharedRaw: ReadonlyArray<string>;
  };
  readonly Modal: {
    readonly leafIdx: LeafIndex;
    readonly ownerId: UserId;
    readonly sharedRaw: ReadonlyArray<string>;
  };
  readonly WizardModal: {
    readonly leafIdx: LeafIndex;
    readonly ownerId: UserId;
    readonly wizardId: WizardId;
    readonly page: WizardPage;
  };
  readonly WizardButton: {
    readonly leafIdx: LeafIndex;
    readonly ownerId: UserId;
    readonly wizardId: WizardId;
    readonly op: WizardButtonOp;
  };
}>;

export const ModalWireFrame = Data.taggedEnum<ModalWireFrame>();

export type SelectWireFrame = Extract<ModalWireFrame, { readonly _tag: "Select" }>;

export type ModalSubmitWireFrame = Extract<ModalWireFrame, { readonly _tag: "Modal" }>;

export type WizardModalWireFrame = Extract<ModalWireFrame, { readonly _tag: "WizardModal" }>;

export type WizardButtonWireFrame = Extract<ModalWireFrame, { readonly _tag: "WizardButton" }>;
