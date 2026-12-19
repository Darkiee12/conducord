import { Effect, Ref } from "effect";
import {
  Diagnostic,
  Rule,
  RuleContext,
  Visitor,
  type CreateRule,
  type ESTree,
} from "effect-oxlint";
import {
  COLLAPSIBLE_ITEM_CHILDREN,
  CONTAINER_CHILDREN,
  ENTITY_SELECT_COMPONENTS,
  MODAL_CHILDREN,
  V2_COMPONENTS,
  type ConducordUiComponentName,
} from "#ui/grammar";
import {
  createImportTracker,
  extractStaticBooleanAttr,
  extractStaticBooleanExpr,
  extractStaticValueKeyAttr,
  extractStaticValueKeyExpr,
  findAttribute,
  hasDefinedProp,
  recordImportDeclaration,
  resolveJsxElementName,
  unwrapExpression,
  type ConducordImportTracker,
} from "./imports.ts";

interface CountInterval {
  readonly min: number;
  readonly max: number;
  readonly isDynamic: boolean;
  readonly hasWrapper: boolean;
}

const ZERO_INTERVAL: CountInterval = {
  min: 0,
  max: 0,
  isDynamic: false,
  hasWrapper: false,
};

const ONE_INTERVAL: CountInterval = {
  min: 1,
  max: 1,
  isDynamic: false,
  hasWrapper: false,
};

const DYNAMIC_INTERVAL: CountInterval = {
  min: 0,
  max: 0,
  isDynamic: true,
  hasWrapper: false,
};

const WRAPPER_INTERVAL: CountInterval = {
  min: 0,
  max: 0,
  isDynamic: false,
  hasWrapper: true,
};

const sumIntervals = (left: CountInterval, right: CountInterval): CountInterval => ({
  min: left.min + right.min,
  max: left.max + right.max,
  isDynamic: left.isDynamic || right.isDynamic,
  hasWrapper: left.hasWrapper || right.hasWrapper,
});

const unionIntervals = (left: CountInterval, right: CountInterval): CountInterval => ({
  min: Math.min(left.min, right.min),
  max: Math.max(left.max, right.max),
  isDynamic: left.isDynamic || right.isDynamic,
  hasWrapper: left.hasWrapper || right.hasWrapper,
});

const optionalInterval = (inner: CountInterval): CountInterval => ({
  min: 0,
  max: inner.max,
  isDynamic: inner.isDynamic,
  hasWrapper: inner.hasWrapper,
});

const isIgnorableLiteral = (expr: ESTree.Expression): boolean =>
  expr.type === "Literal" && (expr.value === null || typeof expr.value === "boolean");

const isUndefinedIdentifier = (expr: ESTree.Expression): boolean =>
  expr.type === "Identifier" && expr.name === "undefined";

type ElementMatcher = (component: ConducordUiComponentName) => boolean;

const countMatchingElement = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  matches: ElementMatcher,
): CountInterval => {
  const component = resolveJsxElementName(tracker, node);

  if (component === "Fragment") {
    return countMatchingChildren(tracker, node.children, matches);
  }

  if (component === undefined) {
    return WRAPPER_INTERVAL;
  }

  return matches(component) ? ONE_INTERVAL : ZERO_INTERVAL;
};

const countMatchingArray = (
  tracker: ConducordImportTracker,
  arrayExpr: ESTree.ArrayExpression,
  matches: ElementMatcher,
): CountInterval => {
  let acc = ZERO_INTERVAL;

  for (const elem of arrayExpr.elements) {
    if (elem === null) {
      continue;
    }

    if (elem.type === "SpreadElement") {
      acc = sumIntervals(acc, DYNAMIC_INTERVAL);
    } else {
      acc = sumIntervals(acc, countMatchingExpression(tracker, elem, matches));
    }
  }

  return acc;
};

