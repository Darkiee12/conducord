import { Array as Arr, Effect, Option, Result, Schema } from "effect";
import { UserId } from "effecord/model/user";
import { Guards } from "#bot/guards";
import { Invocation } from "#bot/invocation";
import {
  decodeBase62,
  decodeCustomIdSync,
  decodeSnowflakeBase62,
  encodeBase62,
  encodeCustomId,
} from "#custom-id/codec";
import type { CustomIdOverflowError, GuardError } from "#errors";
import {
  LeafIndex,
  MenuNodeIndex,
  MenuPage,
  ModalWireFrame,
  WizardButtonOp,
  WizardId,
  WizardPage,
  decodeMenuNavRole,
  type MenuNavWireFrame,
  type ModalSubmitWireFrame,
  type SelectWireFrame,
  type WizardButtonWireFrame,
  type WizardModalWireFrame,
} from "./model.ts";

export * from "./model.ts";

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const decodeUserIdOption = Schema.decodeOption(UserId);

const decodeNonNegativeBase62 = (raw: string | undefined): Option.Option<number> => {
  if (raw === undefined || raw.length === 0) {
    return Option.none();
  }

  const decoded = Effect.runSync(Effect.option(decodeBase62(raw)));

  if (Option.isNone(decoded)) {
    return Option.none();
  }

  const value = decoded.value;

  if (value < 0n || value > MAX_SAFE_BIGINT) {
    return Option.none();
  }

  return Option.some(Number(value));
};

const decodeOwnerFromBase62 = (raw: string | undefined): Option.Option<UserId> => {
  if (raw === undefined || raw.length === 0) {
    return Option.none();
  }

  const decimal = Effect.runSync(Effect.option(decodeSnowflakeBase62(raw)));

  return Option.flatMap(decimal, decodeUserIdOption);
};

const encodeOwnerToBase62 = (ownerId: UserId): string => encodeBase62(ownerId);

const decodeCustomIdParams = (customId: string): Option.Option<ReadonlyArray<string>> => {
  const decoded = decodeCustomIdSync(customId);

  return Result.isSuccess(decoded) ? Option.some(decoded.success.params) : Option.none();
};

const parseWizardButtonOp = (params: ReadonlyArray<string>): Option.Option<WizardButtonOp> =>
  Option.gen(function* () {
    const rawOp = yield* Arr.get(params, 3);

    switch (rawOp) {
      case "submit":
        if (params.length !== 4) {
          return yield* Option.none();
        }

        return WizardButtonOp.Submit();

      case "cancel":
        if (params.length !== 4) {
          return yield* Option.none();
        }

        return WizardButtonOp.Cancel();

      case "clear": {
        if (params.length !== 5) {
          return yield* Option.none();
        }

        const fieldName = yield* Arr.get(params, 4);

        if (fieldName.length === 0) {
          return yield* Option.none();
        }

        return WizardButtonOp.Clear({ fieldName });
      }

      case "open": {
        if (params.length !== 5) {
          return yield* Option.none();
        }

        const rawPage = yield* Arr.get(params, 4);
        const page = yield* WizardPage.decodeString(rawPage);

        return WizardButtonOp.Open({ page });
      }

      default:
        return yield* Option.none();
    }
  });

export const decodeSelectFrame = (customId: string): Option.Option<SelectWireFrame> =>
  Option.gen(function* () {
    const params = yield* decodeCustomIdParams(customId);

    if (params.length < 3) {
      return yield* Option.none();
    }

    const rawNodeIdx = yield* Arr.get(params, 0);
    const nodeIdxNum = yield* decodeNonNegativeBase62(rawNodeIdx);
    const rawPage = yield* Arr.get(params, 1);
    const pageNum = yield* decodeNonNegativeBase62(rawPage);
    const rawOwner = yield* Arr.get(params, 2);
    const ownerId = yield* decodeOwnerFromBase62(rawOwner);

    return ModalWireFrame.Select({
      nodeIdx: MenuNodeIndex.make(nodeIdxNum),
      page: MenuPage.make(pageNum),
      ownerId,
      sharedRaw: Arr.drop(params, 3),
    });
  });

export const decodeMenuNavFrame = (customId: string): Option.Option<MenuNavWireFrame> =>
  Option.gen(function* () {
    const params = yield* decodeCustomIdParams(customId);

    if (params.length < 3) {
      return yield* Option.none();
    }

    const rawRoleAndNode = yield* Arr.get(params, 0);

    if (rawRoleAndNode.length < 2) {
      return yield* Option.none();
    }

    const role = yield* decodeMenuNavRole(rawRoleAndNode.slice(0, 1));
    const nodeIdxNum = yield* decodeNonNegativeBase62(rawRoleAndNode.slice(1));
    const rawPage = yield* Arr.get(params, 1);
    const pageNum = yield* decodeNonNegativeBase62(rawPage);
    const rawOwner = yield* Arr.get(params, 2);
    const ownerId = yield* decodeOwnerFromBase62(rawOwner);

    return ModalWireFrame.MenuNav({
      role,
      targetNodeIdx: MenuNodeIndex.make(nodeIdxNum),
      targetPage: MenuPage.make(pageNum),
      ownerId,
      sharedRaw: Arr.drop(params, 3),
    });
  });

