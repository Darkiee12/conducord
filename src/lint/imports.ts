import type { ESTree } from "effect-oxlint";
import {
  CONDUCORD_UI_COMPONENTS,
  CONDUCORD_UI_SOURCES,
  V2_COMPONENTS,
  type ConducordUiComponentName,
} from "#ui/grammar";

export interface ConducordImportTracker {
  readonly namedBindings: ReadonlyMap<string, ConducordUiComponentName>;
  readonly namespaceBindings: ReadonlySet<string>;
}

export const createImportTracker = (): ConducordImportTracker => ({
  namedBindings: new Map(),
  namespaceBindings: new Set(),
});

export const recordImportDeclaration = (
  tracker: ConducordImportTracker,
  node: ESTree.ImportDeclaration,
): ConducordImportTracker => {
  if (node.importKind === "type" || !CONDUCORD_UI_SOURCES.has(node.source.value)) {
    return tracker;
  }

  const nextNamed = new Map(tracker.namedBindings);
  const nextNamespaces = new Set(tracker.namespaceBindings);

  for (const specifier of node.specifiers) {
    if (specifier.type === "ImportNamespaceSpecifier") {
      nextNamespaces.add(specifier.local.name);
      continue;
    }

    if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") {
      continue;
    }

    const importedName =
      specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;

    const component = CONDUCORD_UI_COMPONENTS.get(importedName);

    if (component !== undefined) {
      nextNamed.set(specifier.local.name, component);
    }
  }

  return {
    namedBindings: nextNamed,
    namespaceBindings: nextNamespaces,
  };
};

export const resolveJsxElementName = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): ConducordUiComponentName | undefined => {
  const tagName = node.openingElement.name;

  if (tagName.type === "JSXIdentifier") {
    return tracker.namedBindings.get(tagName.name);
  }

  if (tagName.type === "JSXMemberExpression") {
    return tagName.object.type === "JSXIdentifier" &&
      tracker.namespaceBindings.has(tagName.object.name)
      ? CONDUCORD_UI_COMPONENTS.get(tagName.property.name)
      : undefined;
  }

  return undefined;
};

export const isTransparentFragment = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement | ESTree.JSXFragment,
): boolean => node.type === "JSXFragment" || resolveJsxElementName(tracker, node) === "Fragment";

export const unwrapExpression = (expr: ESTree.Expression): ESTree.Expression => {
  let current = expr;

  while (
    current.type === "ParenthesizedExpression" ||
    current.type === "TSAsExpression" ||
    current.type === "TSSatisfiesExpression" ||
    current.type === "TSNonNullExpression"
  ) {
    current = current.expression;
  }

  return current;
};

export const findAttribute = (
  node: ESTree.JSXElement,
  attrName: string,
): ESTree.JSXAttribute | undefined => {
  for (const attr of node.openingElement.attributes) {
    if (
      attr.type === "JSXAttribute" &&
      attr.name.type === "JSXIdentifier" &&
      attr.name.name === attrName
    ) {
      return attr;
    }
  }

  return undefined;
};

export const hasDefinedProp = (node: ESTree.JSXElement, attrName: string): boolean => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined) {
    return false;
  }

  if (attr.value === null) {
    return true;
  }

  if (attr.value.type === "JSXExpressionContainer") {
    if (attr.value.expression.type === "JSXEmptyExpression") {
      return false;
    }

    const expr = unwrapExpression(attr.value.expression);

    if (expr.type === "Identifier" && expr.name === "undefined") {
      return false;
    }
  }

  return true;
};

const UNSAFE_CUSTOM_ID_HELPERS: ReadonlySet<string> = new Set([
  "unsafeButton",
  "unsafeSelect",
  "unsafeModal",
]);

const extractUnsafeCustomIdArg = (expr: ESTree.CallExpression): string | undefined => {
  if (
    expr.arguments.length !== 1 ||
    expr.callee.type !== "MemberExpression" ||
    expr.callee.computed ||
    expr.callee.property.type !== "Identifier" ||
    !UNSAFE_CUSTOM_ID_HELPERS.has(expr.callee.property.name)
  ) {
    return undefined;
  }

  const firstArg = expr.arguments[0];

  if (firstArg === undefined || firstArg.type === "SpreadElement") {
    return undefined;
  }

  return extractStaticStringExpr(firstArg);
};

const extractStaticStringExpr = (rawExpr: ESTree.Expression): string | undefined => {
  const expr = unwrapExpression(rawExpr);

  if (expr.type === "Literal") {
    return typeof expr.value === "string" ? expr.value : undefined;
  }

  if (expr.type === "TemplateLiteral") {
    const quasi =
      expr.expressions.length === 0 && expr.quasis.length === 1 ? expr.quasis[0] : undefined;

    return quasi?.value.cooked ?? undefined;
  }

  if (expr.type === "CallExpression") {
    return extractUnsafeCustomIdArg(expr);
  }

  return undefined;
};

export const extractStaticStringAttr = (
  node: ESTree.JSXElement,
  attrName: string,
): string | undefined => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined || attr.value === null) {
    return undefined;
  }

  if (attr.value.type === "Literal") {
    return typeof attr.value.value === "string" ? attr.value.value : undefined;
  }

  if (attr.value.type === "JSXExpressionContainer") {
    return attr.value.expression.type === "JSXEmptyExpression"
      ? undefined
      : extractStaticStringExpr(attr.value.expression);
  }

  return undefined;
};

export interface StaticValueKey {
  readonly key: string;
  readonly display: string;
}

