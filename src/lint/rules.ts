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
  ACTION_ROW_MESSAGE_CHILDREN,
  ACTION_ROW_MODAL_CHILDREN,
  CHECKBOX_GROUP_CHILDREN,
  COLLAPSIBLE_CHILDREN,
  COLLAPSIBLE_ITEM_CHILDREN,
  CONTAINER_CHILDREN,
  EMBED_CHILDREN,
  ENTITY_SELECT_CHILDREN,
  INLINE_TEXT_SLOT_ALLOWED_CHILDREN,
  LABEL_CHILDREN,
  MEDIA_GALLERY_CHILDREN,
  MESSAGE_TOP_LEVEL_CHILDREN,
  MODAL_CHILDREN,
  MODAL_CONTROL_COMPONENTS,
  OVERFLOW_MENU_CHILDREN,
  OVERFLOW_MENU_GROUP_CHILDREN,
  POLL_CHILDREN,
  RADIO_GROUP_CHILDREN,
  RESPONDER_MESSAGE_METHODS,
  RESPONDER_MODAL_METHODS,
  RESPONDER_NO_POLL_METHODS,
  SECTION_ACCESSORIES,
  SECTION_CHILDREN,
  SELECT_COMPONENTS,
  STATIC_CUSTOM_ID_COMPONENTS,
  STRING_SELECT_CHILDREN,
  TEXT_SLOT_ALLOWED_CHILDREN,
  V2_COMPONENTS,
  type ConducordUiComponentName,
} from "#ui/grammar";
import {
  collectAttributeConducordElements,
  collectDirectConducordChildren,
  collectExpressionConducordElements,
  createImportTracker,
  extractStaticStringAttr,
  findAttribute,
  hasDefinedProp,
  isTransparentFragment,
  recordImportDeclaration,
  resolveJsxElementName,
  unwrapExpression,
  type ConducordImportTracker,
} from "./imports.ts";

const MAX_ACTION_ROW_BUTTONS = 5;
const MAX_ACTION_ROW_SELECTS = 1;
const MAX_ACTION_ROW_TEXT_INPUTS = 1;
const MAX_CLASSIC_TOP_LEVEL_ROWS = 5;

const EMPTY_COMPONENT_SET: ReadonlySet<ConducordUiComponentName> = new Set();

const ALLOWED_CHILDREN: Readonly<
  Record<ConducordUiComponentName, ReadonlySet<ConducordUiComponentName>>
