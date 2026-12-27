import { Effect, HashMap, Option, Predicate, Result } from "effect";
import type { ModalFields } from "effecord/interactions";
import type {
  ApplicationCommandOptionChoice,
  ModalSubmitInteraction,
} from "effecord/model/interaction";
import type { Attachment } from "effecord/model/message";
import type { UserId } from "effecord/model/user";
import { Action, type ActionRouteDefinition } from "#bot/action";
import { Command } from "#bot/command";
import type { LeafCommandRouteDefinition } from "#bot/command/types";
import { Guards } from "#bot/guards";
import { Invocation } from "#bot/invocation";
import type { CommandDescription, SlashCommandName } from "#bot/metadata";
import type { AnyMiddleware } from "#bot/middleware";
import { CommandOption, type AnyCommandOptionDescriptor } from "#bot/options";
import { InitialResponder, UpdateResponder } from "#bot/responders";
import { CustomId, decodeSnowflakeBase62, encodeSnowflakeBase62 } from "#custom-id/codec";
import {
  ActionRow,
  Button,
  Container,
  Message,
  Modal,
  Section,
  SelectOption,
  StringSelect,
  TextDisplay,
} from "#ui/components";
import {
  Checkbox,
  CheckboxGroup,
  CheckboxGroupOption,
  ColorPicker,
  FileUpload,
  Label,
  ModalChannelSelect,
  ModalMentionableSelect,
  ModalRoleSelect,
  ModalStringSelect,
  ModalUserSelect,
  ParagraphInput,
  RadioGroup,
  RadioGroupOption,
  ShortInput,
} from "#ui/modal";
import type { SubNode, UiNode } from "#ui/nodes";
import {
  COMMAND_TREE_DRAFT_TTL_MS,
  type CommandTreeDraftRecord,
  CommandTreeDraftStore,
  type SavedDraftAttachment,
  makeDraftKey,
  makeWizardId,
  toSavedDraftAttachment,
} from "./draft-store.ts";
import {
  type AnyTreeParamDescriptor,
  type AnyTreeSharedDescriptor,
  TreeParamError,
  decodeCompactSharedValue,
  decodeInlineParamValue,
  encodeCompactSharedValue,
  expectedLabelForParam,
} from "./params.ts";
import {
  type FlattenedLeaf,
  MAX_AUTOCOMPLETE_CHOICES,
  dispatchParamError,
  evaluateFilterableVisibility,
  executeLeafWithMiddleware,
  extractSharedValuesFromSlash,
  flattenBranchLeaves,
  formatTreeParamErrorMessage,
  toCommandOptionDescriptor,
  truncateChoice,
  truncateSurrogateSafe,
  truncateTailPreserving,
} from "./shared.ts";
import type { AnyCommandTreeBranchNode } from "./types.ts";

const PAGE_SIZE = 25;
const MODAL_FIELD_LIMIT = 5;

export interface CompiledModalBranch {
  readonly subcommand: LeafCommandRouteDefinition<any, any, any, any>;
  readonly actions: ReadonlyArray<ActionRouteDefinition<any, any, any, any, any>>;
}

const verifyOwner = (invocation: Invocation, ownerB62: string): Effect.Effect<UserId, any> =>
  Effect.gen(function* () {
    const userId = Invocation.userId(invocation);

    if (Option.isNone(userId)) {
      return yield* Guards.deny(
        "NOT_INVOKER",
        "Only the user who opened this menu can interact with it.",
      );
    }

    const decodedOwner = Effect.runSync(Effect.option(decodeSnowflakeBase62(ownerB62)));

    if (Option.isNone(decodedOwner) || BigInt(decodedOwner.value) !== userId.value) {
      return yield* Guards.deny(
        "NOT_INVOKER",
        "Only the user who opened this menu can interact with it.",
      );
    }

    return userId.value;
  });

const encodeOwnerB62 = (invocation: Invocation): string => {
  const userId = Invocation.userId(invocation);

  if (Option.isNone(userId)) {
    return "";
  }

  return Option.getOrElse(
    Effect.runSync(Effect.option(encodeSnowflakeBase62(String(userId.value)))),
    () => "",
  );
};

const packCompactShared = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  sharedValues: Readonly<Record<string, unknown>>,
): ReadonlyArray<string> =>
  sharedOptions.map((desc) => encodeCompactSharedValue(desc, sharedValues[desc.name]));

const unpackCompactShared = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  rawSegments: ReadonlyArray<string>,
): Readonly<Record<string, unknown>> => {
  const result: Record<string, unknown> = {};

  for (let i = 0; i < sharedOptions.length; i += 1) {
    const desc = sharedOptions[i];

    if (desc === undefined) {
      continue;
    }

    const raw = rawSegments[i] ?? "";
    const decoded = decodeCompactSharedValue(desc, raw);

    if (Option.isSome(decoded)) {
      result[desc.name] =
        desc.required || desc.hasDefault ? decoded.value : Option.some(decoded.value);
    } else if (desc.hasDefault) {
      result[desc.name] = desc.defaultValue;
    } else if (!desc.required) {
      result[desc.name] = Option.none();
    }
  }

  return result;
};

