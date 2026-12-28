import { Effect, HashMap, Option, Predicate } from "effect";
import type { ApplicationCommandOptionChoice } from "effecord/model/interaction";
import type { UserId } from "effecord/model/user";
import { Action, type ActionRouteDefinition } from "#bot/action";
import { buildDynamicSubcommandRoute } from "#bot/command/leaf";
import type { LeafCommandRouteDefinition } from "#bot/command/types";
import { Invocation } from "#bot/invocation";
import type { AnyMiddleware } from "#bot/middleware";
import {
  CommandOption,
  type AnyCommandOptionDescriptor,
  type CommandOptionsSchema,
  type InferAutocompleteOptions,
  type InferCommandOptions,
} from "#bot/options";
import type { AckPolicy, AllResponders } from "#bot/primitives";
import { InitialResponder, UpdateResponder } from "#bot/responders";
import { CustomId } from "#custom-id/codec";
import type {
  AckPolicyViolationError,
  CustomIdOverflowError,
  GuardError,
  UiValidationError,
} from "#errors";
import {
  ActionRow,
  Container,
  Message,
  SelectOption,
  StringSelect,
  TextDisplay,
} from "#ui/components";
import type { UiNode } from "#ui/nodes";
import {
  COMMAND_TREE_DRAFT_TTL_MS,
  type CommandTreeDraftRecord,
  CommandTreeDraftStore,
  buildDraftKey,
  createWizardId,
} from "../draft/index.ts";
import {
  buildFinalWizardParams,
  claimWizardDraft,
  clearDraftField,
  isParamSatisfied,
} from "../draft/index.ts";
import { ActionPathSchema, ModalExtract } from "../extract/index.ts";
import { buildParamModalUi, buildWizardCardUi } from "../modal-ui/index.ts";
import {
  LeafIndex,
  ModalWireFrame,
  PAGE_SIZE,
  WizardButtonOp,
  WizardId,
  WizardPage,
  decodeModalFrame,
  decodeSelectFrame,
  decodeWizardButtonFrame,
  decodeWizardModalFrame,
  encodeModalWireFrame,
  parseNonNegativeInt,
  requireInvocationOwner,
  verifyOwner,
} from "../wire/index.ts";
import {
  TreeParamError,
  expectedLabelForParam,
  packCompactShared,
  unpackCompactShared,
} from "../params/index.ts";
import {
  type FlattenedLeaf,
  MAX_AUTOCOMPLETE_CHOICES,
  dispatchParamError,
  evaluateFilterableVisibility,
  executeLeafPreAckMiddleware,
  executeLeafWithMiddleware,
  extractSharedValuesFromSlash,
  flattenBranchLeaves,
  formatTreeParamErrorMessage,
  toCommandOptionDescriptor,
  truncateChoice,
  truncateSurrogateSafe,
  truncateTailPreserving,
} from "./shared.ts";
import type { AnyCommandTreeBranchNode, TreeValueRecord } from "../types.ts";
import { MODAL_FIELD_LIMIT, modalPageCount, sliceModalPage } from "../util.ts";

export type ModalBranchError<E> =
  | E
  | GuardError
  | AckPolicyViolationError
  | UiValidationError
  | CustomIdOverflowError;

export interface CompiledModalBranch<E, R, AckR, AutoR> {
  readonly subcommand: LeafCommandRouteDefinition<
    ModalBranchError<E>,
    Exclude<R, AllResponders>,
    AckR,
    AutoR | R
  >;
  readonly actions: ReadonlyArray<
    ActionRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders>, never, AckR>
  >;
}

const readFastActionOption = (
  options: InferCommandOptions<CommandOptionsSchema>,
  fastPath: boolean,
): string | undefined => {
  if (!fastPath) {
    return undefined;
  }

  const rawAction = options["action"];

  if (rawAction === undefined || Option.isNone(rawAction)) {
    return undefined;
  }

  return Predicate.isString(rawAction.value) ? rawAction.value.trim() : undefined;
};