> = {
  ActionRow: ACTION_ROW_MESSAGE_CHILDREN,
  Button: EMPTY_COMPONENT_SET,
  ChannelSelect: ENTITY_SELECT_CHILDREN,
  Checkbox: EMPTY_COMPONENT_SET,
  CheckboxGroup: CHECKBOX_GROUP_CHILDREN,
  CheckboxGroupOption: EMPTY_COMPONENT_SET,
  CodeBlock: EMPTY_COMPONENT_SET,
  Collapsible: COLLAPSIBLE_CHILDREN,
  CollapsibleItem: COLLAPSIBLE_ITEM_CHILDREN,
  ColorPicker: EMPTY_COMPONENT_SET,
  Container: CONTAINER_CHILDREN,
  DefaultValue: EMPTY_COMPONENT_SET,
  Embed: EMBED_CHILDREN,
  EmbedAuthor: EMPTY_COMPONENT_SET,
  EmbedDescription: TEXT_SLOT_ALLOWED_CHILDREN,
  EmbedField: TEXT_SLOT_ALLOWED_CHILDREN,
  EmbedFooter: EMPTY_COMPONENT_SET,
  EmbedImage: EMPTY_COMPONENT_SET,
  EmbedThumbnail: EMPTY_COMPONENT_SET,
  EmbedTitle: INLINE_TEXT_SLOT_ALLOWED_CHILDREN,
  File: EMPTY_COMPONENT_SET,
  FileUpload: EMPTY_COMPONENT_SET,
  Format: TEXT_SLOT_ALLOWED_CHILDREN,
  Fragment: EMPTY_COMPONENT_SET,
  Label: LABEL_CHILDREN,
  MediaGallery: MEDIA_GALLERY_CHILDREN,
  MediaGalleryItem: EMPTY_COMPONENT_SET,
  Mention: EMPTY_COMPONENT_SET,
  MentionableSelect: ENTITY_SELECT_CHILDREN,
  MenuActionItem: EMPTY_COMPONENT_SET,
  Message: MESSAGE_TOP_LEVEL_CHILDREN,
  Modal: MODAL_CHILDREN,
  ModalChannelSelect: ENTITY_SELECT_CHILDREN,
  ModalMentionableSelect: ENTITY_SELECT_CHILDREN,
  ModalRoleSelect: ENTITY_SELECT_CHILDREN,
  ModalStringSelect: STRING_SELECT_CHILDREN,
  ModalUserSelect: ENTITY_SELECT_CHILDREN,
  OverflowMenu: OVERFLOW_MENU_CHILDREN,
  OverflowMenuGroup: OVERFLOW_MENU_GROUP_CHILDREN,
  ParagraphInput: EMPTY_COMPONENT_SET,
  Poll: POLL_CHILDREN,
  PollAnswer: EMPTY_COMPONENT_SET,
  PollQuestion: EMPTY_COMPONENT_SET,
  RadioGroup: RADIO_GROUP_CHILDREN,
  RadioGroupOption: EMPTY_COMPONENT_SET,
  RoleSelect: ENTITY_SELECT_CHILDREN,
  Section: SECTION_CHILDREN,
  SelectOption: EMPTY_COMPONENT_SET,
  Separator: EMPTY_COMPONENT_SET,
  ShortInput: EMPTY_COMPONENT_SET,
  StringSelect: STRING_SELECT_CHILDREN,
  TextDisplay: TEXT_SLOT_ALLOWED_CHILDREN,
  TextInput: EMPTY_COMPONENT_SET,
  Thumbnail: EMPTY_COMPONENT_SET,
  Timestamp: EMPTY_COMPONENT_SET,
  UserSelect: ENTITY_SELECT_CHILDREN,
};

const getAllowedChildren = (
  parent: ConducordUiComponentName,
  insideModal: boolean,
): ReadonlySet<ConducordUiComponentName> =>
  parent === "ActionRow" && insideModal ? ACTION_ROW_MODAL_CHILDREN : ALLOWED_CHILDREN[parent];

type StackEntry = ConducordUiComponentName | "Other" | "Fragment";

const FRAGMENT_STACK_ENTRY: StackEntry = "Fragment";

