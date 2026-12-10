import { Option } from "effect";
import {
  EmbedPart,
  UiNode,
  UiPart,
  normalizeChildren,
  normalizeTextChildren,
  type EmbedNode,
  type SubNode,
  type TextChild,
  type TextContent,
  type UiChild,
} from "#ui/nodes";
import { attachUiSerializer } from "#ui/serialize";

export interface EmbedProps {
  readonly title?: TextContent;
  readonly url?: string;
  readonly color?: number;
  readonly timestamp?: Date | string | number;
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Embed = (props: EmbedProps): EmbedNode =>
  attachUiSerializer(
    UiNode.Embed({
      title: Option.fromUndefinedOr(props.title),
      url: Option.fromUndefinedOr(props.url),
      color: Option.fromUndefinedOr(props.color),
      timestamp: Option.fromUndefinedOr(props.timestamp),
      children: normalizeChildren(props.children),
    }),
  );

export interface EmbedTitleProps {
  readonly children: TextChild | ReadonlyArray<TextChild>;
}

export const EmbedTitle = (props: EmbedTitleProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Embed({
      part: EmbedPart.Title({
        children: normalizeTextChildren(props.children),
      }),
    }),
  });

export interface EmbedAuthorProps {
  readonly name: string;
  readonly url?: string;
  readonly iconUrl?: string;
}

export const EmbedAuthor = (props: EmbedAuthorProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Embed({
      part: EmbedPart.Author({
        name: props.name,
        url: Option.fromUndefinedOr(props.url),
        iconUrl: Option.fromUndefinedOr(props.iconUrl),
      }),
    }),
  });

export interface EmbedDescriptionProps {
  readonly children: TextChild | ReadonlyArray<TextChild>;
}

export const EmbedDescription = (props: EmbedDescriptionProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Embed({
      part: EmbedPart.Description({
        children: normalizeTextChildren(props.children),
      }),
    }),
  });

export type EmbedFieldProps =
  | {
      readonly name: TextContent;
      readonly value: TextContent;
      readonly children?: never;
      readonly inline?: boolean;
    }
  | {
      readonly name: TextContent;
      readonly value?: never;
      readonly children: TextChild | ReadonlyArray<TextChild>;
      readonly inline?: boolean;
    };

export const EmbedField = (props: EmbedFieldProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Embed({
      part: EmbedPart.Field({
        name: props.name,
        value: props.value !== undefined ? [props.value] : normalizeTextChildren(props.children),
        inline: Option.fromUndefinedOr(props.inline),
      }),
    }),
  });

export interface EmbedFooterProps {
  readonly text: string;
  readonly iconUrl?: string;
}

export const EmbedFooter = (props: EmbedFooterProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Embed({
      part: EmbedPart.Footer({
        text: props.text,
        iconUrl: Option.fromUndefinedOr(props.iconUrl),
      }),
    }),
  });

export interface EmbedImageProps {
  readonly url: string;
}

export const EmbedImage = (props: EmbedImageProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Embed({
      part: EmbedPart.Image({
        url: props.url,
      }),
    }),
  });

export interface EmbedThumbnailProps {
  readonly url: string;
}

export const EmbedThumbnail = (props: EmbedThumbnailProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Embed({
      part: EmbedPart.Thumbnail({
        url: props.url,
      }),
    }),
  });