export const compileModalBranch = <E, R, AckR, AutoR>(
  rootName: string,
  branchPath: string,
  branch: AnyCommandTreeBranchNode<E, R, AckR, AutoR>,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>> = [],
): CompiledModalBranch<E, R, AckR, AutoR> => {
  const leaves = flattenBranchLeaves(branch, inheritedMiddleware);

  const leafByPath = new Map<string, FlattenedLeaf<E, R, AckR, AutoR>>(
    leaves.map((l) => [l.path, l]),
  );

  const leafByIdx = new Map<number, FlattenedLeaf<E, R, AckR, AutoR>>(
    leaves.map((l) => [l.nodeIdx, l]),
  );

  const validActionPaths = leaves.map((l) => l.path);
  const hasWizardLeaf = leaves.some((l) => l.node.params.length > MODAL_FIELD_LIMIT);
  const needsDraftStore = hasWizardLeaf || branch.useDraftStore;
  const baseActionPath = `command-tree/${rootName}/${branchPath}`;

  const resolveModalAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (Invocation.$is("ModalInvocation")(invocation)) {
      const parsed = decodeModalFrame(invocation.interaction.data.customId);

      if (Option.isSome(parsed)) {
        const leaf = leafByIdx.get(parsed.value.leafIdx);

        if (leaf !== undefined) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate");
  };

  const modalSubmitAction = Action.modal({
    id: `${baseActionPath}/modal`,
    ackPolicy: resolveModalAckPolicy,
    handler: ({ invocation, interaction, modalFields }) =>
      Effect.gen(function* () {
        const parsed = decodeModalFrame(interaction.data.customId);

        if (Option.isNone(parsed)) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: interaction.data.customId,
              validActions: validActionPaths,
            }),
            branch.onParamError,
            "initial",
          );
        }

        yield* verifyOwner(invocation, parsed.value.ownerId);

        const leaf = leafByIdx.get(parsed.value.leafIdx);

        if (leaf === undefined) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: String(parsed.value.leafIdx),
              validActions: validActionPaths,
            }),
            branch.onParamError,
            "initial",
          );
        }

        const extracted = yield* ModalExtract.batch(
          {
            action: ActionPathSchema.make(leaf.path),
            interaction,
            modalFields,
          },
          leaf.node.params,
        );

        const errorMode =
          leaf.node.ackPolicy === "Defer" || leaf.node.ackPolicy === "DeferEphemeral"
            ? "deferred"
            : "initial";

        if (Option.isSome(extracted.firstError)) {
          return yield* dispatchParamError(
            extracted.firstError.value,
            branch.onParamError,
            errorMode,
          );
        }

        const parentRecord = unpackCompactShared(branch.sharedOptions, parsed.value.sharedRaw);

        return yield* executeLeafWithMiddleware(
          invocation,
          leaf.middleware,
          leaf.node.handler({
            invocation,
            parent: parentRecord,
            params: extracted.values,
          }),
          true,
        );
      }),
  });

  const makeModalCustomId = (
    leaf: FlattenedLeaf<E, R, AckR, AutoR>,
    ownerId: UserId,
    sharedValues: TreeValueRecord,
  ): Effect.Effect<string, CustomIdOverflowError> =>
    Effect.gen(function* () {
      const routeKey = yield* modalSubmitAction.routeKey;
      const packed = packCompactShared(branch.sharedOptions, sharedValues);

      return yield* encodeModalWireFrame(
        routeKey,
        ModalWireFrame.Modal({
          leafIdx: LeafIndex.make(leaf.nodeIdx),
          ownerId,
          sharedRaw: packed,
        }),
      );
    });

  const resolveWizardButtonAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (Invocation.$is("ComponentInvocation")(invocation)) {
      const parsed = decodeWizardButtonFrame(invocation.interaction.data.customId);

      if (Option.isSome(parsed) && WizardButtonOp.$is("Submit")(parsed.value.op)) {
        const leaf = leafByIdx.get(parsed.value.leafIdx);

        if (leaf !== undefined) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate");
  };

  const wizardActions: Array<
    ActionRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders>, never, AckR>
  > = [];

  let wizardButtonRouteKey: Effect.Effect<string> = Effect.succeed("");
  let wizardSectionModalRouteKey: Effect.Effect<string> = Effect.succeed("");

  const buildWizardCardForDraft = (
    leaf: FlattenedLeaf<E, R, AckR, AutoR>,
    draft: CommandTreeDraftRecord,
    ownerId: UserId,
    errorNotice: Option.Option<string>,
  ): Effect.Effect<UiNode, CustomIdOverflowError> =>
    Effect.gen(function* () {
      const btnKey = yield* wizardButtonRouteKey;
      const leafIdx = LeafIndex.make(leaf.nodeIdx);
      const wizardId = WizardId.make(draft.wizardId);
      const pageCount = modalPageCount(leaf.node.params.length);
      const sectionIds: Array<string> = [];

      for (let p = 0; p < pageCount; p += 1) {
        sectionIds.push(
          yield* encodeModalWireFrame(
            btnKey,
            ModalWireFrame.WizardButton({
              leafIdx,
              ownerId,
              wizardId,
              op: WizardButtonOp.Open({ page: WizardPage.make(p) }),
            }),
          ),
        );
      }

      const submitId = yield* encodeModalWireFrame(
        btnKey,
        ModalWireFrame.WizardButton({
          leafIdx,
          ownerId,
          wizardId,
          op: WizardButtonOp.Submit(),
        }),
      );

      const cancelId = yield* encodeModalWireFrame(
        btnKey,
        ModalWireFrame.WizardButton({
          leafIdx,
          ownerId,
          wizardId,
          op: WizardButtonOp.Cancel(),
        }),
      );

      const clearFileCustomIds = new Map<string, string>();

      for (const param of leaf.node.params) {
        if (param.kind !== "attachment") {
          continue;
        }

        const saved = draft.attachments[param.name];

        if (saved !== undefined && saved.length > 0) {
          clearFileCustomIds.set(
            param.name,
            yield* encodeModalWireFrame(
              btnKey,
              ModalWireFrame.WizardButton({
                leafIdx,
                ownerId,
                wizardId,
                op: WizardButtonOp.Clear({ fieldName: param.name }),
              }),
            ),
          );
        }
      }

      return buildWizardCardUi({
        leaf,
        draft,
        sectionButtonIds: sectionIds,
        submitCustomId: submitId,
        cancelCustomId: cancelId,
        clearFileCustomIds,
        ephemeral: branch.ephemeral,
        errorNotice,
      });
    });

  if (needsDraftStore) {
    const wizardSectionModalAction = Action.modal({
      id: `${baseActionPath}/wiz-modal`,
      ackPolicy: (): Effect.Effect<AckPolicy> => Effect.succeed("Immediate"),
      handler: ({ invocation, interaction, modalFields }) =>
        Effect.gen(function* () {
          const responseMode = interaction.message !== undefined ? "update" : "initial";
          const parsed = decodeWizardModalFrame(interaction.data.customId);

          if (Option.isNone(parsed)) {
            return yield* dispatchParamError(
              TreeParamError.UnknownAction({
                input: interaction.data.customId,
                validActions: validActionPaths,
              }),
              branch.onParamError,
              responseMode,
            );
          }

          const { leafIdx, ownerId, wizardId, page } = parsed.value;
          const userId = yield* verifyOwner(invocation, ownerId);
          const leaf = leafByIdx.get(leafIdx);

          if (leaf === undefined || page >= modalPageCount(leaf.node.params.length)) {
            return yield* dispatchParamError(
              TreeParamError.UnknownAction({
                input: String(leafIdx),
                validActions: validActionPaths,
              }),
              branch.onParamError,
              responseMode,
            );
          }

          const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

          if (Option.isNone(maybeStore)) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId }),
              branch.onParamError,
              responseMode,
            );
          }

          const store = maybeStore.value;
          const key = buildDraftKey(Invocation.guildId(invocation), userId, wizardId);
          const maybeDraft = yield* store.get(key);

          if (
            Option.isNone(maybeDraft) ||
            maybeDraft.value.ownerId !== userId ||
            maybeDraft.value.leafPath !== leaf.path ||
            maybeDraft.value.wizardId !== wizardId ||
            maybeDraft.value.status !== "editing"
          ) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId }),
              branch.onParamError,
              responseMode,
            );
          }

          const draft = maybeDraft.value;
          const slice = sliceModalPage(leaf.node.params, page);

          const extracted = yield* ModalExtract.batch(
            {
              action: ActionPathSchema.make(leaf.path),
              interaction,
              modalFields,
              existingAttachments: draft.attachments,
            },
            slice,
          );

          const updatedDraft: CommandTreeDraftRecord = {
            ...draft,
            fields: { ...draft.fields, ...extracted.values },
            attachments: { ...draft.attachments, ...extracted.attachments },
          };

          yield* store.set(key, updatedDraft, COMMAND_TREE_DRAFT_TTL_MS);

          const errorNotice = Option.map(extracted.firstError, formatTreeParamErrorMessage);
          const card = yield* buildWizardCardForDraft(leaf, updatedDraft, userId, errorNotice);

          if (interaction.message !== undefined) {
            return yield* UpdateResponder.updateUi(card);
          }

          return yield* InitialResponder.replyUi(card);
        }),
    });

    wizardSectionModalRouteKey = wizardSectionModalAction.routeKey;
    wizardActions.push(wizardSectionModalAction);

    const wizardButtonAction = Action.button({
      id: `${baseActionPath}/wiz-btn`,
      ackPolicy: resolveWizardButtonAckPolicy,
      handler: ({ invocation, interaction }) =>
        Effect.gen(function* () {
          const parsed = decodeWizardButtonFrame(interaction.data.customId);

          if (Option.isNone(parsed)) {
            return yield* dispatchParamError(
              TreeParamError.UnknownAction({
                input: interaction.data.customId,
                validActions: validActionPaths,
              }),
              branch.onParamError,
              "update",
            );
          }

          const { leafIdx, ownerId, wizardId, op } = parsed.value;
          const userId = yield* verifyOwner(invocation, ownerId);
          const leaf = leafByIdx.get(leafIdx);

          if (leaf === undefined) {
            return yield* dispatchParamError(
              TreeParamError.UnknownAction({
                input: String(leafIdx),
                validActions: validActionPaths,
              }),
              branch.onParamError,
              "update",
            );
          }

          const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

          if (Option.isNone(maybeStore)) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId }),
              branch.onParamError,
              "initial",
            );
          }

          const store = maybeStore.value;
          const key = buildDraftKey(Invocation.guildId(invocation), userId, wizardId);

          const loadEditableDraft = () =>
            Effect.gen(function* () {
              const maybeDraft = yield* store.get(key);

              if (
                Option.isNone(maybeDraft) ||
                maybeDraft.value.ownerId !== userId ||
                maybeDraft.value.leafPath !== leaf.path ||
                maybeDraft.value.wizardId !== wizardId ||
                maybeDraft.value.status !== "editing"
              ) {
                return Option.none<CommandTreeDraftRecord>();
              }

              return maybeDraft;
            });

          return yield* WizardButtonOp.$match(op, {
            Cancel: () =>
              Effect.gen(function* () {
                const maybeDraft = yield* loadEditableDraft();

                if (Option.isSome(maybeDraft)) {
                  yield* store.delete(key);
                }

                return yield* UpdateResponder.updateUi(
                  Message({
                    ephemeral: branch.ephemeral,
                    children: [TextDisplay({ children: `Cancelled \`${leaf.path}\`.` })],
                  }),
                );
              }),

            Submit: () =>
              Effect.gen(function* () {
                const preCheck = yield* loadEditableDraft();

                if (Option.isNone(preCheck)) {
                  return yield* dispatchParamError(
                    TreeParamError.DraftExpired({ wizardId }),
                    branch.onParamError,
                    "initial",
                  );
                }

                const missingBeforeClaim = leaf.node.params.find(
                  (param) => !isParamSatisfied(param, preCheck.value),
                );

                if (missingBeforeClaim !== undefined) {
                  return yield* dispatchParamError(
                    TreeParamError.MissingRequired({
                      action: leaf.path,
                      param: missingBeforeClaim.name,
                      expected: expectedLabelForParam(missingBeforeClaim),
                    }),
                    branch.onParamError,
                    "initial",
                  );
                }

                const claimed = yield* claimWizardDraft(store, key);

                if (
                  Option.isNone(claimed) ||
                  claimed.value.ownerId !== userId ||
                  claimed.value.leafPath !== leaf.path ||
                  claimed.value.wizardId !== wizardId
                ) {
                  return yield* dispatchParamError(
                    TreeParamError.DraftExpired({ wizardId }),
                    branch.onParamError,
                    "initial",
                  );
                }

                const missingAfterClaim = leaf.node.params.find(
                  (param) => !isParamSatisfied(param, claimed.value),
                );

                if (missingAfterClaim !== undefined) {
                  yield* store.set(key, claimed.value, COMMAND_TREE_DRAFT_TTL_MS);

                  return yield* dispatchParamError(
                    TreeParamError.MissingRequired({
                      action: leaf.path,
                      param: missingAfterClaim.name,
                      expected: expectedLabelForParam(missingAfterClaim),
                    }),
                    branch.onParamError,
                    "initial",
                  );
                }

                const finalParams = buildFinalWizardParams(claimed.value.fields, leaf.node.params);

                return yield* executeLeafWithMiddleware(
                  invocation,
                  leaf.middleware,
                  leaf.node.handler({
                    invocation,
                    parent: claimed.value.sharedValues,
                    params: finalParams,
                  }),
                  true,
                ).pipe(Effect.ensuring(store.delete(key)));
              }),

            Clear: ({ fieldName }) =>
              Effect.gen(function* () {
                const maybeDraft = yield* loadEditableDraft();

                if (Option.isNone(maybeDraft)) {
                  return yield* dispatchParamError(
                    TreeParamError.DraftExpired({ wizardId }),
                    branch.onParamError,
                    "update",
                  );
                }

                const updatedDraft = clearDraftField(maybeDraft.value, fieldName);

                yield* store.set(key, updatedDraft, COMMAND_TREE_DRAFT_TTL_MS);

                const card = yield* buildWizardCardForDraft(
                  leaf,
                  updatedDraft,
                  userId,
                  Option.none(),
                );

                return yield* UpdateResponder.updateUi(card);
              }),

            Open: ({ page }) =>
              Effect.gen(function* () {
                if (page >= modalPageCount(leaf.node.params.length)) {
                  return yield* dispatchParamError(
                    TreeParamError.UnknownAction({
                      input: String(page),
                      validActions: validActionPaths,
                    }),
                    branch.onParamError,
                    "update",
                  );
                }

                const maybeDraft = yield* loadEditableDraft();

                if (Option.isNone(maybeDraft)) {
                  return yield* dispatchParamError(
                    TreeParamError.DraftExpired({ wizardId }),
                    branch.onParamError,
                    "update",
                  );
                }

                const draft = maybeDraft.value;
                const slice = sliceModalPage(leaf.node.params, page);
                const modalRouteKey = yield* wizardSectionModalRouteKey;

                const customId = yield* encodeModalWireFrame(
                  modalRouteKey,
                  ModalWireFrame.WizardModal({
                    leafIdx: LeafIndex.make(leaf.nodeIdx),
                    ownerId: userId,
                    wizardId,
                    page,
                  }),
                );

                const modalUi = buildParamModalUi(
                  customId,
                  `${leaf.path} (${String(page + 1)} of ${String(modalPageCount(leaf.node.params.length))})`,
                  slice,
                  draft.fields,
                  draft.attachments,
                );

                return yield* InitialResponder.modalUi(modalUi);
              }),
          });
        }),
    });

    wizardButtonRouteKey = wizardButtonAction.routeKey;
    wizardActions.push(wizardButtonAction);
  }

  const dispatchSelectedLeaf = (
    invocation: Invocation,
    leaf: FlattenedLeaf<E, R, AckR, AutoR>,
    parentRecord: TreeValueRecord,
    ownerId: UserId,
    mode: "initial" | "update",
  ): Effect.Effect<void, ModalBranchError<E>, R | AllResponders> =>
    Effect.gen(function* () {
      if (leaf.node.params.length === 0) {
        return yield* executeLeafWithMiddleware(
          invocation,
          leaf.middleware,
          leaf.node.handler({
            invocation,
            parent: parentRecord,
            params: {},
          }),
          true,
        );
      }

      if (leaf.node.params.length <= MODAL_FIELD_LIMIT) {
        const modalId = yield* makeModalCustomId(leaf, ownerId, parentRecord);
        const modalUi = buildParamModalUi(modalId, leaf.path, leaf.node.params);

        return yield* executeLeafPreAckMiddleware<ModalBranchError<E>, R | AllResponders>(
          invocation,
          leaf.middleware,
          InitialResponder.modalUi(modalUi),
        );
      }

      const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

      if (Option.isNone(maybeStore)) {
        return yield* dispatchParamError(
          TreeParamError.DraftExpired({ wizardId: "" }),
          branch.onParamError,
          mode,
        );
      }

      const wizardId = createWizardId();
      const key = buildDraftKey(Invocation.guildId(invocation), ownerId, wizardId);

      const draft: CommandTreeDraftRecord = {
        wizardId,
        ownerId,
        status: "editing",
        leafPath: leaf.path,
        sharedValues: parentRecord,
        fields: {},
        attachments: {},
      };

      const openWizard = Effect.gen(function* () {
        yield* maybeStore.value.set(key, draft, COMMAND_TREE_DRAFT_TTL_MS);

        const card = yield* buildWizardCardForDraft(leaf, draft, ownerId, Option.none());

        return mode === "update"
          ? yield* UpdateResponder.updateUi(card)
          : yield* InitialResponder.replyUi(card);
      });

      return yield* executeLeafPreAckMiddleware<ModalBranchError<E>, R | AllResponders>(
        invocation,
        leaf.middleware,
        openWizard,
      );
    });

  const resolveSelectAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (
      Invocation.$is("ComponentInvocation")(invocation) &&
      invocation.interaction.data.componentType === 3
    ) {
      const first = parseNonNegativeInt(invocation.interaction.data.values[0]);

      if (Option.isSome(first)) {
        const leaf = leafByIdx.get(first.value);

        if (leaf !== undefined && leaf.node.params.length === 0) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate");
  };

  const selectAction = Action.select({
    kind: "string",
    id: `${baseActionPath}/select`,
    ackPolicy: resolveSelectAckPolicy,
    handler: ({ invocation, interaction, values }) =>
      Effect.gen(function* () {
        const parsed = decodeSelectFrame(interaction.data.customId);

        if (Option.isNone(parsed)) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: interaction.data.customId,
              validActions: validActionPaths,
            }),
            branch.onParamError,
            "initial",
          );
        }

        const ownerId = yield* verifyOwner(invocation, parsed.value.ownerId);
        const { sharedRaw } = parsed.value;

        const selectedRaw = values[0];
        const selectedIdx = parseNonNegativeInt(selectedRaw);
        const leaf = Option.isSome(selectedIdx) ? leafByIdx.get(selectedIdx.value) : undefined;

        if (leaf === undefined) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: selectedRaw !== undefined ? String(selectedRaw) : "",
              validActions: validActionPaths,
            }),
            branch.onParamError,
            "initial",
          );
        }

        const parentRecord = unpackCompactShared(branch.sharedOptions, sharedRaw);

        return yield* dispatchSelectedLeaf(invocation, leaf, parentRecord, ownerId, "update");
      }),
  });

  const renderMenuForSlash = (
    invocation: Invocation,
    visibleLeaves: ReadonlyArray<FlattenedLeaf<E, R, AckR, AutoR>>,
    sharedValues: TreeValueRecord,
  ): Effect.Effect<UiNode, GuardError | CustomIdOverflowError> =>
    Effect.gen(function* () {
      const selectKey = yield* selectAction.routeKey;
      const ownerId = yield* requireInvocationOwner(invocation);
      const packed = packCompactShared(branch.sharedOptions, sharedValues);

      const selectCustomId = yield* encodeModalWireFrame(
        selectKey,
        ModalWireFrame.Select({ ownerId, sharedRaw: packed }),
      );

      const selectUi = ActionRow({
        children: [
          StringSelect({
            customId: CustomId.unsafeSelect<"string">(selectCustomId),
            placeholder: `Select a ${branch.name} action`,
            children: visibleLeaves.slice(0, PAGE_SIZE).map((leaf) =>
              SelectOption({
                label: truncateTailPreserving(leaf.path, 100),
                value: String(leaf.nodeIdx),
                description: truncateSurrogateSafe(leaf.node.description, 100),
              }),
            ),
          }),
        ],
      });

      const body =
        branch.renderMenu !== undefined
          ? branch.renderMenu({
              breadcrumb: `/${rootName} ${branchPath}`,
              select: selectUi,
              pagination: Option.none(),
              back: Option.none(),
              missingSummary: Option.none(),
            })
          : Container({
              children: [
                TextDisplay({
                  children: `**/${rootName} ${branchPath}** — ${branch.description}`,
                }),
                selectUi,
              ],
            });

      return Message({
        ephemeral: branch.ephemeral,
        children: [body],
      });
    });

  const optionsRecord: Record<string, AnyCommandOptionDescriptor> = {};

  for (const shared of branch.sharedOptions) {
    optionsRecord[shared.name] = toCommandOptionDescriptor(shared);
  }

  if (branch.fastPath) {
    optionsRecord["action"] = CommandOption.string({
      description: "Run an action directly",
      required: false,
      autocomplete: true,
    });
  }

  const resolveSlashAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (branch.fastPath && Predicate.isTagged(invocation, "SlashInvocation")) {
      const rawAction = HashMap.get(invocation.options, "action");

      if (Option.isSome(rawAction) && Predicate.isTagged(rawAction.value, "String")) {
        const leaf = leafByPath.get(rawAction.value.value.trim());

        if (leaf !== undefined && leaf.node.params.length === 0) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate");
  };

  const handleFastAction = (
    invocation: Invocation,
    fastAction: string,
    sharedValues: TreeValueRecord,
  ): Effect.Effect<void, ModalBranchError<E>, R | AllResponders> =>
    Effect.gen(function* () {
      const leaf = leafByPath.get(fastAction);

      if (leaf === undefined) {
        return yield* dispatchParamError(
          TreeParamError.UnknownAction({
            input: fastAction,
            validActions: validActionPaths,
          }),
          branch.onParamError,
          "initial",
        );
      }

      const ownerId = yield* requireInvocationOwner(invocation);

      return yield* dispatchSelectedLeaf(invocation, leaf, sharedValues, ownerId, "initial");
    });

  const autocompleteHandlers: Record<
    string,
    (context: {
      readonly invocation: Invocation;
      readonly focused: string | number;
      readonly options: InferAutocompleteOptions<CommandOptionsSchema>;
    }) => Effect.Effect<
      ReadonlyArray<ApplicationCommandOptionChoice>,
      ModalBranchError<E>,
      AutoR | R
    >
  > = {};

  if (branch.fastPath) {
    autocompleteHandlers["action"] = ({ invocation, focused }) =>
      Effect.gen(function* () {
        const query = String(focused).trim().toLowerCase();
        const choices: Array<ApplicationCommandOptionChoice> = [];

        for (const leaf of leaves) {
          if (query.length > 0 && !leaf.path.toLowerCase().includes(query)) {
            continue;
          }

          const visible = yield* evaluateFilterableVisibility(
            invocation,
            leaf.middleware,
            leaf.node.visibilityGuard,
          );

          if (visible) {
            choices.push(truncateChoice(truncateTailPreserving(leaf.path, 100), leaf.path));
          }

          if (choices.length >= MAX_AUTOCOMPLETE_CHOICES) {
            break;
          }
        }

        return choices;
      });
  }

  const slashHandler = ({
    invocation,
    options,
  }: {
    readonly invocation: Invocation;
    readonly options: InferCommandOptions<CommandOptionsSchema>;
  }): Effect.Effect<void, ModalBranchError<E>, R | AllResponders> =>
    Effect.gen(function* () {
      const sharedValues = extractSharedValuesFromSlash(branch.sharedOptions, options);
      const fastAction = readFastActionOption(options, branch.fastPath);

      if (fastAction !== undefined && fastAction.length > 0) {
        return yield* handleFastAction(invocation, fastAction, sharedValues);
      }

      const visibleLeaves: Array<FlattenedLeaf<E, R, AckR, AutoR>> = [];

      for (const leaf of leaves) {
        const visible = yield* evaluateFilterableVisibility(
          invocation,
          leaf.middleware,
          leaf.node.visibilityGuard,
        );

        if (visible) {
          visibleLeaves.push(leaf);
        }
      }

      if (visibleLeaves.length === 0) {
        return yield* InitialResponder.replyUi(
          Message({
            ephemeral: branch.ephemeral,
            children: [TextDisplay({ children: "No actions are available for you here." })],
          }),
        );
      }

      const menuUi = yield* renderMenuForSlash(invocation, visibleLeaves, sharedValues);

      return yield* InitialResponder.replyUi(menuUi);
    });

  const slashSubcommand = buildDynamicSubcommandRoute<
    ModalBranchError<E>,
    R | AllResponders,
    AckR,
    AutoR | R
  >(
    branch.fastPath
      ? {
          name: branch.name,
          description: branch.description,
          options: optionsRecord,
          resolveAckPolicy: resolveSlashAckPolicy,
          handler: slashHandler,
          autocomplete: autocompleteHandlers,
        }
      : {
          name: branch.name,
          description: branch.description,
          options: optionsRecord,
          resolveAckPolicy: resolveSlashAckPolicy,
          handler: slashHandler,
        },
  );

  return {
    subcommand: slashSubcommand,
    actions: [selectAction, modalSubmitAction, ...wizardActions],
  };
};
