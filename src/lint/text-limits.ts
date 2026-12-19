import { Effect, Ref } from "effect";
import {
  Diagnostic,
  Rule,
  RuleContext,
  Visitor,
  type CreateRule,
  type ESTree,
} from "effect-oxlint";
import { type ConducordUiComponentName } from "#ui/grammar";
import {
  collectDirectConducordChildren,
  createImportTracker,
  findAttribute,
  isTransparentFragment,
  recordImportDeclaration,
  resolveJsxElementName,
  unwrapExpression,
  type ConducordImportTracker,
} from "./imports.ts";

const MAX_MESSAGE_CONTENT = 2_000;
const MAX_EMBED_TITLE = 256;
const MAX_EMBED_DESCRIPTION = 4_096;
const MAX_EMBED_FIELD_NAME = 256;
const MAX_EMBED_FIELD_VALUE = 1_024;
const MAX_EMBED_FOOTER_TEXT = 2_048;
const MAX_EMBED_AUTHOR_NAME = 256;
const MAX_EMBED_TOTAL = 6_000;
const MAX_BUTTON_LABEL = 80;
const MAX_CUSTOM_ID = 100;
const MAX_SELECT_PLACEHOLDER = 150;
const MAX_OPTION_LABEL = 100;
const MAX_OPTION_VALUE = 100;
const MAX_OPTION_DESCRIPTION = 100;
const MAX_MODAL_TITLE = 45;
const MAX_LABEL_TEXT = 45;
const MAX_LABEL_DESCRIPTION = 100;
const MAX_TEXT_INPUT_PLACEHOLDER = 100;
const MAX_TEXT_INPUT_VALUE = 4_000;
const MAX_TEXT_DISPLAY_CONTENT = 4_000;
const MAX_MEDIA_DESCRIPTION = 1_024;
const MAX_POLL_QUESTION = 300;
const MAX_POLL_ANSWER = 55;
const MAX_COLLAPSIBLE_ITEM_LABEL = 100;
const MAX_COLLAPSIBLE_ITEM_DESCRIPTION = 100;
const MAX_OVERFLOW_MENU_GROUP_LABEL = 80;
const MAX_MENU_ACTION_ITEM_LABEL = 80;
const MAX_MENU_ACTION_ITEM_DESCRIPTION = 100;
const MAX_MENU_ACTION_ITEM_URL = 512;

const EFFECORD_BUILDER_SOURCES: ReadonlySet<string> = new Set(["effecord", "effecord/builders"]);

const EFFECORD_BUILDER_CLASSES = ["EmbedBuilder", "ModalBuilder", "MessageBuilder"] as const;

type EffecordBuilderClassName = (typeof EFFECORD_BUILDER_CLASSES)[number];

const EFFECORD_BUILDER_CLASS_MAP: ReadonlyMap<string, EffecordBuilderClassName> = new Map(
  EFFECORD_BUILDER_CLASSES.map((name) => [name, name]),
);

const EFFECORD_HELPER_NAMES = [
  "button",
  "primaryButton",
  "secondaryButton",
  "successButton",
  "dangerButton",
  "linkButton",
  "selectOption",
  "stringSelect",
  "stringSelectOf",
  "userSelect",
  "roleSelect",
  "channelSelect",
  "mentionableSelect",
  "textInput",
  "shortTextInput",
  "paragraphTextInput",
  "fileUpload",
  "fileUploadOf",
  "radioOption",
  "radioGroupOption",
  "checkboxOption",
  "checkboxGroupOption",
  "radioGroup",
  "radioGroupOf",
  "checkboxGroup",
  "checkboxGroupOf",
  "checkbox",
  "label",
  "textDisplay",
  "menuActionItem",
  "defaultMenuActionItem",
  "dangerMenuActionItem",
  "linkMenuActionItem",
  "overflowMenuGroup",
  "overflowMenuGroupOf",
  "collapsibleItem",
  "collapsibleItemOf",
  "colorPicker",
  "colorPickerOf",
] as const;

type EffecordHelperName = (typeof EFFECORD_HELPER_NAMES)[number];

const EFFECORD_HELPER_MAP: ReadonlyMap<string, EffecordHelperName> = new Map(
  EFFECORD_HELPER_NAMES.map((name) => [name, name]),
);

const UNSAFE_CUSTOM_ID_HELPERS: ReadonlySet<string> = new Set([
  "unsafeButton",
  "unsafeMenuItem",
  "unsafeSelect",
  "unsafeModal",
]);

const SELECT_JSX_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "StringSelect",
  "UserSelect",
  "RoleSelect",
  "ChannelSelect",
  "MentionableSelect",
  "ModalStringSelect",
  "ModalUserSelect",
  "ModalRoleSelect",
  "ModalChannelSelect",
  "ModalMentionableSelect",
]);

const CHOICE_OPTION_JSX_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "SelectOption",
  "RadioGroupOption",
  "CheckboxGroupOption",
]);

const TEXT_INPUT_JSX_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "TextInput",
  "ShortInput",
  "ParagraphInput",
]);

const CUSTOM_ID_ONLY_JSX_COMPONENTS: ReadonlySet<ConducordUiComponentName> = new Set([
  "RadioGroup",
  "CheckboxGroup",
  "Checkbox",
  "FileUpload",
]);

const BUTTON_HELPER_NAMES: ReadonlySet<EffecordHelperName> = new Set([
  "button",
  "primaryButton",
  "secondaryButton",
  "successButton",
  "dangerButton",
  "linkButton",
]);

const SELECT_HELPER_NAMES: ReadonlySet<EffecordHelperName> = new Set([
  "stringSelect",
  "stringSelectOf",
  "userSelect",
  "roleSelect",
  "channelSelect",
  "mentionableSelect",
]);

const CHOICE_OPTION_HELPER_NAMES: ReadonlySet<EffecordHelperName> = new Set([
  "selectOption",
  "radioOption",
  "radioGroupOption",
  "checkboxOption",
  "checkboxGroupOption",
]);

const TEXT_INPUT_HELPER_NAMES: ReadonlySet<EffecordHelperName> = new Set([
  "textInput",
  "shortTextInput",
  "paragraphTextInput",
]);