const countMatchingExpression = (
  tracker: ConducordImportTracker,
  expr: ESTree.Expression,
  matches: ElementMatcher,
): CountInterval => {
  const unwrapped = unwrapExpression(expr);

  if (isIgnorableLiteral(unwrapped) || isUndefinedIdentifier(unwrapped)) {
    return ZERO_INTERVAL;
  }

  if (unwrapped.type === "JSXElement") {
    return countMatchingElement(tracker, unwrapped, matches);
  }

  if (unwrapped.type === "JSXFragment") {
    return countMatchingChildren(tracker, unwrapped.children, matches);
  }

  if (unwrapped.type === "ArrayExpression") {
    return countMatchingArray(tracker, unwrapped, matches);
  }

  if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator === "&&") {
      return optionalInterval(countMatchingExpression(tracker, unwrapped.right, matches));
    }

    return unionIntervals(
      countMatchingExpression(tracker, unwrapped.left, matches),
      countMatchingExpression(tracker, unwrapped.right, matches),
    );
  }

  if (unwrapped.type === "ConditionalExpression") {
    return unionIntervals(
      countMatchingExpression(tracker, unwrapped.consequent, matches),
      countMatchingExpression(tracker, unwrapped.alternate, matches),
    );
  }

  return DYNAMIC_INTERVAL;
};

const countMatchingChildren = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
  matches: ElementMatcher,
): CountInterval => {
  let acc = ZERO_INTERVAL;

  for (const child of children) {
    if (child.type === "JSXElement") {
      acc = sumIntervals(acc, countMatchingElement(tracker, child, matches));
    } else if (child.type === "JSXFragment") {
      acc = sumIntervals(acc, countMatchingChildren(tracker, child.children, matches));
    } else if (child.type === "JSXSpreadChild") {
      acc = sumIntervals(acc, DYNAMIC_INTERVAL);
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      acc = sumIntervals(acc, countMatchingExpression(tracker, child.expression, matches));
    }
  }

  return acc;
};

const countArrayPropExpression = (expr: ESTree.Expression): CountInterval => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "ArrayExpression") {
    let min = 0;
    let max = 0;
    let isDynamic = false;

    for (const elem of unwrapped.elements) {
      if (elem === null) {
        continue;
      }

      if (elem.type === "SpreadElement") {
        isDynamic = true;
      } else {
        min += 1;
        max += 1;
      }
    }

    return { min, max, isDynamic, hasWrapper: false };
  }

  if (unwrapped.type === "ConditionalExpression") {
    return unionIntervals(
      countArrayPropExpression(unwrapped.consequent),
      countArrayPropExpression(unwrapped.alternate),
    );
  }

  return DYNAMIC_INTERVAL;
};

const countArrayProp = (node: ESTree.JSXElement, propName: string): CountInterval | undefined => {
  const attr = findAttribute(node, propName);

  if (attr === undefined || attr.value === null) {
    return undefined;
  }

  if (
    attr.value.type === "JSXExpressionContainer" &&
    attr.value.expression.type !== "JSXEmptyExpression"
  ) {
    const unwrapped = unwrapExpression(attr.value.expression);

    if (isUndefinedIdentifier(unwrapped)) {
      return undefined;
    }

    return countArrayPropExpression(unwrapped);
  }

  return DYNAMIC_INTERVAL;
};

const COMPONENT_COUNTED_IN_V2: ReadonlySet<ConducordUiComponentName> = new Set([
  "ActionRow",
  "Button",
  "OverflowMenu",
  "MenuActionItem",
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
  "Section",
  "TextDisplay",
  "Thumbnail",
  "MediaGallery",
  "File",
  "Separator",
  "Container",
  "Collapsible",
]);

const countV2Attribute = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  attrName: string,
): CountInterval => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined || attr.value === null || attr.value.type === "Literal") {
    return ZERO_INTERVAL;
  }

  if (attr.value.type === "JSXElement") {
    return countV2Element(tracker, attr.value);
  }

  if (attr.value.type === "JSXFragment") {
    return countV2Children(tracker, attr.value.children);
  }

  if (attr.value.expression.type !== "JSXEmptyExpression") {
    return countV2Expression(tracker, attr.value.expression);
  }

  return ZERO_INTERVAL;
};

const countV2Element = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): CountInterval => {
  const component = resolveJsxElementName(tracker, node);

  if (component === "Fragment") {
    return countV2Children(tracker, node.children);
  }

  if (component === undefined) {
    return WRAPPER_INTERVAL;
  }

  const self = COMPONENT_COUNTED_IN_V2.has(component) ? ONE_INTERVAL : ZERO_INTERVAL;

  const accessory =
    component === "Section" ? countV2Attribute(tracker, node, "accessory") : ZERO_INTERVAL;

  const children = countV2Children(tracker, node.children);

  return sumIntervals(sumIntervals(self, accessory), children);
};