export const noInvalidChildRule: CreateRule = Rule.define({
  name: "no-invalid-child",
  meta: Rule.meta({
    type: "problem",
    description:
      "Disallow invalid conducord/ui child components inside conducord/ui containers and nested or fragment-wrapped Message roots.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const trackerRef = yield* Ref.make(createImportTracker());
    const stackRef = yield* Ref.make<ReadonlyArray<StackEntry>>([]);

    const checkSectionAccessory = (
      tracker: ConducordImportTracker,
      node: ESTree.JSXElement,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const accessoryAttr = findAttribute(node, "accessory");

        if (accessoryAttr === undefined) {
          return;
        }

        const elements = collectAttributeConducordElements(tracker, accessoryAttr);

        for (const entry of elements) {
          if (!SECTION_ACCESSORIES.has(entry.component)) {
            yield* ctx.report(
              Diagnostic.make({
                node: entry.node,
                message: `Section accessory only accepts Button, Thumbnail, or OverflowMenu, received ${entry.component}.`,
              }),
            );
          }
        }
      });

    const checkNestedMessage = (
      stack: ReadonlyArray<StackEntry>,
      node: ESTree.JSXElement,
    ): Effect.Effect<void> => {
      if (stack.length === 0) {
        return Effect.void;
      }

      const immediateParent = stack[stack.length - 1];

      return immediateParent === "Fragment"
        ? ctx.report(
            Diagnostic.make({
              node,
              message: "Message must be the root component and cannot be wrapped in a Fragment.",
            }),
          )
        : Effect.void;
    };

    const checkParentChildren = (
      tracker: ConducordImportTracker,
      node: ESTree.JSXElement,
      component: ConducordUiComponentName,
      insideModal: boolean,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const allowed = getAllowedChildren(component, insideModal);
        const children = collectDirectConducordChildren(tracker, node.children);

        for (const child of children) {
          if (child.component === "Message") {
            yield* ctx.report(
              Diagnostic.make({
                node: child.node,
                message: `Message must be the root component and cannot be nested inside ${component}.`,
              }),
            );
            continue;
          }

          if (!allowed.has(child.component)) {
            yield* ctx.report(
              Diagnostic.make({
                node: child.node,
                message: `${component} does not accept ${child.component} as a child.`,
              }),
            );
          }
        }
      });

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Ref.update(trackerRef, (tracker) => recordImportDeclaration(tracker, node)),
      ),
      Visitor.on("JSXFragment", () =>
        Ref.update(stackRef, (stack) => [...stack, FRAGMENT_STACK_ENTRY]),
      ),
      Visitor.onExit("JSXFragment", () => Ref.update(stackRef, (stack) => stack.slice(0, -1))),
      Visitor.on("JSXElement", (node) =>
        Effect.gen(function* () {
          const tracker = yield* Ref.get(trackerRef);
          const stack = yield* Ref.get(stackRef);
          const component = resolveJsxElementName(tracker, node);

          if (component === "Message") {
            yield* checkNestedMessage(stack, node);
          }

          if (component === "Section") {
            yield* checkSectionAccessory(tracker, node);
          }

          if (component !== undefined && component !== "Fragment") {
            const insideModal = stack.includes("Modal");
            yield* checkParentChildren(tracker, node, component, insideModal);
          }

          const nextEntry: StackEntry =
            component === "Fragment" ? "Fragment" : (component ?? "Other");

          yield* Ref.update(stackRef, (current) => [...current, nextEntry]);
        }),
      ),
      Visitor.onExit("JSXElement", () => Ref.update(stackRef, (stack) => stack.slice(0, -1))),
    );
  },
});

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
  node: ESTree.JSXElement,
): ReadonlyArray<RowBranch> => {
  const component = resolveJsxElementName(tracker, node);

  if (component === "Fragment") {
    return countRowChildren(tracker, node.children);
  }

  if (component === "Button" || component === "OverflowMenu") {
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
  expr: ESTree.Expression,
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
  children: ReadonlyArray<ESTree.JSXChild>,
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

export const maxActionRowChildrenRule: CreateRule = Rule.define({
  name: "max-action-row-children",
  meta: Rule.meta({
    type: "problem",
    description:
      "Enforce Discord ActionRow child limits: at most 5 Buttons/OverflowMenus, at most 1 select menu, at most 1 TextInput, and no mixing component kinds.",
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
            yield* ctx.report(
              Diagnostic.make({
                node,
                message:
                  "ActionRow cannot mix Button/OverflowMenu, select menu, and TextInput components.",
              }),
            );
          } else if (hasTooManyTextInputs) {
            yield* ctx.report(
              Diagnostic.make({
                node,
                message: "ActionRow can contain at most 1 TextInput component.",
              }),
            );
          } else if (hasTooManySelects) {
            yield* ctx.report(
              Diagnostic.make({
                node,
                message: "ActionRow can contain at most 1 select menu.",
              }),
            );
          } else if (hasTooManyButtons) {
            yield* ctx.report(
              Diagnostic.make({
                node,
                message: `ActionRow can contain at most ${String(MAX_ACTION_ROW_BUTTONS)} Button or OverflowMenu components.`,
              }),
            );
          }
        }),
      ),
    );
  },
});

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
  node: ESTree.JSXElement,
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
  expr: ESTree.Expression,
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
  children: ReadonlyArray<ESTree.JSXChild>,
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