const CUSTOM_ID_ONLY_HELPER_NAMES: ReadonlySet<EffecordHelperName> = new Set([
  "fileUpload",
  "fileUploadOf",
  "radioGroup",
  "radioGroupOf",
  "checkboxGroup",
  "checkboxGroupOf",
  "checkbox",
  "colorPicker",
  "colorPickerOf",
]);

const MENU_ACTION_ITEM_HELPER_NAMES: ReadonlySet<EffecordHelperName> = new Set([
  "menuActionItem",
  "defaultMenuActionItem",
  "dangerMenuActionItem",
  "linkMenuActionItem",
]);

const OVERFLOW_MENU_GROUP_HELPER_NAMES: ReadonlySet<EffecordHelperName> = new Set([
  "overflowMenuGroup",
  "overflowMenuGroupOf",
]);

const COLLAPSIBLE_ITEM_HELPER_NAMES: ReadonlySet<EffecordHelperName> = new Set([
  "collapsibleItem",
  "collapsibleItemOf",
]);

interface EffecordImportTracker {
  readonly classBindings: ReadonlyMap<string, EffecordBuilderClassName>;
  readonly helperBindings: ReadonlyMap<string, EffecordHelperName>;
  readonly namespaceBindings: ReadonlySet<string>;
}

interface TextLimitDiagnostic {
  readonly node: ESTree.Node;
  readonly message: string;
}

type ObjectProp = Extract<
  ESTree.ObjectExpression["properties"][number],
  { readonly type: "Property" }
>;

const createEffecordImportTracker = (): EffecordImportTracker => ({
  classBindings: new Map(),
  helperBindings: new Map(),
  namespaceBindings: new Set(),
});

const recordEffecordImportDeclaration = (
  tracker: EffecordImportTracker,
  node: ESTree.ImportDeclaration,
): EffecordImportTracker => {
  if (node.importKind === "type" || !EFFECORD_BUILDER_SOURCES.has(node.source.value)) {
    return tracker;
  }

  const nextClasses = new Map(tracker.classBindings);
  const nextHelpers = new Map(tracker.helperBindings);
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

    const builderClass = EFFECORD_BUILDER_CLASS_MAP.get(importedName);

    if (builderClass !== undefined) {
      nextClasses.set(specifier.local.name, builderClass);
      continue;
    }

    const helperName = EFFECORD_HELPER_MAP.get(importedName);

    if (helperName !== undefined) {
      nextHelpers.set(specifier.local.name, helperName);
    }
  }

  return {
    classBindings: nextClasses,
    helperBindings: nextHelpers,
    namespaceBindings: nextNamespaces,
  };
};

const checkLimit = (
  out: Array<TextLimitDiagnostic>,
  node: ESTree.Node,
  subject: string,
  length: number | undefined,
  limit: number,
): void => {
  if (length !== undefined && length > limit) {
    out.push({
      node,
      message: `${subject} exceeds Discord's ${String(limit)}-character limit (${String(length)} characters).`,
    });
  }
};

const extractNonNegativeInteger = (rawExpr: ESTree.Expression): number | undefined => {
  const expr = unwrapExpression(rawExpr);

  if (
    expr.type === "Literal" &&
    typeof expr.value === "number" &&
    Number.isInteger(expr.value) &&
    expr.value >= 0
  ) {
    return expr.value;
  }

  return undefined;
};

const extractTemplateMinLength = (expr: ESTree.TemplateLiteral): number | undefined => {
  let total = 0;

  for (const quasi of expr.quasis) {
    const cooked = quasi.value.cooked;

    if (cooked === null) {
      return undefined;
    }

    total += cooked.length;
  }

  for (const part of expr.expressions) {
    const partLength = extractMinStringLength(part);

    if (partLength !== undefined) {
      total += partLength;
    }
  }

  return total;
};

const extractCallMinLength = (expr: ESTree.CallExpression): number | undefined => {
  if (
    expr.arguments.length !== 1 ||
    expr.callee.type !== "MemberExpression" ||
    expr.callee.computed ||
    expr.callee.property.type !== "Identifier"
  ) {
    return undefined;
  }

  const firstArg = expr.arguments[0];

  if (firstArg === undefined || firstArg.type === "SpreadElement") {
    return undefined;
  }

  const methodName = expr.callee.property.name;

  if (methodName === "repeat" && expr.callee.object.type !== "Super") {
    const baseLength = extractMinStringLength(expr.callee.object);
    const count = extractNonNegativeInteger(firstArg);

    return baseLength !== undefined && count !== undefined ? baseLength * count : undefined;
  }

  if (UNSAFE_CUSTOM_ID_HELPERS.has(methodName)) {
    return extractMinStringLength(firstArg);
  }

  return undefined;
};

const extractMinStringLength = (rawExpr: ESTree.Expression): number | undefined => {
  const expr = unwrapExpression(rawExpr);

  if (expr.type === "Literal") {
    return typeof expr.value === "string" ? expr.value.length : undefined;
  }

  if (expr.type === "TemplateLiteral") {
    return extractTemplateMinLength(expr);
  }

  if (expr.type === "BinaryExpression" && expr.operator === "+") {
    const left = extractMinStringLength(expr.left);
    const right = extractMinStringLength(expr.right);

    return left !== undefined && right !== undefined ? left + right : (left ?? right);
  }

  if (expr.type === "CallExpression") {
    return extractCallMinLength(expr);
  }

  return undefined;
};

const extractJsxAttrMinLength = (
  node: ESTree.JSXElement,
  attrName: string,
): { readonly attr: ESTree.JSXAttribute; readonly length: number } | undefined => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined || attr.value === null) {
    return undefined;
  }

  if (attr.value.type === "Literal") {
    return typeof attr.value.value === "string"
      ? { attr, length: attr.value.value.length }
      : undefined;
  }

  if (attr.value.type === "JSXExpressionContainer") {
    if (attr.value.expression.type === "JSXEmptyExpression") {
      return undefined;
    }

    const length = extractMinStringLength(attr.value.expression);

    return length !== undefined ? { attr, length } : undefined;
  }

  return undefined;
};

const checkJsxAttrLimit = (
  out: Array<TextLimitDiagnostic>,
  node: ESTree.JSXElement,
  attrName: string,
  subject: string,
  limit: number,
): void => {
  const found = extractJsxAttrMinLength(node, attrName);

  if (found !== undefined) {
    checkLimit(out, found.attr, subject, found.length, limit);
  }
};

