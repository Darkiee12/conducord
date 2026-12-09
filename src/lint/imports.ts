import type {
  AstExpression,
  ImportDeclarationNode,
  JSXAttributeNode,
  JSXChildNode,
  JSXElementNode,
  JSXFragmentNode,
  LiteralValue,
} from "./ast.js";

export type ConducordUiComponentName =
  | "ActionRow"
  | "Button"
  | "ChannelSelect"
  | "Container"
  | "File"
  | "Fragment"
  | "MediaGallery"
  | "MentionableSelect"
  | "Message"
  | "Modal"
  | "RoleSelect"
  | "Section"
  | "Separator"
  | "StringSelect"
  | "TextDisplay"
  | "TextInput"
  | "Thumbnail"
  | "UserSelect";

const CONDUCORD_UI_COMPONENTS: ReadonlyMap<string, ConducordUiComponentName> = new Map<
  string,
  ConducordUiComponentName
>([
  ["ActionRow", "ActionRow"],
  ["Button", "Button"],
  ["ChannelSelect", "ChannelSelect"],
  ["Container", "Container"],
  ["File", "File"],
  ["Fragment", "Fragment"],
  ["MediaGallery", "MediaGallery"],
  ["MentionableSelect", "MentionableSelect"],
  ["Message", "Message"],
  ["Modal", "Modal"],
  ["RoleSelect", "RoleSelect"],
  ["Section", "Section"],
  ["Separator", "Separator"],
  ["StringSelect", "StringSelect"],
  ["TextDisplay", "TextDisplay"],
  ["TextInput", "TextInput"],
  ["Thumbnail", "Thumbnail"],
  ["UserSelect", "UserSelect"],
]);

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
  Object.prototype.toString.call(value) === "[object String]";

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

  if (tagName.type === "JSXIdentifier") {
    return tracker.namedBindings.get(tagName.name);
  }

  if (
    tagName.type === "JSXMemberExpression" &&
    tagName.object.type === "JSXIdentifier" &&
    tracker.namespaceBindings.has(tagName.object.name)
  ) {
    return CONDUCORD_UI_COMPONENTS.get(tagName.property.name);
  }

  return undefined;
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

const extractStaticStringExpr = (rawExpr: AstExpression): string | undefined => {
  const expr = unwrapExpression(rawExpr);

  if (expr.type === "Literal") {
    return isStringValue(expr.value) ? expr.value : undefined;
  }

  if (
    expr.type === "TemplateLiteral" &&
    expr.expressions.length === 0 &&
    expr.quasis.length === 1
  ) {
    const quasi = expr.quasis[0];

    if (quasi !== undefined && quasi.value.cooked !== null) {
      return quasi.value.cooked;
    }
  }

  if (
    expr.type === "CallExpression" &&
    expr.arguments.length === 1 &&
    expr.callee.type === "MemberExpression" &&
    !expr.callee.computed &&
    expr.callee.property.type === "Identifier" &&
    UNSAFE_CUSTOM_ID_HELPERS.has(expr.callee.property.name)
  ) {
    const firstArg = expr.arguments[0];

    if (firstArg !== undefined) {
      return extractStaticStringExpr(firstArg);
    }
  }

  return undefined;
};

export const extractStaticStringAttr = (
  node: JSXElementNode,
  attrName: string,
): string | undefined => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined || attr.value === null) {
    return undefined;
  }

  if (attr.value.type === "Literal") {
    return isStringValue(attr.value.value) ? attr.value.value : undefined;
  }

  if (attr.value.type !== "JSXExpressionContainer") {
    return undefined;
  }

  if (attr.value.expression.type === "JSXEmptyExpression") {
    return undefined;
  }

  return extractStaticStringExpr(attr.value.expression);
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
  attr: JSXAttributeNode,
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