export const maxTopLevelRowsRule: CreateRule = Rule.define({
  name: "max-top-level-rows",
  meta: Rule.meta({
    type: "problem",
    description:
      "Enforce Discord's limit of at most 5 top-level ActionRow components in classic messages.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const trackerRef = yield* Ref.make(createImportTracker());
    const jsxDepthRef = yield* Ref.make(0);

    const checkClassicRowLimit = (
      tracker: ConducordImportTracker,
      node: ESTree.JSXElement | ESTree.JSXFragment,
      label: string,
    ): Effect.Effect<void> => {
      const counts = countTopLevelChildren(tracker, node.children);

      return !counts.hasV2 && counts.rows > MAX_CLASSIC_TOP_LEVEL_ROWS
        ? ctx.report(
            Diagnostic.make({
              node,
              message: `${label} can contain at most ${String(MAX_CLASSIC_TOP_LEVEL_ROWS)} top-level ActionRow components.`,
            }),
          )
        : Effect.void;
    };

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Ref.update(trackerRef, (tracker) => recordImportDeclaration(tracker, node)),
      ),
      Visitor.on("JSXFragment", (node) =>
        Effect.gen(function* () {
          const depth = yield* Ref.get(jsxDepthRef);
          const tracker = yield* Ref.get(trackerRef);

          if (depth === 0) {
            yield* checkClassicRowLimit(tracker, node, "Classic top-level Fragment");
          }

          yield* Ref.update(jsxDepthRef, (n) => n + 1);
        }),
      ),
      Visitor.onExit("JSXFragment", () => Ref.update(jsxDepthRef, (n) => n - 1)),
      Visitor.on("JSXElement", (node) =>
        Effect.gen(function* () {
          const depth = yield* Ref.get(jsxDepthRef);
          const tracker = yield* Ref.get(trackerRef);
          const component = resolveJsxElementName(tracker, node);

          if (component === "Message") {
            yield* checkClassicRowLimit(tracker, node, "Classic Message");
          } else if (depth === 0 && isTransparentFragment(tracker, node)) {
            yield* checkClassicRowLimit(tracker, node, "Classic top-level Fragment");
          }

          yield* Ref.update(jsxDepthRef, (n) => n + 1);
        }),
      ),
      Visitor.onExit("JSXElement", () => Ref.update(jsxDepthRef, (n) => n - 1)),
    );
  },
});

export const noV2WithContentRule: CreateRule = Rule.define({
  name: "no-v2-with-content",
  meta: Rule.meta({
    type: "problem",
    description:
      "Disallow combining content, embeds, Embed, or Poll with Components v2 children on Message.",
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

          if (resolveJsxElementName(tracker, node) !== "Message") {
            return;
          }

          const children = collectDirectConducordChildren(tracker, node.children);

          const hasV2 = children.some(
            (child) =>
              V2_COMPONENTS.has(child.component) ||
              (child.component === "ActionRow" &&
                collectDirectConducordChildren(tracker, child.node.children).some(
                  (rowChild) => rowChild.component === "OverflowMenu",
                )),
          );

          if (!hasV2) {
            return;
          }

          const hasClassicProp = hasDefinedProp(node, "content") || hasDefinedProp(node, "embeds");

          const hasClassicChild = children.some(
            (child) => child.component === "Embed" || child.component === "Poll",
          );

          if (hasClassicProp || hasClassicChild) {
            yield* ctx.report(
              Diagnostic.make({
                node,
                message:
                  "Message cannot combine content, embeds, Embed, or Poll with Components v2 children.",
              }),
            );
          }
        }),
      ),
    );
  },
});

interface DuplicateIdViolation {
  readonly node: ESTree.JSXElement;
  readonly id: string;
}