const normalizeJsxText = (raw: string): string => {
  if (!raw.includes("\n")) {
    return raw;
  }

  return raw
    .split("\n")
    .map((line, index, lines) => {
      let trimmed = line;

      if (index !== 0) {
        trimmed = trimmed.trimStart();
      }

      if (index !== lines.length - 1) {
        trimmed = trimmed.trimEnd();
      }

      return trimmed;
    })
    .filter((line) => line.length > 0)
    .join(" ");
};

const extractJsxChildrenMinLength = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
): number => {
  let total = 0;

  for (const child of children) {
    if (child.type === "JSXText") {
      total += normalizeJsxText(child.value).length;
    } else if (child.type === "JSXExpressionContainer") {
      if (child.expression.type !== "JSXEmptyExpression") {
        total += extractMinStringLength(child.expression) ?? 0;
      }
    } else if (child.type === "JSXFragment") {
      total += extractJsxChildrenMinLength(tracker, child.children);
    } else if (child.type === "JSXElement") {
      const tag = resolveJsxElementName(tracker, child);

      if (isTransparentFragment(tracker, child) || tag === "Format" || tag === "CodeBlock") {
        total += extractJsxChildrenMinLength(tracker, child.children);
      }
    }
  }

  return total;
};

const computeJsxEmbedMinChars = (
  tracker: ConducordImportTracker,
  embedNode: ESTree.JSXElement,
): number => {
  let total = extractJsxAttrMinLength(embedNode, "title")?.length ?? 0;

  for (const child of collectDirectConducordChildren(tracker, embedNode.children)) {
    if (child.component === "EmbedTitle" || child.component === "EmbedDescription") {
      total += extractJsxChildrenMinLength(tracker, child.node.children);
    } else if (child.component === "EmbedField") {
      total += extractJsxAttrMinLength(child.node, "name")?.length ?? 0;
      const valueAttr = extractJsxAttrMinLength(child.node, "value");

      total +=
        valueAttr !== undefined
          ? valueAttr.length
          : extractJsxChildrenMinLength(tracker, child.node.children);
    } else if (child.component === "EmbedFooter") {
      total += extractJsxAttrMinLength(child.node, "text")?.length ?? 0;
    } else if (child.component === "EmbedAuthor") {
      total += extractJsxAttrMinLength(child.node, "name")?.length ?? 0;
    }
  }

  return total;
};

const computeJsxTextDisplaysMinChars = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
): number => {
  let total = 0;

  for (const child of collectDirectConducordChildren(tracker, children)) {
    if (child.component === "TextDisplay") {
      total += extractJsxChildrenMinLength(tracker, child.node.children);
    } else if (
      child.component === "Container" ||
      child.component === "Section" ||
      child.component === "Collapsible" ||
      child.component === "CollapsibleItem"
    ) {
      total += computeJsxTextDisplaysMinChars(tracker, child.node.children);
    }
  }

  return total;
};

const checkJsxMessage = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  out: Array<TextLimitDiagnostic>,
): void => {
  checkJsxAttrLimit(out, node, "content", "Message content", MAX_MESSAGE_CONTENT);

  let combinedEmbedChars = 0;
  let embedCount = 0;

  for (const child of collectDirectConducordChildren(tracker, node.children)) {
    if (child.component === "Embed") {
      embedCount += 1;
      combinedEmbedChars += computeJsxEmbedMinChars(tracker, child.node);
    }
  }

  if (embedCount > 1) {
    checkLimit(out, node, "Combined Message embed text", combinedEmbedChars, MAX_EMBED_TOTAL);
  }

  const totalTextDisplayChars = computeJsxTextDisplaysMinChars(tracker, node.children);

  checkLimit(
    out,
    node,
    "Combined Message TextDisplay content",
    totalTextDisplayChars,
    MAX_TEXT_DISPLAY_CONTENT,
  );
};

const checkJsxEmbedFamily = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  component: ConducordUiComponentName,
  out: Array<TextLimitDiagnostic>,
): boolean => {
  if (component === "Embed") {
    checkJsxAttrLimit(out, node, "title", "Embed title", MAX_EMBED_TITLE);
    checkLimit(
      out,
      node,
      "Total Embed text",
      computeJsxEmbedMinChars(tracker, node),
      MAX_EMBED_TOTAL,
    );

    return true;
  }

  if (component === "EmbedTitle") {
    checkLimit(
      out,
      node,
      "EmbedTitle",
      extractJsxChildrenMinLength(tracker, node.children),
      MAX_EMBED_TITLE,
    );

    return true;
  }

  if (component === "EmbedDescription") {
    checkLimit(
      out,
      node,
      "EmbedDescription",
      extractJsxChildrenMinLength(tracker, node.children),
      MAX_EMBED_DESCRIPTION,
    );

    return true;
  }

  if (component === "EmbedField") {
    checkJsxAttrLimit(out, node, "name", "EmbedField name", MAX_EMBED_FIELD_NAME);
    const valueAttr = extractJsxAttrMinLength(node, "value");

    if (valueAttr !== undefined) {
      checkLimit(out, valueAttr.attr, "EmbedField value", valueAttr.length, MAX_EMBED_FIELD_VALUE);
    } else {
      checkLimit(
        out,
        node,
        "EmbedField value",
        extractJsxChildrenMinLength(tracker, node.children),
        MAX_EMBED_FIELD_VALUE,
      );
    }

    return true;
  }

  if (component === "EmbedFooter") {
    checkJsxAttrLimit(out, node, "text", "EmbedFooter text", MAX_EMBED_FOOTER_TEXT);

    return true;
  }

  if (component === "EmbedAuthor") {
    checkJsxAttrLimit(out, node, "name", "EmbedAuthor name", MAX_EMBED_AUTHOR_NAME);

    return true;
  }

  return false;
};

