import { Effect, Match, Option, Predicate, Ref } from "effect";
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

const reportSuggestion = (
  ctx: Effect.Success<typeof RuleContext>,
  node: ESTree.Node,
  suggestion: Option.Option<string>,
): Effect.Effect<void> =>
  Option.match(suggestion, {
    onNone: () => Effect.void,
    onSome: (message) => ctx.report(Diagnostic.make({ node, message })),
  });

const checkExpression = (
  ctx: Effect.Success<typeof RuleContext>,
  tracker: ImportTracker,
  rawExpr: ESTree.Expression,
): Effect.Effect<void> =>
  Match.value(unwrapExpression(rawExpr)).pipe(
    Match.withReturnType<Effect.Effect<void>>(),
    Match.discriminators("type")({
      Literal: (expr) =>
        Predicate.isString(expr.value)
          ? reportSuggestion(ctx, expr, detectRawMarkupSuggestion(expr.value))
          : Effect.void,
      TemplateLiteral: (expr) => reportSuggestion(ctx, expr, detectTemplateLiteralSuggestion(expr)),
      ConditionalExpression: (expr) =>
        Effect.andThen(
          checkExpression(ctx, tracker, expr.consequent),
          checkExpression(ctx, tracker, expr.alternate),
        ),
      LogicalExpression: (expr) =>
        Effect.andThen(
          checkExpression(ctx, tracker, expr.left),
          checkExpression(ctx, tracker, expr.right),
        ),
      JSXFragment: (expr) => checkJsxChildren(ctx, tracker, expr.children),
      JSXElement: (expr) =>
        resolveJsxElementName(tracker, expr) === "Format"
          ? checkJsxChildren(ctx, tracker, expr.children)
          : Effect.void,
    }),
    Match.orElse(() => Effect.void),
  );

const checkJsxChild = (
  ctx: Effect.Success<typeof RuleContext>,
  tracker: ImportTracker,
  child: ESTree.JSXChild,
): Effect.Effect<void> =>
  Match.value(child).pipe(
    Match.withReturnType<Effect.Effect<void>>(),
    Match.discriminatorsExhaustive("type")({
      JSXText: (node) => reportSuggestion(ctx, node, detectRawMarkupSuggestion(node.value)),
      JSXFragment: (node) => checkJsxChildren(ctx, tracker, node.children),
      JSXElement: (node) =>
        resolveJsxElementName(tracker, node) === "Format"
          ? checkJsxChildren(ctx, tracker, node.children)
          : Effect.void,
      JSXExpressionContainer: (node) =>
        node.expression.type === "JSXEmptyExpression"
          ? Effect.void
          : checkExpression(ctx, tracker, node.expression),
      JSXSpreadChild: () => Effect.void,
    }),
  );

const checkJsxChildren = (
  ctx: Effect.Success<typeof RuleContext>,
  tracker: ImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
): Effect.Effect<void> =>
  Effect.forEach(children, (child) => checkJsxChild(ctx, tracker, child), { discard: true });

const checkMessageContentAttr = (
  ctx: Effect.Success<typeof RuleContext>,
  tracker: ImportTracker,
  node: ESTree.JSXElement,
): Effect.Effect<void> => {
  const contentAttr = findAttribute(node, "content");

  if (Predicate.isUndefined(contentAttr) || Predicate.isNull(contentAttr.value)) {
    return Effect.void;
  }

  return Match.value(contentAttr.value).pipe(
    Match.withReturnType<Effect.Effect<void>>(),
    Match.discriminatorsExhaustive("type")({
      Literal: (value) =>
        Predicate.isString(value.value)
          ? reportSuggestion(ctx, value, detectRawMarkupSuggestion(value.value))
          : Effect.void,
      JSXExpressionContainer: (value) =>
        value.expression.type === "JSXEmptyExpression"
          ? Effect.void
          : checkExpression(ctx, tracker, value.expression),
      JSXElement: () => Effect.void,
      JSXFragment: () => Effect.void,
    }),
  );
};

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
