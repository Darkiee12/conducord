import { type Brand, Data, Option, Schema } from "effect";
import type { UserId } from "effecord/model/user";

export const PAGE_SIZE = 25;

export const MENU_DRAFT_LEAF_PATH = "__menu__" as const;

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

export const MenuNodeIndexSchema = NonNegativeIntSchema.pipe(
  Schema.brand("CommandTreeMenuNodeIndex"),
);

export type MenuNodeIndex = Brand.Branded<number, "CommandTreeMenuNodeIndex">;

export const MenuPageSchema = NonNegativeIntSchema.pipe(Schema.brand("CommandTreeMenuPage"));

export type MenuPage = Brand.Branded<number, "CommandTreeMenuPage">;

export const MenuNavRole = Schema.Literals(["b", "p", "n"]);

export type MenuNavRole = typeof MenuNavRole.Type;

const decodeLeafIndexSync = Schema.decodeSync(LeafIndexSchema);

const decodeWizardPageSync = Schema.decodeSync(WizardPageSchema);

const decodeWizardIdSync = Schema.decodeSync(WizardIdSchema);

const decodeWizardIdOption = Schema.decodeOption(WizardIdSchema);

const decodeMenuNodeIndexSync = Schema.decodeSync(MenuNodeIndexSchema);

const decodeMenuPageSync = Schema.decodeSync(MenuPageSchema);

const decodeMenuNavRoleOption = Schema.decodeUnknownOption(MenuNavRole);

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

export const MenuNodeIndex = {
  make: (value: number): MenuNodeIndex => decodeMenuNodeIndexSync(value),
  decodeString: (raw: string | undefined): Option.Option<MenuNodeIndex> =>
    Option.map(parseNonNegativeInt(raw), decodeMenuNodeIndexSync),
} as const;

export const MenuPage = {
  make: (value: number): MenuPage => decodeMenuPageSync(value),
  decodeString: (raw: string | undefined): Option.Option<MenuPage> =>
    Option.map(parseNonNegativeInt(raw), decodeMenuPageSync),
} as const;

export const decodeMenuNavRole = (raw: string | undefined): Option.Option<MenuNavRole> =>
  raw === undefined ? Option.none() : decodeMenuNavRoleOption(raw);

export type MenuSelection = Data.TaggedEnum<{
  readonly Folder: { readonly nodeIdx: MenuNodeIndex };
  readonly Leaf: { readonly leafIdx: LeafIndex };
}>;

export const MenuSelection = Data.taggedEnum<MenuSelection>();

export const encodeMenuSelection = (selection: MenuSelection): string =>
  MenuSelection.$match(selection, {
    Folder: ({ nodeIdx }) => `f:${String(nodeIdx)}`,
    Leaf: ({ leafIdx }) => `l:${String(leafIdx)}`,
  });

export const decodeMenuSelection = (raw: string | undefined): Option.Option<MenuSelection> => {
  if (raw === undefined || raw.length < 3 || raw[1] !== ":") {
    return Option.none();
  }

  const tag = raw[0];
  const rest = raw.slice(2);

  if (tag === "f") {
    return Option.map(MenuNodeIndex.decodeString(rest), (nodeIdx) =>
      MenuSelection.Folder({ nodeIdx }),
    );
  }

  if (tag === "l") {
    return Option.map(LeafIndex.decodeString(rest), (leafIdx) => MenuSelection.Leaf({ leafIdx }));
  }

  return Option.none();
};

export type WizardButtonOp = Data.TaggedEnum<{
  readonly Open: { readonly page: WizardPage };
  readonly Clear: { readonly fieldName: string };
  readonly Submit: {};
  readonly Cancel: {};
}>;

export const WizardButtonOp = Data.taggedEnum<WizardButtonOp>();

export type ModalWireFrame = Data.TaggedEnum<{
  readonly Select: {
    readonly nodeIdx: MenuNodeIndex;
    readonly page: MenuPage;
    readonly ownerId: UserId;
    readonly sharedRaw: ReadonlyArray<string>;
  };
  readonly MenuNav: {
    readonly role: MenuNavRole;
    readonly targetNodeIdx: MenuNodeIndex;
    readonly targetPage: MenuPage;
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

export type MenuNavWireFrame = Extract<ModalWireFrame, { readonly _tag: "MenuNav" }>;

export type ModalSubmitWireFrame = Extract<ModalWireFrame, { readonly _tag: "Modal" }>;

export type WizardModalWireFrame = Extract<ModalWireFrame, { readonly _tag: "WizardModal" }>;

export type WizardButtonWireFrame = Extract<ModalWireFrame, { readonly _tag: "WizardButton" }>;
