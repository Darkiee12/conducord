import { Effect, Match, Option, Predicate, Ref, Result, Schema } from "effect";
import type { ApplicationCommandOptionChoice } from "effecord/model/interaction";
import type { Invocation } from "#bot/invocation";
import { CommandDescription, SlashCommandName } from "#bot/metadata";
import {
  type AnyMiddleware,
  partitionMiddlewareByPhase,
  runMiddlewareChain,
} from "#bot/middleware";
import {
  CommandOption,
  type AnyCommandOptionDescriptor,
  type CommandOptionsSchema,
  type InferCommandOptions,
} from "#bot/options";
import {
  DeferredResponder,
  InitialResponder,
  UpdateResponder,
  isUiSerializable,
} from "#bot/responders";
import { Container, Message, TextDisplay } from "#ui/components";
import type { UiNode } from "#ui/nodes";
import type { DraftFieldPrimitive, DraftFieldValue } from "./draft-store.ts";
import type { AnyTreeSharedDescriptor, TreeParamError } from "./params.ts";
import type {
  AnyCommandTreeBranchChild,
  AnyCommandTreeBranchNode,
  AnyCommandTreeLeafNode,
  OnParamErrorHandler,
  TreeErrorResponse,
  TreeValueRecord,
  VisibilityGuard,
} from "./types.ts";

export const SENTINEL_HINT = "\u200B__ct:hint__";
export const SENTINEL_UNUSED = "\u200B__ct:unused__";

export const MAX_AUTOCOMPLETE_CHOICES = 25;
export const MAX_AUTOCOMPLETE_LENGTH = 100;

export const toSlashCommandName = Schema.decodeSync(SlashCommandName);
export const toCommandDescription = Schema.decodeSync(CommandDescription);

export interface FlattenedLeaf<E, R, AckR, AutoR> {
  readonly path: string;
  readonly nodeIdx: number;
  readonly node: AnyCommandTreeLeafNode<E, R, AckR, AutoR>;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>>;
}

export const flattenBranchLeaves = <E, R, AckR, AutoR>(
  branch: AnyCommandTreeBranchNode<E, R, AckR, AutoR>,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, E, R>> = [],
): ReadonlyArray<FlattenedLeaf<E, R, AckR, AutoR>> => {
  const out: Array<FlattenedLeaf<E, R, AckR, AutoR>> = [];

  const visit = (
    children: ReadonlyArray<AnyCommandTreeBranchChild<E, R, AckR, AutoR>>,
    pathPrefix: string,
    parentMw: ReadonlyArray<AnyMiddleware<Invocation, E, R>>,
  ): void => {
    for (const child of children) {
      const nextPath = pathPrefix.length > 0 ? `${pathPrefix}/${child.name}` : child.name;

      if (child.kind === "CommandTreeLeaf") {
        out.push({
          path: nextPath,
          nodeIdx: out.length,
          node: child,
          middleware: [...parentMw, ...child.middleware],
        });
      } else {
        visit(child.children, nextPath, [...parentMw, ...child.middleware]);
      }
    }
  };

  visit(branch.children, "", [...inheritedMiddleware, ...branch.middleware]);

  return out;
};

export const truncateSurrogateSafe = (value: string, maxLen = MAX_AUTOCOMPLETE_LENGTH): string => {
  if (value.length <= maxLen) {
    return value;
  }

  let end = maxLen;

  if (end > 0) {
    const code = value.charCodeAt(end - 1);

    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }

  return value.slice(0, end);
};

export const truncateTailPreserving = (value: string, maxLen = MAX_AUTOCOMPLETE_LENGTH): string => {
  if (value.length <= maxLen) {
    return value;
  }

  const slashIdx = value.lastIndexOf("/");

  if (slashIdx <= 0) {
    return truncateSurrogateSafe(value, maxLen);
  }

  const tail = value.slice(slashIdx);
  const ellipsis = "…";

  if (tail.length + ellipsis.length >= maxLen) {
    return truncateSurrogateSafe(value, maxLen);
  }

  const headBudget = maxLen - tail.length - ellipsis.length;

  return `${truncateSurrogateSafe(value, headBudget)}${ellipsis}${tail}`;
};

export const truncateChoice = (name: string, value: string): ApplicationCommandOptionChoice => ({
  name: truncateSurrogateSafe(name, MAX_AUTOCOMPLETE_LENGTH),
  value: truncateSurrogateSafe(value, MAX_AUTOCOMPLETE_LENGTH),
});

const buildStringSharedOption = (
  description: CommandDescription,
  required: boolean,
  shared: AnyTreeSharedDescriptor,
): AnyCommandOptionDescriptor => {
  if (shared.minLength !== undefined && shared.maxLength !== undefined) {
    return CommandOption.string({
      description,
      required,
      minLength: shared.minLength,
      maxLength: shared.maxLength,
    });
  }

  if (shared.minLength !== undefined) {
    return CommandOption.string({ description, required, minLength: shared.minLength });
  }

  if (shared.maxLength !== undefined) {
    return CommandOption.string({ description, required, maxLength: shared.maxLength });
  }

  return CommandOption.string({ description, required });
};

