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

interface PrecompiledActionEntry {
  readonly pathLower: string;
  readonly choice: ApplicationCommandOptionChoice;
}

interface PrecompiledChoiceEntry {
  readonly nameLower: string;
  readonly valueLower: string;
  readonly choice: ApplicationCommandOptionChoice;
}

interface CompiledInlineParam {
  readonly descriptor: AnyTreeParamDescriptor;
  readonly slotName: string;
  readonly expectedLabel: string;
  readonly emptyChoices: ReadonlyArray<ApplicationCommandOptionChoice>;
  readonly searchChoices: Option.Option<ReadonlyArray<PrecompiledChoiceEntry>>;
}

interface CompiledInlineLeaf<E, R, AckR, AutoR> {
  readonly leaf: FlattenedLeaf<E, R, AckR, AutoR>;
  readonly errorMode: "initial" | "deferred";
  readonly unusedParamChoices: ReadonlyArray<ApplicationCommandOptionChoice>;
  readonly params: ReadonlyArray<CompiledInlineParam>;
}

const SELECT_ACTION_FIRST_CHOICES: ReadonlyArray<ApplicationCommandOptionChoice> = [
  truncateChoice("Select an action first", SENTINEL_HINT),
];

const SELECT_VALID_ACTION_FIRST_CHOICES: ReadonlyArray<ApplicationCommandOptionChoice> = [
  truncateChoice("Select a valid action first", SENTINEL_HINT),
];

const BOOLEAN_AUTOCOMPLETE_CHOICES: ReadonlyArray<ApplicationCommandOptionChoice> = [
  truncateChoice("true", "true"),
  truncateChoice("false", "false"),
];

const isSentinel = (raw: string): boolean => raw === SENTINEL_HINT || raw === SENTINEL_UNUSED;

const precompileEmptyParamAutocomplete = (
  param: AnyTreeParamDescriptor,
  expectedLabel: string,
): ReadonlyArray<ApplicationCommandOptionChoice> => {
  switch (param.kind) {
    case "boolean":
      return BOOLEAN_AUTOCOMPLETE_CHOICES;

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

      return [truncateChoice(`${param.name} (${reqLabel}, ${expectedLabel})`, SENTINEL_HINT)];
    }
  }
};

const precompileChoiceSearchEntries = (
  param: AnyTreeParamDescriptor,
): Option.Option<ReadonlyArray<PrecompiledChoiceEntry>> => {
  switch (param.kind) {
    case "choices":
      return Option.some(
        param.choices.map((c) => ({
          nameLower: c.name.toLowerCase(),
          valueLower: c.value.toLowerCase(),
          choice: truncateChoice(c.name, c.value),
        })),
      );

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
      return Option.none();
  }
};

const precompileInlineLeaf = <E, R, AckR, AutoR>(
  leaf: FlattenedLeaf<E, R, AckR, AutoR>,
): CompiledInlineLeaf<E, R, AckR, AutoR> => ({
  leaf,
  errorMode:
    leaf.node.ackPolicy === "Defer" || leaf.node.ackPolicy === "DeferEphemeral"
      ? "deferred"
      : "initial",
  unusedParamChoices: [truncateChoice(`(${leaf.path} takes no more parameters)`, SENTINEL_UNUSED)],
  params: leaf.node.params.map((descriptor, i) => {
    const expectedLabel = expectedLabelForParam(descriptor);

    return {
      descriptor,
      slotName: `param${String(i + 1)}`,
      expectedLabel,
      emptyChoices: precompileEmptyParamAutocomplete(descriptor, expectedLabel),
      searchChoices: precompileChoiceSearchEntries(descriptor),
    };
  }),
});

const filterActionChoices = (
  entries: ReadonlyArray<PrecompiledActionEntry>,
  defaultChoices: ReadonlyArray<ApplicationCommandOptionChoice>,
  focused: string,
): ReadonlyArray<ApplicationCommandOptionChoice> => {
  const query = focused.trim().toLowerCase();

  if (query.length === 0) {
    return defaultChoices;
  }

  return entries
    .filter((entry) => entry.pathLower.includes(query))
    .slice(0, MAX_AUTOCOMPLETE_CHOICES)
    .map((entry) => entry.choice);
};