const checkJsxControlFamily = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  component: ConducordUiComponentName,
  out: Array<TextLimitDiagnostic>,
): boolean => {
  if (component === "Button") {
    const labelAttr = extractJsxAttrMinLength(node, "label");

    if (labelAttr !== undefined) {
      checkLimit(out, labelAttr.attr, "Button label", labelAttr.length, MAX_BUTTON_LABEL);
    } else {
      checkLimit(
        out,
        node,
        "Button label",
        extractJsxChildrenMinLength(tracker, node.children),
        MAX_BUTTON_LABEL,
      );
    }

    checkJsxAttrLimit(out, node, "customId", "Button customId", MAX_CUSTOM_ID);

    return true;
  }

  if (SELECT_JSX_COMPONENTS.has(component)) {
    checkJsxAttrLimit(out, node, "customId", `${component} customId`, MAX_CUSTOM_ID);
    checkJsxAttrLimit(out, node, "placeholder", `${component} placeholder`, MAX_SELECT_PLACEHOLDER);

    return true;
  }

  if (CHOICE_OPTION_JSX_COMPONENTS.has(component)) {
    checkJsxAttrLimit(out, node, "label", `${component} label`, MAX_OPTION_LABEL);
    checkJsxAttrLimit(out, node, "value", `${component} value`, MAX_OPTION_VALUE);
    checkJsxAttrLimit(out, node, "description", `${component} description`, MAX_OPTION_DESCRIPTION);

    return true;
  }

  if (TEXT_INPUT_JSX_COMPONENTS.has(component)) {
    checkJsxAttrLimit(out, node, "customId", `${component} customId`, MAX_CUSTOM_ID);
    checkJsxAttrLimit(out, node, "label", `${component} label`, MAX_LABEL_TEXT);
    checkJsxAttrLimit(
      out,
      node,
      "placeholder",
      `${component} placeholder`,
      MAX_TEXT_INPUT_PLACEHOLDER,
    );
    checkJsxAttrLimit(out, node, "value", `${component} value`, MAX_TEXT_INPUT_VALUE);

    return true;
  }

  if (component === "MenuActionItem") {
    checkJsxAttrLimit(out, node, "label", "MenuActionItem label", MAX_MENU_ACTION_ITEM_LABEL);
    checkJsxAttrLimit(
      out,
      node,
      "description",
      "MenuActionItem description",
      MAX_MENU_ACTION_ITEM_DESCRIPTION,
    );
    checkJsxAttrLimit(out, node, "url", "MenuActionItem url", MAX_MENU_ACTION_ITEM_URL);
    checkJsxAttrLimit(out, node, "customId", "MenuActionItem customId", MAX_CUSTOM_ID);

    return true;
  }

  if (component === "ColorPicker") {
    checkJsxAttrLimit(out, node, "field", "ColorPicker field", MAX_CUSTOM_ID);

    return true;
  }

  if (CUSTOM_ID_ONLY_JSX_COMPONENTS.has(component)) {
    checkJsxAttrLimit(out, node, "customId", `${component} customId`, MAX_CUSTOM_ID);

    return true;
  }

  return false;
};

const checkJsxMiscFamily = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  component: ConducordUiComponentName,
  out: Array<TextLimitDiagnostic>,
): void => {
  if (component === "Modal") {
    checkJsxAttrLimit(out, node, "title", "Modal title", MAX_MODAL_TITLE);
    checkJsxAttrLimit(out, node, "customId", "Modal customId", MAX_CUSTOM_ID);

    return;
  }

  if (component === "Label") {
    checkJsxAttrLimit(out, node, "label", "Label text", MAX_LABEL_TEXT);
    checkJsxAttrLimit(out, node, "description", "Label description", MAX_LABEL_DESCRIPTION);

    return;
  }

  if (component === "CollapsibleItem") {
    checkJsxAttrLimit(out, node, "label", "CollapsibleItem label", MAX_COLLAPSIBLE_ITEM_LABEL);
    checkJsxAttrLimit(
      out,
      node,
      "description",
      "CollapsibleItem description",
      MAX_COLLAPSIBLE_ITEM_DESCRIPTION,
    );

    return;
  }

  if (component === "OverflowMenuGroup") {
    checkJsxAttrLimit(out, node, "label", "OverflowMenuGroup label", MAX_OVERFLOW_MENU_GROUP_LABEL);

    return;
  }

  if (component === "TextDisplay") {
    checkLimit(
      out,
      node,
      "TextDisplay content",
      extractJsxChildrenMinLength(tracker, node.children),
      MAX_TEXT_DISPLAY_CONTENT,
    );

    return;
  }

  if (component === "MediaGalleryItem" || component === "Thumbnail") {
    checkJsxAttrLimit(out, node, "description", `${component} description`, MAX_MEDIA_DESCRIPTION);

    return;
  }

  if (component === "PollQuestion") {
    checkLimit(
      out,
      node,
      "PollQuestion",
      extractJsxChildrenMinLength(tracker, node.children),
      MAX_POLL_QUESTION,
    );

    return;
  }

  if (component === "PollAnswer") {
    checkLimit(
      out,
      node,
      "PollAnswer",
      extractJsxChildrenMinLength(tracker, node.children),
      MAX_POLL_ANSWER,
    );
  }
};

const checkJsxElement = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  component: ConducordUiComponentName,
): ReadonlyArray<TextLimitDiagnostic> => {
  const out: Array<TextLimitDiagnostic> = [];

  if (component === "Message") {
    checkJsxMessage(tracker, node, out);

    return out;
  }

  if (checkJsxEmbedFamily(tracker, node, component, out)) {
    return out;
  }

  if (checkJsxControlFamily(tracker, node, component, out)) {
    return out;
  }

  checkJsxMiscFamily(tracker, node, component, out);

  return out;
};

const getObjectProperty = (
  obj: ESTree.ObjectExpression,
  propName: string,
): ObjectProp | undefined => {
  for (const prop of obj.properties) {
    if (prop.type !== "Property" || prop.computed) {
      continue;
    }

    if (
      (prop.key.type === "Identifier" && prop.key.name === propName) ||
      (prop.key.type === "Literal" && prop.key.value === propName)
    ) {
      return prop;
    }
  }

  return undefined;
};

const getObjectStringPropLength = (
  obj: ESTree.ObjectExpression,
  propName: string,
): { readonly prop: ObjectProp; readonly length: number } | undefined => {
  const prop = getObjectProperty(obj, propName);

  if (prop === undefined) {
    return undefined;
  }

  const length = extractMinStringLength(prop.value);

  return length !== undefined ? { prop, length } : undefined;
};

const checkObjectPropLimit = (
  out: Array<TextLimitDiagnostic>,
  obj: ESTree.ObjectExpression,
  propName: string,
  subject: string,
  limit: number,
): number | undefined => {
  const found = getObjectStringPropLength(obj, propName);

  if (found === undefined) {
    return undefined;
  }

  checkLimit(out, found.prop, subject, found.length, limit);

  return found.length;
};