const buildNumericSharedOption = (
  kind: "integer" | "number",
  description: CommandDescription,
  required: boolean,
  shared: AnyTreeSharedDescriptor,
): AnyCommandOptionDescriptor => {
  const ctor = kind === "integer" ? CommandOption.integer : CommandOption.number;

  if (shared.minValue !== undefined && shared.maxValue !== undefined) {
    return ctor({
      description,
      required,
      minValue: shared.minValue,
      maxValue: shared.maxValue,
    });
  }

  if (shared.minValue !== undefined) {
    return ctor({ description, required, minValue: shared.minValue });
  }

  if (shared.maxValue !== undefined) {
    return ctor({ description, required, maxValue: shared.maxValue });
  }

  return ctor({ description, required });
};

export const toCommandOptionDescriptor = (
  shared: AnyTreeSharedDescriptor,
): AnyCommandOptionDescriptor => {
  const description = toCommandDescription(shared.description);
  const required = shared.required;

  switch (shared.kind) {
    case "string":
      return buildStringSharedOption(description, required, shared);

    case "integer":
      return buildNumericSharedOption("integer", description, required, shared);

    case "number":
      return buildNumericSharedOption("number", description, required, shared);

    case "boolean":
      return CommandOption.boolean({ description, required });

    case "choices":
      return CommandOption.string({
        description,
        required,
        choices: (shared.choices ?? []).slice(0, 25).map((c) => ({
          name: truncateSurrogateSafe(c.name, 100),
          value: truncateSurrogateSafe(c.value, 100),
        })),
      });

    case "user":
      return CommandOption.user({ description, required });

    case "role":
      return CommandOption.role({ description, required });

    case "channel":
      return CommandOption.channel({ description, required });

    case "mentionable":
      return CommandOption.mentionable({ description, required });
  }
};

type SlashOptionInnerValue = Option.Option.Value<InferCommandOptions<CommandOptionsSchema>[string]>;

const toDraftPrimitive = (
  kind: AnyTreeSharedDescriptor["kind"],
  raw: SlashOptionInnerValue | DraftFieldValue | undefined,
): Option.Option<DraftFieldPrimitive> => {
  if (raw === undefined) {
    return Option.none();
  }

  if (Option.isOption(raw)) {
    return raw;
  }

  if (
    (kind === "user" || kind === "role" || kind === "channel" || kind === "mentionable") &&
    Predicate.isObject(raw) &&
    "id" in raw
  ) {
    const idVal = raw.id;

    if (Predicate.isString(idVal) || Predicate.isBigInt(idVal)) {
      return Option.some(idVal);
    }
  }

  if (
    Predicate.isString(raw) ||
    Predicate.isNumber(raw) ||
    Predicate.isBoolean(raw) ||
    Predicate.isBigInt(raw)
  ) {
    return Option.some(raw);
  }

  return Option.none();
};

const toDefaultDraftPrimitive = (
  desc: AnyTreeSharedDescriptor,
): Option.Option<DraftFieldPrimitive> => {
  const value = desc.defaultValue;

  if (
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value) ||
    Predicate.isBigInt(value)
  ) {
    return Option.some(value);
  }

  if (
    (desc.kind === "user" ||
      desc.kind === "role" ||
      desc.kind === "channel" ||
      desc.kind === "mentionable") &&
    Predicate.isObject(value) &&
    "id" in value
  ) {
    const idVal = value.id;

    if (Predicate.isString(idVal) || Predicate.isBigInt(idVal)) {
      return Option.some(idVal);
    }
  }

  return Option.none();
};

export const extractSharedValuesFromSlash = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  slashOptions: InferCommandOptions<CommandOptionsSchema>,
): TreeValueRecord => {
  const result: Record<string, DraftFieldValue> = {};

  for (const desc of sharedOptions) {
    const raw = slashOptions[desc.name];
    const defaultPrimitive = toDefaultDraftPrimitive(desc);

    if (raw !== undefined && Option.isSome(raw)) {
      const extracted = toDraftPrimitive(desc.kind, raw.value);

      if (Option.isSome(extracted)) {
        result[desc.name] =
          desc.required || desc.hasDefault ? extracted.value : Option.some(extracted.value);
      }
    } else if (desc.hasDefault && Option.isSome(defaultPrimitive)) {
      result[desc.name] = defaultPrimitive.value;
    } else if (!desc.required) {
      result[desc.name] = Option.none();
    }
  }

  return result;
};

export const evaluateFilterableVisibility = <E, R>(
  invocation: Invocation,
  middlewares: ReadonlyArray<AnyMiddleware<Invocation, E, R>>,
  visibilityGuard?: VisibilityGuard<E, R>,
): Effect.Effect<boolean, never, R> =>
  Effect.gen(function* () {
    const filterablePreAck = middlewares.filter(
      (mw) => mw.phase === "pre-ack" && mw.filterable === true,
    );

    for (const guard of filterablePreAck) {
      const passedRef = yield* Ref.make(false);
      const outcome = yield* Effect.result(guard.run(invocation, Ref.set(passedRef, true)));

      if (Result.isFailure(outcome)) {
        return false;
      }

      const passed = yield* Ref.get(passedRef);

      if (!passed) {
        return false;
      }
    }

    if (visibilityGuard !== undefined) {
      const visible = yield* Effect.result(visibilityGuard(invocation));

      return Result.isSuccess(visible) && visible.success;
    }

    return true;
  });

