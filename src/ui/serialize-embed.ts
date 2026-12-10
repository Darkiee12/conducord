import { Effect, Option, type Types } from "effect";
import { EmbedBuilder, type EmbedBuilderInput } from "effecord/builders";
import type { Embed, EmbedAuthor, EmbedField, EmbedFooter } from "effecord/model/message";
import { UiValidationError } from "#errors";
import {
  serializeInlineTextChildren,
  serializeInlineTextContent,
  serializeTextChildren,
} from "#ui/format";
import { EmbedPart, UiNode, UiPart, type EmbedNode } from "#ui/nodes";

const MAX_EMBEDS_PER_MESSAGE = 10;
const MAX_TOTAL_EMBED_CHARS = 6_000;

interface MutableEmbedAccumulator {
  title?: string;
  author?: EmbedAuthor;
  description?: string;
  footer?: EmbedFooter;
  image?: { readonly url: string };
  thumbnail?: { readonly url: string };
  readonly fields: Array<EmbedField>;
}

const flattenEmbedChildren = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
  const out: Array<UiNode> = [];

  for (const node of nodes) {
    if (UiNode.$is("Fragment")(node)) {
      out.push(...flattenEmbedChildren(node.children));
    } else {
      out.push(node);
    }
  }

  return out;
};

const applyEmbedPart = (
  part: EmbedPart,
  acc: MutableEmbedAccumulator,
  path: string,
): Effect.Effect<void, UiValidationError> =>
  EmbedPart.$match(part, {
    Title: ({ children }) =>
      Effect.gen(function* () {
        if (acc.title !== undefined) {
          return yield* new UiValidationError({
            code: "BUILDER_VALIDATION",
            path,
            limit: Option.some(1),
            actual: Option.some(2),
            message: "Embed can contain at most 1 <EmbedTitle> child.",
          });
        }

        acc.title = yield* serializeInlineTextChildren(children, `${path}.EmbedTitle`);
      }),
    Author: ({ name, url, iconUrl }) =>
      Effect.sync(() => {
        const author: Types.Mutable<EmbedAuthor> = { name };

        if (Option.isSome(url)) {
          author.url = url.value;
        }

        if (Option.isSome(iconUrl)) {
          author.iconUrl = iconUrl.value;
        }

        acc.author = author;
      }),
    Description: ({ children }) =>
      Effect.gen(function* () {
        acc.description = yield* serializeTextChildren(children, `${path}.EmbedDescription`);
      }),
    Footer: ({ text, iconUrl }) =>
      Effect.sync(() => {
        const footer: Types.Mutable<EmbedFooter> = { text };

        if (Option.isSome(iconUrl)) {
          footer.iconUrl = iconUrl.value;
        }

        acc.footer = footer;
      }),
    Field: ({ name, value, inline }) =>
      Effect.gen(function* () {
        const renderedName = yield* serializeInlineTextContent(name, `${path}.EmbedField.name`);
        const renderedValue = yield* serializeTextChildren(value, `${path}.EmbedField`);
        const field: Types.Mutable<EmbedField> = { name: renderedName, value: renderedValue };

        if (Option.isSome(inline)) {
          field.inline = inline.value;
        }

        acc.fields.push(field);
      }),
    Image: ({ url }) =>
      Effect.sync(() => {
        acc.image = { url };
      }),
    Thumbnail: ({ url }) =>
      Effect.sync(() => {
        acc.thumbnail = { url };
      }),
  });

const toEmbedBuilderInput = (
  node: EmbedNode,
  acc: MutableEmbedAccumulator,
  title: string | undefined,
): EmbedBuilderInput => {
  const input: Types.Mutable<EmbedBuilderInput> = {};

  if (title !== undefined) {
    input.title = title;
  }

  if (Option.isSome(node.url)) {
    input.url = node.url.value;
  }

  if (Option.isSome(node.color)) {
    input.color = node.color.value;
  }

  if (Option.isSome(node.timestamp)) {
    input.timestamp = node.timestamp.value;
  }

  if (acc.author !== undefined) {
    input.author = acc.author;
  }

  if (acc.description !== undefined) {
    input.description = acc.description;
  }

  if (acc.footer !== undefined) {
    input.footer = acc.footer;
  }

  if (acc.image !== undefined) {
    input.image = acc.image;
  }

  if (acc.thumbnail !== undefined) {
    input.thumbnail = acc.thumbnail;
  }

  if (acc.fields.length > 0) {
    input.fields = acc.fields;
  }

  return input;
};

export const serializeEmbedNode = (
  node: EmbedNode,
  path: string,
): Effect.Effect<Embed, UiValidationError> =>
  Effect.gen(function* () {
    const acc: MutableEmbedAccumulator = { fields: [] };
    const flat = flattenEmbedChildren(node.children);

    for (const [index, child] of flat.entries()) {
      const childPath = `${path}[${String(index)}]:${child._tag}`;

      if (!UiNode.$is("SubNode")(child) || !UiPart.$is("Embed")(child.part)) {
        return yield* new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Embed only accepts EmbedAuthor, EmbedDescription, EmbedField, EmbedFooter, EmbedImage, EmbedThumbnail, or EmbedTitle children; received ${child._tag}.`,
        });
      }

      yield* applyEmbedPart(child.part.part, acc, childPath);
    }

    if (Option.isSome(node.title) && acc.title !== undefined) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: 'Embed cannot combine the "title" prop with <EmbedTitle>.',
      });
    }

    const title = Option.isSome(node.title)
      ? yield* serializeInlineTextContent(node.title.value, `${path}.title`)
      : acc.title;

    const builder = EmbedBuilder.make(toEmbedBuilderInput(node, acc, title));

    return yield* builder.buildEffect().pipe(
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

const embedCharCount = (embed: Embed): number => {
  let total = 0;

  if (embed.title !== undefined) {
    total += embed.title.length;
  }

  if (embed.description !== undefined) {
    total += embed.description.length;
  }

  if (embed.author !== undefined) {
    total += embed.author.name.length;
  }

  if (embed.footer !== undefined) {
    total += embed.footer.text.length;
  }

  if (embed.fields !== undefined) {
    for (const field of embed.fields) {
      total += field.name.length + field.value.length;
    }
  }

  return total;
};

export const serializeEmbedNodes = (
  nodes: ReadonlyArray<EmbedNode>,
  path: string,
): Effect.Effect<ReadonlyArray<Embed>, UiValidationError> =>
  Effect.gen(function* () {
    if (nodes.length > MAX_EMBEDS_PER_MESSAGE) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(MAX_EMBEDS_PER_MESSAGE),
        actual: Option.some(nodes.length),
        message: `Message can contain at most ${String(MAX_EMBEDS_PER_MESSAGE)} embeds.`,
      });
    }

    const built: Array<Embed> = [];
    let totalChars = 0;

    for (const [index, embedNode] of nodes.entries()) {
      const embed = yield* serializeEmbedNode(embedNode, `${path}.Embed[${String(index)}]`);
      totalChars += embedCharCount(embed);
      built.push(embed);
    }

    if (totalChars > MAX_TOTAL_EMBED_CHARS) {
      return yield* new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(MAX_TOTAL_EMBED_CHARS),
        actual: Option.some(totalChars),
        message: `Combined embed character count (${String(totalChars)}) exceeds Discord's ${String(MAX_TOTAL_EMBED_CHARS)}-character limit.`,
      });
    }

    return built;
  });