const getObjectNestedObject = (
  obj: ESTree.ObjectExpression,
  propName: string,
): ESTree.ObjectExpression | undefined => {
  const prop = getObjectProperty(obj, propName);

  if (prop === undefined) {
    return undefined;
  }

  const unwrapped = unwrapExpression(prop.value);

  return unwrapped.type === "ObjectExpression" ? unwrapped : undefined;
};

const getObjectNestedArray = (
  obj: ESTree.ObjectExpression,
  propName: string,
): ESTree.ArrayExpression | undefined => {
  const prop = getObjectProperty(obj, propName);

  if (prop === undefined) {
    return undefined;
  }

  const unwrapped = unwrapExpression(prop.value);

  return unwrapped.type === "ArrayExpression" ? unwrapped : undefined;
};

const collectArrayExpressions = (arr: ESTree.ArrayExpression): ReadonlyArray<ESTree.Expression> => {
  const result: Array<ESTree.Expression> = [];

  for (const elem of arr.elements) {
    if (elem !== null && elem.type !== "SpreadElement") {
      result.push(unwrapExpression(elem));
    }
  }

  return result;
};

const resolveEffecordClass = (
  tracker: EffecordImportTracker,
  expr: ESTree.Expression | ESTree.Super,
): EffecordBuilderClassName | undefined => {
  if (expr.type === "Super") {
    return undefined;
  }

  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "Identifier") {
    return tracker.classBindings.get(unwrapped.name);
  }

  if (
    unwrapped.type === "MemberExpression" &&
    !unwrapped.computed &&
    unwrapped.object.type === "Identifier" &&
    unwrapped.property.type === "Identifier" &&
    tracker.namespaceBindings.has(unwrapped.object.name)
  ) {
    return EFFECORD_BUILDER_CLASS_MAP.get(unwrapped.property.name);
  }

  return undefined;
};

const resolveEffecordHelper = (
  tracker: EffecordImportTracker,
  expr: ESTree.Expression | ESTree.Super,
): EffecordHelperName | undefined => {
  if (expr.type === "Super") {
    return undefined;
  }

  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "Identifier") {
    return tracker.helperBindings.get(unwrapped.name);
  }

  if (
    unwrapped.type === "MemberExpression" &&
    !unwrapped.computed &&
    unwrapped.object.type === "Identifier" &&
    unwrapped.property.type === "Identifier" &&
    tracker.namespaceBindings.has(unwrapped.object.name)
  ) {
    return EFFECORD_HELPER_MAP.get(unwrapped.property.name);
  }

  return undefined;
};

interface BuilderChainStep {
  readonly call: ESTree.CallExpression;
  readonly method: string;
}

interface ResolvedBuilderChain {
  readonly builderClass: EffecordBuilderClassName;
  readonly steps: ReadonlyArray<BuilderChainStep>;
  readonly rootNewExpr: ESTree.NewExpression | undefined;
}

const resolveBuilderChain = (
  tracker: EffecordImportTracker,
  expr: ESTree.Expression,
): ResolvedBuilderChain | undefined => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "NewExpression") {
    const cls = resolveEffecordClass(tracker, unwrapped.callee);

    return cls !== undefined ? { builderClass: cls, steps: [], rootNewExpr: unwrapped } : undefined;
  }

  if (
    unwrapped.type !== "CallExpression" ||
    unwrapped.callee.type !== "MemberExpression" ||
    unwrapped.callee.computed ||
    unwrapped.callee.property.type !== "Identifier" ||
    unwrapped.callee.object.type === "Super"
  ) {
    return undefined;
  }

  const method = unwrapped.callee.property.name;
  const directClass = resolveEffecordClass(tracker, unwrapped.callee.object);

  if (directClass !== undefined) {
    return {
      builderClass: directClass,
      steps: [{ call: unwrapped, method }],
      rootNewExpr: undefined,
    };
  }

  const inner = resolveBuilderChain(tracker, unwrapped.callee.object);

  return inner !== undefined
    ? {
        builderClass: inner.builderClass,
        steps: [...inner.steps, { call: unwrapped, method }],
        rootNewExpr: inner.rootNewExpr,
      }
    : undefined;
};

interface EmbedAccumulator {
  title: number;
  description: number;
  footer: number;
  author: number;
  fields: number;
}

const getExprArg = (
  args: ReadonlyArray<ESTree.Expression | ESTree.SpreadElement>,
  index: number,
): ESTree.Expression | undefined => {
  const arg = args[index];

  return arg !== undefined && arg.type !== "SpreadElement" ? unwrapExpression(arg) : undefined;
};

const inspectEmbedFieldObject = (
  out: Array<TextLimitDiagnostic>,
  obj: ESTree.ObjectExpression,
): number => {
  const nameLen =
    checkObjectPropLimit(out, obj, "name", "EmbedBuilder field name", MAX_EMBED_FIELD_NAME) ?? 0;

  const valueLen =
    checkObjectPropLimit(out, obj, "value", "EmbedBuilder field value", MAX_EMBED_FIELD_VALUE) ?? 0;

  return nameLen + valueLen;
};

const inspectEmbedInputObject = (
  out: Array<TextLimitDiagnostic>,
  acc: EmbedAccumulator,
  obj: ESTree.ObjectExpression,
): void => {
  const titleLen = checkObjectPropLimit(out, obj, "title", "EmbedBuilder title", MAX_EMBED_TITLE);

  if (titleLen !== undefined) {
    acc.title = titleLen;
  }

  const descLen = checkObjectPropLimit(
    out,
    obj,
    "description",
    "EmbedBuilder description",
    MAX_EMBED_DESCRIPTION,
  );

  if (descLen !== undefined) {
    acc.description = descLen;
  }

  const footerObj = getObjectNestedObject(obj, "footer");

  if (footerObj !== undefined) {
    const footerLen = checkObjectPropLimit(
      out,
      footerObj,
      "text",
      "EmbedBuilder footer text",
      MAX_EMBED_FOOTER_TEXT,
    );

    if (footerLen !== undefined) {
      acc.footer = footerLen;
    }
  }

  const authorObj = getObjectNestedObject(obj, "author");

  if (authorObj !== undefined) {
    const authorLen = checkObjectPropLimit(
      out,
      authorObj,
      "name",
      "EmbedBuilder author name",
      MAX_EMBED_AUTHOR_NAME,
    );

    if (authorLen !== undefined) {
      acc.author = authorLen;
    }
  }

  const fieldsArr = getObjectNestedArray(obj, "fields");

  if (fieldsArr !== undefined) {
    for (const elem of collectArrayExpressions(fieldsArr)) {
      if (elem.type === "ObjectExpression") {
        acc.fields += inspectEmbedFieldObject(out, elem);
      }
    }
  }
};

