import { Effect, Option, Result, Schema, type Types } from "effect";
import { EmojiId } from "effecord/model/emoji";
import {
  PollCreateRequest,
  type PollCreateAnswer,
  type PollCreateAnswerMedia,
  type PollEmoji,
} from "effecord/model/message";
import { UiValidationError } from "#errors";
import { PollPart, UiEmoji, UiNode, UiPart, type PollNode } from "#ui/nodes";

const decodeEmojiId = Schema.decodeUnknownResult(EmojiId);
const encodePollRequest = Schema.encodeEffect(PollCreateRequest);
const decodePollRequest = Schema.decodeEffect(PollCreateRequest);

const serializePollEmoji = (
  emoji: UiEmoji,
  path: string,
): Effect.Effect<PollEmoji, UiValidationError> =>
  UiEmoji.$match(emoji, {
    Unicode: ({ name }) => Effect.succeed({ name }),
    Custom: ({ id, name, animated }) =>
      Effect.gen(function* () {
        if (Option.isNone(id)) {
          if (Option.isNone(name)) {
            return yield* new UiValidationError({
              code: "BUILDER_VALIDATION",
              path,
              limit: Option.none(),
              actual: Option.none(),
              message: "PollAnswer emoji must specify either id or name.",
            });
          }

          return { name: name.value };
        }

        const parsedId = decodeEmojiId(id.value);

        if (Result.isFailure(parsedId)) {
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path,
            limit: Option.none(),
            actual: Option.none(),
            message: `Invalid emoji snowflake id: ${id.value}`,
          });
        }

        const result: Types.Mutable<PollEmoji> = { id: parsedId.success };

        if (Option.isSome(name)) {
          result.name = name.value;
        }

        if (Option.isSome(animated)) {
          result.animated = animated.value;
        }

        return result;
      }),
  });

const flattenPollChildren = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
  const out: Array<UiNode> = [];

  for (const node of nodes) {
    if (UiNode.$is("Fragment")(node)) {
      out.push(...flattenPollChildren(node.children));
    } else {
      out.push(node);
    }
  }

  return out;
};

export const serializePollNode = (
  node: PollNode,
  path: string,
): Effect.Effect<PollCreateRequest, UiValidationError> =>
  Effect.gen(function* () {
    let questionText: Option.Option<string> = Option.none();
    const answers: Array<PollCreateAnswer> = [];
    const flat = flattenPollChildren(node.children);

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}[${String(index)}]:${child._tag}`;

      if (!UiNode.$is("SubNode")(child) || !UiPart.$is("Poll")(child.part)) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Poll only accepts PollQuestion and PollAnswer children; received ${child._tag}.`,
        });
      }

      yield* PollPart.$match(child.part.part, {
        Question: ({ text }) =>
          Option.isSome(questionText)
            ? Effect.fail(
                new UiValidationError({
                  code: "BUILDER_VALIDATION",
                  path: childPath,
                  limit: Option.some(1),
                  actual: Option.some(2),
                  message: "Poll can only contain a single PollQuestion.",
                }),
              )
            : Effect.sync(() => {
                questionText = Option.some(text);
              }),
        Answer: ({ text, emoji }) =>
          Effect.gen(function* () {
            const media: Types.Mutable<PollCreateAnswerMedia> = { text };

            if (Option.isSome(emoji)) {
              media.emoji = yield* serializePollEmoji(emoji.value, childPath);
            }

            answers.push({ pollMedia: media });
          }),
      });
    }

    if (Option.isNone(questionText)) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(1),
        actual: Option.some(0),
        message: "Poll requires a PollQuestion child.",
      });
    }

    const candidate: Types.Mutable<PollCreateRequest> = {
      question: { text: questionText.value },
      answers,
    };

    if (Option.isSome(node.duration)) {
      candidate.duration = node.duration.value;
    }

    if (Option.isSome(node.allowMultiselect)) {
      candidate.allowMultiselect = node.allowMultiselect.value;
    }

    return yield* encodePollRequest(candidate).pipe(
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
  });
