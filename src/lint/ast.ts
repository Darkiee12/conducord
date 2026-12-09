export type LiteralValue = string | number | boolean | bigint | RegExp | null;

export interface IdentifierNode {
  readonly type: "Identifier";
  readonly name: string;
}

export interface LiteralNode {
  readonly type: "Literal";
  readonly value: LiteralValue;
}

export interface TemplateElementNode {
  readonly type: "TemplateElement";
  readonly value: {
    readonly raw: string;
    readonly cooked: string | null;
  };
}

export interface MemberExpressionNode {
  readonly type: "MemberExpression";
  readonly object: AstExpression;
  readonly property: AstExpression;
  readonly computed: boolean;
}

export interface CallExpressionNode {
  readonly type: "CallExpression";
  readonly callee: AstExpression;
  readonly arguments: ReadonlyArray<AstExpression>;
}

export interface TemplateLiteralNode {
  readonly type: "TemplateLiteral";
  readonly quasis: ReadonlyArray<TemplateElementNode>;
  readonly expressions: ReadonlyArray<AstExpression>;
}

export interface ImportSpecifierNode {
  readonly type: "ImportSpecifier";
  readonly imported: IdentifierNode | LiteralNode;
  readonly local: IdentifierNode;
  readonly importKind?: "type" | "value";
}

export interface ImportDefaultSpecifierNode {
  readonly type: "ImportDefaultSpecifier";
  readonly local: IdentifierNode;
}

export interface ImportNamespaceSpecifierNode {
  readonly type: "ImportNamespaceSpecifier";
  readonly local: IdentifierNode;
}

export type ImportClauseSpecifier =
  | ImportSpecifierNode
  | ImportDefaultSpecifierNode
  | ImportNamespaceSpecifierNode;

export interface ImportDeclarationNode {
  readonly type: "ImportDeclaration";
  readonly source: LiteralNode;
  readonly specifiers: ReadonlyArray<ImportClauseSpecifier>;
  readonly importKind?: "type" | "value";
}

export interface JSXIdentifierNode {
  readonly type: "JSXIdentifier";
  readonly name: string;
}

export interface JSXNamespacedNameNode {
  readonly type: "JSXNamespacedName";
  readonly namespace: JSXIdentifierNode;
  readonly name: JSXIdentifierNode;
}

export interface JSXMemberExpressionNode {
  readonly type: "JSXMemberExpression";
  readonly object: JSXIdentifierNode | JSXMemberExpressionNode;
  readonly property: JSXIdentifierNode;
}

export type JSXTagNameNode = JSXIdentifierNode | JSXMemberExpressionNode | JSXNamespacedNameNode;

export interface JSXSpreadAttributeNode {
  readonly type: "JSXSpreadAttribute";
  readonly argument: AstExpression;
}

export interface JSXAttributeNode {
  readonly type: "JSXAttribute";
  readonly name: JSXIdentifierNode | JSXNamespacedNameNode;
  readonly value:
    | LiteralNode
    | JSXExpressionContainerNode
    | JSXElementNode
    | JSXFragmentNode
    | null;
}

export type JSXOpeningAttribute = JSXAttributeNode | JSXSpreadAttributeNode;

export interface JSXOpeningElementNode {
  readonly type: "JSXOpeningElement";
  readonly name: JSXTagNameNode;
  readonly attributes: ReadonlyArray<JSXOpeningAttribute>;
}

export interface JSXEmptyExpressionNode {
  readonly type: "JSXEmptyExpression";
}

export interface JSXExpressionContainerNode {
  readonly type: "JSXExpressionContainer";
  readonly expression: AstExpression | JSXEmptyExpressionNode;
}

export interface JSXSpreadChildNode {
  readonly type: "JSXSpreadChild";
  readonly expression: AstExpression;
}

export interface JSXTextNode {
  readonly type: "JSXText";
  readonly value: string;
}

export type JSXChildNode =
  | JSXElementNode
  | JSXFragmentNode
  | JSXExpressionContainerNode
  | JSXSpreadChildNode
  | JSXTextNode;

export interface JSXElementNode {
  readonly type: "JSXElement";
  readonly openingElement: JSXOpeningElementNode;
  readonly children: ReadonlyArray<JSXChildNode>;
}

export interface JSXFragmentNode {
  readonly type: "JSXFragment";
  readonly children: ReadonlyArray<JSXChildNode>;
}

export interface LogicalExpressionNode {
  readonly type: "LogicalExpression";
  readonly operator: "&&" | "||" | "??";
  readonly left: AstExpression;
  readonly right: AstExpression;
}

export interface ConditionalExpressionNode {
  readonly type: "ConditionalExpression";
  readonly test: AstExpression;
  readonly consequent: AstExpression;
  readonly alternate: AstExpression;
}

export interface ParenthesizedExpressionNode {
  readonly type: "ParenthesizedExpression";
  readonly expression: AstExpression;
}

export interface TSAsExpressionNode {
  readonly type: "TSAsExpression";
  readonly expression: AstExpression;
}

export interface TSSatisfiesExpressionNode {
  readonly type: "TSSatisfiesExpression";
  readonly expression: AstExpression;
}

export interface TSNonNullExpressionNode {
  readonly type: "TSNonNullExpression";
  readonly expression: AstExpression;
}

export interface OtherExpressionNode {
  readonly type: "OtherExpression";
}

export type AstExpression =
  | IdentifierNode
  | LiteralNode
  | TemplateLiteralNode
  | MemberExpressionNode
  | CallExpressionNode
  | JSXElementNode
  | JSXFragmentNode
  | LogicalExpressionNode
  | ConditionalExpressionNode
  | ParenthesizedExpressionNode
  | TSAsExpressionNode
  | TSSatisfiesExpressionNode
  | TSNonNullExpressionNode
  | OtherExpressionNode;

export type OxlintAstNode =
  | ImportDeclarationNode
  | JSXElementNode
  | JSXFragmentNode
  | JSXAttributeNode
  | AstExpression;

export interface OxlintReportDescriptor {
  readonly node: OxlintAstNode;
  readonly message: string;
}

export interface OxlintRuleContext {
  report(descriptor: OxlintReportDescriptor): void;
}

export interface OxlintRuleVisitor {
  readonly ImportDeclaration?: (node: ImportDeclarationNode) => void;
  readonly JSXElement?: (node: JSXElementNode) => void;
  readonly "JSXElement:exit"?: (node: JSXElementNode) => void;
  readonly JSXFragment?: (node: JSXFragmentNode) => void;
  readonly "JSXFragment:exit"?: (node: JSXFragmentNode) => void;
}

export interface OxlintRuleMeta {
  readonly type: "problem" | "suggestion" | "layout";
  readonly docs: {
    readonly description: string;
  };
}

export interface OxlintRule {
  readonly meta: OxlintRuleMeta;
  create(context: OxlintRuleContext): OxlintRuleVisitor;
}

export type OxlintRuleSeverity = "off" | "warn" | "error";

export interface OxlintPluginMeta {
  readonly name: string;
}

export interface OxlintPlugin {
  readonly meta: OxlintPluginMeta;
  readonly rules: Readonly<Record<string, OxlintRule>>;
}
