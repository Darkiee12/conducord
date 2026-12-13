import { Effect, Option, Predicate, Result, type DateTime } from "effect";
import {
  channelMention,
  codeBlock,
  hyperlink,
  inlineCode,
  quote,
  roleMention,
  spoiler,
  timestamp,
  userMention,
  type TimestampStyle,
} from "effecord/util";
import { UiValidationError } from "#errors";
import {
  TextPart,
  UiNode,
  UiPart,
  normalizeTextChildren,
  type MentionTarget,
  type SubNode,
  type TextChild,
  type TextContent,
} from "#ui/nodes";

export interface FormatProps {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikethrough?: boolean;
  readonly spoiler?: boolean;
  readonly code?: boolean;
  readonly subtext?: boolean;
  readonly quote?: boolean;
  readonly blockQuote?: boolean;
  readonly heading?: 1 | 2 | 3;
  readonly link?: string;
  readonly children: TextChild | ReadonlyArray<TextChild>;
}

export interface CodeBlockProps {
  readonly language?: string;
  readonly children: string;
}

export interface MentionProps {
  readonly target: MentionTarget;
  readonly children?: never;
}

export interface TimestampProps {
  readonly value: DateTime.DateTime | Date | number;
  readonly style?: TimestampStyle;
  readonly children?: never;
}

export const Format = (props: FormatProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Text({
      part: TextPart.Format({
        bold: props.bold === true,
        italic: props.italic === true,
        underline: props.underline === true,
        strikethrough: props.strikethrough === true,
        spoiler: props.spoiler === true,
        code: props.code === true,
        subtext: props.subtext === true,
        quote: props.quote === true,
        blockQuote: props.blockQuote === true,
        heading: Option.fromUndefinedOr(props.heading),
        link: Option.fromUndefinedOr(props.link),
        children: normalizeTextChildren(props.children),
      }),
    }),
  });

export const CodeBlock = (props: CodeBlockProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Text({
      part: TextPart.CodeBlock({
        language:
          props.language !== undefined && props.language.length > 0
            ? Option.some(props.language)
            : Option.none(),
        content: props.children,
      }),
    }),
  });

export const Mention = (props: MentionProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Text({
      part: TextPart.Mention({
        target: props.target,
      }),
    }),
  });

export const Timestamp = (props: TimestampProps): SubNode =>
  UiNode.SubNode({
    part: UiPart.Text({
      part: TextPart.Timestamp({
        value: props.value,
        style: Option.fromUndefinedOr(props.style),
      }),
    }),
  });

type TextSlotMode = "full" | "inline-only";

