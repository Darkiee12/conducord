import { Effect, Option, Result, Schema, type Types } from "effect";
import {
  PollCreateRequest,
  type PollCreateAnswer,
  type PollCreateAnswerMedia,
  type PollEmoji,
} from "effecord/model/message";
import { UiValidationError } from "#errors";
import { PollPart, UiEmoji, UiNode, UiPart, parseEmojiIdSync, type PollNode } from "#ui/nodes";

const encodePollRequest = Schema.encodeEffect(PollCreateRequest);
const decodePollRequest = Schema.decodeEffect(PollCreateRequest);

const isFragmentNode = UiNode.$is("Fragment");
const isSubNode = UiNode.$is("SubNode");
const isPollPart = UiPart.$is("Poll");
const isPollQuestionPart = PollPart.$is("Question");

const serializePollEmojiSync = (
  emoji: UiEmoji,
  path: string,
): Result.Result<PollEmoji, UiValidationError> =>
  UiEmoji.$match(emoji, {
    Unicode: ({ name }) => Result.succeed({ name }),
    Custom: ({ id, name, animated }) => {
      if (Option.isNone(id)) {
        if (Option.isNone(name)) {
          return Result.fail(
            new UiValidationError({
              code: "BUILDER_VALIDATION",
              path,
              limit: Option.none(),
              actual: Option.none(),
              message: "PollAnswer emoji must specify either id or name.",
            }),
          );
        }

        return Result.succeed({ name: name.value });
      }

      const parsedId = parseEmojiIdSync(id.value);

      if (parsedId === undefined) {
        return Result.fail(
          new UiValidationError({
            code: "BUILDER_VALIDATION",
            path,
            limit: Option.none(),
            actual: Option.none(),
            message: `Invalid emoji snowflake id: ${id.value}`,
          }),
        );
      }

      const result: Types.Mutable<PollEmoji> = { id: parsedId };

      if (Option.isSome(name)) {
        result.name = name.value;
      }

      if (Option.isSome(animated)) {
        result.animated = animated.value;
      }

      return Result.succeed(result);
    },
  });

const appendFlattenedPollChildren = (nodes: ReadonlyArray<UiNode>, out: Array<UiNode>): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (node === undefined) {
      continue;
    }

    if (isFragmentNode(node)) {
      appendFlattenedPollChildren(node.children, out);
    } else {
      out.push(node);
    }
  }
};

const flattenPollChildren = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
  let hasFragment = false;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (node !== undefined && isFragmentNode(node)) {
      hasFragment = true;
      break;
    }
  }

  if (!hasFragment) {
    return nodes;
  }

  const out: Array<UiNode> = [];
  appendFlattenedPollChildren(nodes, out);

  return out;
};

const buildPollCandidateSync = (
  node: PollNode,
  path: string,
): Result.Result<PollCreateRequest, UiValidationError> => {
  let questionText: string | undefined = undefined;
  const answers: Array<PollCreateAnswer> = [];
  const flat = flattenPollChildren(node.children);

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const childPath = `${path}[${String(index)}]:${child._tag}`;

    if (!isSubNode(child) || !isPollPart(child.part)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Poll only accepts PollQuestion and PollAnswer children; received ${child._tag}.`,
        }),
      );
    }

    const part = child.part.part;

    if (isPollQuestionPart(part)) {
      if (questionText !== undefined) {
        return Result.fail(
          new UiValidationError({
            code: "BUILDER_VALIDATION",
            path: childPath,
            limit: Option.some(1),
            actual: Option.some(2),
            message: "Poll can only contain a single PollQuestion.",
          }),
        );
      }

      questionText = part.text;
    } else {
      const media: Types.Mutable<PollCreateAnswerMedia> = { text: part.text };

      if (Option.isSome(part.emoji)) {
        const parsedEmoji = serializePollEmojiSync(part.emoji.value, childPath);

        if (Result.isFailure(parsedEmoji)) {
          return Result.fail(parsedEmoji.failure);
        }

        media.emoji = parsedEmoji.success;
      }

      answers.push({ pollMedia: media });
    }
  }

  if (questionText === undefined) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(1),
        actual: Option.some(0),
        message: "Poll requires a PollQuestion child.",
      }),
    );
  }

  const candidate: Types.Mutable<PollCreateRequest> = {
    question: { text: questionText },
    answers,
  };

  if (Option.isSome(node.duration)) {
    candidate.duration = node.duration.value;
  }

  if (Option.isSome(node.allowMultiselect)) {
    candidate.allowMultiselect = node.allowMultiselect.value;
  }

  return Result.succeed(candidate);
};

export const serializePollNode = (
  node: PollNode,
  path: string,
): Effect.Effect<PollCreateRequest, UiValidationError> => {
  const candidate = buildPollCandidateSync(node, path);

  if (Result.isFailure(candidate)) {
    return Effect.fail(candidate.failure);
  }

  return encodePollRequest(candidate.success).pipe(
    Effect.flatMap(decodePollRequest),
    Effect.mapError(
      (error) =>
        new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: error.message,
        }),
    ),
  );
};
