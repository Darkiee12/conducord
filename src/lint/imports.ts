import type {
  AstExpression,
  CallExpressionNode,
  ImportDeclarationNode,
  JSXAttributeNode,
  JSXChildNode,
  JSXElementNode,
  JSXFragmentNode,
  LiteralValue,
} from "./ast.js";

const CONDUCORD_UI_COMPONENT_NAMES = [
  "ActionRow",
  "Button",
  "ChannelSelect",
  "Container",
  "File",
  "Fragment",
  "MediaGallery",
  "MentionableSelect",
  "Message",
  "Modal",
  "RoleSelect",
  "Section",
  "Separator",
  "StringSelect",
  "TextDisplay",
  "TextInput",
  "Thumbnail",
  "UserSelect",
] as const;

export type ConducordUiComponentName = (typeof CONDUCORD_UI_COMPONENT_NAMES)[number];

const CONDUCORD_UI_COMPONENTS: ReadonlyMap<string, ConducordUiComponentName> = new Map(
  CONDUCORD_UI_COMPONENT_NAMES.map((name) => [name, name]),
);

const CONDUCORD_UI_SOURCES: ReadonlySet<string> = new Set([
  "conducord/ui",
  "conducord/ui/jsx-runtime",
]);

export const V2_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "Container",
  "Section",
  "TextDisplay",
  "Separator",
  "MediaGallery",
  "File",
]);

export const SELECT_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
]);

export const ACTION_ROW_MESSAGE_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "Button",
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
]);

export const ACTION_ROW_MODAL_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "TextInput",
]);

export const SECTION_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set(["TextDisplay"]);

export const SECTION_ACCESSORIES: ReadonlySet<ConducordUiComponentName> = new Set([
  "Button",
  "Thumbnail",
]);

export const CONTAINER_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "ActionRow",
  "TextDisplay",
  "Section",
  "MediaGallery",
  "Separator",
  "File",
]);

export const MODAL_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "TextInput",
  "ActionRow",
]);

export const MESSAGE_TOP_LEVEL_CHILDREN: ReadonlySet<ConducordUiComponentName> = new Set([
  "ActionRow",
  "TextDisplay",
  "Separator",
  "MediaGallery",
  "File",
  "Section",
  "Container",
]);

export const STATIC_CUSTOM_ID_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "Button",
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
  "TextInput",
]);

export interface ConducordImportTracker {
  readonly namedBindings: Map<string, ConducordUiComponentName>;
  readonly namespaceBindings: Set<string>;
}

export const createImportTracker = (): ConducordImportTracker => ({
  namedBindings: new Map(),
  namespaceBindings: new Set(),
});

export const isStringValue = (value: LiteralValue | undefined): value is string =>
  typeof value === "string";

export const recordImportDeclaration = (
  tracker: ConducordImportTracker,
  node: ImportDeclarationNode,
): void => {
  if (node.importKind === "type") {
    return;
  }

  if (!isStringValue(node.source.value) || !CONDUCORD_UI_SOURCES.has(node.source.value)) {
    return;
  }

  for (const specifier of node.specifiers) {
    if (specifier.type === "ImportNamespaceSpecifier") {
      tracker.namespaceBindings.add(specifier.local.name);
      continue;
    }

    if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") {
      continue;
    }

    const importedName =
      specifier.imported.type === "Identifier"
        ? specifier.imported.name
        : isStringValue(specifier.imported.value)
          ? specifier.imported.value
          : undefined;

    if (importedName === undefined) {
      continue;
    }

    const component = CONDUCORD_UI_COMPONENTS.get(importedName);

    if (component !== undefined) {
      tracker.namedBindings.set(specifier.local.name, component);
    }
  }
};

export const resolveJsxElementName = (
  tracker: ConducordImportTracker,
  node: JSXElementNode,
): ConducordUiComponentName | undefined => {
  const tagName = node.openingElement.name;

  switch (tagName.type) {
    case "JSXIdentifier":
      return tracker.namedBindings.get(tagName.name);
    case "JSXMemberExpression":
      return tagName.object.type === "JSXIdentifier" &&
        tracker.namespaceBindings.has(tagName.object.name)
        ? CONDUCORD_UI_COMPONENTS.get(tagName.property.name)
        : undefined;
    case "JSXNamespacedName":
      return undefined;
  }
};

export const isTransparentFragment = (
  tracker: ConducordImportTracker,
  node: JSXElementNode | JSXFragmentNode,
): boolean => node.type === "JSXFragment" || resolveJsxElementName(tracker, node) === "Fragment";

