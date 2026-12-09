import type {
  AstExpression,
  JSXChildNode,
  JSXElementNode,
  JSXFragmentNode,
  OxlintRule,
  OxlintRuleContext,
} from "./ast.js";
import {
  ACTION_ROW_MESSAGE_CHILDREN,
  ACTION_ROW_MODAL_CHILDREN,
  CONTAINER_CHILDREN,
  MESSAGE_TOP_LEVEL_CHILDREN,
  MODAL_CHILDREN,
  SECTION_ACCESSORIES,
  SECTION_CHILDREN,
  SELECT_COMPONENTS,
  STATIC_CUSTOM_ID_COMPONENTS,
  V2_COMPONENTS,
  collectAttributeConducordElements,
  collectDirectConducordChildren,
  createImportTracker,
  extractStaticStringAttr,
  findAttribute,
  hasDefinedProp,
  isTransparentFragment,
  recordImportDeclaration,
  resolveJsxElementName,
  unwrapExpression,
  type ConducordImportTracker,
  type ConducordUiComponentName,
} from "./imports.js";

const MAX_ACTION_ROW_BUTTONS = 5;
const MAX_ACTION_ROW_SELECTS = 1;
const MAX_ACTION_ROW_TEXT_INPUTS = 1;
const MAX_CLASSIC_TOP_LEVEL_ROWS = 5;

const EMPTY_COMPONENT_SET: ReadonlySet<ConducordUiComponentName> = new Set();

const ALLOWED_CHILDREN: Readonly<
  Record<ConducordUiComponentName, ReadonlySet<ConducordUiComponentName>>
> = {
  ActionRow: ACTION_ROW_MESSAGE_CHILDREN,
  Section: SECTION_CHILDREN,
  Container: CONTAINER_CHILDREN,
  Modal: MODAL_CHILDREN,
  Message: MESSAGE_TOP_LEVEL_CHILDREN,
  Button: EMPTY_COMPONENT_SET,
  ChannelSelect: EMPTY_COMPONENT_SET,
  File: EMPTY_COMPONENT_SET,
  Fragment: EMPTY_COMPONENT_SET,
  MediaGallery: EMPTY_COMPONENT_SET,
  MentionableSelect: EMPTY_COMPONENT_SET,
  RoleSelect: EMPTY_COMPONENT_SET,
  Separator: EMPTY_COMPONENT_SET,
  StringSelect: EMPTY_COMPONENT_SET,
  TextDisplay: EMPTY_COMPONENT_SET,
  TextInput: EMPTY_COMPONENT_SET,
  Thumbnail: EMPTY_COMPONENT_SET,
  UserSelect: EMPTY_COMPONENT_SET,
};

const getAllowedChildren = (
  parent: ConducordUiComponentName,
  insideModal: boolean,
): ReadonlySet<ConducordUiComponentName> =>
  parent === "ActionRow" && insideModal ? ACTION_ROW_MODAL_CHILDREN : ALLOWED_CHILDREN[parent];

