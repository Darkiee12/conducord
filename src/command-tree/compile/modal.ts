import { Array as Arr, Data, Effect, HashMap, Option, Predicate } from "effect";
import type { ApplicationCommandOptionChoice } from "effecord/model/interaction";
import type { UserId } from "effecord/model/user";
import { Action, type ActionRouteDefinition } from "#bot/action";
import type { StoredErrorFormatter } from "#bot/error-formatter";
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
import { CustomId, hashRoutePathSync } from "#custom-id/codec";
import type {
  AckPolicyViolationError,
  CustomIdOverflowError,
  GuardError,
  UiValidationError,
} from "#errors";
import {
  ActionRow,
  Button,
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
} from "#command-tree/draft/index";
import {
  buildFinalWizardParams,
  claimWizardDraft,
  clearDraftField,
  isParamSatisfied,
} from "#command-tree/draft/index";
import { ActionPathSchema, ModalExtract } from "#command-tree/extract/index";
import {
  type PrecompiledStaticModal,
  type PrecompiledWizardPage,
  buildWizardCardUi,
  compileStaticParamModal,
  compileWizardPages,
  instantiateStaticParamModal,
  instantiateWizardPageModal,
} from "#command-tree/modal-ui/index";
import {
  LeafIndex,
  MENU_DRAFT_LEAF_PATH,
  MenuNodeIndex,
  MenuPage,
  MenuSelection,
  ModalWireFrame,
  PAGE_SIZE,
  WizardButtonOp,
  WizardId,
  WizardPage,
  decodeMenuNavFrame,
  decodeMenuSelection,
  decodeModalFrame,
  decodeSelectFrame,
  decodeWizardButtonFrame,
  decodeWizardModalFrame,
  encodeMenuSelection,
  encodeModalWireFrame,
  requireInvocationOwner,
  verifyOwner,
} from "#command-tree/wire/index";
import { MenuChildEntry, type MenuFolderNode, buildMenuTree } from "./menu-tree.ts";
import {
  TreeParamError,
  expectedLabelForParam,
  packCompactShared,
  unpackCompactShared,
} from "#command-tree/params/index";
import {
  type FlattenedLeaf,
  MAX_AUTOCOMPLETE_CHOICES,
  MAX_AUTOCOMPLETE_LENGTH,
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
import type { AnyCommandTreeBranchNode, TreeValueRecord } from "#command-tree/types";
import { MODAL_FIELD_LIMIT, modalPageCount } from "#command-tree/util";

export type ModalBranchError<E> =
  | E
  | GuardError
  | AckPolicyViolationError
  | UiValidationError
  | CustomIdOverflowError;

type CompiledLeafModal = Data.TaggedEnum<{
  readonly None: {};
  readonly Static: {
    readonly modal: PrecompiledStaticModal;
  };
  readonly Wizard: {
    readonly pages: ReadonlyArray<PrecompiledWizardPage>;
  };
}>;

const CompiledLeafModal = Data.taggedEnum<CompiledLeafModal>();

const compileLeafModal = <E, R, AckR, AutoR>(
  leaf: FlattenedLeaf<E, R, AckR, AutoR>,
): CompiledLeafModal => {
  if (leaf.node.params.length === 0) {
    return CompiledLeafModal.None();
  }

  if (leaf.node.params.length <= MODAL_FIELD_LIMIT) {
    return CompiledLeafModal.Static({
      modal: compileStaticParamModal(leaf.path, leaf.node.params),
    });
  }

  return CompiledLeafModal.Wizard({
    pages: compileWizardPages(leaf.path, leaf.node.params),
  });
};

const menuEntryKey = (entry: MenuChildEntry): string =>
  MenuChildEntry.$match(entry, {
    Folder: ({ nodeIdx }) => `f:${String(nodeIdx)}`,
    Leaf: ({ leafIdx }) => `l:${String(leafIdx)}`,
  });

const compileMenuEntryOption = (entry: MenuChildEntry): UiNode =>
  MenuChildEntry.$match(entry, {
    Folder: ({ nodeIdx, name, description }) =>
      SelectOption({
        label: truncateSurrogateSafe(`📁 ${name}`, 100),
        value: encodeMenuSelection(MenuSelection.Folder({ nodeIdx })),
        description: truncateSurrogateSafe(description, 100),
      }),
    Leaf: ({ leafIdx, name, description }) =>
      SelectOption({
        label: truncateSurrogateSafe(name, 100),
        value: encodeMenuSelection(MenuSelection.Leaf({ leafIdx })),
        description: truncateSurrogateSafe(description, 100),
      }),
  });

export interface CompiledModalBranch<E, R, AckR, AutoR, ErrR = never> {
  readonly subcommand: LeafCommandRouteDefinition<
    ModalBranchError<E>,
    Exclude<R, AllResponders>,
    AckR,
    AutoR | R
  >;
  readonly actions: ReadonlyArray<
    ActionRouteDefinition<ModalBranchError<E>, Exclude<R, AllResponders> | ErrR, never, AckR>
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

export interface ModalInheritedMiddleware<E, R, ErrR = never> {
  readonly slashInheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly actionInheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
  readonly actionInheritedOnErrorChain?: ReadonlyArray<StoredErrorFormatter<ErrR>>;
}

const attachActionOnErrorChain = <E, R, ErrR, AckR>(
  action: ActionRouteDefinition<E, R, never, AckR>,
  inheritedChain: ReadonlyArray<StoredErrorFormatter<ErrR>>,
): ActionRouteDefinition<E, R | ErrR, never, AckR> =>
  inheritedChain.length === 0
    ? action
    : {
        ...action,
        onErrorChain: [...action.onErrorChain, ...inheritedChain],
      };

export const compileModalBranch = <E, R, AckR, AutoR, ErrR = never>(
  rootName: string,
  branchPath: string,
  branch: AnyCommandTreeBranchNode<E, R, AckR, AutoR>,
  inheritedMiddleware: ModalInheritedMiddleware<E, R, ErrR> = {
    slashInheritedMiddleware: [],
    actionInheritedMiddleware: [],
  },
): CompiledModalBranch<E, R, AckR, AutoR, ErrR> => {
  const slashLeaves = flattenBranchLeaves(branch, inheritedMiddleware.slashInheritedMiddleware);
  const leaves = flattenBranchLeaves(branch, inheritedMiddleware.actionInheritedMiddleware);

  if (branch.fastPath) {
    for (const leaf of slashLeaves) {
      if (leaf.path.length > MAX_AUTOCOMPLETE_LENGTH) {
        throw new Error(
          `CommandTree modal branch "${branch.name}" leaf path "${leaf.path}" exceeds Discord's ${String(MAX_AUTOCOMPLETE_LENGTH)}-character autocomplete choice value limit.`,
        );
      }
    }
  }

  const slashLeafByPath = new Map<string, FlattenedLeaf<E, R, AckR, AutoR>>(
    slashLeaves.map((l) => [l.path, l]),
  );

  const leafByIdx = new Map<number, FlattenedLeaf<E, R, AckR, AutoR>>(
    leaves.map((l) => [l.nodeIdx, l]),
  );

  const leafIdxByPath = new Map<string, LeafIndex>(
    leaves.map((l) => [l.path, LeafIndex.make(l.nodeIdx)]),
  );

  const menuTree = buildMenuTree(rootName, branchPath, branch, leafIdxByPath);

  const compiledModalByLeafIdx = HashMap.fromIterable(
    leaves.map((leaf) => [leaf.nodeIdx, compileLeafModal(leaf)] as const),
  );

  const folderPlaceholderByNodeIdx = HashMap.fromIterable(
    menuTree.nodes.map(
      (node) => [node.nodeIdx, truncateSurrogateSafe(`Select a ${node.name} action`, 150)] as const,
    ),
  );

  const menuEntryOptionByKey = HashMap.fromIterable(
    menuTree.nodes.flatMap((node) =>
      node.children.map((entry) => [menuEntryKey(entry), compileMenuEntryOption(entry)] as const),
    ),
  );

  const fastPathActionEntries = slashLeaves.map((leaf) => ({
    leaf,
    pathLower: leaf.path.toLowerCase(),
    choice: truncateChoice(truncateTailPreserving(leaf.path, 100), leaf.path),
  }));

  const validActionPaths = leaves.map((l) => l.path);
  const hasWizardLeaf = leaves.some((l) => l.node.params.length > MODAL_FIELD_LIMIT);
  const needsDraftStore = hasWizardLeaf || branch.useDraftStore;
  const baseActionPath = `command-tree/${rootName}/${branchPath}`;
  const scopedMenuLeafPath = `${MENU_DRAFT_LEAF_PATH}:${hashRoutePathSync(baseActionPath)}`;
  const selectActionId = hashRoutePathSync(`${baseActionPath}/select`);
  const menuNavActionId = hashRoutePathSync(`${baseActionPath}/menu-nav`);
  const modalActionId = hashRoutePathSync(`${baseActionPath}/modal`);
  const wizModalActionId = hashRoutePathSync(`${baseActionPath}/wiz-modal`);
  const wizBtnActionId = hashRoutePathSync(`${baseActionPath}/wiz-btn`);

  const persistMenuDraft = (
    invocation: Invocation,
    ownerId: UserId,
    sharedValues: TreeValueRecord,
  ): Effect.Effect<Option.Option<WizardId>, ModalBranchError<E>, R | AllResponders> =>
    Effect.gen(function* () {
      const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

      if (Option.isNone(maybeStore)) {
        return Option.none<WizardId>();
      }

      const menuDraftId = WizardId.make(createWizardId());
      const key = buildDraftKey(Invocation.guildId(invocation), ownerId, menuDraftId);

      const record: CommandTreeDraftRecord = {
        wizardId: menuDraftId,
        ownerId,
        status: "editing",
        leafPath: scopedMenuLeafPath,
        sharedValues,
        fields: {},
        attachments: {},
      };

      yield* maybeStore.value.set(key, record, COMMAND_TREE_DRAFT_TTL_MS);

      return Option.some(menuDraftId);
    });

  const loadMenuSharedValues = (
    invocation: Invocation,
    ownerId: UserId,
    sharedRaw: ReadonlyArray<string>,
  ): Effect.Effect<
    Option.Option<{
      readonly sharedValues: TreeValueRecord;
      readonly menuDraftId: Option.Option<WizardId>;
    }>,
    ModalBranchError<E>,
    R | AllResponders
  > =>
    Effect.gen(function* () {
      if (!branch.useDraftStore) {
        return Option.some({
          sharedValues: unpackCompactShared(branch.sharedOptions, sharedRaw),
          menuDraftId: Option.none<WizardId>(),
        });
      }

      const maybeDraftId = WizardId.decodeString(sharedRaw[0]);

      if (Option.isNone(maybeDraftId)) {
        return Option.none();
      }

      const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

      if (Option.isNone(maybeStore)) {
        return Option.none();
      }

      const key = buildDraftKey(Invocation.guildId(invocation), ownerId, maybeDraftId.value);
      const maybeDraft = yield* maybeStore.value.get(key);

      if (
        Option.isNone(maybeDraft) ||
        maybeDraft.value.ownerId !== ownerId ||
        maybeDraft.value.leafPath !== scopedMenuLeafPath ||
        maybeDraft.value.wizardId !== maybeDraftId.value ||
        maybeDraft.value.status !== "editing"
      ) {
        return Option.none();
      }

      return Option.some({
        sharedValues: maybeDraft.value.sharedValues,
        menuDraftId: Option.some(maybeDraftId.value),
      });
    });

  const deleteMenuDraftBestEffort = (
    invocation: Invocation,
    ownerId: UserId,
    menuDraftId: Option.Option<WizardId>,
  ): Effect.Effect<void, never, R | AllResponders> =>
    Option.isNone(menuDraftId)
      ? Effect.void
      : Effect.gen(function* () {
          const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

          if (Option.isSome(maybeStore)) {
            const key = buildDraftKey(Invocation.guildId(invocation), ownerId, menuDraftId.value);
            yield* Effect.ignore(maybeStore.value.delete(key));
          }
        });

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
    id: modalActionId,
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

        const ownerId = yield* verifyOwner(invocation, parsed.value.ownerId);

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

        const errorMode =
          leaf.node.ackPolicy === "Defer" || leaf.node.ackPolicy === "DeferEphemeral"
            ? "deferred"
            : "initial";

        const loaded = yield* loadMenuSharedValues(invocation, ownerId, parsed.value.sharedRaw);

        if (Option.isNone(loaded)) {
          return yield* dispatchParamError(
            TreeParamError.DraftExpired({ wizardId: parsed.value.sharedRaw[0] ?? "" }),
            branch.onParamError,
            errorMode,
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

        if (Option.isSome(extracted.firstError)) {
          return yield* dispatchParamError(
            extracted.firstError.value,
            branch.onParamError,
            errorMode,
          );
        }

        let parentRecord = loaded.value.sharedValues;
        const { menuDraftId } = loaded.value;

        if (branch.useDraftStore && Option.isSome(menuDraftId)) {
          const maybeStore = yield* Effect.serviceOption(CommandTreeDraftStore);

          if (Option.isNone(maybeStore)) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId: menuDraftId.value }),
              branch.onParamError,
              errorMode,
            );
          }

          const key = buildDraftKey(Invocation.guildId(invocation), ownerId, menuDraftId.value);
          const claimed = yield* claimWizardDraft(maybeStore.value, key);

          if (
            Option.isNone(claimed) ||
            claimed.value.ownerId !== ownerId ||
            claimed.value.leafPath !== scopedMenuLeafPath ||
            claimed.value.wizardId !== menuDraftId.value
          ) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId: menuDraftId.value }),
              branch.onParamError,
              errorMode,
            );
          }

          parentRecord = claimed.value.sharedValues;
        }

        yield* executeLeafWithMiddleware(
          invocation,
          leaf.middleware,
          leaf.node.handler({
            invocation,
            parent: parentRecord,
            params: extracted.values,
          }),
          true,
        ).pipe(Effect.ensuring(deleteMenuDraftBestEffort(invocation, ownerId, menuDraftId)));
      }),
  });

  const makeModalCustomId = (
    leaf: FlattenedLeaf<E, R, AckR, AutoR>,
    ownerId: UserId,
    sharedValues: TreeValueRecord,
    menuDraftId: Option.Option<WizardId>,
  ): Effect.Effect<string, CustomIdOverflowError> =>
    Effect.gen(function* () {
      const routeKey = yield* modalSubmitAction.routeKey;

      const sharedRaw =
        branch.useDraftStore && Option.isSome(menuDraftId)
          ? [menuDraftId.value]
          : packCompactShared(branch.sharedOptions, sharedValues);

      return yield* encodeModalWireFrame(
        routeKey,
        ModalWireFrame.Modal({
          leafIdx: LeafIndex.make(leaf.nodeIdx),
          ownerId,
          sharedRaw,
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
      id: wizModalActionId,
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
            maybeDraft.value.leafPath.startsWith(MENU_DRAFT_LEAF_PATH) ||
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
          const compiledLeaf = HashMap.get(compiledModalByLeafIdx, leaf.nodeIdx);

          const compiledPage =
            Option.isSome(compiledLeaf) && CompiledLeafModal.$is("Wizard")(compiledLeaf.value)
              ? Arr.get(compiledLeaf.value.pages, page)
              : Option.none<PrecompiledWizardPage>();

          if (Option.isNone(compiledPage)) {
            return yield* dispatchParamError(
              TreeParamError.UnknownAction({
                input: String(page),
                validActions: validActionPaths,
              }),
              branch.onParamError,
              responseMode,
            );
          }

          const extracted = yield* ModalExtract.batch(
            {
              action: ActionPathSchema.make(leaf.path),
              interaction,
              modalFields,
              existingAttachments: draft.attachments,
            },
            compiledPage.value.params,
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
      id: wizBtnActionId,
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
                maybeDraft.value.leafPath.startsWith(MENU_DRAFT_LEAF_PATH) ||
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
                const compiledLeaf = HashMap.get(compiledModalByLeafIdx, leaf.nodeIdx);

                const compiledPage =
                  Option.isSome(compiledLeaf) && CompiledLeafModal.$is("Wizard")(compiledLeaf.value)
                    ? Arr.get(compiledLeaf.value.pages, page)
                    : Option.none<PrecompiledWizardPage>();

                if (Option.isNone(compiledPage)) {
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

                const modalUi = instantiateWizardPageModal(
                  customId,
                  compiledPage.value,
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
    menuDraftId: Option.Option<WizardId>,
  ): Effect.Effect<void, ModalBranchError<E>, R | AllResponders> =>
    Effect.gen(function* () {
      if (leaf.node.params.length === 0) {
        yield* executeLeafWithMiddleware(
          invocation,
          leaf.middleware,
          leaf.node.handler({
            invocation,
            parent: parentRecord,
            params: {},
          }),
          true,
        );
        yield* deleteMenuDraftBestEffort(invocation, ownerId, menuDraftId);

        return;
      }

      if (leaf.node.params.length <= MODAL_FIELD_LIMIT) {
        let effectiveMenuDraftId = menuDraftId;

        if (branch.useDraftStore && Option.isNone(effectiveMenuDraftId)) {
          effectiveMenuDraftId = yield* persistMenuDraft(invocation, ownerId, parentRecord);

          if (Option.isNone(effectiveMenuDraftId)) {
            return yield* dispatchParamError(
              TreeParamError.DraftExpired({ wizardId: "" }),
              branch.onParamError,
              mode,
            );
          }
        }

        const modalId = yield* makeModalCustomId(leaf, ownerId, parentRecord, effectiveMenuDraftId);
        const compiledLeaf = HashMap.get(compiledModalByLeafIdx, leaf.nodeIdx);

        const staticModal =
          Option.isSome(compiledLeaf) && CompiledLeafModal.$is("Static")(compiledLeaf.value)
            ? compiledLeaf.value.modal
            : compileStaticParamModal(leaf.path, leaf.node.params);

        const modalUi = instantiateStaticParamModal(modalId, staticModal);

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
        yield* deleteMenuDraftBestEffort(invocation, ownerId, menuDraftId);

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

  const collectVisibleLeafIndices = (
    invocation: Invocation,
    sourceLeaves: ReadonlyArray<FlattenedLeaf<E, R, AckR, AutoR>>,
  ): Effect.Effect<ReadonlySet<LeafIndex>, ModalBranchError<E>, R | AllResponders> =>
    Effect.gen(function* () {
      const visible = new Set<LeafIndex>();

      for (const leaf of sourceLeaves) {
        const ok = yield* evaluateFilterableVisibility(
          invocation,
          leaf.middleware,
          leaf.node.visibilityGuard,
        );

        if (ok) {
          visible.add(LeafIndex.make(leaf.nodeIdx));
        }
      }

      return visible;
    });

  const expiredMenuMessage = (): UiNode =>
    Message({
      ephemeral: branch.ephemeral,
      children: [TextDisplay({ children: "This menu has expired. Please run the command again." })],
    });

  const resolveSelectAckPolicy = (invocation: Invocation): Effect.Effect<AckPolicy> => {
    if (
      Invocation.$is("ComponentInvocation")(invocation) &&
      invocation.interaction.data.componentType === 3
    ) {
      const selection = decodeMenuSelection(invocation.interaction.data.values[0]);

      if (Option.isSome(selection) && MenuSelection.$is("Leaf")(selection.value)) {
        const leaf = leafByIdx.get(selection.value.leafIdx);

        if (leaf !== undefined && leaf.node.params.length === 0) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate");
  };

  let selectRouteKey: Effect.Effect<string> = Effect.succeed(selectActionId);
  let menuNavRouteKey: Effect.Effect<string> = Effect.succeed(menuNavActionId);

  const renderFolderMenu = (
    folder: MenuFolderNode,
    requestedPage: MenuPage,
    visibleLeafSet: ReadonlySet<LeafIndex>,
    ownerId: UserId,
    sharedRaw: ReadonlyArray<string>,
  ): Effect.Effect<UiNode, CustomIdOverflowError> =>
    Effect.gen(function* () {
      const visibleEntries = folder.children.filter((entry) =>
        MenuChildEntry.$match(entry, {
          Folder: ({ descendantLeafIndices }) =>
            descendantLeafIndices.some((idx) => visibleLeafSet.has(idx)),
          Leaf: ({ leafIdx }) => visibleLeafSet.has(leafIdx),
        }),
      );

      const navKey = yield* menuNavRouteKey;

      const buildBackButton = (parentIdx: MenuNodeIndex) =>
        Effect.map(
          encodeModalWireFrame(
            navKey,
            ModalWireFrame.MenuNav({
              role: "b",
              targetNodeIdx: parentIdx,
              targetPage: MenuPage.make(0),
              ownerId,
              sharedRaw,
            }),
          ),
          (customId) =>
            Button({
              customId: CustomId.unsafeButton(customId),
              label: "← Back",
              style: "secondary",
            }),
        );

      if (visibleEntries.length === 0) {
        if (Option.isSome(folder.parentNodeIdx)) {
          const backButton = yield* buildBackButton(folder.parentNodeIdx.value);

          return Message({
            ephemeral: branch.ephemeral,
            children: [
              Container({
                children: [
                  TextDisplay({
                    children: `**${folder.breadcrumb}** — No actions are available for you in this folder.`,
                  }),
                  ActionRow({ children: [backButton] }),
                ],
              }),
            ],
          });
        }

        return Message({
          ephemeral: branch.ephemeral,
          children: [TextDisplay({ children: "No actions are available for you here." })],
        });
      }

      const totalPages = Math.max(1, Math.ceil(visibleEntries.length / PAGE_SIZE));
      const clampedPage = MenuPage.make(Math.min(requestedPage, totalPages - 1));

      const pageEntries = visibleEntries.slice(
        clampedPage * PAGE_SIZE,
        (clampedPage + 1) * PAGE_SIZE,
      );

      const selKey = yield* selectRouteKey;

      const selectCustomId = yield* encodeModalWireFrame(
        selKey,
        ModalWireFrame.Select({
          nodeIdx: folder.nodeIdx,
          page: clampedPage,
          ownerId,
          sharedRaw,
        }),
      );

      const placeholder = Option.getOrElse(
        HashMap.get(folderPlaceholderByNodeIdx, folder.nodeIdx),
        () => truncateSurrogateSafe(`Select a ${folder.name} action`, 150),
      );

      const selectUi = ActionRow({
        children: [
          StringSelect({
            customId: CustomId.unsafeSelect<"string">(selectCustomId),
            placeholder,
            children: pageEntries.map((entry) =>
              Option.getOrElse(HashMap.get(menuEntryOptionByKey, menuEntryKey(entry)), () =>
                compileMenuEntryOption(entry),
              ),
            ),
          }),
        ],
      });

      const backOption: Option.Option<UiNode> = Option.isSome(folder.parentNodeIdx)
        ? Option.some(yield* buildBackButton(folder.parentNodeIdx.value))
        : Option.none();

      let paginationOption: Option.Option<UiNode> = Option.none();

      if (visibleEntries.length > PAGE_SIZE) {
        const prevPage = MenuPage.make(Math.max(0, clampedPage - 1));
        const nextPage = MenuPage.make(Math.min(totalPages - 1, clampedPage + 1));

        const prevCustomId = yield* encodeModalWireFrame(
          navKey,
          ModalWireFrame.MenuNav({
            role: "p",
            targetNodeIdx: folder.nodeIdx,
            targetPage: prevPage,
            ownerId,
            sharedRaw,
          }),
        );

        const nextCustomId = yield* encodeModalWireFrame(
          navKey,
          ModalWireFrame.MenuNav({
            role: "n",
            targetNodeIdx: folder.nodeIdx,
            targetPage: nextPage,
            ownerId,
            sharedRaw,
          }),
        );

        paginationOption = Option.some(
          ActionRow({
            children: [
              Button({
                customId: CustomId.unsafeButton(prevCustomId),
                label: "Prev",
                style: "secondary",
                disabled: clampedPage === 0,
              }),
              Button({
                customId: CustomId.unsafeButton(nextCustomId),
                label: "Next",
                style: "secondary",
                disabled: clampedPage >= totalPages - 1,
              }),
            ],
          }),
        );
      }

      const body =
        branch.renderMenu !== undefined
          ? branch.renderMenu({
              breadcrumb: folder.breadcrumb,
              select: selectUi,
              pagination: paginationOption,
              back: backOption,
              missingSummary: Option.none(),
            })
          : Container({
              children: [
                TextDisplay({
                  children: `**${folder.breadcrumb}** — ${folder.description}`,
                }),
                selectUi,
                ...(Option.isSome(backOption) ? [ActionRow({ children: [backOption.value] })] : []),
                ...(Option.isSome(paginationOption) ? [paginationOption.value] : []),
              ],
            });

      return Message({
        ephemeral: branch.ephemeral,
        children: [body],
      });
    });

  const selectAction = Action.select({
    kind: "string",
    id: selectActionId,
    ackPolicy: resolveSelectAckPolicy,
    handler: ({ invocation, interaction, values }) =>
      Effect.gen(function* () {
        const parsed = decodeSelectFrame(interaction.data.customId);

        if (Option.isNone(parsed)) {
          return yield* UpdateResponder.updateUi(expiredMenuMessage());
        }

        const ownerId = yield* verifyOwner(invocation, parsed.value.ownerId);
        const { sharedRaw } = parsed.value;

        const selection = decodeMenuSelection(values[0]);

        if (Option.isNone(selection)) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: values[0] ?? "",
              validActions: validActionPaths,
            }),
            branch.onParamError,
            "initial",
          );
        }

        const loaded = yield* loadMenuSharedValues(invocation, ownerId, sharedRaw);

        if (Option.isNone(loaded)) {
          const selectedLeaf = MenuSelection.$is("Leaf")(selection.value)
            ? leafByIdx.get(selection.value.leafIdx)
            : undefined;

          const draftErrorMode =
            selectedLeaf !== undefined &&
            selectedLeaf.node.params.length === 0 &&
            (selectedLeaf.node.ackPolicy === "Defer" ||
              selectedLeaf.node.ackPolicy === "DeferEphemeral")
              ? "deferred"
              : "update";

          return yield* dispatchParamError(
            TreeParamError.DraftExpired({ wizardId: sharedRaw[0] ?? "" }),
            branch.onParamError,
            draftErrorMode,
          );
        }

        const { sharedValues, menuDraftId } = loaded.value;

        return yield* MenuSelection.$match(selection.value, {
          Folder: ({ nodeIdx }) =>
            Effect.gen(function* () {
              const folder = menuTree.nodeByIdx.get(nodeIdx);

              if (folder === undefined) {
                return yield* UpdateResponder.updateUi(expiredMenuMessage());
              }

              return yield* executeLeafWithMiddleware(
                invocation,
                inheritedMiddleware.actionInheritedMiddleware,
                Effect.gen(function* () {
                  const visibleLeafSet = yield* collectVisibleLeafIndices(invocation, leaves);

                  const menuUi = yield* renderFolderMenu(
                    folder,
                    MenuPage.make(0),
                    visibleLeafSet,
                    ownerId,
                    sharedRaw,
                  );

                  return yield* UpdateResponder.updateUi(menuUi);
                }),
                true,
              );
            }),
          Leaf: ({ leafIdx }) =>
            Effect.gen(function* () {
              const leaf = leafByIdx.get(leafIdx);

              if (leaf === undefined) {
                return yield* UpdateResponder.updateUi(expiredMenuMessage());
              }

              return yield* dispatchSelectedLeaf(
                invocation,
                leaf,
                sharedValues,
                ownerId,
                "update",
                menuDraftId,
              );
            }),
        });
      }),
  });

  selectRouteKey = selectAction.routeKey;

  const menuNavAction = Action.button({
    id: menuNavActionId,
    ackPolicy: (): Effect.Effect<AckPolicy> => Effect.succeed("Immediate"),
    handler: ({ invocation, interaction }) =>
      Effect.gen(function* () {
        const parsed = decodeMenuNavFrame(interaction.data.customId);

        if (Option.isNone(parsed)) {
          return yield* UpdateResponder.updateUi(expiredMenuMessage());
        }

        const ownerId = yield* verifyOwner(invocation, parsed.value.ownerId);
        const { targetNodeIdx, targetPage, sharedRaw } = parsed.value;

        const folder = menuTree.nodeByIdx.get(targetNodeIdx);

        if (folder === undefined) {
          return yield* UpdateResponder.updateUi(expiredMenuMessage());
        }

        const loaded = yield* loadMenuSharedValues(invocation, ownerId, sharedRaw);

        if (Option.isNone(loaded)) {
          return yield* dispatchParamError(
            TreeParamError.DraftExpired({ wizardId: sharedRaw[0] ?? "" }),
            branch.onParamError,
            "update",
          );
        }

        return yield* executeLeafWithMiddleware(
          invocation,
          inheritedMiddleware.actionInheritedMiddleware,
          Effect.gen(function* () {
            const visibleLeafSet = yield* collectVisibleLeafIndices(invocation, leaves);

            const menuUi = yield* renderFolderMenu(
              folder,
              targetPage,
              visibleLeafSet,
              ownerId,
              sharedRaw,
            );

            return yield* UpdateResponder.updateUi(menuUi);
          }),
          true,
        );
      }),
  });

  menuNavRouteKey = menuNavAction.routeKey;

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
        const leaf = slashLeafByPath.get(rawAction.value.value.trim());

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
      const leaf = slashLeafByPath.get(fastAction);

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

      return yield* dispatchSelectedLeaf(
        invocation,
        leaf,
        sharedValues,
        ownerId,
        "initial",
        Option.none(),
      );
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

        for (const entry of fastPathActionEntries) {
          if (query.length > 0 && !entry.pathLower.includes(query)) {
            continue;
          }

          const visible = yield* evaluateFilterableVisibility(
            invocation,
            entry.leaf.middleware,
            entry.leaf.node.visibilityGuard,
          );

          if (visible) {
            choices.push(entry.choice);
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

      const visibleLeafSet = yield* collectVisibleLeafIndices(invocation, slashLeaves);

      if (visibleLeafSet.size === 0) {
        return yield* InitialResponder.replyUi(
          Message({
            ephemeral: branch.ephemeral,
            children: [TextDisplay({ children: "No actions are available for you here." })],
          }),
        );
      }

      const ownerId = yield* requireInvocationOwner(invocation);
      let sharedRaw: ReadonlyArray<string>;

      if (branch.useDraftStore) {
        const maybeDraftId = yield* persistMenuDraft(invocation, ownerId, sharedValues);

        if (Option.isNone(maybeDraftId)) {
          return yield* dispatchParamError(
            TreeParamError.DraftExpired({ wizardId: "" }),
            branch.onParamError,
            "initial",
          );
        }

        sharedRaw = [maybeDraftId.value];
      } else {
        sharedRaw = packCompactShared(branch.sharedOptions, sharedValues);
      }

      const rootFolder = menuTree.nodeByIdx.get(MenuNodeIndex.make(0));

      if (rootFolder === undefined) {
        return yield* InitialResponder.replyUi(expiredMenuMessage());
      }

      const menuUi = yield* renderFolderMenu(
        rootFolder,
        MenuPage.make(0),
        visibleLeafSet,
        ownerId,
        sharedRaw,
      );

      return yield* InitialResponder.replyUi(menuUi);
    });

  const branchOnErrorChain: ReadonlyArray<StoredErrorFormatter<Exclude<R, AllResponders>>> =
    branch.onErrorChain ?? [];

  const slashSubcommand = buildDynamicSubcommandRoute<
    ModalBranchError<E>,
    R | AllResponders,
    AckR,
    AutoR | R,
    Exclude<R, AllResponders>
  >(
    branch.fastPath
      ? {
          name: branch.name,
          description: branch.description,
          options: optionsRecord,
          onErrorChain: branchOnErrorChain,
          resolveAckPolicy: resolveSlashAckPolicy,
          handler: slashHandler,
          autocomplete: autocompleteHandlers,
        }
      : {
          name: branch.name,
          description: branch.description,
          options: optionsRecord,
          onErrorChain: branchOnErrorChain,
          resolveAckPolicy: resolveSlashAckPolicy,
          handler: slashHandler,
        },
  );

  const inheritedOnErrorChain: ReadonlyArray<StoredErrorFormatter<ErrR>> =
    inheritedMiddleware.actionInheritedOnErrorChain ?? [];

  const combinedActionOnErrorChain: ReadonlyArray<
    StoredErrorFormatter<Exclude<R, AllResponders> | ErrR>
  > =
    branchOnErrorChain.length > 0
      ? [...branchOnErrorChain, ...inheritedOnErrorChain]
      : inheritedOnErrorChain;

  const allActions = [selectAction, menuNavAction, modalSubmitAction, ...wizardActions].map(
    (action) => attachActionOnErrorChain(action, combinedActionOnErrorChain),
  );

  return {
    subcommand: slashSubcommand,
    actions: allActions,
  };
};