const scanCustomIdsInExpression = (
  tracker: ConducordImportTracker,
  expr: ESTree.Expression,
  seen: Set<string>,
  violations: Array<DuplicateIdViolation>,
): void => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "JSXElement") {
    scanCustomIdsInElement(tracker, unwrapped, seen, violations);
  } else if (unwrapped.type === "JSXFragment") {
    scanCustomIdsInChildren(tracker, unwrapped.children, seen, violations);
  } else if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator !== "&&") {
      scanCustomIdsInExpression(tracker, unwrapped.left, seen, violations);
    }

    scanCustomIdsInExpression(tracker, unwrapped.right, seen, violations);
  } else if (unwrapped.type === "ConditionalExpression") {
    const leftSeen = new Set(seen);
    const rightSeen = new Set(seen);

    scanCustomIdsInExpression(tracker, unwrapped.consequent, leftSeen, violations);
    scanCustomIdsInExpression(tracker, unwrapped.alternate, rightSeen, violations);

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
  node: ESTree.JSXElement,
  attrName: string,
  seen: Set<string>,
  violations: Array<DuplicateIdViolation>,
): void => {
  const attr = findAttribute(node, attrName);

  if (attr === undefined || attr.value === null || attr.value.type === "Literal") {
    return;
  }

  if (attr.value.type === "JSXElement") {
    scanCustomIdsInElement(tracker, attr.value, seen, violations);
  } else if (attr.value.type === "JSXFragment") {
    scanCustomIdsInChildren(tracker, attr.value.children, seen, violations);
  } else if (attr.value.expression.type !== "JSXEmptyExpression") {
    scanCustomIdsInExpression(tracker, attr.value.expression, seen, violations);
  }
};

const scanCustomIdsInChildren = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
  seen: Set<string>,
  violations: Array<DuplicateIdViolation>,
): void => {
  for (const child of children) {
    if (child.type === "JSXElement") {
      scanCustomIdsInElement(tracker, child, seen, violations);
    } else if (child.type === "JSXFragment") {
      scanCustomIdsInChildren(tracker, child.children, seen, violations);
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      scanCustomIdsInExpression(tracker, child.expression, seen, violations);
    }
  }
};

const extractStaticControlId = (
  component: ConducordUiComponentName | undefined,
  node: ESTree.JSXElement,
): string | undefined => {
  if (component === undefined) {
    return undefined;
  }

  if (STATIC_CUSTOM_ID_COMPONENTS.has(component)) {
    return extractStaticStringAttr(node, "customId");
  }

  if (MODAL_CONTROL_COMPONENTS.has(component)) {
    return extractStaticStringAttr(node, "field");
  }

  return undefined;
};

const scanCustomIdsInElement = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
  seen: Set<string>,
  violations: Array<DuplicateIdViolation>,
): void => {
  const component = resolveJsxElementName(tracker, node);
  const staticId = extractStaticControlId(component, node);

  if (staticId !== undefined) {
    if (seen.has(staticId)) {
      violations.push({ node, id: staticId });
    } else {
      seen.add(staticId);
    }
  }

  if (component === "Section") {
    scanCustomIdsInAttribute(tracker, node, "accessory", seen, violations);
  }

  scanCustomIdsInChildren(tracker, node.children, seen, violations);
};

export const noDuplicateStaticCustomIdRule: CreateRule = Rule.define({
  name: "no-duplicate-static-custom-id",
  meta: Rule.meta({
    type: "problem",
    description:
      "Disallow duplicate static string literal customId or modal field props within the same root JSX tree.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const trackerRef = yield* Ref.make(createImportTracker());
    const jsxDepthRef = yield* Ref.make(0);

    const reportViolations = (
      violations: ReadonlyArray<DuplicateIdViolation>,
    ): Effect.Effect<void> =>
      Effect.forEach(
        violations,
        (violation) =>
          ctx.report(
            Diagnostic.make({
              node: violation.node,
              message: `Duplicate static customId "${violation.id}" in JSX tree.`,
            }),
          ),
        { discard: true },
      );

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Ref.update(trackerRef, (tracker) => recordImportDeclaration(tracker, node)),
      ),
      Visitor.on("JSXFragment", (node) =>
        Effect.gen(function* () {
          const depth = yield* Ref.get(jsxDepthRef);
          const tracker = yield* Ref.get(trackerRef);

          if (depth === 0) {
            const violations: Array<DuplicateIdViolation> = [];
            scanCustomIdsInChildren(tracker, node.children, new Set(), violations);
            yield* reportViolations(violations);
          }

          yield* Ref.update(jsxDepthRef, (n) => n + 1);
        }),
      ),
      Visitor.onExit("JSXFragment", () => Ref.update(jsxDepthRef, (n) => n - 1)),
      Visitor.on("JSXElement", (node) =>
        Effect.gen(function* () {
          const depth = yield* Ref.get(jsxDepthRef);
          const tracker = yield* Ref.get(trackerRef);

          if (depth === 0) {
            const violations: Array<DuplicateIdViolation> = [];
            scanCustomIdsInElement(tracker, node, new Set(), violations);
            yield* reportViolations(violations);
          }

          yield* Ref.update(jsxDepthRef, (n) => n + 1);
        }),
      ),
      Visitor.onExit("JSXElement", () => Ref.update(jsxDepthRef, (n) => n - 1)),
    );
  },
});