const toSelectDefaultIds = (
  saved: unknown,
  type: "user" | "role" | "channel",
):
  | ReadonlyArray<{ readonly id: string; readonly type: "user" | "role" | "channel" }>
  | undefined => {
  if (saved === undefined || saved === null) {
    return undefined;
  }

  if (Option.isOption(saved)) {
    return Option.isSome(saved) ? toSelectDefaultIds(saved.value, type) : undefined;
  }

  return [{ id: String(saved), type }];
};

const buildModalControlForParam = (
  param: AnyTreeParamDescriptor,
  savedValue: unknown,
  hasSavedAttachment: boolean,
): SubNode => {
  const unwrapped = Option.isOption(savedValue) ? Option.getOrUndefined(savedValue) : savedValue;

  switch (param.kind) {
    case "string": {
      const textProps = {
        field: param.name,
        required: param.required,
        ...(param.placeholder !== undefined ? { placeholder: param.placeholder } : {}),
        ...(param.minLength !== undefined ? { minLength: param.minLength } : {}),
        ...(param.maxLength !== undefined ? { maxLength: param.maxLength } : {}),
        ...(Predicate.isString(unwrapped) ? { value: unwrapped } : {}),
      };

      return param.multiline ? ParagraphInput(textProps) : ShortInput(textProps);
    }
    case "integer":
    case "number":
      return ShortInput({
        field: param.name,
        required: param.required,
        ...(param.placeholder !== undefined ? { placeholder: param.placeholder } : {}),
        ...(typeof unwrapped === "number" ? { value: String(unwrapped) } : {}),
      });
    case "choices":
      return ModalStringSelect({
        field: param.name,
        required: param.required,
        ...(param.placeholder !== undefined ? { placeholder: param.placeholder } : {}),
        children: (param.choices ?? []).slice(0, 25).map((choice) =>
          SelectOption({
            label: truncateSurrogateSafe(choice.name, 100),
            value: choice.value,
            ...(choice.description !== undefined
              ? { description: truncateSurrogateSafe(choice.description, 100) }
              : {}),
            ...(unwrapped === choice.value ? { default: true } : {}),
          }),
        ),
      });
    case "boolean":
      if (param.checkbox) {
        return Checkbox({
          field: param.name,
          ...(typeof unwrapped === "boolean" ? { default: unwrapped } : {}),
        });
      }

      return RadioGroup({
        field: param.name,
        required: param.required,
        children: [
          RadioGroupOption({
            label: "True",
            value: "true",
            ...(unwrapped === true ? { default: true } : {}),
          }),
          RadioGroupOption({
            label: "False",
            value: "false",
            ...(unwrapped === false ? { default: true } : {}),
          }),
        ],
      });
    case "user": {
      const defaults = toSelectDefaultIds(unwrapped, "user");

      return ModalUserSelect({
        field: param.name,
        required: param.required,
        ...(defaults !== undefined ? { defaultValues: defaults as never } : {}),
      });
    }
    case "role": {
      const defaults = toSelectDefaultIds(unwrapped, "role");

      return ModalRoleSelect({
        field: param.name,
        required: param.required,
        ...(defaults !== undefined ? { defaultValues: defaults as never } : {}),
      });
    }
    case "channel": {
      const defaults = toSelectDefaultIds(unwrapped, "channel");

      return ModalChannelSelect({
        field: param.name,
        required: param.required,
        ...(defaults !== undefined ? { defaultValues: defaults as never } : {}),
      });
    }
    case "mentionable":
      return ModalMentionableSelect({
        field: param.name,
        required: param.required,
      });
    case "attachment":
      return FileUpload({
        field: param.name,
        required: hasSavedAttachment ? false : param.required,
        ...(param.minValues !== undefined ? { minValues: param.minValues } : {}),
        ...(param.maxValues !== undefined ? { maxValues: param.maxValues } : {}),
        ...(param.fileTypes !== undefined ? { fileTypes: param.fileTypes } : {}),
      });
    case "color":
      return ColorPicker({
        field: param.name,
        required: param.required,
        ...(typeof unwrapped === "number" ? { default: unwrapped } : {}),
      });
    case "multiChoice": {
      const selectedSet = new Set(Array.isArray(unwrapped) ? (unwrapped as Array<string>) : []);

      return CheckboxGroup({
        field: param.name,
        required: param.required,
        ...(param.minValues !== undefined ? { minValues: param.minValues } : {}),
        ...(param.maxValues !== undefined ? { maxValues: param.maxValues } : {}),
        children: (param.choices ?? []).slice(0, 10).map((choice) =>
          CheckboxGroupOption({
            label: truncateSurrogateSafe(choice.name, 100),
            value: choice.value,
            ...(choice.description !== undefined
              ? { description: truncateSurrogateSafe(choice.description, 100) }
              : {}),
            ...(selectedSet.has(choice.value) ? { default: true } : {}),
          }),
        ),
      });
    }
  }
};