export const unwrapExpression = (expr: AstExpression): AstExpression => {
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
  node: JSXElementNode,
  attrName: string,
): JSXAttributeNode | undefined => {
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

export const hasDefinedProp = (node: JSXElementNode, attrName: string): boolean => {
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

const extractUnsafeCustomIdArg = (expr: CallExpressionNode): string | undefined => {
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

  return firstArg !== undefined ? extractStaticStringExpr(firstArg) : undefined;
};

const extractStaticStringExpr = (rawExpr: AstExpression): string | undefined => {
  const expr = unwrapExpression(rawExpr);

  switch (expr.type) {
    case "Literal":
      return isStringValue(expr.value) ? expr.value : undefined;
    case "TemplateLiteral": {
      const quasi =
        expr.expressions.length === 0 && expr.quasis.length === 1 ? expr.quasis[0] : undefined;

      return quasi?.value.cooked ?? undefined;
    }

    case "CallExpression":
      return extractUnsafeCustomIdArg(expr);
    case "ConditionalExpression":
    case "Identifier":
    case "JSXElement":
    case "JSXFragment":
    case "LogicalExpression":
    case "MemberExpression":
    case "OtherExpression":
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
      return undefined;
  }
};

export const extractStaticStringAttr = (
  node: JSXElementNode,
  attrName: string,
): string | undefined => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined || attr.value === null) {
    return undefined;
  }

  switch (attr.value.type) {
    case "Literal":
      return isStringValue(attr.value.value) ? attr.value.value : undefined;
    case "JSXExpressionContainer":
      return attr.value.expression.type === "JSXEmptyExpression"
        ? undefined
        : extractStaticStringExpr(attr.value.expression);
    case "JSXElement":
    case "JSXFragment":
      return undefined;
  }
};

export interface ResolvedJsxChild {
  readonly node: JSXElementNode;
  readonly component: ConducordUiComponentName;
}

const collectFromExpression = (
  tracker: ConducordImportTracker,
  expr: AstExpression,
  out: Array<ResolvedJsxChild>,
): void => {
  const unwrapped = unwrapExpression(expr);

  switch (unwrapped.type) {
    case "JSXElement":
      collectFromElement(tracker, unwrapped, out);
      break;
    case "JSXFragment":
      collectDirectConducordChildren(tracker, unwrapped.children, out);
      break;
    case "LogicalExpression":
      if (unwrapped.operator !== "&&") {
        collectFromExpression(tracker, unwrapped.left, out);
      }

      collectFromExpression(tracker, unwrapped.right, out);
      break;
    case "ConditionalExpression":
      collectFromExpression(tracker, unwrapped.consequent, out);
      collectFromExpression(tracker, unwrapped.alternate, out);
      break;
    case "CallExpression":
    case "Identifier":
    case "Literal":
    case "MemberExpression":
    case "OtherExpression":
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
    case "TemplateLiteral":
      break;
  }
};

const collectFromElement = (
  tracker: ConducordImportTracker,
  element: JSXElementNode,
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
  children: ReadonlyArray<JSXChildNode>,
  out: Array<ResolvedJsxChild> = [],
): ReadonlyArray<ResolvedJsxChild> => {
  for (const child of children) {
    switch (child.type) {
      case "JSXElement":
        collectFromElement(tracker, child, out);
        break;
      case "JSXFragment":
        collectDirectConducordChildren(tracker, child.children, out);
        break;
      case "JSXExpressionContainer":
        if (child.expression.type !== "JSXEmptyExpression") {
          collectFromExpression(tracker, child.expression, out);
        }

        break;
      case "JSXSpreadChild":
      case "JSXText":
        break;
    }
  }

  return out;
};

export const collectAttributeConducordElements = (
  tracker: ConducordImportTracker,
  attr: JSXAttributeNode,
): ReadonlyArray<ResolvedJsxChild> => {
  if (attr.value === null || attr.value.type === "Literal") {
    return [];
  }

  const out: Array<ResolvedJsxChild> = [];

  switch (attr.value.type) {
    case "JSXElement":
      collectFromElement(tracker, attr.value, out);
      break;
    case "JSXFragment":
      collectDirectConducordChildren(tracker, attr.value.children, out);
      break;
    case "JSXExpressionContainer":
      if (attr.value.expression.type !== "JSXEmptyExpression") {
        collectFromExpression(tracker, attr.value.expression, out);
      }

      break;
  }

  return out;
};
