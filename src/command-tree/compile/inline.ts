import { Array as Arr, Effect, HashMap, Option, Predicate, Result } from "effect";
import type { ApplicationCommandOptionChoice } from "effecord/model/interaction";
import { buildDynamicSubcommandRoute } from "#bot/command";
import type { LeafCommandRouteDefinition } from "#bot/command/types";
import type { Invocation } from "#bot/invocation";
import type { AnyMiddleware } from "#bot/middleware";
import {
  CommandOption,
  type AnyCommandOptionDescriptor,
  type CommandOptionsSchema,
  type InferAutocompleteOptions,
  type InferCommandOptions,
} from "#bot/options";
import type { AllResponders } from "#bot/primitives";
import type { DraftFieldValue } from "#command-tree/draft/index";
import { toDefaultDraftValue } from "#command-tree/draft/index";
import {
  type AnyTreeParamDescriptor,
  TreeParamError,
  decodeInlineParamValue,
  expectedLabelForParam,
} from "#command-tree/params/index";
import {
  type FlattenedLeaf,
  MAX_AUTOCOMPLETE_CHOICES,
  MAX_AUTOCOMPLETE_LENGTH,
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
import type { AnyCommandTreeBranchNode } from "#command-tree/types";

const isSentinel = (raw: string): boolean => raw === SENTINEL_HINT || raw === SENTINEL_UNUSED;

const buildActionChoices = <E, R, AckR, AutoR>(
  leaves: ReadonlyArray<FlattenedLeaf<E, R, AckR, AutoR>>,
  focused: string,
): ReadonlyArray<ApplicationCommandOptionChoice> => {
  const query = focused.trim().toLowerCase();

  return leaves
    .filter((leaf) => query.length === 0 || leaf.path.toLowerCase().includes(query))
    .slice(0, MAX_AUTOCOMPLETE_CHOICES)
    .map((leaf) => truncateChoice(truncateTailPreserving(leaf.path, 100), leaf.path));
};

const buildEmptyParamAutocomplete = (
  param: AnyTreeParamDescriptor,
): ReadonlyArray<ApplicationCommandOptionChoice> => {
  switch (param.kind) {
    case "boolean":
      return [truncateChoice("true", "true"), truncateChoice("false", "false")];
    case "choices":
      return param.choices
        .slice(0, MAX_AUTOCOMPLETE_CHOICES)
        .map((c) => truncateChoice(c.name, c.value));
    case "string":
    case "integer":
    case "number":
    case "user":
    case "role":
    case "channel":
    case "mentionable":
    case "attachment":
    case "color":
    case "multiChoice": {
      const reqLabel = param.required ? "required" : "optional";
      const expected = expectedLabelForParam(param);

      return [truncateChoice(`${param.name} (${reqLabel}, ${expected})`, SENTINEL_HINT)];
    }
  }
};

const buildTypedParamAutocomplete = (
  leafPath: string,
  param: AnyTreeParamDescriptor,
  focusedValue: string,
  trimmed: string,
): Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>> =>
  Effect.gen(function* () {
    switch (param.kind) {
      case "choices": {
        const lower = trimmed.toLowerCase();

        const matched = param.choices
          .filter(
            (c) => c.name.toLowerCase().includes(lower) || c.value.toLowerCase().includes(lower),
          )
          .slice(0, MAX_AUTOCOMPLETE_CHOICES)
          .map((c) => truncateChoice(c.name, c.value));

        if (matched.length > 0) {
          return matched;
        }

        break;
      }

      case "boolean":
      case "string":
      case "integer":
      case "number":
      case "user":
      case "role":
      case "channel":
      case "mentionable":
      case "attachment":
      case "color":
      case "multiChoice":
        break;
    }

    const decoded = yield* Effect.result(decodeInlineParamValue(leafPath, param, focusedValue));

    if (Result.isSuccess(decoded)) {
      return [truncateChoice(`${param.name}: ${focusedValue}`, focusedValue)];
    }

    const reason = formatTreeParamErrorMessage(decoded.failure);

    return [truncateChoice(`Invalid — ${param.name}: ${reason}`, focusedValue)];
  });

const buildParamAutocomplete = <E, R, AckR, AutoR>(
  paramIndex: number,
  leafByPath: HashMap.HashMap<string, FlattenedLeaf<E, R, AckR, AutoR>>,
  focusedValue: string,
  selectedAction: Option.Option<string>,
): Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>> => {
  const trimmedAction = Option.map(selectedAction, (value) => value.trim()).pipe(
    Option.filter((value) => value.length > 0),
  );

  if (Option.isNone(trimmedAction)) {
    return Effect.succeed([truncateChoice("Select an action first", SENTINEL_HINT)]);
  }

  const leafOpt = HashMap.get(leafByPath, trimmedAction.value);

  if (Option.isNone(leafOpt)) {
    return Effect.succeed([truncateChoice("Select a valid action first", SENTINEL_HINT)]);
  }

  const leaf = leafOpt.value;
  const paramOpt = Arr.get(leaf.node.params, paramIndex);

  if (Option.isNone(paramOpt)) {
    return Effect.succeed([
      truncateChoice(`(${leaf.path} takes no more parameters)`, SENTINEL_UNUSED),
    ]);
  }

  const param = paramOpt.value;
  const trimmed = focusedValue.trim();

  if (trimmed.length === 0) {
    return Effect.succeed(buildEmptyParamAutocomplete(param));
  }

  return buildTypedParamAutocomplete(leaf.path, param, focusedValue, trimmed);
};

const readOptionalString = (
  value: InferCommandOptions<CommandOptionsSchema>[string] | undefined,
): Option.Option<string> => {
  if (Option.isOption(value)) {
    return Option.isSome(value) && Predicate.isString(value.value)
      ? Option.some(value.value)
      : Option.none();
  }

  return Predicate.isString(value) ? Option.some(value) : Option.none();
};

export const compileInlineBranch = <E, R, AckR, AutoR>(
  branch: AnyCommandTreeBranchNode<E, R, AckR, AutoR>,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>> = [],
): LeafCommandRouteDefinition<E, Exclude<R, AllResponders>, AckR, AutoR> => {
  const mode = branch.paramMode === "autocomplete" ? "autocomplete" : "positional";
  const leaves = flattenBranchLeaves(branch, inheritedMiddleware);

  for (const leaf of leaves) {
    if (leaf.path.length > MAX_AUTOCOMPLETE_LENGTH) {
      throw new Error(
        `CommandTree inline branch "${branch.name}" leaf path "${leaf.path}" exceeds Discord's ${String(MAX_AUTOCOMPLETE_LENGTH)}-character choice value limit.`,
      );
    }
  }

  const leafByPath = HashMap.fromIterable(leaves.map((leaf) => [leaf.path, leaf] as const));

  const maxParams = leaves.reduce((max, leaf) => Math.max(max, leaf.node.params.length), 0);

  const totalOptions = branch.sharedOptions.length + 1 + maxParams;

  if (totalOptions > 25) {
    throw new Error(
      `CommandTree inline branch "${branch.name}" requires ${String(totalOptions)} slash options (${String(branch.sharedOptions.length)} shared + 1 action + ${String(maxParams)} params), exceeding Discord's 25-option cap.`,
    );
  }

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

    if (mode === "autocomplete") {
      optionsRecord[slotName] = CommandOption.string({
        description: `Parameter ${String(i + 1)}`,
        required: false,
        autocomplete: true,
      });
    } else {
      optionsRecord[slotName] = CommandOption.string({
        description: `Parameter ${String(i + 1)}`,
        required: false,
      });
    }
  }

  const autocompleteHandlers: Record<
    string,
    (ctx: {
      readonly focused: string | number;
      readonly options: InferAutocompleteOptions<CommandOptionsSchema>;
    }) => Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>, E, AutoR>
  > = {};

  if (useActionAutocomplete) {
    autocompleteHandlers["action"] = ({ focused }) =>
      Effect.succeed(buildActionChoices(leaves, String(focused)));
  }

  if (mode === "autocomplete") {
    for (let i = 0; i < maxParams; i += 1) {
      const slotName = `param${String(i + 1)}`;

      autocompleteHandlers[slotName] = ({ focused, options }) =>
        buildParamAutocomplete(
          i,
          leafByPath,
          String(focused),
          readOptionalString(options["action"]),
        );
    }
  }

  const resolveLeafPolicy = (invocation: Invocation) => {
    if (Predicate.isTagged(invocation, "SlashInvocation")) {
      const rawAction = HashMap.get(invocation.options, "action");

      if (Option.isSome(rawAction) && Predicate.isTagged(rawAction.value, "String")) {
        const leafOpt = HashMap.get(leafByPath, rawAction.value.value.trim());

        if (Option.isSome(leafOpt)) {
          return Effect.succeed(leafOpt.value.node.ackPolicy);
        }
      }
    }

    return Effect.succeed("Immediate" as const);
  };

  const hasAutocomplete = Object.keys(autocompleteHandlers).length > 0;

  const routeConfig = {
    name: branch.name,
    description: branch.description,
    options: optionsRecord,
    resolveAckPolicy: resolveLeafPolicy,
    handler: ({
      invocation,
      options,
    }: {
      readonly invocation: Invocation;
      readonly options: InferCommandOptions<CommandOptionsSchema>;
    }) =>
      Effect.gen(function* () {
        const actionInput = Option.getOrElse(
          readOptionalString(options["action"]),
          () => "",
        ).trim();

        const leafOpt = HashMap.get(leafByPath, actionInput);

        if (Option.isNone(leafOpt)) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: actionInput,
              validActions: leaves.map((l) => l.path),
            }),
            branch.onParamError,
            "initial",
          );
        }

        const leaf = leafOpt.value;

        const errorMode =
          leaf.node.ackPolicy === "Defer" || leaf.node.ackPolicy === "DeferEphemeral"
            ? "deferred"
            : "initial";

        const decodedParams: Record<string, DraftFieldValue> = {};

        for (const [i, descriptor] of leaf.node.params.entries()) {
          const rawOpt = readOptionalString(options[`param${String(i + 1)}`]).pipe(
            Option.filter((raw) => raw.trim().length > 0 && !isSentinel(raw)),
          );

          if (Option.isNone(rawOpt)) {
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
              ? toDefaultDraftValue(descriptor)
              : Option.none();
            continue;
          }

          const decoded = yield* Effect.result(
            decodeInlineParamValue(leaf.path, descriptor, rawOpt.value),
          );

          if (Result.isFailure(decoded)) {
            return yield* dispatchParamError(decoded.failure, branch.onParamError, errorMode);
          }

          decodedParams[descriptor.name] =
            descriptor.required || descriptor.hasDefault
              ? decoded.success
              : Option.some(decoded.success);
        }

        const parentRecord = extractSharedValuesFromSlash(branch.sharedOptions, options);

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
      }),
  };

  if (hasAutocomplete) {
    return buildDynamicSubcommandRoute<E, R | AllResponders, AckR, AutoR>({
      ...routeConfig,
      autocomplete: autocompleteHandlers,
    });
  }

  return buildDynamicSubcommandRoute<E, R | AllResponders, AckR, AutoR>(routeConfig);
};