const buildTypedParamAutocomplete = (
  leafPath: string,
  compiledParam: CompiledInlineParam,
  focusedValue: string,
  trimmed: string,
): Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>> =>
  Effect.gen(function* () {
    if (Option.isSome(compiledParam.searchChoices)) {
      const lower = trimmed.toLowerCase();

      const matched = compiledParam.searchChoices.value
        .filter((entry) => entry.nameLower.includes(lower) || entry.valueLower.includes(lower))
        .slice(0, MAX_AUTOCOMPLETE_CHOICES)
        .map((entry) => entry.choice);

      if (matched.length > 0) {
        return matched;
      }
    }

    const decoded = yield* Effect.result(
      decodeInlineParamValue(leafPath, compiledParam.descriptor, focusedValue),
    );

    if (Result.isSuccess(decoded)) {
      return [truncateChoice(`${compiledParam.descriptor.name}: ${focusedValue}`, focusedValue)];
    }

    const reason = formatTreeParamErrorMessage(decoded.failure);

    return [truncateChoice(`Invalid — ${compiledParam.descriptor.name}: ${reason}`, focusedValue)];
  });

const buildParamAutocomplete = <E, R, AckR, AutoR>(
  paramIndex: number,
  leafByPath: HashMap.HashMap<string, CompiledInlineLeaf<E, R, AckR, AutoR>>,
  focusedValue: string,
  selectedAction: Option.Option<string>,
): Effect.Effect<ReadonlyArray<ApplicationCommandOptionChoice>> => {
  const trimmedAction = Option.map(selectedAction, (value) => value.trim()).pipe(
    Option.filter((value) => value.length > 0),
  );

  if (Option.isNone(trimmedAction)) {
    return Effect.succeed(SELECT_ACTION_FIRST_CHOICES);
  }

  const compiledLeafOpt = HashMap.get(leafByPath, trimmedAction.value);

  if (Option.isNone(compiledLeafOpt)) {
    return Effect.succeed(SELECT_VALID_ACTION_FIRST_CHOICES);
  }

  const compiledLeaf = compiledLeafOpt.value;
  const compiledParamOpt = Arr.get(compiledLeaf.params, paramIndex);

  if (Option.isNone(compiledParamOpt)) {
    return Effect.succeed(compiledLeaf.unusedParamChoices);
  }

  const compiledParam = compiledParamOpt.value;
  const trimmed = focusedValue.trim();

  if (trimmed.length === 0) {
    return Effect.succeed(compiledParam.emptyChoices);
  }

  return buildTypedParamAutocomplete(compiledLeaf.leaf.path, compiledParam, focusedValue, trimmed);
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

  const compiledLeaves = leaves.map(precompileInlineLeaf);
  const validActionPaths = leaves.map((leaf) => leaf.path);

  const precompiledActionEntries: ReadonlyArray<PrecompiledActionEntry> = leaves.map((leaf) => ({
    pathLower: leaf.path.toLowerCase(),
    choice: truncateChoice(truncateTailPreserving(leaf.path, 100), leaf.path),
  }));

  const defaultActionChoices = precompiledActionEntries
    .slice(0, MAX_AUTOCOMPLETE_CHOICES)
    .map((entry) => entry.choice);

  const leafByPath = HashMap.fromIterable(
    compiledLeaves.map((compiled) => [compiled.leaf.path, compiled] as const),
  );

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
        choices: precompiledActionEntries.map((entry) => ({
          name: entry.choice.name,
          value: String(entry.choice.value),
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
      Effect.succeed(
        filterActionChoices(precompiledActionEntries, defaultActionChoices, String(focused)),
      );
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
        const compiledOpt = HashMap.get(leafByPath, rawAction.value.value.trim());

        if (Option.isSome(compiledOpt)) {
          return Effect.succeed(compiledOpt.value.leaf.node.ackPolicy);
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
    onErrorChain: branch.onErrorChain ?? [],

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

        const compiledOpt = HashMap.get(leafByPath, actionInput);

        if (Option.isNone(compiledOpt)) {
          return yield* dispatchParamError(
            TreeParamError.UnknownAction({
              input: actionInput,
              validActions: validActionPaths,
            }),
            branch.onParamError,
            "initial",
          );
        }

        const compiled = compiledOpt.value;
        const { leaf, errorMode } = compiled;
        const decodedParams: Record<string, DraftFieldValue> = {};

        for (const compiledParam of compiled.params) {
          const { descriptor, slotName, expectedLabel } = compiledParam;

          const rawOpt = readOptionalString(options[slotName]).pipe(
            Option.filter((raw) => raw.trim().length > 0 && !isSentinel(raw)),
          );

          if (Option.isNone(rawOpt)) {
            if (descriptor.required) {
              return yield* dispatchParamError(
                TreeParamError.MissingRequired({
                  action: leaf.path,
                  param: descriptor.name,
                  expected: expectedLabel,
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
    return buildDynamicSubcommandRoute<
      E,
      R | AllResponders,
      AckR,
      AutoR,
      Exclude<R, AllResponders>
    >({
      ...routeConfig,
      autocomplete: autocompleteHandlers,
    });
  }

  return buildDynamicSubcommandRoute<E, R | AllResponders, AckR, AutoR, Exclude<R, AllResponders>>(
    routeConfig,
  );
};