export const noInvalidChildRule: OxlintRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow invalid conducord/ui child components inside conducord/ui containers and nested or fragment-wrapped Message roots.",
    },
  },
  create(context) {
    const tracker = createImportTracker();
    const elementStack: Array<ConducordUiComponentName | "Other" | "Fragment"> = [];

    const checkSectionAccessory = (node: JSXElementNode): void => {
      const accessoryAttr = findAttribute(node, "accessory");

      if (accessoryAttr === undefined) {
        return;
      }

      const elements = collectAttributeConducordElements(tracker, accessoryAttr);

      for (const entry of elements) {
        if (!SECTION_ACCESSORIES.has(entry.component)) {
          context.report({
            node: entry.node,
            message: `Section accessory only accepts Button or Thumbnail, received ${entry.component}.`,
          });
        }
      }
    };

    const checkNestedMessage = (node: JSXElementNode): void => {
      if (elementStack.length === 0) {
        return;
      }

      const immediateParent = elementStack[elementStack.length - 1];

      if (immediateParent === "Fragment") {
        context.report({
          node,
          message: "Message must be the root component and cannot be wrapped in a Fragment.",
        });
      }
    };

    const checkParentChildren = (
      node: JSXElementNode,
      component: ConducordUiComponentName,
      insideModal: boolean,
    ): void => {
      const allowed = getAllowedChildren(component, insideModal);
      const children = collectDirectConducordChildren(tracker, node.children);

      for (const child of children) {
        if (child.component === "Message") {
          context.report({
            node: child.node,
            message: `Message must be the root component and cannot be nested inside ${component}.`,
          });
          continue;
        }

        if (!allowed.has(child.component)) {
          context.report({
            node: child.node,
            message: `${component} does not accept ${child.component} as a child.`,
          });
        }
      }
    };

    return {
      ImportDeclaration(node) {
        recordImportDeclaration(tracker, node);
      },
      JSXFragment() {
        elementStack.push("Fragment");
      },
      "JSXFragment:exit"() {
        elementStack.pop();
      },
      JSXElement(node) {
        const component = resolveJsxElementName(tracker, node);

        if (component === "Message") {
          checkNestedMessage(node);
        }

        if (component === "Section") {
          checkSectionAccessory(node);
        }

        if (component !== undefined && component !== "Fragment") {
          const insideModal = elementStack.includes("Modal");
          checkParentChildren(node, component, insideModal);
        }

        if (component === "Fragment") {
          elementStack.push("Fragment");
        } else if (component !== undefined) {
          elementStack.push(component);
        } else {
          elementStack.push("Other");
        }
      },
      "JSXElement:exit"() {
        elementStack.pop();
      },
    };
  },
};

interface RowBranch {
  readonly buttons: number;
  readonly selects: number;
  readonly textInputs: number;
}

const ZERO_ROW_BRANCHES: ReadonlyArray<RowBranch> = [{ buttons: 0, selects: 0, textInputs: 0 }];

const dedupeRowBranches = (branches: ReadonlyArray<RowBranch>): ReadonlyArray<RowBranch> => {
  const seen = new Set<string>();
  const unique: Array<RowBranch> = [];

  for (const branch of branches) {
    const key = `${String(branch.buttons)}:${String(branch.selects)}:${String(branch.textInputs)}`;

    if (!seen.has(key)) {
      seen.add(key);
      unique.push(branch);
    }
  }

  return unique;
};

const combineSequentialRowBranches = (
  left: ReadonlyArray<RowBranch>,
  right: ReadonlyArray<RowBranch>,
): ReadonlyArray<RowBranch> => {
  const combined: Array<RowBranch> = [];

  for (const l of left) {
    for (const r of right) {
      combined.push({
        buttons: l.buttons + r.buttons,
        selects: l.selects + r.selects,
        textInputs: l.textInputs + r.textInputs,
      });
    }
  }

  return dedupeRowBranches(combined);
};

const combineExclusiveRowBranches = (
  left: ReadonlyArray<RowBranch>,
  right: ReadonlyArray<RowBranch>,
): ReadonlyArray<RowBranch> => dedupeRowBranches([...left, ...right]);

const countRowElement = (
  tracker: ConducordImportTracker,
  node: JSXElementNode,
): ReadonlyArray<RowBranch> => {
  const component = resolveJsxElementName(tracker, node);

  if (component === "Fragment") {
    return countRowChildren(tracker, node.children);
  }

  if (component === "Button") {
    return [{ buttons: 1, selects: 0, textInputs: 0 }];
  }

  if (component === "TextInput") {
    return [{ buttons: 0, selects: 0, textInputs: 1 }];
  }

  if (component !== undefined && SELECT_COMPONENTS.has(component)) {
    return [{ buttons: 0, selects: 1, textInputs: 0 }];
  }

  return ZERO_ROW_BRANCHES;
};