const inspectEmbedTextOrObjectArg = (
  out: Array<TextLimitDiagnostic>,
  expr: ESTree.Expression,
  propName: string,
  subject: string,
  limit: number,
): number | undefined => {
  if (expr.type === "ObjectExpression") {
    return checkObjectPropLimit(out, expr, propName, subject, limit);
  }

  const len = extractMinStringLength(expr);

  checkLimit(out, expr, subject, len, limit);

  return len;
};

const inspectEmbedFieldStep = (
  out: Array<TextLimitDiagnostic>,
  args: ReadonlyArray<ESTree.Expression | ESTree.SpreadElement>,
): number => {
  const first = getExprArg(args, 0);

  if (first === undefined) {
    return 0;
  }

  if (first.type === "ObjectExpression") {
    return inspectEmbedFieldObject(out, first);
  }

  const nameLen = extractMinStringLength(first);

  checkLimit(out, first, "EmbedBuilder field name", nameLen, MAX_EMBED_FIELD_NAME);

  const second = getExprArg(args, 1);
  const valueLen = second !== undefined ? extractMinStringLength(second) : undefined;

  if (second !== undefined) {
    checkLimit(out, second, "EmbedBuilder field value", valueLen, MAX_EMBED_FIELD_VALUE);
  }

  return (nameLen ?? 0) + (valueLen ?? 0);
};

const inspectEmbedFieldsStep = (
  out: Array<TextLimitDiagnostic>,
  args: ReadonlyArray<ESTree.Expression | ESTree.SpreadElement>,
): number => {
  let added = 0;

  for (const arg of args) {
    if (arg.type === "SpreadElement") {
      continue;
    }

    const unwrapped = unwrapExpression(arg);

    if (unwrapped.type === "ObjectExpression") {
      added += inspectEmbedFieldObject(out, unwrapped);
    } else if (unwrapped.type === "ArrayExpression") {
      for (const elem of collectArrayExpressions(unwrapped)) {
        if (elem.type === "ObjectExpression") {
          added += inspectEmbedFieldObject(out, elem);
        }
      }
    }
  }

  return added;
};

const applyEmbedBuilderStep = (
  out: Array<TextLimitDiagnostic>,
  acc: EmbedAccumulator,
  step: BuilderChainStep,
): void => {
  const args = step.call.arguments;
  const first = getExprArg(args, 0);

  if (step.method === "clearFields") {
    acc.fields = 0;

    return;
  }

  if (step.method === "fields") {
    acc.fields += inspectEmbedFieldsStep(out, args);

    return;
  }

  if (step.method === "field") {
    acc.fields += inspectEmbedFieldStep(out, args);

    return;
  }

  if (first === undefined) {
    return;
  }

  if (step.method === "make" && first.type === "ObjectExpression") {
    inspectEmbedInputObject(out, acc, first);
  } else if (step.method === "title") {
    const len = extractMinStringLength(first);

    checkLimit(out, first, "EmbedBuilder title", len, MAX_EMBED_TITLE);

    if (len !== undefined) {
      acc.title = len;
    }
  } else if (step.method === "description") {
    const len = extractMinStringLength(first);

    checkLimit(out, first, "EmbedBuilder description", len, MAX_EMBED_DESCRIPTION);

    if (len !== undefined) {
      acc.description = len;
    }
  } else if (step.method === "footer") {
    const len = inspectEmbedTextOrObjectArg(
      out,
      first,
      "text",
      "EmbedBuilder footer text",
      MAX_EMBED_FOOTER_TEXT,
    );

    if (len !== undefined) {
      acc.footer = len;
    }
  } else if (step.method === "author") {
    const len = inspectEmbedTextOrObjectArg(
      out,
      first,
      "name",
      "EmbedBuilder author name",
      MAX_EMBED_AUTHOR_NAME,
    );

    if (len !== undefined) {
      acc.author = len;
    }
  }
};

const inspectEmbedBuilderChain = (
  out: Array<TextLimitDiagnostic>,
  chain: ResolvedBuilderChain,
  outerNode: ESTree.Node,
): number => {
  const acc: EmbedAccumulator = {
    title: 0,
    description: 0,
    footer: 0,
    author: 0,
    fields: 0,
  };

  for (const step of chain.steps) {
    applyEmbedBuilderStep(out, acc, step);
  }

  const total = acc.title + acc.description + acc.footer + acc.author + acc.fields;

  checkLimit(out, outerNode, "Total EmbedBuilder text", total, MAX_EMBED_TOTAL);

  return total;
};

const inspectModalBuilderChain = (
  out: Array<TextLimitDiagnostic>,
  chain: ResolvedBuilderChain,
): void => {
  for (const step of chain.steps) {
    const args = step.call.arguments;
    const first = getExprArg(args, 0);

    if (first === undefined) {
      continue;
    }

    if (step.method === "make" && first.type === "ObjectExpression") {
      checkObjectPropLimit(out, first, "title", "ModalBuilder title", MAX_MODAL_TITLE);
      checkObjectPropLimit(out, first, "customId", "ModalBuilder customId", MAX_CUSTOM_ID);
    } else if (step.method === "title") {
      checkLimit(out, first, "ModalBuilder title", extractMinStringLength(first), MAX_MODAL_TITLE);
    } else if (step.method === "customId") {
      checkLimit(out, first, "ModalBuilder customId", extractMinStringLength(first), MAX_CUSTOM_ID);
    } else if (step.method === "label") {
      if (first.type === "ObjectExpression") {
        checkObjectPropLimit(out, first, "label", "ModalBuilder label", MAX_LABEL_TEXT);
        checkObjectPropLimit(
          out,
          first,
          "description",
          "ModalBuilder label description",
          MAX_LABEL_DESCRIPTION,
        );
      } else {
        checkLimit(out, first, "ModalBuilder label", extractMinStringLength(first), MAX_LABEL_TEXT);
        const third = getExprArg(args, 2);

        if (third !== undefined) {
          checkLimit(
            out,
            third,
            "ModalBuilder label description",
            extractMinStringLength(third),
            MAX_LABEL_DESCRIPTION,
          );
        }
      }
    }
  }
};

