import { Effect, Option, Result, type Types } from "effect";
import { EmbedBuilder, type EmbedBuilderInput } from "effecord/builders";
import type { Embed, EmbedAuthor, EmbedField, EmbedFooter } from "effecord/model/message";
import { UiValidationError } from "#errors";
import {
  serializeInlineTextChildrenSync,
  serializeInlineTextContentSync,
  serializeTextChildrenSync,
} from "#ui/format";
import { EmbedPart, UiNode, UiPart, type EmbedNode } from "#ui/nodes";

const MAX_EMBEDS_PER_MESSAGE = 10;
const MAX_TOTAL_EMBED_CHARS = 6_000;

const isFragmentNode = UiNode.$is("Fragment");
const isSubNode = UiNode.$is("SubNode");
const isEmbedPart = UiPart.$is("Embed");

interface MutableEmbedAccumulator {
  title?: string;
  author?: EmbedAuthor;
  description?: string;
  footer?: EmbedFooter;
  image?: { readonly url: string };
  thumbnail?: { readonly url: string };
  readonly fields: Array<EmbedField>;
}

const appendFlattenedEmbedChildren = (nodes: ReadonlyArray<UiNode>, out: Array<UiNode>): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (node === undefined) {
      continue;
    }

    if (isFragmentNode(node)) {
      appendFlattenedEmbedChildren(node.children, out);
    } else {
      out.push(node);
    }
  }
};

const flattenEmbedChildren = (nodes: ReadonlyArray<UiNode>): ReadonlyArray<UiNode> => {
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
  appendFlattenedEmbedChildren(nodes, out);

  return out;
};

const applyEmbedPartSync = (
  part: EmbedPart,
  acc: MutableEmbedAccumulator,
  path: string,
): UiValidationError | undefined =>
  EmbedPart.$match(part, {
    Title: ({ children }) => {
      if (acc.title !== undefined) {
        return new UiValidationError({
          code: "BUILDER_VALIDATION",
          path,
          limit: Option.some(1),
          actual: Option.some(2),
          message: "Embed can contain at most 1 <EmbedTitle> child.",
        });
      }

      const rendered = serializeInlineTextChildrenSync(children, `${path}.EmbedTitle`);

      if (Result.isFailure(rendered)) {
        return rendered.failure;
      }

      acc.title = rendered.success;

      return undefined;
    },
    Author: ({ name, url, iconUrl }) => {
      const author: Types.Mutable<EmbedAuthor> = { name };

      if (Option.isSome(url)) {
        author.url = url.value;
      }

      if (Option.isSome(iconUrl)) {
        author.iconUrl = iconUrl.value;
      }

      acc.author = author;

      return undefined;
    },
    Description: ({ children }) => {
      const rendered = serializeTextChildrenSync(children, `${path}.EmbedDescription`);

      if (Result.isFailure(rendered)) {
        return rendered.failure;
      }

      acc.description = rendered.success;

      return undefined;
    },
    Footer: ({ text, iconUrl }) => {
      const footer: Types.Mutable<EmbedFooter> = { text };

      if (Option.isSome(iconUrl)) {
        footer.iconUrl = iconUrl.value;
      }

      acc.footer = footer;

      return undefined;
    },
    Field: ({ name, value, inline }) => {
      const renderedName = serializeInlineTextContentSync(name, `${path}.EmbedField.name`);

      if (Result.isFailure(renderedName)) {
        return renderedName.failure;
      }

      const renderedValue = serializeTextChildrenSync(value, `${path}.EmbedField`);

      if (Result.isFailure(renderedValue)) {
        return renderedValue.failure;
      }

      const field: Types.Mutable<EmbedField> = {
        name: renderedName.success,
        value: renderedValue.success,
      };

      if (Option.isSome(inline)) {
        field.inline = inline.value;
      }

      acc.fields.push(field);

      return undefined;
    },
    Image: ({ url }) => {
      acc.image = { url };

      return undefined;
    },
    Thumbnail: ({ url }) => {
      acc.thumbnail = { url };

      return undefined;
    },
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

export const serializeEmbedNodeSync = (
  node: EmbedNode,
  path: string,
): Result.Result<Embed, UiValidationError> => {
  const acc: MutableEmbedAccumulator = { fields: [] };
  const flat = flattenEmbedChildren(node.children);

  for (let index = 0; index < flat.length; index += 1) {
    const child = flat[index];

    if (child === undefined) {
      continue;
    }

    const childPath = `${path}[${String(index)}]:${child._tag}`;

    if (!isSubNode(child) || !isEmbedPart(child.part)) {
      return Result.fail(
        new UiValidationError({
          code: "INVALID_NESTING",
          path: childPath,
          limit: Option.none(),
          actual: Option.none(),
          message: `Embed only accepts EmbedAuthor, EmbedDescription, EmbedField, EmbedFooter, EmbedImage, EmbedThumbnail, or EmbedTitle children; received ${child._tag}.`,
        }),
      );
    }

    const partError = applyEmbedPartSync(child.part.part, acc, childPath);

    if (partError !== undefined) {
      return Result.fail(partError);
    }
  }

  if (Option.isSome(node.title) && acc.title !== undefined) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: 'Embed cannot combine the "title" prop with <EmbedTitle>.',
      }),
    );
  }

  let title = acc.title;

  if (Option.isSome(node.title)) {
    const renderedTitle = serializeInlineTextContentSync(node.title.value, `${path}.title`);

    if (Result.isFailure(renderedTitle)) {
      return Result.fail(renderedTitle.failure);
    }

    title = renderedTitle.success;
  }

  const built = EmbedBuilder.make(toEmbedBuilderInput(node, acc, title)).buildResult();

  if (Result.isFailure(built)) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.none(),
        actual: Option.none(),
        message: built.failure.message,
      }),
    );
  }

  return Result.succeed(built.success);
};