export const decodeModalFrame = (customId: string): Option.Option<ModalSubmitWireFrame> =>
  Option.gen(function* () {
    const params = yield* decodeCustomIdParams(customId);

    if (params.length < 2) {
      return yield* Option.none();
    }

    const rawLeafIdx = yield* Arr.get(params, 0);
    const leafIdx = yield* LeafIndex.decodeString(rawLeafIdx);
    const rawOwner = yield* Arr.get(params, 1);
    const ownerId = yield* decodeOwnerFromBase62(rawOwner);

    return ModalWireFrame.Modal({
      leafIdx,
      ownerId,
      sharedRaw: Arr.drop(params, 2),
    });
  });

export const decodeWizardModalFrame = (customId: string): Option.Option<WizardModalWireFrame> =>
  Option.gen(function* () {
    const params = yield* decodeCustomIdParams(customId);

    if (params.length !== 4) {
      return yield* Option.none();
    }

    const rawLeafIdx = yield* Arr.get(params, 0);
    const leafIdx = yield* LeafIndex.decodeString(rawLeafIdx);
    const rawOwner = yield* Arr.get(params, 1);
    const ownerId = yield* decodeOwnerFromBase62(rawOwner);
    const rawWizardId = yield* Arr.get(params, 2);
    const wizardId = yield* WizardId.decodeString(rawWizardId);
    const rawPage = yield* Arr.get(params, 3);
    const page = yield* WizardPage.decodeString(rawPage);

    return ModalWireFrame.WizardModal({
      leafIdx,
      ownerId,
      wizardId,
      page,
    });
  });

export const decodeWizardButtonFrame = (customId: string): Option.Option<WizardButtonWireFrame> =>
  Option.gen(function* () {
    const params = yield* decodeCustomIdParams(customId);

    if (params.length < 4 || params.length > 5) {
      return yield* Option.none();
    }

    const rawLeafIdx = yield* Arr.get(params, 0);
    const leafIdx = yield* LeafIndex.decodeString(rawLeafIdx);
    const rawOwner = yield* Arr.get(params, 1);
    const ownerId = yield* decodeOwnerFromBase62(rawOwner);
    const rawWizardId = yield* Arr.get(params, 2);
    const wizardId = yield* WizardId.decodeString(rawWizardId);
    const op = yield* parseWizardButtonOp(params);

    return ModalWireFrame.WizardButton({
      leafIdx,
      ownerId,
      wizardId,
      op,
    });
  });

const frameToSegments = (frame: ModalWireFrame): ReadonlyArray<string> =>
  ModalWireFrame.$match(frame, {
    Select: ({ nodeIdx, page, ownerId, sharedRaw }) => [
      encodeBase62(BigInt(nodeIdx)),
      encodeBase62(BigInt(page)),
      encodeOwnerToBase62(ownerId),
      ...sharedRaw,
    ],
    MenuNav: ({ role, targetNodeIdx, targetPage, ownerId, sharedRaw }) => [
      `${role}${encodeBase62(BigInt(targetNodeIdx))}`,
      encodeBase62(BigInt(targetPage)),
      encodeOwnerToBase62(ownerId),
      ...sharedRaw,
    ],
    Modal: ({ leafIdx, ownerId, sharedRaw }) => [
      String(leafIdx),
      encodeOwnerToBase62(ownerId),
      ...sharedRaw,
    ],
    WizardModal: ({ leafIdx, ownerId, wizardId, page }) => [
      String(leafIdx),
      encodeOwnerToBase62(ownerId),
      wizardId,
      String(page),
    ],
    WizardButton: ({ leafIdx, ownerId, wizardId, op }) => {
      const base = [String(leafIdx), encodeOwnerToBase62(ownerId), wizardId];

      return WizardButtonOp.$match(op, {
        Open: ({ page }) => [...base, "open", String(page)],
        Clear: ({ fieldName }) => [...base, "clear", fieldName],
        Submit: () => [...base, "submit"],
        Cancel: () => [...base, "cancel"],
      });
    },
  });

export const encodeModalWireFrame = (
  routeKey: string,
  frame: ModalWireFrame,
): Effect.Effect<string, CustomIdOverflowError> => encodeCustomId(routeKey, frameToSegments(frame));

export const requireInvocationOwner = (
  invocation: Invocation,
): Effect.Effect<UserId, GuardError> => {
  const userId = Invocation.userId(invocation);

  if (Option.isNone(userId)) {
    return Guards.deny("NOT_INVOKER", "Only the user who opened this menu can interact with it.");
  }

  return Effect.succeed(userId.value);
};

export const verifyOwner = (
  invocation: Invocation,
  expectedOwnerId: UserId,
): Effect.Effect<UserId, GuardError> =>
  Effect.gen(function* () {
    const callerId = yield* requireInvocationOwner(invocation);

    if (callerId !== expectedOwnerId) {
      return yield* Guards.deny(
        "NOT_INVOKER",
        "Only the user who opened this menu can interact with it.",
      );
    }

    return callerId;
  });
