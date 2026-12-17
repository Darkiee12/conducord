import { Effect, Option, Predicate, Ref } from "effect";
import {
  Diagnostic,
  Rule,
  RuleContext,
  Visitor,
  type CreateRule,
  type ESTree,
} from "effect-oxlint";
import {
  createImportTracker,
  findAttribute,
  recordImportDeclaration,
  resolveJsxElementName,
} from "./imports.ts";

const RAW_MENTION_PATTERN = /<@!?\d{15,22}>|<@&\d{15,22}>|<#\d{15,22}>/;
const RAW_TIMESTAMP_PATTERN = /<t:-?\d+(?::[tTdDfFR])?>/;
const FENCED_CODE_BLOCK_PATTERN = /```/;
const TEMPLATE_MENTION_PREFIX_PATTERN = /<@!?$|<@&$|<#$/;
const TEMPLATE_TIMESTAMP_PREFIX_PATTERN = /<t:$/;

const detectRawMarkupSuggestion = (text: string): Option.Option<string> => {
  if (RAW_MENTION_PATTERN.test(text)) {
    return Option.some(
      "Prefer <Mention target={{ user | role | channel }} /> over raw Discord mention syntax.",
    );
  }

  if (RAW_TIMESTAMP_PATTERN.test(text)) {
    return Option.some("Prefer <Timestamp value={...} /> over raw Discord timestamp syntax.");
  }

  if (FENCED_CODE_BLOCK_PATTERN.test(text)) {
    return Option.some("Prefer <CodeBlock language={...}> over raw fenced code blocks.");
  }

  return Option.none();
};

const detectTemplateLiteralSuggestion = (node: ESTree.TemplateLiteral): Option.Option<string> => {
  const quasis = node.quasis;

  for (let index = 0; index < quasis.length; index += 1) {
    const current = quasis[index];

    if (current === undefined) {
      continue;
    }

    const cooked = current.value.cooked ?? current.value.raw;
    const direct = detectRawMarkupSuggestion(cooked);

    if (Option.isSome(direct)) {
      return direct;
    }

    const next = quasis[index + 1];

    if (next === undefined) {
      continue;
    }

    const nextCooked = next.value.cooked ?? next.value.raw;

    if (TEMPLATE_MENTION_PREFIX_PATTERN.test(cooked) && nextCooked.startsWith(">")) {
      return Option.some(
        "Prefer <Mention target={{ user | role | channel }} /> over raw Discord mention interpolation.",
      );
    }

    if (TEMPLATE_TIMESTAMP_PREFIX_PATTERN.test(cooked) && /^(:[tTdDfFR])?>/.test(nextCooked)) {
      return Option.some(
        "Prefer <Timestamp value={...} /> over raw Discord timestamp interpolation.",
      );
    }

    if (cooked.endsWith("`") && nextCooked.startsWith("`")) {
      return Option.some(
        "Prefer <Format code>{value}</Format> over template-literal backtick interpolation.",
      );
    }
  }

  return Option.none();
};

const detectExpressionSuggestion = (expr: ESTree.Expression): Option.Option<string> => {
  if (expr.type === "Literal" && Predicate.isString(expr.value)) {
    return detectRawMarkupSuggestion(expr.value);
  }

  if (expr.type === "TemplateLiteral") {
    return detectTemplateLiteralSuggestion(expr);
  }

  return Option.none();
};

const checkJsxChildren = (
  ctx: Effect.Success<typeof RuleContext>,
  children: ReadonlyArray<ESTree.JSXChild>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (const child of children) {
      if (child.type === "JSXText") {
        const suggestion = detectRawMarkupSuggestion(child.value);

        if (Option.isSome(suggestion)) {
          yield* ctx.report(Diagnostic.make({ node: child, message: suggestion.value }));
        }

        continue;
      }

      if (
        child.type === "JSXExpressionContainer" &&
        child.expression.type !== "JSXEmptyExpression"
      ) {
        const suggestion = detectExpressionSuggestion(child.expression);

        if (Option.isSome(suggestion)) {
          yield* ctx.report(Diagnostic.make({ node: child.expression, message: suggestion.value }));
        }
      }
    }
  });

const checkMessageContentAttr = (
  ctx: Effect.Success<typeof RuleContext>,
  node: ESTree.JSXElement,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const contentAttr = findAttribute(node, "content");

    if (contentAttr === undefined || contentAttr.value === null) {
      return;
    }

    if (contentAttr.value.type === "Literal" && Predicate.isString(contentAttr.value.value)) {
      const suggestion = detectRawMarkupSuggestion(contentAttr.value.value);

      if (Option.isSome(suggestion)) {
        yield* ctx.report(Diagnostic.make({ node: contentAttr.value, message: suggestion.value }));
      }

      return;
    }

    if (
      contentAttr.value.type === "JSXExpressionContainer" &&
      contentAttr.value.expression.type !== "JSXEmptyExpression"
    ) {
      const suggestion = detectExpressionSuggestion(contentAttr.value.expression);

      if (Option.isSome(suggestion)) {
        yield* ctx.report(
          Diagnostic.make({ node: contentAttr.value.expression, message: suggestion.value }),
        );
      }
    }
  });

export const preferJsxFormatRule: CreateRule = Rule.define({
  name: "prefer-jsx-format",
  meta: Rule.meta({
    type: "suggestion",
    description:
      "Prefer conducord/ui <Format>, <CodeBlock>, <Mention>, and <Timestamp> elements over raw Discord markup in JSX text slots.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const trackerRef = yield* Ref.make(createImportTracker());

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Ref.update(trackerRef, (tracker) => recordImportDeclaration(tracker, node)),
      ),
      Visitor.on("JSXElement", (node) =>
        Effect.gen(function* () {
          const tracker = yield* Ref.get(trackerRef);
          const component = resolveJsxElementName(tracker, node);

          if (component === "TextDisplay" || component === "EmbedDescription") {
            yield* checkJsxChildren(ctx, node.children);

            return;
          }

          if (component === "Message") {
            yield* checkMessageContentAttr(ctx, node);
          }
        }),
      ),
    );
  },
});
