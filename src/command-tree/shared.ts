import { Effect, Match, Option, Predicate, Ref, Result } from "effect";
import type { ApplicationCommandOptionChoice } from "effecord/model/interaction";
import { CommandOption, type AnyCommandOptionDescriptor } from "#bot/options";
import type { Invocation } from "#bot/invocation";
import type { CommandDescription } from "#bot/metadata";
import {
  type AnyMiddleware,
  partitionMiddlewareByPhase,
  runMiddlewareChain,
} from "#bot/middleware";
import { DeferredResponder, InitialResponder, UpdateResponder } from "#bot/responders";
import { Container, Message, TextDisplay } from "#ui/components";
import type { UiNode, UiSerializable } from "#ui/nodes";
import type { AnyTreeSharedDescriptor, TreeParamError } from "./params.ts";
import type {
  AnyCommandTreeBranchChild,
  AnyCommandTreeBranchNode,
  AnyCommandTreeLeafNode,
  OnParamErrorHandler,
  TreeErrorResponse,
  VisibilityGuard,
} from "./types.ts";

export const SENTINEL_HINT = "\u200B__ct:hint__";
export const SENTINEL_UNUSED = "\u200B__ct:unused__";

export const MAX_AUTOCOMPLETE_CHOICES = 25;
export const MAX_AUTOCOMPLETE_LENGTH = 100;

export interface FlattenedLeaf {
  readonly path: string;
  readonly nodeIdx: number;
  readonly node: AnyCommandTreeLeafNode;
  readonly middleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>>;
}

export const flattenBranchLeaves = (
  branch: AnyCommandTreeBranchNode,
  inheritedMiddleware: ReadonlyArray<AnyMiddleware<Invocation, any, any>> = [],
): ReadonlyArray<FlattenedLeaf> => {
  const out: Array<FlattenedLeaf> = [];

  const visit = (
    children: ReadonlyArray<AnyCommandTreeBranchChild>,
    pathPrefix: string,
    parentMw: ReadonlyArray<AnyMiddleware<Invocation, any, any>>,
  ): void => {
    for (const child of children) {
      const nextPath = pathPrefix.length > 0 ? `${pathPrefix}/${child.name}` : child.name;

      if (child._tag === "CommandTreeLeaf") {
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

export const toCommandOptionDescriptor = (
  shared: AnyTreeSharedDescriptor,
): AnyCommandOptionDescriptor => {
  const base = {
    description: shared.description as CommandDescription,
    required: shared.required,
  };

  switch (shared.kind) {
    case "string":
      return CommandOption.string({
        ...base,
        ...(shared.minLength !== undefined ? { minLength: shared.minLength } : {}),
        ...(shared.maxLength !== undefined ? { maxLength: shared.maxLength } : {}),
      });
    case "integer":
      return CommandOption.integer({
        ...base,
        ...(shared.minValue !== undefined ? { minValue: shared.minValue } : {}),
        ...(shared.maxValue !== undefined ? { maxValue: shared.maxValue } : {}),
      });
    case "number":
      return CommandOption.number({
        ...base,
        ...(shared.minValue !== undefined ? { minValue: shared.minValue } : {}),
        ...(shared.maxValue !== undefined ? { maxValue: shared.maxValue } : {}),
      });
    case "boolean":
      return CommandOption.boolean(base);
    case "choices":
      return CommandOption.string({
        ...base,
        choices: (shared.choices ?? []).slice(0, 25).map((c) => ({
          name: truncateSurrogateSafe(c.name, 100),
          value: truncateSurrogateSafe(c.value, 100),
        })),
      });
    case "user":
      return CommandOption.user(base);
    case "role":
      return CommandOption.role(base);
    case "channel":
      return CommandOption.channel(base);
    case "mentionable":
      return CommandOption.mentionable(base);
  }
};

const extractIdIfResolved = (kind: AnyTreeSharedDescriptor["kind"], raw: unknown): unknown => {
  if (raw === null || raw === undefined) {
    return raw;
  }

  if (
    (kind === "user" || kind === "role" || kind === "channel" || kind === "mentionable") &&
    Predicate.isObject(raw) &&
    "id" in raw
  ) {
    return (raw as { readonly id: unknown }).id;
  }

  return raw;
};

export const extractSharedValuesFromSlash = (
  sharedOptions: ReadonlyArray<AnyTreeSharedDescriptor>,
  slashOptions: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => {
  const result: Record<string, unknown> = {};

  for (const desc of sharedOptions) {
    const raw = slashOptions[desc.name];

    if (Option.isOption(raw)) {
      if (Option.isSome(raw)) {
        result[desc.name] =
          desc.required || desc.hasDefault
            ? extractIdIfResolved(desc.kind, raw.value)
            : Option.some(extractIdIfResolved(desc.kind, raw.value));
      } else if (desc.hasDefault) {
        result[desc.name] = desc.defaultValue;
      } else {
        result[desc.name] = Option.none();
      }
    } else if (raw !== undefined) {
      result[desc.name] = extractIdIfResolved(desc.kind, raw);
    } else if (desc.hasDefault) {
      result[desc.name] = desc.defaultValue;
    } else if (!desc.required) {
      result[desc.name] = Option.none();
    }
  }

  return result;
};

export const evaluateFilterableVisibility = (
  invocation: Invocation,
  middlewares: ReadonlyArray<AnyMiddleware<Invocation, any, any>>,
  visibilityGuard?: VisibilityGuard<any, any>,
): Effect.Effect<boolean, any, any> =>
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

export const executeLeafWithMiddleware = (
  invocation: Invocation,
  middlewares: ReadonlyArray<AnyMiddleware<Invocation, any, any>>,
  runTerminal: Effect.Effect<void, any, any>,
  runPreAck = true,
): Effect.Effect<void, any, any> => {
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
        minValue !== undefined ? `min ${String(minValue)}` : undefined,
        maxValue !== undefined ? `max ${String(maxValue)}` : undefined,
      ]
        .filter((b): b is string => b !== undefined)
        .join(", ");

      return `Parameter \`${param}\` in \`${action}\` is out of range (${bounds}).`;
    },
    InvalidLength: ({ action, param, minLength, maxLength }) => {
      const bounds = [
        minLength !== undefined ? `min ${String(minLength)}` : undefined,
        maxLength !== undefined ? `max ${String(maxLength)}` : undefined,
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

export const isUiSerializable = (value: TreeErrorResponse): value is UiSerializable =>
  Predicate.isObject(value) && "_tag" in value;

export const dispatchParamError = (
  error: TreeParamError,
  onParamError: OnParamErrorHandler<any, any> | undefined,
  mode: "initial" | "update" | "deferred",
): Effect.Effect<void, any, any> =>
  Effect.gen(function* () {
    const payload: TreeErrorResponse =
      onParamError !== undefined ? yield* onParamError(error) : renderDefaultParamErrorCard(error);

    if (mode === "update") {
      if (isUiSerializable(payload)) {
        return yield* UpdateResponder.updateUi(payload);
      }

      const updater = yield* UpdateResponder;

      return yield* updater.update(payload);
    }

    if (mode === "deferred") {
      if (isUiSerializable(payload)) {
        return yield* DeferredResponder.editReplyUi(payload).pipe(Effect.asVoid);
      }

      const deferred = yield* DeferredResponder;

      return yield* deferred.editReply(payload).pipe(Effect.asVoid);
    }

    if (isUiSerializable(payload)) {
      return yield* InitialResponder.replyUi(payload);
    }

    const responder = yield* InitialResponder;

    return yield* responder.reply(
      Predicate.isString(payload) ? { content: payload, ephemeral: true } : payload,
    );
  });