const countV2Expression = (
  tracker: ConducordImportTracker,
  expr: ESTree.Expression,
): CountInterval => {
  const unwrapped = unwrapExpression(expr);

  if (isIgnorableLiteral(unwrapped) || isUndefinedIdentifier(unwrapped)) {
    return ZERO_INTERVAL;
  }

  if (unwrapped.type === "JSXElement") {
    return countV2Element(tracker, unwrapped);
  }

  if (unwrapped.type === "JSXFragment") {
    return countV2Children(tracker, unwrapped.children);
  }

  if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator === "&&") {
      return optionalInterval(countV2Expression(tracker, unwrapped.right));
    }

    return unionIntervals(
      countV2Expression(tracker, unwrapped.left),
      countV2Expression(tracker, unwrapped.right),
    );
  }

  if (unwrapped.type === "ConditionalExpression") {
    return unionIntervals(
      countV2Expression(tracker, unwrapped.consequent),
      countV2Expression(tracker, unwrapped.alternate),
    );
  }

  return DYNAMIC_INTERVAL;
};

const countV2Children = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
): CountInterval => {
  let acc = ZERO_INTERVAL;

  for (const child of children) {
    if (child.type === "JSXElement") {
      acc = sumIntervals(acc, countV2Element(tracker, child));
    } else if (child.type === "JSXFragment") {
      acc = sumIntervals(acc, countV2Children(tracker, child.children));
    } else if (child.type === "JSXSpreadChild") {
      acc = sumIntervals(acc, DYNAMIC_INTERVAL);
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      acc = sumIntervals(acc, countV2Expression(tracker, child.expression));
    }
  }

  return acc;
};

interface BoundsDiagnostic {
  readonly kind: "error" | "warn";
  readonly message: string;
  readonly node?: ESTree.Node;
}

const evaluateBounds = (
  label: string,
  interval: CountInterval,
  minLimit: number,
  maxLimit: number,
): BoundsDiagnostic | undefined => {
  if (interval.min > maxLimit || (!interval.isDynamic && interval.max > maxLimit)) {
    return {
      kind: "error",
      message: `${label} allows at most ${String(maxLimit)} item(s), but can render ${String(Math.max(interval.min, interval.max))}.`,
    };
  }

  if (!interval.isDynamic && !interval.hasWrapper && interval.max < minLimit) {
    return {
      kind: "error",
      message: `${label} requires at least ${String(minLimit)} item(s), received ${String(interval.max)}.`,
    };
  }

  if (interval.isDynamic) {
    return {
      kind: "warn",
      message: `${label} has dynamic items; ensure runtime count stays within Discord's ${String(minLimit)}-${String(maxLimit)} limit.`,
    };
  }

  if (!interval.hasWrapper && interval.min < minLimit && interval.max >= minLimit) {
    return {
      kind: "warn",
      message: `${label} may render fewer than ${String(minLimit)} item(s) in some conditional branches (Discord requires ${String(minLimit)}-${String(maxLimit)}).`,
    };
  }

  return undefined;
};

const hasAnyMeaningfulChildren = (children: ReadonlyArray<ESTree.JSXChild>): boolean =>
  children.some((child) => {
    if (child.type === "JSXText") {
      return child.value.trim().length > 0;
    }

    if (child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression") {
      return false;
    }

    return true;
  });

const checkPropOrChildrenBounds = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  label: string,
  propName: string,
  childTag: ConducordUiComponentName,
  minLimit: number,
  maxLimit: number,
): ReadonlyArray<BoundsDiagnostic> => {
  const hasProp = hasDefinedProp(node, propName);
  const hasChildren = hasAnyMeaningfulChildren(node.children);

  if (hasProp && hasChildren) {
    return [
      {
        kind: "error",
        message: `${label} cannot combine the "${propName}" prop with <${childTag}> children.`,
      },
    ];
  }

  const interval = hasProp
    ? (countArrayProp(node, propName) ?? ZERO_INTERVAL)
    : countMatchingChildren(tracker, node.children, (tag) => tag === childTag);

  const diag = evaluateBounds(label, interval, minLimit, maxLimit);

  return diag !== undefined ? [diag] : [];
};

