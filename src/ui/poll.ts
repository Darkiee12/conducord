import { Option } from "effect";
import {
  PollPart,
  UiNode,
  UiPart,
  normalizeChildren,
  normalizeEmoji,
  type PollNode,
  type SubNode,
  type UiChild,
  type UiEmojiInput,
} from "#ui/nodes";
import { attachUiSerializer } from "#ui/serialize";

export interface PollProps {
  readonly duration?: number;
  readonly allowMultiselect?: boolean;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Poll = (props: PollProps): PollNode =>
  attachUiSerializer(
    UiNode.Poll({
      duration: Option.fromUndefinedOr(props.duration),
      allowMultiselect: Option.fromUndefinedOr(props.allowMultiselect),
      children: normalizeChildren(props.children),
    }),
  );

export interface PollQuestionProps {
  readonly text: string;
}

export const PollQuestion = (props: PollQuestionProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Poll({
      part: PollPart.Question({
        text: props.text,
      }),
    }),
  });

export interface PollAnswerProps {
  readonly text: string;
  readonly emoji?: UiEmojiInput;
}

export const PollAnswer = (props: PollAnswerProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Poll({
      part: PollPart.Answer({
        text: props.text,
        emoji: Option.map(Option.fromUndefinedOr(props.emoji), normalizeEmoji),
      }),
    }),
  });