export const serializeEmbedNode = (
  node: EmbedNode,
  path: string,
): Effect.Effect<Embed, UiValidationError> => Effect.fromResult(serializeEmbedNodeSync(node, path));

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
    for (let i = 0; i < embed.fields.length; i += 1) {
      const field = embed.fields[i];

      if (field !== undefined) {
        total += field.name.length + field.value.length;
      }
    }
  }

  return total;
};

export const serializeEmbedNodesSync = (
  nodes: ReadonlyArray<EmbedNode>,
  path: string,
): Result.Result<ReadonlyArray<Embed>, UiValidationError> => {
  if (nodes.length > MAX_EMBEDS_PER_MESSAGE) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(MAX_EMBEDS_PER_MESSAGE),
        actual: Option.some(nodes.length),
        message: `Message can contain at most ${String(MAX_EMBEDS_PER_MESSAGE)} embeds.`,
      }),
    );
  }

  const built: Array<Embed> = [];
  let totalChars = 0;

  for (let index = 0; index < nodes.length; index += 1) {
    const embedNode = nodes[index];

    if (embedNode === undefined) {
      continue;
    }

    const embed = serializeEmbedNodeSync(embedNode, `${path}.Embed[${String(index)}]`);

    if (Result.isFailure(embed)) {
      return Result.fail(embed.failure);
    }

    totalChars += embedCharCount(embed.success);
    built.push(embed.success);
  }

  if (totalChars > MAX_TOTAL_EMBED_CHARS) {
    return Result.fail(
      new UiValidationError({
        code: "BUILDER_VALIDATION",
        path,
        limit: Option.some(MAX_TOTAL_EMBED_CHARS),
        actual: Option.some(totalChars),
        message: `Combined embed character count (${String(totalChars)}) exceeds Discord's ${String(MAX_TOTAL_EMBED_CHARS)}-character limit.`,
      }),
    );
  }

  return Result.succeed(built);
};

export const serializeEmbedNodes = (
  nodes: ReadonlyArray<EmbedNode>,
  path: string,
): Effect.Effect<ReadonlyArray<Embed>, UiValidationError> =>
  Effect.fromResult(serializeEmbedNodesSync(nodes, path));
