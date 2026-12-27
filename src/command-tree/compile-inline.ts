import { Effect, HashMap, Option, Predicate, Result } from "effect";
import type { ApplicationCommandOptionChoice } from "effecord/model/interaction";
import { Command } from "#bot/command";
import type { LeafCommandRouteDefinition } from "#bot/command/types";
import { CommandOption, type AnyCommandOptionDescriptor } from "#bot/options";
import type { Invocation } from "#bot/invocation";
import type { CommandDescription, SlashCommandName } from "#bot/metadata";
import type { AnyMiddleware } from "#bot/middleware";
import {
  type AnyTreeParamDescriptor,
  TreeParamError,
  decodeInlineParamValue,
  expectedLabelForParam,
} from "./params.ts";
import {
  type FlattenedLeaf,
  MAX_AUTOCOMPLETE_CHOICES,
  SENTINEL_HINT,
  SENTINEL_UNUSED,
  dispatchParamError,
  executeLeafWithMiddleware,
  extractSharedValuesFromSlash,
  flattenBranchLeaves,
  formatTreeParamErrorMessage,
  toCommandOptionDescriptor,
  truncateChoice,
  truncateTailPreserving,
} from "./shared.ts";
import type { AnyCommandTreeBranchNode } from "./types.ts";

const isSentinel = (raw: string): boolean => raw === SENTINEL_HINT || raw === SENTINEL_UNUSED;

const buildActionChoices = (
  leaves: ReadonlyArray<FlattenedLeaf>,
  focused: string,
): ReadonlyArray<ApplicationCommandOptionChoice> => {
  const query = focused.trim().toLowerCase();

  return leaves
    .filter((leaf) => query.length === 0 || leaf.path.toLowerCase().includes(query))
    .slice(0, MAX_AUTOCOMPLETE_CHOICES)
    .map((leaf) => truncateChoice(truncateTailPreserving(leaf.path, 100), leaf.path));
};

const buildParamAutocomplete = (
  paramIndex: number,
  leafByPath: ReadonlyMap<string, FlattenedLeaf>,
  focusedValue: string,
  selectedAction: Option.Option<string>,
): Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>> =>
  Effect.gen(function* () {
    if (Option.isNone(selectedAction) || selectedAction.value.trim().length === 0) {
      return [truncateChoice("Select an action first", SENTINEL_HINT)];
    }

    const leaf = leafByPath.get(selectedAction.value.trim());

    if (leaf === undefined) {
      return [truncateChoice("Select a valid action first", SENTINEL_HINT)];
    }

    const param: AnyTreeParamDescriptor | undefined = leaf.node.params[paramIndex];

    if (param === undefined) {
      return [truncateChoice(`(${leaf.path} takes no more parameters)`, SENTINEL_UNUSED)];
    }

    const trimmed = focusedValue.trim();

    if (trimmed.length === 0) {
      if (param.kind === "boolean") {
        return [truncateChoice("true", "true"), truncateChoice("false", "false")];
      }

      if (param.kind === "choices") {
        return (param.choices ?? [])
          .slice(0, MAX_AUTOCOMPLETE_CHOICES)
          .map((c) => truncateChoice(c.name, c.value));
      }

      const reqLabel = param.required ? "required" : "optional";
      const expected = expectedLabelForParam(param);

      return [truncateChoice(`↳ ${param.name} (${reqLabel} · ${expected})`, SENTINEL_HINT)];
    }

    if (param.kind === "choices") {
      const lower = trimmed.toLowerCase();
      const matched = (param.choices ?? [])
        .filter(
          (c) => c.name.toLowerCase().includes(lower) || c.value.toLowerCase().includes(lower),
        )
        .slice(0, MAX_AUTOCOMPLETE_CHOICES)
        .map((c) => truncateChoice(c.name, c.value));

      if (matched.length > 0) {
        return matched;
      }
    }

    const decoded = yield* Effect.result(decodeInlineParamValue(leaf.path, param, focusedValue));

    if (Result.isSuccess(decoded)) {
      return [truncateChoice(`✓ ${param.name}: ${focusedValue}`, focusedValue)];
    }

    const reason = formatTreeParamErrorMessage(decoded.failure);

    return [truncateChoice(`✗ ${param.name}: ${reason}`, focusedValue)];
  });