const EMBED_SINGLETON_TAGS: ReadonlyArray<ConducordUiComponentName> = [
  "EmbedAuthor",
  "EmbedDescription",
  "EmbedFooter",
  "EmbedImage",
  "EmbedThumbnail",
  "EmbedTitle",
];

const checkEmbedBounds = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): ReadonlyArray<BoundsDiagnostic> => {
  const out: Array<BoundsDiagnostic> = [];

  const fields = countMatchingChildren(tracker, node.children, (tag) => tag === "EmbedField");
  const fieldsDiag = evaluateBounds("Embed fields", fields, 0, 25);

  if (fieldsDiag !== undefined) {
    out.push(fieldsDiag);
  }

  for (const tag of EMBED_SINGLETON_TAGS) {
    const count = countMatchingChildren(tracker, node.children, (c) => c === tag);

    if (count.min > 1 || (!count.isDynamic && count.max > 1)) {
      out.push({
        kind: "error",
        message: `Embed can contain at most 1 <${tag}> child.`,
      });
    }
  }

  if (hasDefinedProp(node, "title")) {
    const titleCount = countMatchingChildren(tracker, node.children, (c) => c === "EmbedTitle");

    if (titleCount.max > 0 || titleCount.isDynamic) {
      out.push({
        kind: "error",
        message: 'Embed cannot combine the "title" prop with <EmbedTitle>.',
      });
    }
  }

  return out;
};

const checkPollBounds = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): ReadonlyArray<BoundsDiagnostic> => {
  const out: Array<BoundsDiagnostic> = [];

  const questions = countMatchingChildren(tracker, node.children, (tag) => tag === "PollQuestion");
  const qDiag = evaluateBounds("Poll question", questions, 1, 1);

  if (qDiag !== undefined) {
    out.push(qDiag);
  }

  const answers = countMatchingChildren(tracker, node.children, (tag) => tag === "PollAnswer");
  const aDiag = evaluateBounds("Poll answers", answers, 1, 10);

  if (aDiag !== undefined) {
    out.push(aDiag);
  }

  return out;
};

const checkMessageBounds = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): ReadonlyArray<BoundsDiagnostic> => {
  const out: Array<BoundsDiagnostic> = [];

  const embeds = countMatchingChildren(tracker, node.children, (tag) => tag === "Embed");
  const embedDiag = evaluateBounds("Message embeds", embeds, 0, 10);

  if (embedDiag !== undefined) {
    out.push(embedDiag);
  }

  const polls = countMatchingChildren(tracker, node.children, (tag) => tag === "Poll");
  const pollDiag = evaluateBounds("Message poll", polls, 0, 1);

  if (pollDiag !== undefined) {
    out.push(pollDiag);
  }

  const v2Markers = countMatchingChildren(tracker, node.children, (tag) => V2_COMPONENTS.has(tag));

  if (v2Markers.max > 0 || v2Markers.isDynamic) {
    const total = countV2Children(tracker, node.children);

    if (total.min > 40 || (!total.isDynamic && total.max > 40)) {
      out.push({
        kind: "error",
        message: `Components v2 Message allows at most 40 total components, but can render ${String(Math.max(total.min, total.max))}.`,
      });
    } else if (v2Markers.isDynamic) {
      out.push({
        kind: "warn",
        message:
          "Components v2 Message has dynamic children; ensure total nested component count stays within Discord's 1-40 limit.",
      });
    }
  }

  return out;
};

const ACTION_ROW_ALL_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "Button",
  "OverflowMenu",
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
  "TextInput",
]);

const checkActionRowBounds = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): ReadonlyArray<BoundsDiagnostic> => {
  const interval = countMatchingChildren(tracker, node.children, (tag) =>
    ACTION_ROW_ALL_CHILDREN.has(tag),
  );

  if (!interval.isDynamic && !interval.hasWrapper && interval.max < 1) {
    return [
      {
        kind: "error",
        message: "ActionRow requires at least 1 component, received 0.",
      },
    ];
  }

  if (interval.isDynamic && interval.min <= 5) {
    return [
      {
        kind: "warn",
        message:
          "ActionRow has dynamic children; ensure runtime count stays within Discord's 1-5 buttons or 1 select limit.",
      },
    ];
  }

  if (!interval.hasWrapper && interval.min < 1 && interval.max >= 1) {
    return [
      {
        kind: "warn",
        message:
          "ActionRow may render 0 components in some conditional branches (Discord requires at least 1).",
      },
    ];
  }

  return [];
};