const RICH_TEXT_PROPS: ReadonlyMap<ConducordUiComponentName, ReadonlyArray<string>> = new Map([
  ["Message", ["content"]],
  ["EmbedField", ["value"]],
]);

const INLINE_TEXT_PROPS: ReadonlyMap<ConducordUiComponentName, ReadonlyArray<string>> = new Map([
  ["Embed", ["title"]],
  ["EmbedField", ["name"]],
]);

const DISALLOWED_INLINE_FORMAT_PROPS: ReadonlyArray<string> = [
  "link",
  "heading",
  "subtext",
  "quote",
  "blockQuote",
];

const collectNestedFormatElements = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): ReadonlyArray<ESTree.JSXElement> => {
  const out: Array<ESTree.JSXElement> = [];
  const component = resolveJsxElementName(tracker, node);

  if (component === "Format") {
    out.push(node);
  }

  for (const child of collectDirectConducordChildren(tracker, node.children)) {
    out.push(...collectNestedFormatElements(tracker, child.node));
  }

  return out;
};

const PLAIN_TEXT_PROPS: ReadonlyMap<ConducordUiComponentName, ReadonlyArray<string>> = new Map([
  ["Button", ["label"]],
  ["CollapsibleItem", ["label", "description"]],
  ["OverflowMenuGroup", ["label"]],
  ["MenuActionItem", ["label", "description"]],
  ["Modal", ["title"]],
  ["Label", ["label", "description"]],
  ["SelectOption", ["label", "description"]],
  ["CheckboxGroupOption", ["label", "description"]],
  ["RadioGroupOption", ["label", "description"]],
  ["EmbedAuthor", ["name"]],
  ["EmbedFooter", ["text"]],
  ["PollQuestion", ["text"]],
  ["PollAnswer", ["text"]],
]);

export const validTextSlotRule: CreateRule = Rule.define({
  name: "valid-text-slot",
  meta: Rule.meta({
    type: "problem",
    description:
      "Ensure rich text props only accept Format, Mention, or Timestamp elements and plain-text props never receive conducord/ui JSX elements.",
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

          const reportDisallowedInlineFormatProps = (
            formatNode: ESTree.JSXElement,
            slotLabel: string,
          ): Effect.Effect<void> =>
            Effect.gen(function* () {
              for (const disallowedProp of DISALLOWED_INLINE_FORMAT_PROPS) {
                if (hasDefinedProp(formatNode, disallowedProp)) {
                  yield* ctx.report(
                    Diagnostic.make({
                      node: formatNode,
                      message: `${slotLabel} does not support Format "${disallowedProp}" (inline styles only).`,
                    }),
                  );
                }
              }
            });

          const richProps = RICH_TEXT_PROPS.get(component) ?? [];

          for (const propName of richProps) {
            const attr = findAttribute(node, propName);

            if (attr === undefined) {
              continue;
            }

            for (const entry of collectAttributeConducordElements(tracker, attr)) {
              if (!TEXT_SLOT_ALLOWED_CHILDREN.has(entry.component)) {
                yield* ctx.report(
                  Diagnostic.make({
                    node: entry.node,
                    message: `${component}.${propName} only accepts Format, CodeBlock, Mention, or Timestamp elements, received ${entry.component}.`,
                  }),
                );
              }
            }
          }

          const inlineProps = INLINE_TEXT_PROPS.get(component) ?? [];

          for (const propName of inlineProps) {
            const attr = findAttribute(node, propName);

            if (attr === undefined) {
              continue;
            }

            for (const entry of collectAttributeConducordElements(tracker, attr)) {
              if (!INLINE_TEXT_SLOT_ALLOWED_CHILDREN.has(entry.component)) {
                yield* ctx.report(
                  Diagnostic.make({
                    node: entry.node,
                    message: `${component}.${propName} only accepts inline Format or Timestamp elements, received ${entry.component}.`,
                  }),
                );
              } else {
                for (const formatNode of collectNestedFormatElements(tracker, entry.node)) {
                  yield* reportDisallowedInlineFormatProps(formatNode, `${component}.${propName}`);
                }
              }
            }
          }

          if (component === "EmbedTitle") {
            for (const child of collectDirectConducordChildren(tracker, node.children)) {
              for (const formatNode of collectNestedFormatElements(tracker, child.node)) {
                yield* reportDisallowedInlineFormatProps(formatNode, "EmbedTitle");
              }
            }
          }

          const plainProps = PLAIN_TEXT_PROPS.get(component) ?? [];

          for (const propName of plainProps) {
            const attr = findAttribute(node, propName);

            if (attr === undefined) {
              continue;
            }

            for (const entry of collectAttributeConducordElements(tracker, attr)) {
              yield* ctx.report(
                Diagnostic.make({
                  node: entry.node,
                  message: `${component}.${propName} expects plain text and cannot accept ${entry.component}.`,
                }),
              );
            }
          }
        }),
      ),
    );
  },
});

