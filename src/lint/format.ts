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
  unwrapExpression,
} from "./imports.ts";

type ImportTracker = ReturnType<typeof createImportTracker>;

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

    if (Predicate.isUndefined(current)) {
      continue;
    }

    const cooked = current.value.cooked ?? current.value.raw;
    const direct = detectRawMarkupSuggestion(cooked);

    if (Option.isSome(direct)) {
      return direct;
    }

    const next = quasis[index + 1];

    if (Predicate.isUndefined(next)) {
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

const checkExpression = (
  ctx: Effect.Success<typeof RuleContext>,
  tracker: ImportTracker,
  rawExpr: ESTree.Expression,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const expr = unwrapExpression(rawExpr);

    if (expr.type === "Literal" && Predicate.isString(expr.value)) {
      const suggestion = detectRawMarkupSuggestion(expr.value);

      if (Option.isSome(suggestion)) {
        yield* ctx.report(Diagnostic.make({ node: expr, message: suggestion.value }));
      }

      return;
    }

    if (expr.type === "TemplateLiteral") {
      const suggestion = detectTemplateLiteralSuggestion(expr);

      if (Option.isSome(suggestion)) {
        yield* ctx.report(Diagnostic.make({ node: expr, message: suggestion.value }));
      }

      return;
    }

    if (expr.type === "ConditionalExpression") {
      yield* checkExpression(ctx, tracker, expr.consequent);
      yield* checkExpression(ctx, tracker, expr.alternate);

      return;
    }

    if (expr.type === "LogicalExpression") {
      yield* checkExpression(ctx, tracker, expr.left);
      yield* checkExpression(ctx, tracker, expr.right);

      return;
    }

    if (expr.type === "JSXFragment") {
      yield* checkJsxChildren(ctx, tracker, expr.children);

      return;
    }

    if (expr.type === "JSXElement" && resolveJsxElementName(tracker, expr) === "Format") {
      yield* checkJsxChildren(ctx, tracker, expr.children);
    }
  });

const checkJsxChildren = (
  ctx: Effect.Success<typeof RuleContext>,
  tracker: ImportTracker,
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

      if (child.type === "JSXFragment") {
        yield* checkJsxChildren(ctx, tracker, child.children);

        continue;
      }

      if (child.type === "JSXElement" && resolveJsxElementName(tracker, child) === "Format") {
        yield* checkJsxChildren(ctx, tracker, child.children);

        continue;
      }

      if (
        child.type === "JSXExpressionContainer" &&
        child.expression.type !== "JSXEmptyExpression"
      ) {
        yield* checkExpression(ctx, tracker, child.expression);
      }
    }
  });

const checkMessageContentAttr = (
  ctx: Effect.Success<typeof RuleContext>,
  tracker: ImportTracker,
  node: ESTree.JSXElement,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const contentAttr = findAttribute(node, "content");

    if (Predicate.isUndefined(contentAttr) || Predicate.isNull(contentAttr.value)) {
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
      yield* checkExpression(ctx, tracker, contentAttr.value.expression);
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
            yield* checkJsxChildren(ctx, tracker, node.children);

            return;
          }

          if (component === "Message") {
            yield* checkMessageContentAttr(ctx, tracker, node);
          }
        }),
      ),
    );
  },
});
