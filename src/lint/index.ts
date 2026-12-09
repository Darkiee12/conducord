import type { OxlintPlugin, OxlintRuleSeverity } from "./ast.js";
import {
  maxActionRowChildrenRule,
  maxTopLevelRowsRule,
  noDuplicateStaticCustomIdRule,
  noInvalidChildRule,
  noV2WithContentRule,
} from "./rules.js";

export type {
  AstExpression,
  ConditionalExpressionNode,
  IdentifierNode,
  ImportClauseSpecifier,
  ImportDeclarationNode,
  ImportDefaultSpecifierNode,
  ImportNamespaceSpecifierNode,
  ImportSpecifierNode,
  JSXAttributeNode,
  JSXChildNode,
  JSXElementNode,
  JSXEmptyExpressionNode,
  JSXExpressionContainerNode,
  JSXFragmentNode,
  JSXIdentifierNode,
  JSXMemberExpressionNode,
  JSXNamespacedNameNode,
  JSXOpeningAttribute,
  JSXOpeningElementNode,
  JSXSpreadAttributeNode,
  JSXSpreadChildNode,
  JSXTagNameNode,
  JSXTextNode,
  LiteralNode,
  LiteralValue,
  LogicalExpressionNode,
  OtherExpressionNode,
  OxlintAstNode,
  OxlintPlugin,
  OxlintPluginMeta,
  OxlintReportDescriptor,
  OxlintRule,
  OxlintRuleContext,
  OxlintRuleMeta,
  OxlintRuleSeverity,
  OxlintRuleVisitor,
  ParenthesizedExpressionNode,
  TSAsExpressionNode,
  TSNonNullExpressionNode,
  TSSatisfiesExpressionNode,
  TemplateElementNode,
  TemplateLiteralNode,
} from "./ast.js";

const rules = {
  "no-invalid-child": noInvalidChildRule,
  "max-action-row-children": maxActionRowChildrenRule,
  "max-top-level-rows": maxTopLevelRowsRule,
  "no-v2-with-content": noV2WithContentRule,
  "no-duplicate-static-custom-id": noDuplicateStaticCustomIdRule,
} as const;

export type RecommendedRulesConfig = Readonly<
  Record<`conducord/${keyof typeof rules}`, OxlintRuleSeverity>
>;

export const recommendedRules: RecommendedRulesConfig = {
  "conducord/no-invalid-child": "error",
  "conducord/max-action-row-children": "error",
  "conducord/max-top-level-rows": "error",
  "conducord/no-v2-with-content": "error",
  "conducord/no-duplicate-static-custom-id": "error",
};

export const conducordLintPlugin: OxlintPlugin = {
  meta: {
    name: "conducord",
  },
  rules,
};

export default conducordLintPlugin;