const evaluateSingleBounds = (
  label: string,
  interval: CountInterval,
  minAllowed: number,
  maxAllowed: number,
): ReadonlyArray<BoundsDiagnostic> => {
  const diag = evaluateBounds(label, interval, minAllowed, maxAllowed);

  return diag !== undefined ? [diag] : [];
};

interface OptionScanState {
  readonly seen: Set<string>;
  defaultCount: number;
}

const cloneOptionScanState = (state: OptionScanState): OptionScanState => ({
  seen: new Set(state.seen),
  defaultCount: state.defaultCount,
});

const mergeExclusiveOptionScanState = (
  target: OptionScanState,
  left: OptionScanState,
  right: OptionScanState,
): void => {
  for (const key of left.seen) {
    target.seen.add(key);
  }

  for (const key of right.seen) {
    target.seen.add(key);
  }

  target.defaultCount = Math.max(left.defaultCount, right.defaultCount);
};

const findObjectPropertyValue = (
  obj: ESTree.ObjectExpression,
  propName: string,
): ESTree.Expression | undefined => {
  for (const prop of obj.properties) {
    if (prop.type !== "Property" || prop.computed) {
      continue;
    }

    if (
      (prop.key.type === "Identifier" && prop.key.name === propName) ||
      (prop.key.type === "Literal" && prop.key.value === propName)
    ) {
      return prop.value;
    }
  }

  return undefined;
};

const scanOptionObjectArrayExpr = (
  expr: ESTree.Expression,
  component: ConducordUiComponentName,
  checkSingleDefault: boolean,
  out: Array<BoundsDiagnostic>,
): void => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "ConditionalExpression") {
    scanOptionObjectArrayExpr(unwrapped.consequent, component, checkSingleDefault, out);
    scanOptionObjectArrayExpr(unwrapped.alternate, component, checkSingleDefault, out);

    return;
  }

  if (unwrapped.type !== "ArrayExpression") {
    return;
  }

  const seen = new Set<string>();
  let defaultCount = 0;

  for (const elem of unwrapped.elements) {
    if (elem === null || elem.type !== "ObjectExpression") {
      continue;
    }

    const valueExpr = findObjectPropertyValue(elem, "value");

    if (valueExpr !== undefined) {
      const valueKey = extractStaticValueKeyExpr(valueExpr);

      if (valueKey !== undefined) {
        if (seen.has(valueKey.key)) {
          out.push({
            kind: "error",
            node: elem,
            message: `Duplicate option value ${valueKey.display} in ${component}.`,
          });
        } else {
          seen.add(valueKey.key);
        }
      }
    }

    if (checkSingleDefault) {
      const defaultExpr = findObjectPropertyValue(elem, "default");

      if (defaultExpr !== undefined && extractStaticBooleanExpr(defaultExpr) === true) {
        defaultCount += 1;

        if (defaultCount > 1) {
          out.push({
            kind: "error",
            node: elem,
            message: "RadioGroup can have at most 1 default option.",
          });
        }
      }
    }
  }
};

const scanOptionElement = (
  tracker: ConducordImportTracker,
  element: ESTree.JSXElement,
  parentComponent: ConducordUiComponentName,
  childTag: ConducordUiComponentName,
  checkSingleDefault: boolean,
  state: OptionScanState,
  out: Array<BoundsDiagnostic>,
): void => {
  const resolved = resolveJsxElementName(tracker, element);

  if (resolved === "Fragment") {
    scanOptionChildren(
      tracker,
      element.children,
      parentComponent,
      childTag,
      checkSingleDefault,
      state,
      out,
    );

    return;
  }

  if (resolved !== childTag) {
    return;
  }

  const valueKey = extractStaticValueKeyAttr(element, "value");

  if (valueKey !== undefined) {
    if (state.seen.has(valueKey.key)) {
      out.push({
        kind: "error",
        node: element,
        message: `Duplicate option value ${valueKey.display} in ${parentComponent}.`,
      });
    } else {
      state.seen.add(valueKey.key);
    }
  }

  if (checkSingleDefault && extractStaticBooleanAttr(element, "default") === true) {
    state.defaultCount += 1;

    if (state.defaultCount > 1) {
      out.push({
        kind: "error",
        node: element,
        message: "RadioGroup can have at most 1 default option.",
      });
    }
  }
};