const extractStaticMemberPath = (expr: ESTree.Expression): string | undefined => {
  if (expr.type === "Identifier") {
    return expr.name === "undefined" ? undefined : expr.name;
  }

  if (
    expr.type === "MemberExpression" &&
    !expr.computed &&
    expr.property.type === "Identifier" &&
    (expr.object.type === "Identifier" || expr.object.type === "MemberExpression")
  ) {
    const parent = extractStaticMemberPath(expr.object);

    return parent !== undefined ? `${parent}.${expr.property.name}` : undefined;
  }

  return undefined;
};

export const extractStaticValueKeyExpr = (
  rawExpr: ESTree.Expression,
): StaticValueKey | undefined => {
  const expr = unwrapExpression(rawExpr);

  if (expr.type === "Literal") {
    return typeof expr.value === "string"
      ? { key: `lit:${expr.value}`, display: `"${expr.value}"` }
      : undefined;
  }

  if (expr.type === "TemplateLiteral") {
    const quasi =
      expr.expressions.length === 0 && expr.quasis.length === 1 ? expr.quasis[0] : undefined;

    const cooked = quasi?.value.cooked ?? undefined;

    return cooked !== undefined ? { key: `lit:${cooked}`, display: `"${cooked}"` } : undefined;
  }

  const memberPath = extractStaticMemberPath(expr);

  return memberPath !== undefined ? { key: `ref:${memberPath}`, display: memberPath } : undefined;
};

export const extractStaticValueKeyAttr = (
  node: ESTree.JSXElement,
  attrName: string,
): StaticValueKey | undefined => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined || attr.value === null) {
    return undefined;
  }

  if (attr.value.type === "Literal") {
    return typeof attr.value.value === "string"
      ? { key: `lit:${attr.value.value}`, display: `"${attr.value.value}"` }
      : undefined;
  }

  if (attr.value.type === "JSXExpressionContainer") {
    return attr.value.expression.type === "JSXEmptyExpression"
      ? undefined
      : extractStaticValueKeyExpr(attr.value.expression);
  }

  return undefined;
};

export const extractStaticBooleanExpr = (rawExpr: ESTree.Expression): boolean | undefined => {
  const expr = unwrapExpression(rawExpr);

  return expr.type === "Literal" && typeof expr.value === "boolean" ? expr.value : undefined;
};

export const extractStaticBooleanAttr = (
  node: ESTree.JSXElement,
  attrName: string,
): boolean | undefined => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined) {
    return undefined;
  }

  if (attr.value === null) {
    return true;
  }

  if (attr.value.type === "JSXExpressionContainer") {
    return attr.value.expression.type === "JSXEmptyExpression"
      ? undefined
      : extractStaticBooleanExpr(attr.value.expression);
  }

  return undefined;
};

export interface ResolvedJsxChild {
  readonly node: ESTree.JSXElement;
  readonly component: ConducordUiComponentName;
}

const collectFromExpression = (
  tracker: ConducordImportTracker,
  expr: ESTree.Expression,
  out: Array<ResolvedJsxChild>,
): void => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "JSXElement") {
    collectFromElement(tracker, unwrapped, out);
  } else if (unwrapped.type === "JSXFragment") {
    collectDirectConducordChildren(tracker, unwrapped.children, out);
  } else if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator !== "&&") {
      collectFromExpression(tracker, unwrapped.left, out);
    }

    collectFromExpression(tracker, unwrapped.right, out);
  } else if (unwrapped.type === "ConditionalExpression") {
    collectFromExpression(tracker, unwrapped.consequent, out);
    collectFromExpression(tracker, unwrapped.alternate, out);
  }
};

const collectFromElement = (
  tracker: ConducordImportTracker,
  element: ESTree.JSXElement,
  out: Array<ResolvedJsxChild>,
): void => {
  const component = resolveJsxElementName(tracker, element);

  if (component === "Fragment") {
    collectDirectConducordChildren(tracker, element.children, out);
  } else if (component !== undefined) {
    out.push({ node: element, component });
  }
};

export const collectDirectConducordChildren = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
  out: Array<ResolvedJsxChild> = [],
): ReadonlyArray<ResolvedJsxChild> => {
  for (const child of children) {
    if (child.type === "JSXElement") {
      collectFromElement(tracker, child, out);
    } else if (child.type === "JSXFragment") {
      collectDirectConducordChildren(tracker, child.children, out);
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      collectFromExpression(tracker, child.expression, out);
    }
  }

  return out;
};

export const collectAttributeConducordElements = (
  tracker: ConducordImportTracker,
  attr: ESTree.JSXAttribute,
): ReadonlyArray<ResolvedJsxChild> => {
  if (attr.value === null || attr.value.type === "Literal") {
    return [];
  }

  const out: Array<ResolvedJsxChild> = [];

  if (attr.value.type === "JSXElement") {
    collectFromElement(tracker, attr.value, out);
  } else if (attr.value.type === "JSXFragment") {
    collectDirectConducordChildren(tracker, attr.value.children, out);
  } else if (attr.value.expression.type !== "JSXEmptyExpression") {
    collectFromExpression(tracker, attr.value.expression, out);
  }

  return out;
};

export const collectExpressionConducordElements = (
  tracker: ConducordImportTracker,
  expr: ESTree.Expression,
): ReadonlyArray<ResolvedJsxChild> => {
  const out: Array<ResolvedJsxChild> = [];
  collectFromExpression(tracker, expr, out);

  return out;
};

export const isV2TopLevelElement = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  component: ConducordUiComponentName | undefined = resolveJsxElementName(tracker, node),
): boolean => {
  if (component === undefined) {
    return false;
  }

  if (V2_COMPONENTS.has(component)) {
    return true;
  }

  return (
    component === "ActionRow" &&
    collectDirectConducordChildren(tracker, node.children).some(
      (rowChild) => rowChild.component === "OverflowMenu",
    )
  );
};
