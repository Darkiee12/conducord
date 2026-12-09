export type LiteralValue = string | number | boolean | bigint | RegExp | null;

export interface BaseAstNode {
  readonly type: string;
}

export interface IdentifierNode extends BaseAstNode {
  readonly type: "Identifier";
  readonly name: string;
}

export interface LiteralNode extends BaseAstNode {
  readonly type: "Literal";
  readonly value: LiteralValue;
}

export interface TemplateElementNode extends BaseAstNode {
  readonly type: "TemplateElement";
  readonly value: {
    readonly raw: string;
    readonly cooked: string | null;
  };
}

export interface MemberExpressionNode extends BaseAstNode {
  readonly type: "MemberExpression";
  readonly object: AstExpression;
  readonly property: AstExpression;
  readonly computed: boolean;
}

export interface CallExpressionNode extends BaseAstNode {
  readonly type: "CallExpression";
  readonly callee: AstExpression;
  readonly arguments: ReadonlyArray<AstExpression>;
}

export interface TemplateLiteralNode extends BaseAstNode {
  readonly type: "TemplateLiteral";
  readonly quasis: ReadonlyArray<TemplateElementNode>;
  readonly expressions: ReadonlyArray<AstExpression>;
}

export interface ImportSpecifierNode extends BaseAstNode {
  readonly type: "ImportSpecifier";
  readonly imported: IdentifierNode | LiteralNode;
  readonly local: IdentifierNode;
  readonly importKind?: "type" | "value";
}

export interface ImportDefaultSpecifierNode extends BaseAstNode {
  readonly type: "ImportDefaultSpecifier";
  readonly local: IdentifierNode;
}

export interface ImportNamespaceSpecifierNode extends BaseAstNode {
  readonly type: "ImportNamespaceSpecifier";
  readonly local: IdentifierNode;
}

export type ImportClauseSpecifier =
  | ImportSpecifierNode
  | ImportDefaultSpecifierNode
  | ImportNamespaceSpecifierNode;

export interface ImportDeclarationNode extends BaseAstNode {
  readonly type: "ImportDeclaration";
  readonly source: LiteralNode;
  readonly specifiers: ReadonlyArray<ImportClauseSpecifier>;
  readonly importKind?: "type" | "value";
}

export interface JSXIdentifierNode extends BaseAstNode {
  readonly type: "JSXIdentifier";
  readonly name: string;
}

export interface JSXNamespacedNameNode extends BaseAstNode {
  readonly type: "JSXNamespacedName";
  readonly namespace: JSXIdentifierNode;
  readonly name: JSXIdentifierNode;
}

export interface JSXMemberExpressionNode extends BaseAstNode {
  readonly type: "JSXMemberExpression";
  readonly object: JSXIdentifierNode | JSXMemberExpressionNode;
  readonly property: JSXIdentifierNode;
}

export type JSXTagNameNode = JSXIdentifierNode | JSXMemberExpressionNode | JSXNamespacedNameNode;

export interface JSXSpreadAttributeNode extends BaseAstNode {
  readonly type: "JSXSpreadAttribute";
  readonly argument: AstExpression;
}

export interface JSXAttributeNode extends BaseAstNode {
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

export interface JSXOpeningElementNode extends BaseAstNode {
  readonly type: "JSXOpeningElement";
  readonly name: JSXTagNameNode;
  readonly attributes: ReadonlyArray<JSXOpeningAttribute>;
}

export interface JSXEmptyExpressionNode extends BaseAstNode {
  readonly type: "JSXEmptyExpression";
}

export interface JSXExpressionContainerNode extends BaseAstNode {
  readonly type: "JSXExpressionContainer";
  readonly expression: AstExpression | JSXEmptyExpressionNode;
}

export interface JSXSpreadChildNode extends BaseAstNode {
  readonly type: "JSXSpreadChild";
  readonly expression: AstExpression;
}

export interface JSXTextNode extends BaseAstNode {
  readonly type: "JSXText";
  readonly value: string;
}

export type JSXChildNode =
  | JSXElementNode
  | JSXFragmentNode
  | JSXExpressionContainerNode
  | JSXSpreadChildNode
  | JSXTextNode;

export interface JSXElementNode extends BaseAstNode {
  readonly type: "JSXElement";
  readonly openingElement: JSXOpeningElementNode;
  readonly children: ReadonlyArray<JSXChildNode>;
}

export interface JSXFragmentNode extends BaseAstNode {
  readonly type: "JSXFragment";
  readonly children: ReadonlyArray<JSXChildNode>;
}

export interface LogicalExpressionNode extends BaseAstNode {
  readonly type: "LogicalExpression";
  readonly operator: "&&" | "||" | "??";
  readonly left: AstExpression;
  readonly right: AstExpression;
}

export interface ConditionalExpressionNode extends BaseAstNode {
  readonly type: "ConditionalExpression";
  readonly test: AstExpression;
  readonly consequent: AstExpression;
  readonly alternate: AstExpression;
}

export interface ParenthesizedExpressionNode extends BaseAstNode {
  readonly type: "ParenthesizedExpression";
  readonly expression: AstExpression;
}

export interface TSAsExpressionNode extends BaseAstNode {
  readonly type: "TSAsExpression";
  readonly expression: AstExpression;
}

export interface TSSatisfiesExpressionNode extends BaseAstNode {
  readonly type: "TSSatisfiesExpression";
  readonly expression: AstExpression;
}

export interface TSNonNullExpressionNode extends BaseAstNode {
  readonly type: "TSNonNullExpression";
  readonly expression: AstExpression;
}

export interface OtherExpressionNode extends BaseAstNode {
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