const countRowExpression = (
  tracker: ConducordImportTracker,
  expr: AstExpression,
): ReadonlyArray<RowBranch> => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "JSXElement") {
    return countRowElement(tracker, unwrapped);
  }

  if (unwrapped.type === "JSXFragment") {
    return countRowChildren(tracker, unwrapped.children);
  }

  if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator === "&&") {
      return countRowExpression(tracker, unwrapped.right);
    }

    return combineExclusiveRowBranches(
      countRowExpression(tracker, unwrapped.left),
      countRowExpression(tracker, unwrapped.right),
    );
  }

  if (unwrapped.type === "ConditionalExpression") {
    return combineExclusiveRowBranches(
      countRowExpression(tracker, unwrapped.consequent),
      countRowExpression(tracker, unwrapped.alternate),
    );
  }

  return ZERO_ROW_BRANCHES;
};

const countRowChildren = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<JSXChildNode>,
): ReadonlyArray<RowBranch> => {
  let acc = ZERO_ROW_BRANCHES;

  for (const child of children) {
    if (child.type === "JSXElement") {
      acc = combineSequentialRowBranches(acc, countRowElement(tracker, child));
    } else if (child.type === "JSXFragment") {
      acc = combineSequentialRowBranches(acc, countRowChildren(tracker, child.children));
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      acc = combineSequentialRowBranches(acc, countRowExpression(tracker, child.expression));
    }
  }

  return acc;
};

const isMixedRowBranch = (branch: RowBranch): boolean => {
  const kinds =
    (branch.buttons > 0 ? 1 : 0) + (branch.selects > 0 ? 1 : 0) + (branch.textInputs > 0 ? 1 : 0);

  return kinds > 1;
};

export const maxActionRowChildrenRule: OxlintRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce Discord ActionRow child limits: at most 5 Buttons, at most 1 select menu, at most 1 TextInput, and no mixing component kinds.",
    },
  },
  create(context) {
    const tracker = createImportTracker();

    return {
      ImportDeclaration(node) {
        recordImportDeclaration(tracker, node);
      },
      JSXElement(node) {
        if (resolveJsxElementName(tracker, node) !== "ActionRow") {
          return;
        }

        const branches = countRowChildren(tracker, node.children);
        const hasMixed = branches.some(isMixedRowBranch);

        const hasTooManyTextInputs = branches.some(
          (branch) => branch.textInputs > MAX_ACTION_ROW_TEXT_INPUTS,
        );

        const hasTooManySelects = branches.some(
          (branch) => branch.selects > MAX_ACTION_ROW_SELECTS,
        );

        const hasTooManyButtons = branches.some(
          (branch) => branch.buttons > MAX_ACTION_ROW_BUTTONS,
        );

        if (hasMixed) {
          context.report({
            node,
            message: "ActionRow cannot mix Button, select menu, and TextInput components.",
          });
        } else if (hasTooManyTextInputs) {
          context.report({
            node,
            message: "ActionRow can contain at most 1 TextInput component.",
          });
        } else if (hasTooManySelects) {
          context.report({
            node,
            message: "ActionRow can contain at most 1 select menu.",
          });
        } else if (hasTooManyButtons) {
          context.report({
            node,
            message: `ActionRow can contain at most ${String(MAX_ACTION_ROW_BUTTONS)} Button components.`,
          });
        }
      },
    };
  },
};

interface TopLevelCounts {
  readonly rows: number;
  readonly hasV2: boolean;
}

const ZERO_TOP_LEVEL_COUNTS: TopLevelCounts = {
  rows: 0,
  hasV2: false,
};

const combineSequentialTopLevel = (
  left: TopLevelCounts,
  right: TopLevelCounts,
): TopLevelCounts => ({
  rows: left.rows + right.rows,
  hasV2: left.hasV2 || right.hasV2,
});

const combineExclusiveTopLevel = (left: TopLevelCounts, right: TopLevelCounts): TopLevelCounts => ({
  rows: Math.max(left.rows, right.rows),
  hasV2: left.hasV2 || right.hasV2,
});

const countTopLevelElement = (
  tracker: ConducordImportTracker,
  node: JSXElementNode,
): TopLevelCounts => {
  const component = resolveJsxElementName(tracker, node);

  if (component === "Fragment") {
    return countTopLevelChildren(tracker, node.children);
  }

  if (component === "ActionRow") {
    return { rows: 1, hasV2: false };
  }

  if (component !== undefined && V2_COMPONENTS.has(component)) {
    return { rows: 0, hasV2: true };
  }

  return ZERO_TOP_LEVEL_COUNTS;
};