const inspectMessageEmbedArg = (
  tracker: EffecordImportTracker,
  visitedChains: WeakSet<ESTree.Node>,
  out: Array<TextLimitDiagnostic>,
  expr: ESTree.Expression,
): number | undefined => {
  const unwrapped = unwrapExpression(expr);
  const embedChain = resolveBuilderChain(tracker, unwrapped);

  if (embedChain !== undefined && embedChain.builderClass === "EmbedBuilder") {
    for (const s of embedChain.steps) {
      visitedChains.add(s.call);
    }

    return inspectEmbedBuilderChain(out, embedChain, unwrapped);
  }

  if (unwrapped.type === "ObjectExpression") {
    const acc: EmbedAccumulator = {
      title: 0,
      description: 0,
      footer: 0,
      author: 0,
      fields: 0,
    };

    inspectEmbedInputObject(out, acc, unwrapped);
    const total = acc.title + acc.description + acc.footer + acc.author + acc.fields;

    checkLimit(out, unwrapped, "Total Embed text", total, MAX_EMBED_TOTAL);

    return total;
  }

  return undefined;
};

const collectMessageStepEmbedExprs = (
  out: Array<TextLimitDiagnostic>,
  step: BuilderChainStep,
): ReadonlyArray<ESTree.Expression> => {
  const args = step.call.arguments;
  const first = getExprArg(args, 0);

  if (step.method === "content" && first !== undefined) {
    checkLimit(
      out,
      first,
      "MessageBuilder content",
      extractMinStringLength(first),
      MAX_MESSAGE_CONTENT,
    );

    return [];
  }

  if (step.method === "make" && first !== undefined && first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "content", "MessageBuilder content", MAX_MESSAGE_CONTENT);
    const embedsArr = getObjectNestedArray(first, "embeds");

    return embedsArr !== undefined ? collectArrayExpressions(embedsArr) : [];
  }

  if (step.method === "embed" && first !== undefined) {
    return [first];
  }

  if (step.method === "embeds") {
    const collected: Array<ESTree.Expression> = [];

    for (const arg of args) {
      if (arg.type === "SpreadElement") {
        continue;
      }

      const unwrapped = unwrapExpression(arg);

      if (unwrapped.type === "ArrayExpression") {
        collected.push(...collectArrayExpressions(unwrapped));
      } else {
        collected.push(unwrapped);
      }
    }

    return collected;
  }

  return [];
};

const inspectMessageBuilderChain = (
  tracker: EffecordImportTracker,
  visitedChains: WeakSet<ESTree.Node>,
  out: Array<TextLimitDiagnostic>,
  chain: ResolvedBuilderChain,
  outerNode: ESTree.Node,
): void => {
  let combinedEmbedChars = 0;
  let embedCount = 0;

  for (const step of chain.steps) {
    for (const embedExpr of collectMessageStepEmbedExprs(out, step)) {
      const chars = inspectMessageEmbedArg(tracker, visitedChains, out, embedExpr);

      if (chars !== undefined) {
        embedCount += 1;
        combinedEmbedChars += chars;
      }
    }
  }

  if (embedCount > 1) {
    checkLimit(
      out,
      outerNode,
      "Combined MessageBuilder embed text",
      combinedEmbedChars,
      MAX_EMBED_TOTAL,
    );
  }
};

const inspectButtonHelper = (
  out: Array<TextLimitDiagnostic>,
  helper: EffecordHelperName,
  args: ReadonlyArray<ESTree.Expression | ESTree.SpreadElement>,
  first: ESTree.Expression,
): void => {
  if (first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "label", `${helper} label`, MAX_BUTTON_LABEL);
    checkObjectPropLimit(out, first, "customId", `${helper} customId`, MAX_CUSTOM_ID);

    return;
  }

  if (helper === "button") {
    checkLimit(out, first, "button label", extractMinStringLength(first), MAX_BUTTON_LABEL);
    const second = getExprArg(args, 1);

    if (second !== undefined) {
      checkLimit(out, second, "button customId", extractMinStringLength(second), MAX_CUSTOM_ID);
    }
  }
};

const inspectChoiceOptionHelper = (
  out: Array<TextLimitDiagnostic>,
  helper: EffecordHelperName,
  args: ReadonlyArray<ESTree.Expression | ESTree.SpreadElement>,
  first: ESTree.Expression,
): void => {
  if (first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "label", `${helper} label`, MAX_OPTION_LABEL);
    checkObjectPropLimit(out, first, "value", `${helper} value`, MAX_OPTION_VALUE);
    checkObjectPropLimit(
      out,
      first,
      "description",
      `${helper} description`,
      MAX_OPTION_DESCRIPTION,
    );

    return;
  }

  checkLimit(out, first, `${helper} label`, extractMinStringLength(first), MAX_OPTION_LABEL);
  const second = getExprArg(args, 1);

  if (second !== undefined) {
    checkLimit(out, second, `${helper} value`, extractMinStringLength(second), MAX_OPTION_VALUE);
  }

  const third = getExprArg(args, 2);

  if (third !== undefined) {
    checkLimit(
      out,
      third,
      `${helper} description`,
      extractMinStringLength(third),
      MAX_OPTION_DESCRIPTION,
    );
  }
};

const inspectLabelHelper = (
  out: Array<TextLimitDiagnostic>,
  args: ReadonlyArray<ESTree.Expression | ESTree.SpreadElement>,
  first: ESTree.Expression,
): void => {
  if (first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "label", "label text", MAX_LABEL_TEXT);
    checkObjectPropLimit(out, first, "description", "label description", MAX_LABEL_DESCRIPTION);

    return;
  }

  checkLimit(out, first, "label text", extractMinStringLength(first), MAX_LABEL_TEXT);
  const third = getExprArg(args, 2);

  if (third !== undefined) {
    checkLimit(
      out,
      third,
      "label description",
      extractMinStringLength(third),
      MAX_LABEL_DESCRIPTION,
    );
  }
};