const buildModalUiForParams = (
  customId: string,
  title: string,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
  savedFields: Readonly<Record<string, unknown>> = {},
  savedAttachments: Readonly<Record<string, ReadonlyArray<SavedDraftAttachment>>> = {},
): UiNode =>
  Modal({
    customId: CustomId.unsafeModal(customId),
    title: truncateSurrogateSafe(title, 45),
    children: params.slice(0, MODAL_FIELD_LIMIT).map((param) =>
      Label({
        label: truncateSurrogateSafe(param.name, 45),
        description: truncateSurrogateSafe(param.description, 100),
        children: buildModalControlForParam(
          param,
          savedFields[param.name],
          (savedAttachments[param.name]?.length ?? 0) > 0,
        ),
      }),
    ),
  });

const resolveModalAttachments = (
  interaction: ModalSubmitInteraction,
  modalFields: ModalFields,
  fieldName: string,
): ReadonlyArray<Attachment> => {
  const fileIds = modalFields.getFiles(fieldName);

  if (Option.isNone(fileIds)) {
    return [];
  }

  const resolvedMap = interaction.data.resolved?.attachments;

  if (resolvedMap === undefined) {
    return [];
  }

  const out: Array<Attachment> = [];

  for (const id of fileIds.value) {
    const attachment = resolvedMap[String(id)];

    if (attachment !== undefined) {
      out.push(attachment);
    }
  }

  return out;
};

interface ExtractedModalResult {
  readonly values: Record<string, unknown>;
  readonly attachments: Record<string, ReadonlyArray<SavedDraftAttachment>>;
  readonly firstError: Option.Option<TreeParamError>;
}

const extractSingleModalParam = (
  action: string,
  param: AnyTreeParamDescriptor,
  interaction: ModalSubmitInteraction,
  modalFields: ModalFields,
  existingAttachments: ReadonlyArray<SavedDraftAttachment> | undefined,
): Effect.Effect<
  {
    readonly value: unknown;
    readonly savedAttachments?: ReadonlyArray<SavedDraftAttachment>;
  },
  TreeParamError
> => {
  switch (param.kind) {
    case "string":
    case "integer":
    case "number": {
      const raw = modalFields.getText(param.name);

      if (Option.isNone(raw) || raw.value.trim().length === 0) {
        if (param.required) {
          return Effect.fail(
            TreeParamError.MissingRequired({
              action,
              param: param.name,
              expected: expectedLabelForParam(param),
            }),
          );
        }

        return Effect.succeed({
          value: param.hasDefault ? param.defaultValue : Option.none(),
        });
      }

      return decodeInlineParamValue(action, param, raw.value).pipe(
        Effect.map((decoded) => ({
          value: param.required || param.hasDefault ? decoded : Option.some(decoded),
        })),
      );
    }
    case "choices": {
      const selected = modalFields.getStringSelect(param.name);
      const first = Option.isSome(selected) ? selected.value[0] : undefined;

      if (first === undefined) {
        if (param.required) {
          return Effect.fail(
            TreeParamError.MissingRequired({
              action,
              param: param.name,
              expected: expectedLabelForParam(param),
            }),
          );
        }

        return Effect.succeed({
          value: param.hasDefault ? param.defaultValue : Option.none(),
        });
      }

      return Effect.succeed({
        value: param.required || param.hasDefault ? first : Option.some(first),
      });
    }
    case "boolean": {
      if (param.checkbox) {
        const checked = modalFields.getCheckbox(param.name);
        const val = Option.getOrElse(checked, () => false);

        return Effect.succeed({
          value: param.required || param.hasDefault ? val : Option.some(val),
        });
      }

      const radio = modalFields.getRadio(param.name);

      if (Option.isNone(radio) || radio.value === null) {
        if (param.required) {
          return Effect.fail(
            TreeParamError.MissingRequired({
              action,
              param: param.name,
              expected: "boolean",
            }),
          );
        }

        return Effect.succeed({
          value: param.hasDefault ? param.defaultValue : Option.none(),
        });
      }

      const boolVal = radio.value === "true";

      return Effect.succeed({
        value: param.required || param.hasDefault ? boolVal : Option.some(boolVal),
      });
    }
    case "user": {
      const users = modalFields.getUsers(param.name);
      const first = Option.isSome(users) ? users.value[0] : undefined;

      if (first === undefined) {
        return param.required
          ? Effect.fail(
              TreeParamError.MissingRequired({ action, param: param.name, expected: "user" }),
            )
          : Effect.succeed({ value: param.hasDefault ? param.defaultValue : Option.none() });
      }

      return Effect.succeed({
        value: param.required || param.hasDefault ? first : Option.some(first),
      });
    }
    case "role": {
      const roles = modalFields.getRoles(param.name);
      const first = Option.isSome(roles) ? roles.value[0] : undefined;

      if (first === undefined) {
        return param.required
          ? Effect.fail(
              TreeParamError.MissingRequired({ action, param: param.name, expected: "role" }),
            )
          : Effect.succeed({ value: param.hasDefault ? param.defaultValue : Option.none() });
      }

      return Effect.succeed({
        value: param.required || param.hasDefault ? first : Option.some(first),
      });
    }
    case "channel": {
      const channels = modalFields.getChannels(param.name);
      const first = Option.isSome(channels) ? channels.value[0] : undefined;

      if (first === undefined) {
        return param.required
          ? Effect.fail(
              TreeParamError.MissingRequired({ action, param: param.name, expected: "channel" }),
            )
          : Effect.succeed({ value: param.hasDefault ? param.defaultValue : Option.none() });
      }

      return Effect.succeed({
        value: param.required || param.hasDefault ? first : Option.some(first),
      });
    }
    case "mentionable": {
      const mentionables = modalFields.getMentionables(param.name);
      const first = Option.isSome(mentionables) ? mentionables.value[0] : undefined;

      if (first === undefined) {
        return param.required
          ? Effect.fail(
              TreeParamError.MissingRequired({
                action,
                param: param.name,
                expected: "mentionable",
              }),
            )
          : Effect.succeed({ value: param.hasDefault ? param.defaultValue : Option.none() });
      }

      return Effect.succeed({
        value: param.required || param.hasDefault ? first : Option.some(first),
      });
    }
    case "attachment": {
      const attachments = resolveModalAttachments(interaction, modalFields, param.name);

      if (attachments.length === 0) {
        if (existingAttachments !== undefined && existingAttachments.length > 0) {
          return Effect.succeed({
            value:
              param.required || param.hasDefault
                ? existingAttachments
                : Option.some(existingAttachments),
            savedAttachments: existingAttachments,
          });
        }

        if (param.required) {
          return Effect.fail(
            TreeParamError.MissingRequired({ action, param: param.name, expected: "attachment" }),
          );
        }

        return Effect.succeed({
          value: param.hasDefault ? param.defaultValue : Option.none(),
        });
      }

      return Effect.succeed({
        value: param.required || param.hasDefault ? attachments : Option.some(attachments),
        savedAttachments: attachments.map(toSavedDraftAttachment),
      });
    }
    case "color": {
      const color = modalFields.getColor(param.name);

      if (Option.isNone(color) || color.value === null) {
        return param.required
          ? Effect.fail(
              TreeParamError.MissingRequired({ action, param: param.name, expected: "color" }),
            )
          : Effect.succeed({ value: param.hasDefault ? param.defaultValue : Option.none() });
      }

      return Effect.succeed({
        value: param.required || param.hasDefault ? color.value : Option.some(color.value),
      });
    }
    case "multiChoice": {
      const group = modalFields.getCheckboxGroup(param.name);
      const values = Option.getOrElse(group, () => [] as ReadonlyArray<string>);

      if (values.length === 0) {
        return param.required
          ? Effect.fail(
              TreeParamError.MissingRequired({
                action,
                param: param.name,
                expected: expectedLabelForParam(param),
              }),
            )
          : Effect.succeed({ value: param.hasDefault ? param.defaultValue : Option.none() });
      }

      return Effect.succeed({
        value: param.required || param.hasDefault ? values : Option.some(values),
      });
    }
  }
};

