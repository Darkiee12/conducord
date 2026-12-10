import { Effect, Option, Predicate, type DateTime } from "effect";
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

const isValidLinkUrl = (url: string): boolean => {
  if (url.length === 0 || /[\s)]/.test(url)) {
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

const applyInlineWrappers = (
  base: string,
  part: Extract<TextPart, { readonly _tag: "Format" }>,
  path: string,
  mode: TextSlotMode,
): Effect.Effect<string, UiValidationError> =>
  Effect.gen(function* () {
    if (mode === "inline-only" && hasDisallowedInlineOnlyModifier(part)) {
      return yield* new UiValidationError({
        code: "INVALID_TEXT_CHILD",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message:
          "Embed title and field name only support inline Format styles (bold, italic, underline, strikethrough, spoiler, code); link, heading, subtext, quote, and blockQuote are not supported.",
      });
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
        return yield* new UiValidationError({
          code: "INVALID_TEXT_CHILD",
          path,
          limit: Option.none(),
          actual: Option.none(),
          message: "Format link must be a valid http:// or https:// URL without spaces or ')'.",
        });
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

    return result;
  });

const serializeTextPart = (
  part: TextPart,
  path: string,
  mode: TextSlotMode,
): Effect.Effect<string, UiValidationError> =>
  TextPart.$match(part, {
    Format: (formatPart) =>
      Effect.gen(function* () {
        const inner = yield* serializeTextChildrenWithMode(
          formatPart.children,
          `${path}.Format`,
          mode,
        );

        return yield* applyInlineWrappers(inner, formatPart, `${path}.Format`, mode);
      }),
    CodeBlock: ({ language, content }) =>
      Effect.gen(function* () {
        if (mode === "inline-only") {
          return yield* new UiValidationError({
            code: "INVALID_TEXT_CHILD",
            path: `${path}.CodeBlock`,
            limit: Option.none(),
            actual: Option.none(),
            message: "CodeBlock is not supported inside embed title or field name.",
          });
        }

        if (Option.isSome(language) && /[\r\n`]/.test(language.value)) {
          return yield* new UiValidationError({
            code: "INVALID_TEXT_CHILD",
            path: `${path}.CodeBlock`,
            limit: Option.none(),
            actual: Option.none(),
            message: "CodeBlock language tag cannot contain newlines or backticks.",
          });
        }

        const safeContent = content.replaceAll("```", "`\u200b``");

        return Option.match(language, {
          onNone: () => codeBlock(safeContent),
          onSome: (lang) => codeBlock(safeContent, lang),
        });
      }),
    Mention: ({ target }) =>
      mode === "inline-only"
        ? Effect.fail(
            new UiValidationError({
              code: "INVALID_TEXT_CHILD",
              path: `${path}.Mention`,
              limit: Option.none(),
              actual: Option.none(),
              message: "Mention is not supported inside embed title or field name.",
            }),
          )
        : Effect.succeed(formatMentionTarget(target)),
    Timestamp: ({ value, style }) =>
      Effect.succeed(
        Option.match(style, {
          onNone: () => timestamp(value),
          onSome: (resolvedStyle) => timestamp(value, resolvedStyle),
        }),
      ),
  });

const serializeTextNode = (
  node: UiNode,
  path: string,
  mode: TextSlotMode,
): Effect.Effect<string, UiValidationError> => {
  if (UiNode.$is("Fragment")(node)) {
    return serializeTextChildrenWithMode(node.children, path, mode);
  }

  if (UiNode.$is("SubNode")(node) && UiPart.$is("Text")(node.part)) {
    return serializeTextPart(node.part.part, path, mode);
  }

  return Effect.fail(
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

const serializeTextChild = (
  child: TextChild,
  path: string,
  mode: TextSlotMode,
): Effect.Effect<string, UiValidationError> => {
  if (Predicate.isNullish(child) || Predicate.isBoolean(child)) {
    return Effect.succeed("");
  }

  if (Predicate.isString(child)) {
    return Effect.succeed(child);
  }

  if (Predicate.isNumber(child)) {
    return Effect.succeed(String(child));
  }

  if (isTextChildArray(child)) {
    return serializeTextChildrenWithMode(child, path, mode);
  }

  return serializeTextNode(child, path, mode);
};

const serializeTextChildrenWithMode = (
  children: ReadonlyArray<TextChild>,
  path: string,
  mode: TextSlotMode,
): Effect.Effect<string, UiValidationError> =>
  Effect.gen(function* () {
    const parts: Array<string> = [];

    for (const child of children) {
      const rendered = yield* serializeTextChild(child, path, mode);

      if (rendered.length > 0) {
        parts.push(rendered);
      }
    }

    return parts.join("");
  });

export const serializeTextChildren = (
  children: ReadonlyArray<TextChild>,
  path: string,
): Effect.Effect<string, UiValidationError> =>
  serializeTextChildrenWithMode(children, path, "full");

export const serializeInlineTextChildren = (
  children: ReadonlyArray<TextChild>,
  path: string,
): Effect.Effect<string, UiValidationError> =>
  serializeTextChildrenWithMode(children, path, "inline-only");

export const serializeTextContent = (
  content: TextContent,
  path: string,
): Effect.Effect<string, UiValidationError> =>
  Predicate.isString(content) ? Effect.succeed(content) : serializeTextNode(content, path, "full");

export const serializeInlineTextContent = (
  content: TextContent,
  path: string,
): Effect.Effect<string, UiValidationError> =>
  Predicate.isString(content)
    ? Effect.succeed(content)
    : serializeTextNode(content, path, "inline-only");