const INVALID_LINK_CHAR_RE = /[\s)]/;
const INVALID_CODE_LANG_RE = /[\r\n`]/;

const isFragmentNode = UiNode.$is("Fragment");
const isSubNode = UiNode.$is("SubNode");
const isTextPart = UiPart.$is("Text");

const isValidLinkUrl = (url: string): boolean => {
  if (url.length === 0 || INVALID_LINK_CHAR_RE.test(url)) {
    return false;
  }

  return url.startsWith("https://") || url.startsWith("http://");
};

const formatMentionTarget = (target: MentionTarget): string => {
  if (target === "everyone") {
    return "@everyone";
  }

  if (target === "here") {
    return "@here";
  }

  if ("user" in target) {
    return userMention(Predicate.isBigInt(target.user) ? target.user : target.user.id);
  }

  if ("role" in target) {
    return roleMention(Predicate.isBigInt(target.role) ? target.role : target.role.id);
  }

  if ("channel" in target) {
    return channelMention(Predicate.isBigInt(target.channel) ? target.channel : target.channel.id);
  }

  return Option.isSome(target.mentionable.role)
    ? `<@&${target.mentionable.id}>`
    : `<@${target.mentionable.id}>`;
};

const hasDisallowedInlineOnlyModifier = (
  part: Extract<TextPart, { readonly _tag: "Format" }>,
): boolean =>
  Option.isSome(part.link) ||
  Option.isSome(part.heading) ||
  part.subtext ||
  part.quote ||
  part.blockQuote;

const applyInlineWrappersSync = (
  base: string,
  part: Extract<TextPart, { readonly _tag: "Format" }>,
  path: string,
  mode: TextSlotMode,
): Result.Result<string, UiValidationError> => {
  if (mode === "inline-only" && hasDisallowedInlineOnlyModifier(part)) {
    return Result.fail(
      new UiValidationError({
        code: "INVALID_TEXT_CHILD",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message:
          "Embed title and field name only support inline Format styles (bold, italic, underline, strikethrough, spoiler, code); link, heading, subtext, quote, and blockQuote are not supported.",
      }),
    );
  }

  let result = part.code ? inlineCode(base) : base;

  if (part.bold) {
    result = `**${result}**`;
  }

  if (part.italic) {
    result = `*${result}*`;
  }

  if (part.underline) {
    result = `__${result}__`;
  }

  if (part.strikethrough) {
    result = `~~${result}~~`;
  }

  if (part.spoiler) {
    result = spoiler(result);
  }

  if (Option.isSome(part.link)) {
    if (!isValidLinkUrl(part.link.value)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_TEXT_CHILD",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: "Format link must be a valid http:// or https:// URL without spaces or ')'.",
        }),
      );
    }

    result = hyperlink(result, part.link.value);
  }

  if (Option.isSome(part.heading)) {
    result = `${"#".repeat(part.heading.value)} ${result}`;
  } else if (part.subtext) {
    result = `-# ${result}`;
  }

  if (part.blockQuote) {
    result = quote(result, true);
  } else if (part.quote) {
    result = quote(result, false);
  }

  return Result.succeed(result);
};

const serializeTextPartSync = (
  part: TextPart,
  path: string,
  mode: TextSlotMode,
): Result.Result<string, UiValidationError> =>
  TextPart.$match(part, {
    Format: (formatPart) => {
      const formatPath = `${path}.Format`;
      const inner = serializeTextChildrenWithModeSync(formatPart.children, formatPath, mode);

      if (Result.isFailure(inner)) {
        return inner;
      }

      return applyInlineWrappersSync(inner.success, formatPart, formatPath, mode);
    },
    CodeBlock: ({ language, content }) => {
      if (mode === "inline-only") {
        return Result.fail(
          new UiValidationError({
            code: "INVALID_TEXT_CHILD",
            path: `${path}.CodeBlock`,
            limit: Option.none(),
            actual: Option.none(),
            message: "CodeBlock is not supported inside embed title or field name.",
          }),
        );
      }

      if (Option.isSome(language) && INVALID_CODE_LANG_RE.test(language.value)) {
        return Result.fail(
          new UiValidationError({
            code: "INVALID_TEXT_CHILD",
            path: `${path}.CodeBlock`,
            limit: Option.none(),
            actual: Option.none(),
            message: "CodeBlock language tag cannot contain newlines or backticks.",
          }),
        );
      }

      const safeContent = content.replaceAll("```", "`\u200b``");

      return Result.succeed(
        Option.isSome(language) ? codeBlock(safeContent, language.value) : codeBlock(safeContent),
      );
    },
    Mention: ({ target }) =>
      mode === "inline-only"
        ? Result.fail(
            new UiValidationError({
              code: "INVALID_TEXT_CHILD",
              path: `${path}.Mention`,
              limit: Option.none(),
              actual: Option.none(),
              message: "Mention is not supported inside embed title or field name.",
            }),
          )
        : Result.succeed(formatMentionTarget(target)),
    Timestamp: ({ value, style }) =>
      Result.succeed(Option.isSome(style) ? timestamp(value, style.value) : timestamp(value)),
  });