const extractModalBatch = (
  action: string,
  params: ReadonlyArray<AnyTreeParamDescriptor>,
  interaction: ModalSubmitInteraction,
  modalFields: ModalFields,
  existingAttachments: Readonly<Record<string, ReadonlyArray<SavedDraftAttachment>>> = {},
): Effect.Effect<ExtractedModalResult> =>
  Effect.gen(function* () {
    const values: Record<string, unknown> = {};
    const attachments: Record<string, ReadonlyArray<SavedDraftAttachment>> = {};
    let firstError: Option.Option<TreeParamError> = Option.none();

    for (const param of params) {
      const outcome = yield* Effect.result(
        extractSingleModalParam(
          action,
          param,
          interaction,
          modalFields,
          existingAttachments[param.name],
        ),
      );

      if (Result.isSuccess(outcome)) {
        values[param.name] = outcome.success.value;

        if (outcome.success.savedAttachments !== undefined) {
          attachments[param.name] = outcome.success.savedAttachments;
        }
      } else if (Option.isNone(firstError)) {
        firstError = Option.some(outcome.failure);
      }
    }

    return { values, attachments, firstError };
  });

const isParamSatisfied = (
  param: AnyTreeParamDescriptor,
  draft: CommandTreeDraftRecord,
): boolean => {
  if (!param.required) {
    return true;
  }

  if (param.kind === "attachment") {
    return (draft.attachments[param.name]?.length ?? 0) > 0;
  }

  const val = draft.fields[param.name];

  if (val === undefined) {
    return false;
  }

  return Option.isOption(val) ? Option.isSome(val) : true;
};

