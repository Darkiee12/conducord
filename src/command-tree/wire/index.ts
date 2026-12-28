import { Array as Arr, Effect, Option, Result, Schema } from "effect";
import { UserId } from "effecord/model/user";
import { Guards } from "#bot/guards";
import { Invocation } from "#bot/invocation";
import {
  decodeCustomIdSync,
  decodeSnowflakeBase62,
  encodeBase62,
  encodeCustomId,
} from "#custom-id/codec";
import type { CustomIdOverflowError, GuardError } from "#errors";
import {
  LeafIndex,
  ModalWireFrame,
  WizardButtonOp,
  WizardId,
  WizardPage,
  type ModalSubmitWireFrame,
  type SelectWireFrame,
  type WizardButtonWireFrame,
  type WizardModalWireFrame,
} from "./model.ts";

export * from "./model.ts";

const decodeUserIdOption = Schema.decodeOption(UserId);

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

    if (params.length < 2) {
      return yield* Option.none();
    }

    const head = yield* Arr.get(params, 0);

    if (head !== "0") {
      return yield* Option.none();
    }

    const rawOwner = yield* Arr.get(params, 1);
    const ownerId = yield* decodeOwnerFromBase62(rawOwner);

    return ModalWireFrame.Select({
      ownerId,
      sharedRaw: Arr.drop(params, 2),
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
    Select: ({ ownerId, sharedRaw }) => ["0", encodeOwnerToBase62(ownerId), ...sharedRaw],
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