const scanOptionExpression = (
  tracker: ConducordImportTracker,
  expr: ESTree.Expression,
  parentComponent: ConducordUiComponentName,
  childTag: ConducordUiComponentName,
  checkSingleDefault: boolean,
  state: OptionScanState,
  out: Array<BoundsDiagnostic>,
): void => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "JSXElement") {
    scanOptionElement(
      tracker,
      unwrapped,
      parentComponent,
      childTag,
      checkSingleDefault,
      state,
      out,
    );
  } else if (unwrapped.type === "JSXFragment") {
    scanOptionChildren(
      tracker,
      unwrapped.children,
      parentComponent,
      childTag,
      checkSingleDefault,
      state,
      out,
    );
  } else if (unwrapped.type === "ArrayExpression") {
    for (const elem of unwrapped.elements) {
      if (elem !== null && elem.type !== "SpreadElement") {
        scanOptionExpression(
          tracker,
          elem,
          parentComponent,
          childTag,
          checkSingleDefault,
          state,
          out,
        );
      }
    }
  } else if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator === "&&") {
      scanOptionExpression(
        tracker,
        unwrapped.right,
        parentComponent,
        childTag,
        checkSingleDefault,
        state,
        out,
      );
    } else {
      const leftState = cloneOptionScanState(state);
      const rightState = cloneOptionScanState(state);

      scanOptionExpression(
        tracker,
        unwrapped.left,
        parentComponent,
        childTag,
        checkSingleDefault,
        leftState,
        out,
      );
      scanOptionExpression(
        tracker,
        unwrapped.right,
        parentComponent,
        childTag,
        checkSingleDefault,
        rightState,
        out,
      );
      mergeExclusiveOptionScanState(state, leftState, rightState);
    }
  } else if (unwrapped.type === "ConditionalExpression") {
    const leftState = cloneOptionScanState(state);
    const rightState = cloneOptionScanState(state);

    scanOptionExpression(
      tracker,
      unwrapped.consequent,
      parentComponent,
      childTag,
      checkSingleDefault,
      leftState,
      out,
    );
    scanOptionExpression(
      tracker,
      unwrapped.alternate,
      parentComponent,
      childTag,
      checkSingleDefault,
      rightState,
      out,
    );
    mergeExclusiveOptionScanState(state, leftState, rightState);
  }
};

const scanOptionChildren = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
  parentComponent: ConducordUiComponentName,
  childTag: ConducordUiComponentName,
  checkSingleDefault: boolean,
  state: OptionScanState,
  out: Array<BoundsDiagnostic>,
): void => {
  for (const child of children) {
    if (child.type === "JSXElement") {
      scanOptionElement(tracker, child, parentComponent, childTag, checkSingleDefault, state, out);
    } else if (child.type === "JSXFragment") {
      scanOptionChildren(
        tracker,
        child.children,
        parentComponent,
        childTag,
        checkSingleDefault,
        state,
        out,
      );
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      scanOptionExpression(
        tracker,
        child.expression,
        parentComponent,
        childTag,
        checkSingleDefault,
        state,
        out,
      );
    }
  }
};

const checkChoiceOptionIntegrity = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  component: ConducordUiComponentName,
  childTag: ConducordUiComponentName,
  checkSingleDefault: boolean,
): ReadonlyArray<BoundsDiagnostic> => {
  const out: Array<BoundsDiagnostic> = [];
  const hasProp = hasDefinedProp(node, "options");
  const hasChildren = hasAnyMeaningfulChildren(node.children);

  if (hasProp && hasChildren) {
    return out;
  }

  if (hasProp) {
    const attr = findAttribute(node, "options");

    if (
      attr !== undefined &&
      attr.value !== null &&
      attr.value.type === "JSXExpressionContainer" &&
      attr.value.expression.type !== "JSXEmptyExpression"
    ) {
      scanOptionObjectArrayExpr(attr.value.expression, component, checkSingleDefault, out);
    }

    return out;
  }

  const state: OptionScanState = { seen: new Set(), defaultCount: 0 };
  scanOptionChildren(tracker, node.children, component, childTag, checkSingleDefault, state, out);

  return out;
};