export const compileInlineBranch = (
  branch: AnyCommandTreeBranchNode,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>> = [],
): LeafCommandRouteDefinition<any, any, any, any> => {
  const mode = branch.paramMode === "autocomplete" ? "autocomplete" : "positional";
  const leaves = flattenBranchLeaves(branch, inheritedMiddleware);
  const leafByPath = new Map<string, FlattenedLeaf>(leaves.map((leaf) => [leaf.path, leaf]));
  const maxParams = leaves.reduce((max, leaf) => Math.max(max, leaf.node.params.length), 0);

  const optionsRecord: Record<string, AnyCommandOptionDescriptor> = {};

  for (const shared of branch.sharedOptions) {
    optionsRecord[shared.name] = toCommandOptionDescriptor(shared);
  }

  const useActionAutocomplete = mode === "autocomplete" || leaves.length > 25;

  optionsRecord["action"] = useActionAutocomplete
    ? CommandOption.string({
        description: "Action to run",
        required: true,
        autocomplete: true,
      })
    : CommandOption.string({
        description: "Action to run",
        required: true,
        choices: leaves.map((leaf) => ({
          name: truncateTailPreserving(leaf.path, 100),
          value: leaf.path,
        })),
      });

  for (let i = 0; i < maxParams; i += 1) {
    const slotName = `param${String(i + 1)}`;

    optionsRecord[slotName] = CommandOption.string({
      description: `Parameter ${String(i + 1)}`,
      required: false,
      ...(mode === "autocomplete" ? { autocomplete: true as const } : {}),
    });
  }

  const autocompleteHandlers: Record<
    string,
    (ctx: {
      readonly focused: string;
      readonly options: Readonly<Record<string, unknown>>;
    }) => Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>>
  > = {};

  if (useActionAutocomplete) {
    autocompleteHandlers["action"] = ({ focused }) =>
      Effect.succeed(buildActionChoices(leaves, String(focused ?? "")));
  }

  if (mode === "autocomplete") {
    for (let i = 0; i < maxParams; i += 1) {
      const slotName = `param${String(i + 1)}`;

      autocompleteHandlers[slotName] = ({ focused, options }) => {
        const rawAction = options["action"];
        const selectedAction = Option.isOption(rawAction)
          ? Option.filter(rawAction, Predicate.isString)
          : Predicate.isString(rawAction)
            ? Option.some(rawAction)
            : Option.none<string>();

        return buildParamAutocomplete(i, leafByPath, String(focused ?? ""), selectedAction);
      };
    }
  }

  const resolveLeafPolicy = (invocation: Invocation) => {
    if (invocation._tag === "SlashInvocation") {
      const rawAction = HashMap.get(invocation.options, "action");

      if (Option.isSome(rawAction) && rawAction.value._tag === "String") {
        const leaf = leafByPath.get(rawAction.value.value.trim());

        if (leaf !== undefined) {
          return Effect.succeed(leaf.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate" as const);
  };

  return Command.subcommand({
    name: branch.name as SlashCommandName,
    description: branch.description as CommandDescription,
    options: optionsRecord as never,
    ...(Object.keys(autocompleteHandlers).length > 0
      ? { autocomplete: autocompleteHandlers as never }
      : {}),
    ackPolicy: resolveLeafPolicy as never,
    handler: (({
      invocation,
      options,
    }: {
      readonly invocation: Invocation;
      readonly options: Readonly<Record<string, unknown>>;
    }) =>
      Effect.gen(function* () {
        const rawOptions = options as Readonly<Record<string, unknown>>;
        const actionInput = String(rawOptions["action"] ?? "").trim();
        const leaf = leafByPath.get(actionInput);

        if (leaf === undefined) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: actionInput,
              validActions: leaves.map((l) => l.path),
            }),
            branch.onParamError,
            "initial",
          );
        }

        const errorMode =
          leaf.node.ackPolicy === "Defer" || leaf.node.ackPolicy === "DeferEphemeral"
            ? "deferred"
            : "initial";

        const decodedParams: Record<string, unknown> = {};

        for (let i = 0; i < leaf.node.params.length; i += 1) {
          const descriptor = leaf.node.params[i];

          if (descriptor === undefined) {
            continue;
          }

          const rawSlot = rawOptions[`param${String(i + 1)}`];
          const rawString = Option.isOption(rawSlot)
            ? Option.isSome(rawSlot) && Predicate.isString(rawSlot.value)
              ? rawSlot.value
              : undefined
            : Predicate.isString(rawSlot)
              ? rawSlot
              : undefined;

          if (rawString === undefined || rawString.trim().length === 0 || isSentinel(rawString)) {
            if (descriptor.required) {
              return yield* dispatchParamError(
                TreeParamError.MissingRequired({
                  action: leaf.path,
                  param: descriptor.name,
                  expected: expectedLabelForParam(descriptor),
                }),
                branch.onParamError,
                errorMode,
              );
            }

            decodedParams[descriptor.name] = descriptor.hasDefault
              ? descriptor.defaultValue
              : Option.none();
            continue;
          }

          const decoded = yield* Effect.result(
            decodeInlineParamValue(leaf.path, descriptor, rawString),
          );

          if (Result.isFailure(decoded)) {
            return yield* dispatchParamError(decoded.failure, branch.onParamError, errorMode);
          }

          decodedParams[descriptor.name] =
            descriptor.required || descriptor.hasDefault
              ? decoded.success
              : Option.some(decoded.success);
        }

        const parentRecord = extractSharedValuesFromSlash(branch.sharedOptions, rawOptions);

        return yield* executeLeafWithMiddleware(
          invocation,
          leaf.middleware,
          leaf.node.handler({
            invocation,
            parent: parentRecord,
            params: decodedParams,
          }),
          true,
        );
      })) as never,
  }) as unknown as LeafCommandRouteDefinition<any, any, any, any>;
};