const countTopLevelExpression = (
  tracker: ConducordImportTracker,
  expr: AstExpression,
): TopLevelCounts => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "JSXElement") {
    return countTopLevelElement(tracker, unwrapped);
  }

  if (unwrapped.type === "JSXFragment") {
    return countTopLevelChildren(tracker, unwrapped.children);
  }

  if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator === "&&") {
      return countTopLevelExpression(tracker, unwrapped.right);
    }

    return combineExclusiveTopLevel(
      countTopLevelExpression(tracker, unwrapped.left),
      countTopLevelExpression(tracker, unwrapped.right),
    );
  }

  if (unwrapped.type === "ConditionalExpression") {
    return combineExclusiveTopLevel(
      countTopLevelExpression(tracker, unwrapped.consequent),
      countTopLevelExpression(tracker, unwrapped.alternate),
    );
  }

  return ZERO_TOP_LEVEL_COUNTS;
};

const countTopLevelChildren = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<JSXChildNode>,
): TopLevelCounts => {
  let acc = ZERO_TOP_LEVEL_COUNTS;

  for (const child of children) {
    if (child.type === "JSXElement") {
      acc = combineSequentialTopLevel(acc, countTopLevelElement(tracker, child));
    } else if (child.type === "JSXFragment") {
      acc = combineSequentialTopLevel(acc, countTopLevelChildren(tracker, child.children));
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      acc = combineSequentialTopLevel(acc, countTopLevelExpression(tracker, child.expression));
    }
  }

  return acc;
};

export const maxTopLevelRowsRule: OxlintRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce Discord's limit of at most 5 top-level ActionRow components in classic messages.",
    },
  },
  create(context) {
    const tracker = createImportTracker();
    let jsxDepth = 0;

    const checkClassicRowLimit = (node: JSXElementNode | JSXFragmentNode, label: string): void => {
      const counts = countTopLevelChildren(tracker, node.children);

      if (!counts.hasV2 && counts.rows > MAX_CLASSIC_TOP_LEVEL_ROWS) {
        context.report({
          node,
          message: `${label} can contain at most ${String(MAX_CLASSIC_TOP_LEVEL_ROWS)} top-level ActionRow components.`,
        });
      }
    };

    return {
      ImportDeclaration(node) {
        recordImportDeclaration(tracker, node);
      },
      JSXFragment(node) {
        if (jsxDepth === 0) {
          checkClassicRowLimit(node, "Classic top-level Fragment");
        }

        jsxDepth += 1;
      },
      "JSXFragment:exit"() {
        jsxDepth -= 1;
      },
      JSXElement(node) {
        const component = resolveJsxElementName(tracker, node);

        if (component === "Message") {
          checkClassicRowLimit(node, "Classic Message");
        } else if (jsxDepth === 0 && isTransparentFragment(tracker, node)) {
          checkClassicRowLimit(node, "Classic top-level Fragment");
        }

        jsxDepth += 1;
      },
      "JSXElement:exit"() {
        jsxDepth -= 1;
      },
    };
  },
};

export const noV2WithContentRule: OxlintRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow combining content or embeds props with Components v2 children on Message.",
    },
  },
  create(context) {
    const tracker = createImportTracker();

    return {
      ImportDeclaration(node) {
        recordImportDeclaration(tracker, node);
      },
      JSXElement(node) {
        if (resolveJsxElementName(tracker, node) !== "Message") {
          return;
        }

        if (!hasDefinedProp(node, "content") && !hasDefinedProp(node, "embeds")) {
          return;
        }

        const children = collectDirectConducordChildren(tracker, node.children);
        const hasV2 = children.some((child) => V2_COMPONENTS.has(child.component));

        if (hasV2) {
          context.report({
            node,
            message: "Message cannot combine content or embeds with Components v2 children.",
          });
        }
      },
    };
  },
};