const countOverflowMenuItemElement = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): CountInterval => {
  const component = resolveJsxElementName(tracker, node);

  if (component === "Fragment" || component === "OverflowMenuGroup") {
    return countOverflowMenuItemChildren(tracker, node.children);
  }

  if (component === undefined) {
    return WRAPPER_INTERVAL;
  }

  return component === "MenuActionItem" ? ONE_INTERVAL : ZERO_INTERVAL;
};

const countOverflowMenuItemArray = (
  tracker: ConducordImportTracker,
  arrayExpr: ESTree.ArrayExpression,
): CountInterval => {
  let acc = ZERO_INTERVAL;

  for (const elem of arrayExpr.elements) {
    if (elem === null) {
      continue;
    }

    if (elem.type === "SpreadElement") {
      acc = sumIntervals(acc, DYNAMIC_INTERVAL);
    } else {
      acc = sumIntervals(acc, countOverflowMenuItemExpression(tracker, elem));
    }
  }

  return acc;
};

const countOverflowMenuItemExpression = (
  tracker: ConducordImportTracker,
  expr: ESTree.Expression,
): CountInterval => {
  const unwrapped = unwrapExpression(expr);

  if (isIgnorableLiteral(unwrapped) || isUndefinedIdentifier(unwrapped)) {
    return ZERO_INTERVAL;
  }

  if (unwrapped.type === "JSXElement") {
    return countOverflowMenuItemElement(tracker, unwrapped);
  }

  if (unwrapped.type === "JSXFragment") {
    return countOverflowMenuItemChildren(tracker, unwrapped.children);
  }

  if (unwrapped.type === "ArrayExpression") {
    return countOverflowMenuItemArray(tracker, unwrapped);
  }

  if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator === "&&") {
      return optionalInterval(countOverflowMenuItemExpression(tracker, unwrapped.right));
    }

    return unionIntervals(
      countOverflowMenuItemExpression(tracker, unwrapped.left),
      countOverflowMenuItemExpression(tracker, unwrapped.right),
    );
  }

  if (unwrapped.type === "ConditionalExpression") {
    return unionIntervals(
      countOverflowMenuItemExpression(tracker, unwrapped.consequent),
      countOverflowMenuItemExpression(tracker, unwrapped.alternate),
    );
  }

  return DYNAMIC_INTERVAL;
};

const countOverflowMenuItemChildren = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
): CountInterval => {
  let acc = ZERO_INTERVAL;

  for (const child of children) {
    if (child.type === "JSXElement") {
      acc = sumIntervals(acc, countOverflowMenuItemElement(tracker, child));
    } else if (child.type === "JSXFragment") {
      acc = sumIntervals(acc, countOverflowMenuItemChildren(tracker, child.children));
    } else if (child.type === "JSXSpreadChild") {
      acc = sumIntervals(acc, DYNAMIC_INTERVAL);
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      acc = sumIntervals(acc, countOverflowMenuItemExpression(tracker, child.expression));
    }
  }

  return acc;
};

const checkOverflowMenuBounds = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): ReadonlyArray<BoundsDiagnostic> => {
  const out: Array<BoundsDiagnostic> = [];

  const groups = countMatchingChildren(
    tracker,
    node.children,
    (tag) => tag === "OverflowMenuGroup",
  );

  const groupsDiag = evaluateBounds("OverflowMenu groups", groups, 1, 8);

  if (groupsDiag !== undefined) {
    out.push(groupsDiag);
  }

  if (groups.max > 0 || groups.isDynamic || groups.hasWrapper) {
    const totalItems = countOverflowMenuItemChildren(tracker, node.children);
    const itemsDiag = evaluateBounds("OverflowMenu items", totalItems, 1, 8);

    if (itemsDiag !== undefined) {
      out.push(itemsDiag);
    }
  }

  return out;
};