interface LabelBranch {
  readonly controls: number;
  readonly hasOpaque: boolean;
}

const ZERO_LABEL_BRANCHES: ReadonlyArray<LabelBranch> = [{ controls: 0, hasOpaque: false }];

const dedupeLabelBranches = (branches: ReadonlyArray<LabelBranch>): ReadonlyArray<LabelBranch> => {
  const seen = new Set<string>();
  const unique: Array<LabelBranch> = [];

  for (const branch of branches) {
    const key = `${String(branch.controls)}:${String(branch.hasOpaque)}`;

    if (!seen.has(key)) {
      seen.add(key);
      unique.push(branch);
    }
  }

  return unique;
};

const combineSequentialLabelBranches = (
  left: ReadonlyArray<LabelBranch>,
  right: ReadonlyArray<LabelBranch>,
): ReadonlyArray<LabelBranch> => {
  const combined: Array<LabelBranch> = [];

  for (const l of left) {
    for (const r of right) {
      combined.push({
        controls: l.controls + r.controls,
        hasOpaque: l.hasOpaque || r.hasOpaque,
      });
    }
  }

  return dedupeLabelBranches(combined);
};

const countLabelElement = (
  tracker: ConducordImportTracker,
  node: ESTree.JSXElement,
): ReadonlyArray<LabelBranch> => {
  const component = resolveJsxElementName(tracker, node);

  if (component === "Fragment") {
    return countLabelChildren(tracker, node.children);
  }

  if (component !== undefined && MODAL_CONTROL_COMPONENTS.has(component)) {
    return [{ controls: 1, hasOpaque: false }];
  }

  if (component === undefined) {
    return [{ controls: 0, hasOpaque: true }];
  }

  return ZERO_LABEL_BRANCHES;
};

const countLabelExpression = (
  tracker: ConducordImportTracker,
  expr: ESTree.Expression,
): ReadonlyArray<LabelBranch> => {
  const unwrapped = unwrapExpression(expr);

  if (unwrapped.type === "JSXElement") {
    return countLabelElement(tracker, unwrapped);
  }

  if (unwrapped.type === "JSXFragment") {
    return countLabelChildren(tracker, unwrapped.children);
  }

  if (unwrapped.type === "LogicalExpression") {
    if (unwrapped.operator === "&&") {
      return countLabelExpression(tracker, unwrapped.right);
    }

    return dedupeLabelBranches([
      ...countLabelExpression(tracker, unwrapped.left),
      ...countLabelExpression(tracker, unwrapped.right),
    ]);
  }

  if (unwrapped.type === "ConditionalExpression") {
    return dedupeLabelBranches([
      ...countLabelExpression(tracker, unwrapped.consequent),
      ...countLabelExpression(tracker, unwrapped.alternate),
    ]);
  }

  return [{ controls: 0, hasOpaque: true }];
};