const scanCustomIdsInExpression = (
  tracker: ConducordImportTracker,
  context: OxlintRuleContext,
  expr: AstExpression,
  seen: Set<string>,
): void => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "JSXElement") {
    scanCustomIdsInElement(tracker, context, unwrapped, seen);
  } else if (unwrapped.type === "JSXFragment") {
    scanCustomIdsInChildren(tracker, context, unwrapped.children, seen);
  } else if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator !== "&&") {
      scanCustomIdsInExpression(tracker, context, unwrapped.left, seen);
    }

    scanCustomIdsInExpression(tracker, context, unwrapped.right, seen);
  } else if (unwrapped.type === "ConditionalExpression") {
    const leftSeen = new Set(seen);
    const rightSeen = new Set(seen);

    scanCustomIdsInExpression(tracker, context, unwrapped.consequent, leftSeen);
    scanCustomIdsInExpression(tracker, context, unwrapped.alternate, rightSeen);

    for (const id of leftSeen) {
      seen.add(id);
    }

    for (const id of rightSeen) {
      seen.add(id);
    }
  }
};

const scanCustomIdsInAttribute = (
  tracker: ConducordImportTracker,
  context: OxlintRuleContext,
  node: JSXElementNode,
  attrName: string,
  seen: Set<string>,
): void => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined || attr.value === null || attr.value.type === "Literal") {
    return;
  }

  if (attr.value.type === "JSXElement") {
    scanCustomIdsInElement(tracker, context, attr.value, seen);
  } else if (attr.value.type === "JSXFragment") {
    scanCustomIdsInChildren(tracker, context, attr.value.children, seen);
  } else if (attr.value.expression.type !== "JSXEmptyExpression") {
    scanCustomIdsInExpression(tracker, context, attr.value.expression, seen);
  }
};

const scanCustomIdsInChildren = (
  tracker: ConducordImportTracker,
  context: OxlintRuleContext,
  children: ReadonlyArray<JSXChildNode>,
  seen: Set<string>,
): void => {
  for (const child of children) {
    if (child.type === "JSXElement") {
      scanCustomIdsInElement(tracker, context, child, seen);
    } else if (child.type === "JSXFragment") {
      scanCustomIdsInChildren(tracker, context, child.children, seen);
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      scanCustomIdsInExpression(tracker, context, child.expression, seen);
    }
  }
};

const scanCustomIdsInElement = (
  tracker: ConducordImportTracker,
  context: OxlintRuleContext,
  node: JSXElementNode,
  seen: Set<string>,
): void => {
  const component = resolveJsxElementName(tracker, node);

  if (component !== undefined && STATIC_CUSTOM_ID_COMPONENTS.has(component)) {
    const customId = extractStaticStringAttr(node, "customId");

    if (customId !== undefined) {
      if (seen.has(customId)) {
        context.report({
          node,
          message: `Duplicate static customId "${customId}" in JSX tree.`,
        });
      } else {
        seen.add(customId);
      }
    }
  }

  if (component === "Section") {
    scanCustomIdsInAttribute(tracker, context, node, "accessory", seen);
  }

  scanCustomIdsInChildren(tracker, context, node.children, seen);
};

export const noDuplicateStaticCustomIdRule: OxlintRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow duplicate static string literal customId props within the same root JSX tree.",
    },
  },
  create(context) {
    const tracker = createImportTracker();
    let jsxDepth = 0;

    return {
      ImportDeclaration(node) {
        recordImportDeclaration(tracker, node);
      },
      JSXFragment(node) {
        if (jsxDepth === 0) {
          scanCustomIdsInChildren(tracker, context, node.children, new Set());
        }

        jsxDepth += 1;
      },
      "JSXFragment:exit"() {
        jsxDepth -= 1;
      },
      JSXElement(node) {
        if (jsxDepth === 0) {
          scanCustomIdsInElement(tracker, context, node, new Set());
        }

        jsxDepth += 1;
      },
      "JSXElement:exit"() {
        jsxDepth -= 1;
      },
    };
  },
};