const buildWizardCardUi = (
  leaf: FlattenedLeaf,
  draft: CommandTreeDraftRecord,
  sectionButtonIds: ReadonlyArray<string>,
  submitCustomId: string,
  cancelCustomId: string,
  clearFileCustomIdFor: (paramName: string) => string,
  ephemeral: boolean,
  errorNotice: Option.Option<string>,
): UiNode => {
  const params = leaf.node.params;
  const pageCount = Math.ceil(params.length / MODAL_FIELD_LIMIT);
  const missingNames: Array<string> = [];

  const sectionButtons: Array<UiNode> = [];

  for (let page = 0; page < pageCount; page += 1) {
    const slice = params.slice(page * MODAL_FIELD_LIMIT, (page + 1) * MODAL_FIELD_LIMIT);
    const missingInPage = slice.filter((p) => !isParamSatisfied(p, draft));

    for (const m of missingInPage) {
      missingNames.push(m.name);
    }

    const start = page * MODAL_FIELD_LIMIT + 1;
    const end = page * MODAL_FIELD_LIMIT + slice.length;
    const label =
      missingInPage.length === 0
        ? `✓ ${String(start)}–${String(end)}`
        : `• ${String(start)}–${String(end)} (${String(missingInPage.length)} req)`;

    sectionButtons.push(
      Button({
        customId: CustomId.unsafeButton(sectionButtonIds[page] ?? ""),
        label,
        style: missingInPage.length === 0 ? "success" : "secondary",
      }),
    );
  }

  const cardChildren: Array<UiNode> = [
    TextDisplay({
      children: `**${leaf.path}** — ${leaf.node.description}`,
    }),
  ];

  if (Option.isSome(errorNotice)) {
    cardChildren.push(TextDisplay({ children: `⚠️ ${errorNotice.value}` }));
  }

  if (missingNames.length > 0) {
    cardChildren.push(TextDisplay({ children: `Missing required: ${missingNames.join(", ")}` }));
  }

  for (const param of params) {
    if (param.kind !== "attachment") {
      continue;
    }

    const saved = draft.attachments[param.name];

    if (saved !== undefined && saved.length > 0) {
      const names = saved.map((a) => a.filename).join(", ");

      cardChildren.push(
        Section({
          accessory: Button({
            customId: CustomId.unsafeButton(clearFileCustomIdFor(param.name)),
            label: "Clear file",
            style: "secondary",
          }),
          children: [TextDisplay({ children: `📎 **${param.name}**: ${names}` })],
        }),
      );
    }
  }

  cardChildren.push(ActionRow({ children: sectionButtons }));
  cardChildren.push(
    ActionRow({
      children: [
        Button({
          customId: CustomId.unsafeButton(submitCustomId),
          label: "Submit",
          style: "primary",
          disabled: missingNames.length > 0,
        }),
        Button({
          customId: CustomId.unsafeButton(cancelCustomId),
          label: "Cancel",
          style: "danger",
        }),
      ],
    }),
  );

  return Message({
    ephemeral,
    children: [Container({ children: cardChildren })],
  });
};