const checkSelectOrCollectionBounds = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  component: ConducordUiComponentName,
): ReadonlyArray<BoundsDiagnostic> => {
  if (component === "MediaGallery") {
    return checkPropOrChildrenBounds(
      tracker,
      node,
      "MediaGallery items",
      "items",
      "MediaGalleryItem",
      1,
      10,
    );
  }

  if (component === "StringSelect" || component === "ModalStringSelect") {
    return [
      ...checkPropOrChildrenBounds(
        tracker,
        node,
        `${component} options`,
        "options",
        "SelectOption",
        1,
        25,
      ),
      ...checkChoiceOptionIntegrity(tracker, node, component, "SelectOption", false),
    ];
  }

  if (ENTITY_SELECT_COMPONENTS.has(component)) {
    return checkPropOrChildrenBounds(
      tracker,
      node,
      `${component} defaultValues`,
      "defaultValues",
      "DefaultValue",
      0,
      25,
    );
  }

  if (component === "CheckboxGroup") {
    return [
      ...checkPropOrChildrenBounds(
        tracker,
        node,
        "CheckboxGroup options",
        "options",
        "CheckboxGroupOption",
        1,
        10,
      ),
      ...checkChoiceOptionIntegrity(tracker, node, component, "CheckboxGroupOption", false),
    ];
  }

  if (component === "RadioGroup") {
    return [
      ...checkPropOrChildrenBounds(
        tracker,
        node,
        "RadioGroup options",
        "options",
        "RadioGroupOption",
        2,
        10,
      ),
      ...checkChoiceOptionIntegrity(tracker, node, component, "RadioGroupOption", true),
    ];
  }

  return [];
};

const collectNodeBoundsDiagnostics = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  component: ConducordUiComponentName,
): ReadonlyArray<BoundsDiagnostic> => {
  if (component === "ActionRow") {
    return checkActionRowBounds(tracker, node);
  }

  if (component === "Section") {
    return evaluateSingleBounds(
      "Section TextDisplay children",
      countMatchingChildren(tracker, node.children, (tag) => tag === "TextDisplay"),
      1,
      3,
    );
  }

  if (component === "Container") {
    return evaluateSingleBounds(
      "Container children",
      countMatchingChildren(tracker, node.children, (tag) => CONTAINER_CHILDREN.has(tag)),
      1,
      10,
    );
  }

  if (component === "Collapsible") {
    return evaluateSingleBounds(
      "Collapsible items",
      countMatchingChildren(tracker, node.children, (tag) => tag === "CollapsibleItem"),
      1,
      10,
    );
  }

  if (component === "CollapsibleItem") {
    return evaluateSingleBounds(
      "CollapsibleItem children",
      countMatchingChildren(tracker, node.children, (tag) => COLLAPSIBLE_ITEM_CHILDREN.has(tag)),
      1,
      40,
    );
  }

  if (component === "OverflowMenu") {
    return checkOverflowMenuBounds(tracker, node);
  }

  if (component === "OverflowMenuGroup") {
    return evaluateSingleBounds(
      "OverflowMenuGroup items",
      countMatchingChildren(tracker, node.children, (tag) => tag === "MenuActionItem"),
      1,
      8,
    );
  }

  if (component === "Modal") {
    return evaluateSingleBounds(
      "Modal top-level components",
      countMatchingChildren(tracker, node.children, (tag) => MODAL_CHILDREN.has(tag)),
      1,
      5,
    );
  }

  if (component === "Embed") {
    return checkEmbedBounds(tracker, node);
  }

  if (component === "Poll") {
    return checkPollBounds(tracker, node);
  }

  if (component === "Message") {
    return checkMessageBounds(tracker, node);
  }

  return checkSelectOrCollectionBounds(tracker, node, component);
};

const makeBoundsRule = (
  name: string,
  targetKind: "error" | "warn",
  description: string,
): CreateRule =>
  Rule.define({
    name,
    meta: Rule.meta({
      type: targetKind === "error" ? "problem" : "suggestion",
      description,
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

            if (component === undefined) {
              return;
            }

            const diagnostics = collectNodeBoundsDiagnostics(tracker, node, component);

            for (const diag of diagnostics) {
              if (diag.kind === targetKind) {
                yield* ctx.report(
                  Diagnostic.make({
                    node: diag.node ?? node,
                    message: diag.message,
                  }),
                );
              }
            }
          }),
        ),
      );
    },
  });

export const componentBoundsRule: CreateRule = makeBoundsRule(
  "component-bounds",
  "error",
  "Enforce statically proven Discord component, embed, poll, and modal child count limits (underflow and overflow).",
);

export const dynamicComponentBoundsRule: CreateRule = makeBoundsRule(
  "dynamic-component-bounds",
  "warn",
  "Warn when a bounded Discord component container has dynamic or conditional children whose count cannot be statically proven.",
);