const countLabelChildren = (
  tracker: ConducordImportTracker,
  children: ReadonlyArray<ESTree.JSXChild>,
): ReadonlyArray<LabelBranch> => {
  let acc = ZERO_LABEL_BRANCHES;

  for (const child of children) {
    if (child.type === "JSXElement") {
      acc = combineSequentialLabelBranches(acc, countLabelElement(tracker, child));
    } else if (child.type === "JSXFragment") {
      acc = combineSequentialLabelBranches(acc, countLabelChildren(tracker, child.children));
    } else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type !== "JSXEmptyExpression"
    ) {
      acc = combineSequentialLabelBranches(acc, countLabelExpression(tracker, child.expression));
    }
  }

  return acc;
};

export const validModalLabelRule: CreateRule = Rule.define({
  name: "valid-modal-label",
  meta: Rule.meta({
    type: "problem",
    description: "Enforce that every modal Label contains exactly one modal control component.",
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

          if (resolveJsxElementName(tracker, node) !== "Label") {
            return;
          }

          const branches = countLabelChildren(tracker, node.children);
          const hasTooMany = branches.some((branch) => branch.controls > 1);
          const hasEmpty = branches.some((branch) => !branch.hasOpaque && branch.controls === 0);

          if (hasTooMany) {
            yield* ctx.report(
              Diagnostic.make({
                node,
                message: "Label can contain at most 1 modal control component.",
              }),
            );
          } else if (hasEmpty) {
            yield* ctx.report(
              Diagnostic.make({
                node,
                message: "Label must contain exactly 1 modal control component.",
              }),
            );
          }
        }),
      ),
    );
  },
});

const getStaticMemberMethodName = (node: ESTree.CallExpression): string | undefined => {
  if (
    node.callee.type !== "MemberExpression" ||
    node.callee.computed ||
    node.callee.property.type !== "Identifier"
  ) {
    return undefined;
  }

  return node.callee.property.name;
};

export const validResponderRootRule: CreateRule = Rule.define({
  name: "valid-responder-root",
  meta: Rule.meta({
    type: "problem",
    description:
      "Validate that responder UI helpers and Ui.make/Ui.makeModal receive matching message or modal roots.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const trackerRef = yield* Ref.make(createImportTracker());

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Ref.update(trackerRef, (tracker) => recordImportDeclaration(tracker, node)),
      ),
      Visitor.on("CallExpression", (node) =>
        Effect.gen(function* () {
          const method = getStaticMemberMethodName(node);

          if (method === undefined) {
            return;
          }

          const isMessageMethod = RESPONDER_MESSAGE_METHODS.has(method);
          const isModalMethod = RESPONDER_MODAL_METHODS.has(method);

          if (!isMessageMethod && !isModalMethod) {
            return;
          }

          const firstArg = node.arguments[0];

          if (firstArg === undefined || firstArg.type === "SpreadElement") {
            return;
          }

          const tracker = yield* Ref.get(trackerRef);
          const roots = collectExpressionConducordElements(tracker, firstArg);

          for (const root of roots) {
            if (isModalMethod && root.component !== "Modal") {
              yield* ctx.report(
                Diagnostic.make({
                  node: root.node,
                  message: `${method} expects a Modal root, received ${root.component}.`,
                }),
              );
              continue;
            }

            if (isMessageMethod && root.component === "Modal") {
              yield* ctx.report(
                Diagnostic.make({
                  node: root.node,
                  message: `${method} expects a message UI root, not Modal.`,
                }),
              );
              continue;
            }

            if (RESPONDER_NO_POLL_METHODS.has(method)) {
              const hasPoll =
                root.component === "Poll" ||
                (root.component === "Message" &&
                  collectDirectConducordChildren(tracker, root.node.children).some(
                    (child) => child.component === "Poll",
                  ));

              if (hasPoll) {
                yield* ctx.report(
                  Diagnostic.make({
                    node: root.node,
                    message: `${method} does not allow Poll on message edits or updates.`,
                  }),
                );
              }
            }
          }
        }),
      ),
    );
  },
});