const serializeTextNodeSync = (
  node: UiNode,
  path: string,
  mode: TextSlotMode,
): Result.Result<string, UiValidationError> => {
  if (isFragmentNode(node)) {
    return serializeTextChildrenWithModeSync(node.children, path, mode);
  }

  if (isSubNode(node) && isTextPart(node.part)) {
    return serializeTextPartSync(node.part.part, path, mode);
  }

  return Result.fail(
    new UiValidationError({
      code: "INVALID_TEXT_CHILD",
      path,
      limit: Option.none(),
      actual: Option.none(),
      message: `Only strings, numbers, <Format>, <CodeBlock>, <Mention>, and <Timestamp> are valid inside text slots; received ${node._tag}.`,
    }),
  );
};

const isTextChildArray = (value: TextChild): value is ReadonlyArray<TextChild> =>
  Array.isArray(value);

const serializeTextChildSync = (
  child: TextChild,
  path: string,
  mode: TextSlotMode,
): Result.Result<string, UiValidationError> => {
  if (Predicate.isNullish(child) || Predicate.isBoolean(child)) {
    return Result.succeed("");
  }

  if (Predicate.isString(child)) {
    return Result.succeed(child);
  }

  if (Predicate.isNumber(child)) {
    return Result.succeed(String(child));
  }

  if (isTextChildArray(child)) {
    return serializeTextChildrenWithModeSync(child, path, mode);
  }

  return serializeTextNodeSync(child, path, mode);
};

const serializeTextChildrenWithModeSync = (
  children: ReadonlyArray<TextChild>,
  path: string,
  mode: TextSlotMode,
): Result.Result<string, UiValidationError> => {
  if (children.length === 1) {
    const only = children[0];

    if (only !== undefined) {
      return serializeTextChildSync(only, path, mode);
    }
  }

  let output = "";

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (child === undefined) {
      continue;
    }

    const rendered = serializeTextChildSync(child, path, mode);

    if (Result.isFailure(rendered)) {
      return rendered;
    }

    if (rendered.success.length > 0) {
      output += rendered.success;
    }
  }

  return Result.succeed(output);
};

export const serializeTextChildrenSync = (
  children: ReadonlyArray<TextChild>,
  path: string,
): Result.Result<string, UiValidationError> =>
  serializeTextChildrenWithModeSync(children, path, "full");

export const serializeInlineTextChildrenSync = (
  children: ReadonlyArray<TextChild>,
  path: string,
): Result.Result<string, UiValidationError> =>
  serializeTextChildrenWithModeSync(children, path, "inline-only");

export const serializeTextContentSync = (
  content: TextContent,
  path: string,
): Result.Result<string, UiValidationError> =>
  Predicate.isString(content)
    ? Result.succeed(content)
    : serializeTextNodeSync(content, path, "full");

export const serializeInlineTextContentSync = (
  content: TextContent,
  path: string,
): Result.Result<string, UiValidationError> =>
  Predicate.isString(content)
    ? Result.succeed(content)
    : serializeTextNodeSync(content, path, "inline-only");

const toEffect = (
  result: Result.Result<string, UiValidationError>,
): Effect.Effect<string, UiValidationError> => Effect.fromResult(result);

export const serializeTextChildren = (
  children: ReadonlyArray<TextChild>,
  path: string,
): Effect.Effect<string, UiValidationError> => toEffect(serializeTextChildrenSync(children, path));

export const serializeInlineTextChildren = (
  children: ReadonlyArray<TextChild>,
  path: string,
): Effect.Effect<string, UiValidationError> =>
  toEffect(serializeInlineTextChildrenSync(children, path));

export const serializeTextContent = (
  content: TextContent,
  path: string,
): Effect.Effect<string, UiValidationError> => toEffect(serializeTextContentSync(content, path));

export const serializeInlineTextContent = (
  content: TextContent,
  path: string,
): Effect.Effect<string, UiValidationError> =>
  toEffect(serializeInlineTextContentSync(content, path));