export const executeLeafPreAckMiddleware = <E, R>(
  invocation: Invocation,
  middlewares: ReadonlyArray<AnyMiddleware<Invocation, E, R>>,
  runTerminal: Effect.Effect<void, E, R>,
): Effect.Effect<void, E, R> => {
  const { preAck } = partitionMiddlewareByPhase(middlewares);

  if (preAck.length === 0) {
    return runTerminal;
  }

  return runMiddlewareChain(preAck, invocation, runTerminal);
};

export const executeLeafWithMiddleware = <E, R>(
  invocation: Invocation,
  middlewares: ReadonlyArray<AnyMiddleware<Invocation, E, R>>,
  runTerminal: Effect.Effect<void, E, R>,
  runPreAck = true,
): Effect.Effect<void, E, R> => {
  const { preAck, postAck } = partitionMiddlewareByPhase(middlewares);

  const withPostAck =
    postAck.length > 0 ? runMiddlewareChain(postAck, invocation, runTerminal) : runTerminal;

  if (!runPreAck || preAck.length === 0) {
    return withPostAck;
  }

  return runMiddlewareChain(preAck, invocation, withPostAck);
};

export const formatTreeParamErrorMessage = (error: TreeParamError): string =>
  Match.valueTags(error, {
    UnknownAction: ({ input, validActions }) =>
      `Unknown action \`${input}\`. Available actions: ${validActions.slice(0, 10).join(", ")}.`,
    MissingRequired: ({ action, param, expected }) =>
      `Missing required parameter \`${param}\` (${expected}) for \`${action}\`.`,
    InvalidValue: ({ action, param, input, expected }) =>
      `Invalid value \`${input}\` for \`${param}\` in \`${action}\` (expected ${expected}).`,
    OutOfRange: ({ action, param, minValue, maxValue }) => {
      const bounds = [
        minValue !== undefined ? `at least ${String(minValue)}` : undefined,
        maxValue !== undefined ? `at most ${String(maxValue)}` : undefined,
      ]
        .filter((b): b is string => b !== undefined)
        .join(", ");

      return `Parameter \`${param}\` in \`${action}\` is out of range (${bounds}).`;
    },
    InvalidLength: ({ action, param, minLength, maxLength }) => {
      const bounds = [
        minLength !== undefined ? `at least ${String(minLength)} characters` : undefined,
        maxLength !== undefined ? `at most ${String(maxLength)} characters` : undefined,
      ]
        .filter((b): b is string => b !== undefined)
        .join(", ");

      return `Parameter \`${param}\` in \`${action}\` has invalid length (${bounds}).`;
    },
    InvalidChoice: ({ action, param, choices }) =>
      `Invalid choice for \`${param}\` in \`${action}\`. Valid options: ${choices.slice(0, 10).join(", ")}.`,
    DraftExpired: () => "This form session expired after 15 minutes.",
  });

export const renderDefaultParamErrorCard = (error: TreeParamError): UiNode =>
  Message({
    ephemeral: true,
    children: [
      Container({
        accentColor: 0xed4245,
        children: [TextDisplay({ children: formatTreeParamErrorMessage(error) })],
      }),
    ],
  });

export const dispatchParamError = <E, R>(
  error: TreeParamError,
  onParamError: OnParamErrorHandler<E, R> | undefined,
  mode: "initial" | "update" | "deferred",
): Effect.Effect<void, E, R | InitialResponder | UpdateResponder | DeferredResponder> =>
  Effect.gen(function* () {
    const payload: TreeErrorResponse =
      onParamError !== undefined ? yield* onParamError(error) : renderDefaultParamErrorCard(error);

    if (mode === "update") {
      if (isUiSerializable(payload)) {
        return yield* UpdateResponder.updateUi(payload).pipe(Effect.orDie);
      }

      const updater = yield* UpdateResponder;

      return yield* updater.update(payload).pipe(Effect.orDie);
    }

    if (mode === "deferred") {
      if (isUiSerializable(payload)) {
        return yield* DeferredResponder.editReplyUi(payload).pipe(Effect.asVoid, Effect.orDie);
      }

      const deferred = yield* DeferredResponder;

      return yield* deferred.editReply(payload).pipe(Effect.asVoid, Effect.orDie);
    }

    if (isUiSerializable(payload)) {
      return yield* InitialResponder.replyUi(payload).pipe(Effect.orDie);
    }

    const responder = yield* InitialResponder;

    return yield* responder
      .reply(Predicate.isString(payload) ? { content: payload, ephemeral: true } : payload)
      .pipe(Effect.orDie);
  });
