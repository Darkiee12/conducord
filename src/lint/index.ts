import { Plugin } from "effect-oxlint";
import type { OxlintRuleSeverity } from "./ast.ts";
import {
  validAckPolicyResponderRule,
  validActionLinkRule,
  validMiddlewareResponderRule,
} from "./bot.ts";
import { componentBoundsRule, dynamicComponentBoundsRule } from "./bounds.ts";
import {
  maxActionRowChildrenRule,
  maxTopLevelRowsRule,
  noDuplicateStaticCustomIdRule,
  noInvalidChildRule,
  noV2WithContentRule,
  validModalLabelRule,
  validResponderRootRule,
  validTextSlotRule,
} from "./rules.ts";
import { preferJsxFormatRule } from "./format.ts";
import { textLimitsRule } from "./text-limits.ts";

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
} from "./ast.ts";

const rules = {
  "no-invalid-child": noInvalidChildRule,
  "max-action-row-children": maxActionRowChildrenRule,
  "max-top-level-rows": maxTopLevelRowsRule,
  "no-v2-with-content": noV2WithContentRule,
  "no-duplicate-static-custom-id": noDuplicateStaticCustomIdRule,
  "valid-text-slot": validTextSlotRule,
  "valid-modal-label": validModalLabelRule,
  "valid-responder-root": validResponderRootRule,
  "component-bounds": componentBoundsRule,
  "dynamic-component-bounds": dynamicComponentBoundsRule,
  "text-limits": textLimitsRule,
  "prefer-jsx-format": preferJsxFormatRule,
  "valid-ack-policy-responder": validAckPolicyResponderRule,
  "valid-action-link": validActionLinkRule,
  "valid-middleware-responder": validMiddlewareResponderRule,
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
  "conducord/valid-text-slot": "error",
  "conducord/valid-modal-label": "error",
  "conducord/valid-responder-root": "error",
  "conducord/component-bounds": "error",
  "conducord/dynamic-component-bounds": "warn",
  "conducord/text-limits": "error",
  "conducord/prefer-jsx-format": "warn",
  "conducord/valid-ack-policy-responder": "error",
  "conducord/valid-action-link": "error",
  "conducord/valid-middleware-responder": "error",
};

const basePlugin = Plugin.define({
  name: "conducord",
  specifier: "conducord/lint",
  rules,
});

export const conducordLintPlugin = {
  ...basePlugin,
  configs: {
    ...basePlugin.configs,
    recommended: {
      ...basePlugin.configs.recommended,
      rules: {
        ...basePlugin.configs.recommended.rules,
        "conducord/dynamic-component-bounds": "warn" as const,
        "conducord/prefer-jsx-format": "warn" as const,
      },
    },
  },
};

export default conducordLintPlugin;