const inspectCollapsibleItemHelper = (
  out: Array<TextLimitDiagnostic>,
  helper: EffecordHelperName,
  args: ReadonlyArray<ESTree.Expression | ESTree.SpreadElement>,
  first: ESTree.Expression,
): void => {
  if (first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "label", `${helper} label`, MAX_COLLAPSIBLE_ITEM_LABEL);
    checkObjectPropLimit(
      out,
      first,
      "description",
      `${helper} description`,
      MAX_COLLAPSIBLE_ITEM_DESCRIPTION,
    );

    return;
  }

  checkLimit(
    out,
    first,
    `${helper} label`,
    extractMinStringLength(first),
    MAX_COLLAPSIBLE_ITEM_LABEL,
  );

  const third = getExprArg(args, 2);

  if (third !== undefined && third.type === "ObjectExpression") {
    checkObjectPropLimit(
      out,
      third,
      "description",
      `${helper} description`,
      MAX_COLLAPSIBLE_ITEM_DESCRIPTION,
    );
  }
};

const inspectEffecordHelperCall = (
  out: Array<TextLimitDiagnostic>,
  helper: EffecordHelperName,
  call: ESTree.CallExpression,
): void => {
  const args = call.arguments;
  const first = getExprArg(args, 0);

  if (first === undefined) {
    return;
  }

  if (BUTTON_HELPER_NAMES.has(helper)) {
    inspectButtonHelper(out, helper, args, first);

    return;
  }

  if (CHOICE_OPTION_HELPER_NAMES.has(helper)) {
    inspectChoiceOptionHelper(out, helper, args, first);

    return;
  }

  if (SELECT_HELPER_NAMES.has(helper) && first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "customId", `${helper} customId`, MAX_CUSTOM_ID);
    checkObjectPropLimit(
      out,
      first,
      "placeholder",
      `${helper} placeholder`,
      MAX_SELECT_PLACEHOLDER,
    );

    return;
  }

  if (TEXT_INPUT_HELPER_NAMES.has(helper) && first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "customId", `${helper} customId`, MAX_CUSTOM_ID);
    checkObjectPropLimit(out, first, "label", `${helper} label`, MAX_LABEL_TEXT);
    checkObjectPropLimit(
      out,
      first,
      "placeholder",
      `${helper} placeholder`,
      MAX_TEXT_INPUT_PLACEHOLDER,
    );
    checkObjectPropLimit(out, first, "value", `${helper} value`, MAX_TEXT_INPUT_VALUE);

    return;
  }

  if (CUSTOM_ID_ONLY_HELPER_NAMES.has(helper) && first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "customId", `${helper} customId`, MAX_CUSTOM_ID);

    return;
  }

  if (MENU_ACTION_ITEM_HELPER_NAMES.has(helper) && first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "label", `${helper} label`, MAX_MENU_ACTION_ITEM_LABEL);
    checkObjectPropLimit(out, first, "customId", `${helper} customId`, MAX_CUSTOM_ID);
    checkObjectPropLimit(
      out,
      first,
      "description",
      `${helper} description`,
      MAX_MENU_ACTION_ITEM_DESCRIPTION,
    );
    checkObjectPropLimit(out, first, "url", `${helper} url`, MAX_MENU_ACTION_ITEM_URL);

    return;
  }

  if (OVERFLOW_MENU_GROUP_HELPER_NAMES.has(helper) && first.type === "ObjectExpression") {
    checkObjectPropLimit(out, first, "label", `${helper} label`, MAX_OVERFLOW_MENU_GROUP_LABEL);

    return;
  }

  if (COLLAPSIBLE_ITEM_HELPER_NAMES.has(helper)) {
    inspectCollapsibleItemHelper(out, helper, args, first);

    return;
  }

  if (helper === "label") {
    inspectLabelHelper(out, args, first);

    return;
  }

  if (helper === "textDisplay") {
    if (first.type === "ObjectExpression") {
      checkObjectPropLimit(out, first, "content", "textDisplay content", MAX_TEXT_DISPLAY_CONTENT);
    } else {
      checkLimit(
        out,
        first,
        "textDisplay content",
        extractMinStringLength(first),
        MAX_TEXT_DISPLAY_CONTENT,
      );
    }
  }
};

export const textLimitsRule: CreateRule = Rule.define({
  name: "text-limits",
  meta: Rule.meta({
    type: "problem",
    description:
      "Enforce statically proven Discord character limits across Conducord JSX UI and Effecord builders.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const jsxTrackerRef = yield* Ref.make(createImportTracker());
    const effecordTrackerRef = yield* Ref.make(createEffecordImportTracker());
    const visitedChains = new WeakSet<ESTree.Node>();

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Effect.all([
          Ref.update(jsxTrackerRef, (tracker) => recordImportDeclaration(tracker, node)),
          Ref.update(effecordTrackerRef, (tracker) =>
            recordEffecordImportDeclaration(tracker, node),
          ),
        ]).pipe(Effect.asVoid),
      ),
      Visitor.on("JSXElement", (node) =>
        Effect.gen(function* () {
          const tracker = yield* Ref.get(jsxTrackerRef);
          const component = resolveJsxElementName(tracker, node);

          if (component === undefined) {
            return;
          }

          for (const diag of checkJsxElement(tracker, node, component)) {
            yield* ctx.report(Diagnostic.make({ node: diag.node, message: diag.message }));
          }
        }),
      ),
      Visitor.on("CallExpression", (node) =>
        Effect.gen(function* () {
          if (visitedChains.has(node)) {
            return;
          }

          const effecordTracker = yield* Ref.get(effecordTrackerRef);
          const out: Array<TextLimitDiagnostic> = [];
          const chain = resolveBuilderChain(effecordTracker, node);

          if (chain !== undefined) {
            for (const step of chain.steps) {
              visitedChains.add(step.call);
            }

            if (chain.builderClass === "EmbedBuilder") {
              inspectEmbedBuilderChain(out, chain, node);
            } else if (chain.builderClass === "ModalBuilder") {
              inspectModalBuilderChain(out, chain);
            } else {
              inspectMessageBuilderChain(effecordTracker, visitedChains, out, chain, node);
            }
          } else {
            const helper = resolveEffecordHelper(effecordTracker, node.callee);

            if (helper !== undefined) {
              inspectEffecordHelperCall(out, helper, node);
            }
          }

          for (const diag of out) {
            yield* ctx.report(Diagnostic.make({ node: diag.node, message: diag.message }));
          }
        }),
      ),
    );
  },
});