export const compileModalBranch = (
  rootName: string,
  branchPath: string,
  branch: AnyCommandTreeBranchNode,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>> = [],
): CompiledModalBranch => {
  const leaves = flattenBranchLeaves(branch, inheritedMiddleware);
  const leafByPath = new Map<string, FlattenedLeaf>(leaves.map((l) => [l.path, l]));
  const leafByIdx = new Map<number, FlattenedLeaf>(leaves.map((l) => [l.nodeIdx, l]));
  const hasWizardLeaf = leaves.some((l) => l.node.params.length > MODAL_FIELD_LIMIT);
  const needsDraftStore = hasWizardLeaf || branch.useDraftStore;

  const baseActionPath = `command-tree/${rootName}/${branchPath}`;

  const modalSubmitAction = Action.modal({
    id: `${baseActionPath}/modal`,
    ackPolicy: ((invocation: Invocation) => {
      if (Invocation.$is("ModalInvocation")(invocation)) {
        const parts = invocation.interaction.data.customId.split(":");
        const idx = Number(parts[2] ?? "-1");
        const leaf = leafByIdx.get(idx);

        if (leaf !== undefined) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }

      return Effect.succeed("Immediate" as const);
    }) as never,
    handler: ({ invocation, interaction, modalFields }) =>
      Effect.gen(function* () {
        const segments = interaction.data.customId.split(":");
        const nodeIdx = Number(segments[2] ?? "-1");
        const ownerB62 = segments[3] ?? "";
        const sharedRaw = segments.slice(4);

        yield* verifyOwner(invocation, ownerB62);

        const leaf = leafByIdx.get(nodeIdx);

        if (leaf === undefined) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: String(nodeIdx),
              validActions: leaves.map((l) => l.path),
            }),
            branch.onParamError,
            "initial",
          );
        }

        const extracted = yield* extractModalBatch(
          leaf.path,
          leaf.node.params,
          interaction,
          modalFields,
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

        const parentRecord = unpackCompactShared(branch.sharedOptions, sharedRaw);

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
    leaf: FlattenedLeaf,
    ownerB62: string,
    sharedValues: Readonly<Record<string, unknown>>,
  ): Effect.Effect<string, any> =>
    Effect.gen(function* () {
      const routeKey = yield* modalSubmitAction.routeKey;
      const packed = packCompactShared(branch.sharedOptions, sharedValues);
      const parts = ["c1", routeKey, String(leaf.nodeIdx), ownerB62, ...packed];

      return parts.join(":");
    });

  const wizardActions: Array<ActionRouteDefinition<any, any, any, any, any>> = [];

  const wizardSectionModalAction = needsDraftStore
    ? Action.modal({
        id: `${baseActionPath}/wiz-modal`,
        ackPolicy: "Immediate",
        handler: ({ invocation, interaction, modalFields }) =>
          Effect.gen(function* () {
            const segments = interaction.data.customId.split(":");
            const nodeIdx = Number(segments[2] ?? "-1");
            const ownerB62 = segments[3] ?? "";
            const wizardId = segments[4] ?? "";
            const page = Number(segments[5] ?? "0");

            const userId = yield* verifyOwner(invocation, ownerB62);
            const leaf = leafByIdx.get(nodeIdx);

            if (leaf === undefined) {
              return;
            }

            const store = yield* CommandTreeDraftStore;
            const key = makeDraftKey(Invocation.guildId(invocation), userId, wizardId);
            const maybeDraft = yield* store.get(key);

            if (Option.isNone(maybeDraft)) {
              return yield* dispatchParamError(
                TreeParamError.DraftExpired({ wizardId }),
                branch.onParamError,
                interaction.message !== undefined ? "update" : "initial",
              );
            }

            const draft = maybeDraft.value;
            const slice = leaf.node.params.slice(
              page * MODAL_FIELD_LIMIT,
              (page + 1) * MODAL_FIELD_LIMIT,
            );
            const extracted = yield* extractModalBatch(
              leaf.path,
              slice,
              interaction,
              modalFields,
              draft.attachments,
            );

            const updatedDraft: CommandTreeDraftRecord = {
              ...draft,
              fields: { ...draft.fields, ...extracted.values },
              attachments: { ...draft.attachments, ...extracted.attachments },
            };

            yield* store.set(key, updatedDraft, COMMAND_TREE_DRAFT_TTL_MS);

            const errorNotice = Option.map(extracted.firstError, formatTreeParamErrorMessage);
            const card = yield* buildWizardCardForDraft(leaf, updatedDraft, ownerB62, errorNotice);

            if (interaction.message !== undefined) {
              return yield* UpdateResponder.updateUi(card);
            }

            return yield* InitialResponder.replyUi(card);
          }),
      })
    : undefined;

  const wizardButtonAction = needsDraftStore
    ? Action.button({
        id: `${baseActionPath}/wiz-btn`,
        ackPolicy: ((invocation: Invocation) => {
          if (Invocation.$is("ComponentInvocation")(invocation)) {
            const parts = invocation.interaction.data.customId.split(":");
            const op = parts[5] ?? "";

            if (op === "open") {
              return Effect.succeed("Immediate" as const);
            }

            if (op === "submit") {
              const idx = Number(parts[2] ?? "-1");
              const leaf = leafByIdx.get(idx);

              if (leaf !== undefined) {
                return Effect.succeed(leaf.node.ackPolicy);
              }
            }
          }

          return Effect.succeed("Immediate" as const);
        }) as never,
        handler: ({ invocation, interaction }) =>
          Effect.gen(function* () {
            const parts = interaction.data.customId.split(":");
            const nodeIdx = Number(parts[2] ?? "-1");
            const ownerB62 = parts[3] ?? "";
            const wizardId = parts[4] ?? "";
            const op = parts[5] ?? "";
            const arg = parts[6] ?? "";

            const userId = yield* verifyOwner(invocation, ownerB62);
            const leaf = leafByIdx.get(nodeIdx);

            if (leaf === undefined) {
              return;
            }

            const store = yield* CommandTreeDraftStore;
            const key = makeDraftKey(Invocation.guildId(invocation), userId, wizardId);

            if (op === "cancel") {
              yield* store.delete(key);

              return yield* UpdateResponder.updateUi(
                Message({
                  ephemeral: branch.ephemeral,
                  children: [TextDisplay({ children: `Cancelled \`${leaf.path}\`.` })],
                }),
              );
            }

            if (op === "submit") {
              const claimed =
                store.claim !== undefined
                  ? yield* store.claim(key)
                  : yield* Effect.gen(function* () {
                      const existing = yield* store.get(key);

                      if (Option.isNone(existing) || existing.value.status !== "editing") {
                        return Option.none<CommandTreeDraftRecord>();
                      }

                      yield* store.delete(key);

                      return existing;
                    });

              if (Option.isNone(claimed) || claimed.value.ownerId !== userId) {
                return yield* dispatchParamError(
                  TreeParamError.DraftExpired({ wizardId }),
                  branch.onParamError,
                  "initial",
                );
              }

              const finalParams: Record<string, unknown> = { ...claimed.value.fields };

              for (const param of leaf.node.params) {
                if (finalParams[param.name] === undefined) {
                  finalParams[param.name] = param.hasDefault ? param.defaultValue : Option.none();
                }
              }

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
            }

            const maybeDraft = yield* store.get(key);

            if (Option.isNone(maybeDraft) || maybeDraft.value.ownerId !== userId) {
              return yield* dispatchParamError(
                TreeParamError.DraftExpired({ wizardId }),
                branch.onParamError,
                "update",
              );
            }

            const draft = maybeDraft.value;

            if (op === "clear") {
              const nextAttachments = { ...draft.attachments };
              delete nextAttachments[arg];
              const nextFields = { ...draft.fields };
              delete nextFields[arg];

              const updatedDraft: CommandTreeDraftRecord = {
                ...draft,
                fields: nextFields,
                attachments: nextAttachments,
              };

              yield* store.set(key, updatedDraft, COMMAND_TREE_DRAFT_TTL_MS);

              const card = yield* buildWizardCardForDraft(
                leaf,
                updatedDraft,
                ownerB62,
                Option.none(),
              );

              return yield* UpdateResponder.updateUi(card);
            }

            if (op === "open" && wizardSectionModalAction !== undefined) {
              const page = Number(arg);
              const slice = leaf.node.params.slice(
                page * MODAL_FIELD_LIMIT,
                (page + 1) * MODAL_FIELD_LIMIT,
              );
              const modalRouteKey = yield* wizardSectionModalAction.routeKey;
              const customId = [
                "c1",
                modalRouteKey,
                String(leaf.nodeIdx),
                ownerB62,
                wizardId,
                String(page),
              ].join(":");

              const modalUi = buildModalUiForParams(
                customId,
                `${leaf.path} (${String(page + 1)})`,
                slice,
                draft.fields,
                draft.attachments,
              );

              return yield* InitialResponder.modalUi(modalUi);
            }
          }),
      })
    : undefined;

  const buildWizardCardForDraft = (
    leaf: FlattenedLeaf,
    draft: CommandTreeDraftRecord,
    ownerB62: string,
    errorNotice: Option.Option<string>,
  ): Effect.Effect<UiNode, any> =>
    Effect.gen(function* () {
      const btnKey = wizardButtonAction !== undefined ? yield* wizardButtonAction.routeKey : "";
      const pageCount = Math.ceil(leaf.node.params.length / MODAL_FIELD_LIMIT);
      const sectionIds: Array<string> = [];

      for (let p = 0; p < pageCount; p += 1) {
        sectionIds.push(
          ["c1", btnKey, String(leaf.nodeIdx), ownerB62, draft.wizardId, "open", String(p)].join(
            ":",
          ),
        );
      }

      const submitId = [
        "c1",
        btnKey,
        String(leaf.nodeIdx),
        ownerB62,
        draft.wizardId,
        "submit",
      ].join(":");
      const cancelId = [
        "c1",
        btnKey,
        String(leaf.nodeIdx),
        ownerB62,
        draft.wizardId,
        "cancel",
      ].join(":");

      return buildWizardCardUi(
        leaf,
        draft,
        sectionIds,
        submitId,
        cancelId,
        (paramName) =>
          ["c1", btnKey, String(leaf.nodeIdx), ownerB62, draft.wizardId, "clear", paramName].join(
            ":",
          ),
        branch.ephemeral,
        errorNotice,
      );
    });

  if (wizardSectionModalAction !== undefined) {
    wizardActions.push(
      wizardSectionModalAction as unknown as ActionRouteDefinition<any, any, any, any, any>,
    );
  }

  if (wizardButtonAction !== undefined) {
    wizardActions.push(
      wizardButtonAction as unknown as ActionRouteDefinition<any, any, any, any, any>,
    );
  }

  const selectAction = Action.select({
    kind: "string",
    id: `${baseActionPath}/select`,
    ackPolicy: ((invocation: Invocation) => {
      if (
        Invocation.$is("ComponentInvocation")(invocation) &&
        invocation.interaction.data.componentType === 3
      ) {
        const first = invocation.interaction.data.values[0];

        if (first !== undefined) {
          const leaf = leafByIdx.get(Number(first));

          if (leaf !== undefined) {
            if (leaf.node.params.length === 0) {
              return Effect.succeed(leaf.node.ackPolicy);
            }

            return Effect.succeed("Immediate" as const);
          }
        }
      }

      return Effect.succeed("Immediate" as const);
    }) as never,
    handler: (({ invocation, interaction, values }: any) =>
      Effect.gen(function* () {
        const parts = interaction.data.customId.split(":");
        const ownerB62 = parts[3] ?? "";
        const sharedRaw = parts.slice(4);

        const userId = yield* verifyOwner(invocation, ownerB62);
        const selectedRaw = values[0];
        const leaf = selectedRaw !== undefined ? leafByIdx.get(Number(selectedRaw)) : undefined;

        if (leaf === undefined) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: selectedRaw !== undefined ? String(selectedRaw) : "",
              validActions: leaves.map((l) => l.path),
            }),
            branch.onParamError,
            "initial",
          );
        }

        const parentRecord = unpackCompactShared(branch.sharedOptions, sharedRaw);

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
          const modalId = yield* makeModalCustomId(leaf, ownerB62, parentRecord);
          const modalUi = buildModalUiForParams(modalId, leaf.path, leaf.node.params);

          return yield* InitialResponder.modalUi(modalUi);
        }

        const store = yield* CommandTreeDraftStore;
        const wizardId = makeWizardId();
        const key = makeDraftKey(Invocation.guildId(invocation), userId, wizardId);
        const draft: CommandTreeDraftRecord = {
          wizardId,
          ownerId: userId,
          status: "editing",
          leafPath: leaf.path,
          sharedValues: parentRecord,
          fields: {},
          attachments: {},
        };

        yield* store.set(key, draft, COMMAND_TREE_DRAFT_TTL_MS);

        const card = yield* buildWizardCardForDraft(leaf, draft, ownerB62, Option.none());

        return yield* UpdateResponder.updateUi(card);
      })) as never,
  });

  const renderMenuForSlash = (
    invocation: Invocation,
    visibleLeaves: ReadonlyArray<FlattenedLeaf>,
    sharedValues: Readonly<Record<string, unknown>>,
  ): Effect.Effect<UiNode, any> =>
    Effect.gen(function* () {
      const selectKey = yield* selectAction.routeKey;
      const ownerB62 = encodeOwnerB62(invocation);
      const packed = packCompactShared(branch.sharedOptions, sharedValues);
      const selectCustomId = ["c1", selectKey, "0", ownerB62, ...packed].join(":");

      const selectUi = ActionRow({
        children: [
          StringSelect({
            customId: CustomId.unsafeSelect<"string">(selectCustomId),
            placeholder: `Select ${branch.name} action...`,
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
      description: "Optional action fast-path",
      required: false,
      autocomplete: true,
    });
  }

  const slashSubcommand = Command.subcommand({
    name: branch.name as SlashCommandName,
    description: branch.description as CommandDescription,
    options: optionsRecord as never,
    ...(branch.fastPath
      ? {
          autocomplete: {
            action: ({ invocation, focused }: { invocation: Invocation; focused: string }) =>
              Effect.gen(function* () {
                const query = String(focused ?? "")
                  .trim()
                  .toLowerCase();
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
              }),
          } as never,
        }
      : {}),
    ackPolicy: ((invocation: Invocation) => {
      if (branch.fastPath && invocation._tag === "SlashInvocation") {
        const rawAction = HashMap.get(invocation.options, "action");

        if (Option.isSome(rawAction) && rawAction.value._tag === "String") {
          const leaf = leafByPath.get(rawAction.value.value.trim());

          if (leaf !== undefined) {
            if (leaf.node.params.length === 0) {
              return Effect.succeed(leaf.node.ackPolicy);
            }

            return Effect.succeed("Immediate" as const);
          }
        }
      }

      return Effect.succeed("Immediate" as const);
    }) as never,
    handler: (({ invocation, options }: any) =>
      Effect.gen(function* () {
        const rawOptions = options as Readonly<Record<string, unknown>>;
        const sharedValues = extractSharedValuesFromSlash(branch.sharedOptions, rawOptions);

        const rawAction = branch.fastPath ? rawOptions["action"] : undefined;
        const fastAction = Option.isOption(rawAction)
          ? Option.isSome(rawAction) && Predicate.isString(rawAction.value)
            ? rawAction.value.trim()
            : undefined
          : Predicate.isString(rawAction)
            ? rawAction.trim()
            : undefined;

        if (fastAction !== undefined && fastAction.length > 0) {
          const leaf = leafByPath.get(fastAction);

          if (leaf === undefined) {
            return yield* dispatchParamError(
              TreeParamError.UnknownAction({
                input: fastAction,
                validActions: leaves.map((l) => l.path),
              }),
              branch.onParamError,
              "initial",
            );
          }

          if (leaf.node.params.length === 0) {
            return yield* executeLeafWithMiddleware(
              invocation,
              leaf.middleware,
              leaf.node.handler({
                invocation,
                parent: sharedValues,
                params: {},
              }),
              true,
            );
          }

          if (leaf.node.params.length <= MODAL_FIELD_LIMIT) {
            const ownerB62 = encodeOwnerB62(invocation);
            const modalId = yield* makeModalCustomId(leaf, ownerB62, sharedValues);
            const modalUi = buildModalUiForParams(modalId, leaf.path, leaf.node.params);

            return yield* executeLeafWithMiddleware(
              invocation,
              leaf.middleware,
              InitialResponder.modalUi(modalUi),
              true,
            );
          }

          const userId = Invocation.userId(invocation);

          if (Option.isNone(userId)) {
            return yield* Guards.deny(
              "NOT_INVOKER",
              "Only the user who opened this menu can interact with it.",
            );
          }

          const store = yield* CommandTreeDraftStore;
          const wizardId = makeWizardId();
          const key = makeDraftKey(Invocation.guildId(invocation), userId.value, wizardId);
          const draft: CommandTreeDraftRecord = {
            wizardId,
            ownerId: userId.value,
            status: "editing",
            leafPath: leaf.path,
            sharedValues,
            fields: {},
            attachments: {},
          };

          yield* store.set(key, draft, COMMAND_TREE_DRAFT_TTL_MS);

          const ownerB62 = encodeOwnerB62(invocation);
          const card = yield* buildWizardCardForDraft(leaf, draft, ownerB62, Option.none());

          return yield* InitialResponder.replyUi(card);
        }

        const visibleLeaves: Array<FlattenedLeaf> = [];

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
      })) as never,
  }) as unknown as LeafCommandRouteDefinition<any, any, any, any>;

  return {
    subcommand: slashSubcommand,
    actions: [
      selectAction as unknown as ActionRouteDefinition<any, any, any, any, any>,
      modalSubmitAction as unknown as ActionRouteDefinition<any, any, any, any, any>,
      ...wizardActions,
    ],
  };
};
