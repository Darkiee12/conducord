import { Effect, Option, Predicate, Ref } from "effect";
import {
  Diagnostic,
  Rule,
  RuleContext,
  Visitor,
  type CreateRule,
  type ESTree,
} from "effect-oxlint";
import { unwrapExpression } from "./imports.ts";

const CONDUCORD_BOT_SOURCES: ReadonlySet<string> = new Set(["conducord", "conducord/bot"]);

type BotSymbolName =
  | "Command"
  | "Action"
  | "AckPolicy"
  | "Middleware"
  | "InitialResponder"
  | "DeferredResponder"
  | "UpdateResponder"
  | "FollowupResponder";

type ResponderSymbolName =
  | "InitialResponder"
  | "DeferredResponder"
  | "UpdateResponder"
  | "FollowupResponder";

const BOT_SYMBOLS: ReadonlyMap<string, BotSymbolName> = new Map([
  ["Command", "Command"],
  ["Action", "Action"],
  ["AckPolicy", "AckPolicy"],
  ["Middleware", "Middleware"],
  ["InitialResponder", "InitialResponder"],
  ["DeferredResponder", "DeferredResponder"],
  ["UpdateResponder", "UpdateResponder"],
  ["FollowupResponder", "FollowupResponder"],
]);

const RESPONDER_SYMBOLS: ReadonlySet<BotSymbolName> = new Set([
  "InitialResponder",
  "DeferredResponder",
  "UpdateResponder",
  "FollowupResponder",
]);

const COMMAND_METHODS: ReadonlySet<string> = new Set([
  "slash",
  "subcommand",
  "userMenu",
  "messageMenu",
  "make",
]);

const ACTION_METHODS: ReadonlySet<string> = new Set([
  "button",
  "select",
  "modal",
  "menuItem",
  "make",
]);

type StaticAckPolicy = "Immediate" | "Defer" | "DeferEphemeral" | "DeferUpdate";

const STATIC_ACK_POLICIES: ReadonlyMap<string, StaticAckPolicy> = new Map([
  ["Immediate", "Immediate"],
  ["Defer", "Defer"],
  ["DeferEphemeral", "DeferEphemeral"],
  ["DeferUpdate", "DeferUpdate"],
]);

interface BotImportTracker {
  readonly namedBindings: ReadonlyMap<string, BotSymbolName>;
  readonly namespaceBindings: ReadonlySet<string>;
}

const createBotImportTracker = (): BotImportTracker => ({
  namedBindings: new Map(),
  namespaceBindings: new Set(),
});

const recordBotImportDeclaration = (
  tracker: BotImportTracker,
  node: ESTree.ImportDeclaration,
): BotImportTracker => {
  if (node.importKind === "type" || !CONDUCORD_BOT_SOURCES.has(node.source.value)) {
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

    const symbol = BOT_SYMBOLS.get(importedName);

    if (symbol !== undefined) {
      nextNamed.set(specifier.local.name, symbol);
    }
  }

  return {
    namedBindings: nextNamed,
    namespaceBindings: nextNamespaces,
  };
};

const resolveBotSymbol = (
  tracker: BotImportTracker,
  rawExpr: ESTree.Expression,
): Option.Option<BotSymbolName> => {
  const expr = unwrapExpression(rawExpr);

  if (expr.type === "Identifier") {
    const found = tracker.namedBindings.get(expr.name);

    return found !== undefined ? Option.some(found) : Option.none();
  }

  if (
    expr.type === "MemberExpression" &&
    !expr.computed &&
    expr.object.type === "Identifier" &&
    tracker.namespaceBindings.has(expr.object.name) &&
    expr.property.type === "Identifier"
  ) {
    const found = BOT_SYMBOLS.get(expr.property.name);

    return found !== undefined ? Option.some(found) : Option.none();
  }

  return Option.none();
};

const resolveMemberCall = (
  tracker: BotImportTracker,
  callee: ESTree.Expression,
): Option.Option<{ readonly symbol: BotSymbolName; readonly method: string }> => {
  const expr = unwrapExpression(callee);

  if (
    expr.type !== "MemberExpression" ||
    expr.computed ||
    expr.property.type !== "Identifier" ||
    expr.object.type === "Super"
  ) {
    return Option.none();
  }

  const symbol = resolveBotSymbol(tracker, expr.object);

  if (Option.isNone(symbol)) {
    return Option.none();
  }

  return Option.some({
    symbol: symbol.value,
    method: expr.property.name,
  });
};

const findObjectProperty = (
  obj: ESTree.ObjectExpression,
  propName: string,
): Option.Option<ESTree.Expression> => {
  for (const prop of obj.properties) {
    if (prop.type !== "Property" || prop.computed) {
      continue;
    }

    const keyName =
      prop.key.type === "Identifier"
        ? prop.key.name
        : prop.key.type === "Literal" && Predicate.isString(prop.key.value)
          ? prop.key.value
          : undefined;

    if (keyName === propName) {
      return Option.some(prop.value);
    }
  }

  return Option.none();
};

const extractStaticString = (rawExpr: ESTree.Expression): Option.Option<string> => {
  const expr = unwrapExpression(rawExpr);

  if (expr.type === "Literal" && Predicate.isString(expr.value)) {
    return Option.some(expr.value);
  }

  if (
    expr.type === "TemplateLiteral" &&
    expr.expressions.length === 0 &&
    expr.quasis.length === 1
  ) {
    const quasi = expr.quasis[0];

    if (quasi !== undefined) {
      return Option.some(quasi.value.cooked ?? quasi.value.raw);
    }
  }

  return Option.none();
};

const extractStaticAckPolicy = (
  tracker: BotImportTracker,
  rawExpr: ESTree.Expression,
): Option.Option<StaticAckPolicy> => {
  const staticStr = extractStaticString(rawExpr);

  if (Option.isSome(staticStr)) {
    const literalPolicy = STATIC_ACK_POLICIES.get(staticStr.value);

    return literalPolicy !== undefined ? Option.some(literalPolicy) : Option.none();
  }

  const expr = unwrapExpression(rawExpr);

  if (expr.type !== "CallExpression" || expr.callee.type === "Super") {
    return Option.none();
  }

  const call = resolveMemberCall(tracker, expr.callee);

  if (Option.isNone(call) || call.value.symbol !== "AckPolicy") {
    return Option.none();
  }

  const policy = STATIC_ACK_POLICIES.get(call.value.method);

  return policy !== undefined ? Option.some(policy) : Option.none();
};

interface ResponderReference {
  readonly responder: ResponderSymbolName;
  readonly node: ESTree.Node;
}

const SKIP_AST_KEYS: ReadonlySet<string> = new Set([
  "parent",
  "loc",
  "range",
  "start",
  "end",
  "tokens",
  "comments",
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
]);

const isResponderSymbol = (symbol: BotSymbolName): symbol is ResponderSymbolName =>
  RESPONDER_SYMBOLS.has(symbol);

const isAstNode = (value: unknown): value is ESTree.Node =>
  Predicate.isObject(value) && "type" in value && Predicate.isString(value.type);

const matchResponderNode = (
  tracker: BotImportTracker,
  node: ESTree.Node,
): Option.Option<ResponderSymbolName> => {
  if (node.type === "Identifier") {
    const sym = tracker.namedBindings.get(node.name);

    return sym !== undefined && isResponderSymbol(sym) ? Option.some(sym) : Option.none();
  }

  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.object.type === "Identifier" &&
    tracker.namespaceBindings.has(node.object.name) &&
    node.property.type === "Identifier"
  ) {
    const sym = BOT_SYMBOLS.get(node.property.name);

    return sym !== undefined && isResponderSymbol(sym) ? Option.some(sym) : Option.none();
  }

  return Option.none();
};

const collectChildAstNodes = (node: ESTree.Node): ReadonlyArray<ESTree.Node> => {
  if (node.type === "Property" && !node.computed) {
    return [node.value];
  }

  if (node.type === "MemberExpression" && !node.computed) {
    return [node.object];
  }

  const children: Array<ESTree.Node> = [];

  for (const [key, value] of Object.entries(node)) {
    if (SKIP_AST_KEYS.has(key) || value === null || value === undefined) {
      continue;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        if (isAstNode(item)) {
          children.push(item);
        }
      }
    } else if (isAstNode(value)) {
      children.push(value);
    }
  }

  return children;
};

const collectResponderReferences = (
  tracker: BotImportTracker,
  root: ESTree.Node,
): ReadonlyArray<ResponderReference> => {
  const found: Array<ResponderReference> = [];

  const visit = (node: ESTree.Node): void => {
    const matched = matchResponderNode(tracker, node);

    if (Option.isSome(matched)) {
      found.push({ responder: matched.value, node });

      return;
    }

    for (const child of collectChildAstNodes(node)) {
      visit(child);
    }
  };

  visit(root);

  return found;
};

const containsYieldExpression = (root: ESTree.Node): boolean => {
  let found = false;

  const visit = (node: ESTree.Node): void => {
    if (found) {
      return;
    }

    if (node.type === "YieldExpression") {
      found = true;

      return;
    }

    for (const child of collectChildAstNodes(node)) {
      visit(child);
    }
  };

  visit(root);

  return found;
};

const isEffectVoidOrSucceed = (rawExpr: ESTree.Expression): boolean => {
  const expr = unwrapExpression(rawExpr);

  if (
    expr.type === "MemberExpression" &&
    !expr.computed &&
    expr.object.type === "Identifier" &&
    expr.object.name === "Effect" &&
    expr.property.type === "Identifier" &&
    expr.property.name === "void"
  ) {
    return true;
  }

  if (
    expr.type === "CallExpression" &&
    expr.callee.type === "MemberExpression" &&
    !expr.callee.computed &&
    expr.callee.object.type === "Identifier" &&
    expr.callee.object.name === "Effect" &&
    expr.callee.property.type === "Identifier" &&
    expr.callee.property.name === "succeed"
  ) {
    return true;
  }

  return false;
};

const isSilentEffectGen = (rawExpr: ESTree.Expression): boolean => {
  const expr = unwrapExpression(rawExpr);

  if (
    expr.type !== "CallExpression" ||
    expr.callee.type !== "MemberExpression" ||
    expr.callee.computed ||
    expr.callee.object.type !== "Identifier" ||
    expr.callee.object.name !== "Effect" ||
    expr.callee.property.type !== "Identifier" ||
    expr.callee.property.name !== "gen"
  ) {
    return false;
  }

  const genArg = expr.arguments[0];

  if (
    genArg === undefined ||
    genArg.type === "SpreadElement" ||
    genArg.type !== "FunctionExpression" ||
    !genArg.generator ||
    genArg.body === null
  ) {
    return false;
  }

  return !containsYieldExpression(genArg.body);
};

const isProvablySilentEffect = (rawExpr: ESTree.Expression): boolean =>
  isEffectVoidOrSucceed(rawExpr) || isSilentEffectGen(rawExpr);

const isProvablySilentHandler = (rawExpr: ESTree.Expression): boolean => {
  const expr = unwrapExpression(rawExpr);

  if (expr.type === "ArrowFunctionExpression") {
    if (expr.body.type !== "BlockStatement") {
      return isProvablySilentEffect(expr.body);
    }

    const stmts = expr.body.body;

    if (stmts.length === 1) {
      const only = stmts[0];

      if (only !== undefined && only.type === "ReturnStatement" && only.argument !== null) {
        return isProvablySilentEffect(only.argument);
      }
    }

    return false;
  }

  if (expr.type === "FunctionExpression") {
    if (expr.body === null) {
      return false;
    }

    const stmts = expr.body.body;

    if (stmts.length === 1) {
      const only = stmts[0];

      if (only !== undefined && only.type === "ReturnStatement" && only.argument !== null) {
        return isProvablySilentEffect(only.argument);
      }
    }

    return false;
  }

  return false;
};

const formatAckPolicyMismatch = (
  policy: StaticAckPolicy,
  isCommand: boolean,
  responder: ResponderSymbolName,
): Option.Option<string> => {
  if (policy === "Immediate") {
    if (responder === "DeferredResponder") {
      return Option.some(
        'Handler references DeferredResponder under ackPolicy "Immediate"; switch ackPolicy to "Defer"/"DeferEphemeral"/"DeferUpdate" or use InitialResponder.',
      );
    }

    if (isCommand && responder === "UpdateResponder") {
      return Option.some(
        "Command handlers cannot use UpdateResponder; Discord only allows updating component messages from component/modal actions.",
      );
    }

    return Option.none();
  }

  if (responder === "InitialResponder" || responder === "UpdateResponder") {
    return Option.some(
      `Handler references ${responder} under ackPolicy "${policy}"; use DeferredResponder or FollowupResponder instead.`,
    );
  }

  return Option.none();
};

interface ResolvedRouteCall {
  readonly isCommand: boolean;
  readonly defaultPolicy: StaticAckPolicy;
  readonly configExpr: ESTree.ObjectExpression;
}

const extractRouteCall = (
  tracker: BotImportTracker,
  node: ESTree.CallExpression,
): Option.Option<ResolvedRouteCall> => {
  if (node.callee.type === "Super") {
    return Option.none();
  }

  const call = resolveMemberCall(tracker, node.callee);

  if (Option.isNone(call)) {
    return Option.none();
  }

  const { symbol, method } = call.value;
  const isCommand = symbol === "Command" && COMMAND_METHODS.has(method);
  const isAction = symbol === "Action" && ACTION_METHODS.has(method);

  if (!isCommand && !isAction) {
    return Option.none();
  }

  const firstArg = node.arguments[0];

  if (firstArg === undefined || firstArg.type === "SpreadElement") {
    return Option.none();
  }

  const configExpr = unwrapExpression(firstArg);

  if (configExpr.type !== "ObjectExpression") {
    return Option.none();
  }

  const defaultPolicy: StaticAckPolicy = isCommand
    ? "Immediate"
    : method === "modal"
      ? "DeferEphemeral"
      : "DeferUpdate";

  return Option.some({ isCommand, defaultPolicy, configExpr });
};

export const validAckPolicyResponderRule: CreateRule = Rule.define({
  name: "valid-ack-policy-responder",
  meta: Rule.meta({
    type: "problem",
    description:
      "Disallow static AckPolicy and responder mismatches in Conducord Command and Action handlers.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const trackerRef = yield* Ref.make(createBotImportTracker());

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Ref.update(trackerRef, (tracker) => recordBotImportDeclaration(tracker, node)),
      ),
      Visitor.on("CallExpression", (node) =>
        Effect.gen(function* () {
          const tracker = yield* Ref.get(trackerRef);
          const routeCall = extractRouteCall(tracker, node);

          if (Option.isNone(routeCall)) {
            return;
          }

          const { isCommand, defaultPolicy, configExpr } = routeCall.value;
          const ackProp = findObjectProperty(configExpr, "ackPolicy");

          const resolvedPolicy: Option.Option<StaticAckPolicy> = Option.isSome(ackProp)
            ? extractStaticAckPolicy(tracker, ackProp.value)
            : Option.some(defaultPolicy);

          if (Option.isNone(resolvedPolicy)) {
            return;
          }

          const policy = resolvedPolicy.value;

          if (isCommand && policy === "DeferUpdate") {
            yield* ctx.report(
              Diagnostic.make({
                node: Option.isSome(ackProp) ? ackProp.value : node,
                message:
                  'Command routes cannot use ackPolicy "DeferUpdate"; Discord only supports DeferUpdate on component or modal actions.',
              }),
            );

            return;
          }

          const handlerProp = findObjectProperty(configExpr, "handler");

          if (Option.isNone(handlerProp)) {
            return;
          }

          const refs = collectResponderReferences(tracker, handlerProp.value);

          for (const ref of refs) {
            const mismatch = formatAckPolicyMismatch(policy, isCommand, ref.responder);

            if (Option.isSome(mismatch)) {
              yield* ctx.report(
                Diagnostic.make({
                  node: ref.node,
                  message: mismatch.value,
                }),
              );
            }
          }

          if (
            policy === "Immediate" &&
            refs.length === 0 &&
            isProvablySilentHandler(handlerProp.value)
          ) {
            yield* ctx.report(
              Diagnostic.make({
                node: handlerProp.value,
                message:
                  "Immediate handler returns without replying; yield InitialResponder (or UpdateResponder on actions) or switch ackPolicy to a deferred policy.",
              }),
            );
          }
        }),
      ),
    );
  },
});

const GENERATED_MANIFEST_RE = /\.gen\.(?:ts|tsx|js|mjs|mts|cts)$/i;

const isGeneratedActionManifestFile = (filename: string): boolean =>
  filename === "<input>" || GENERATED_MANIFEST_RE.test(filename);

const MAX_CUSTOM_ID_BYTES = 100;

export const validActionLinkRule: CreateRule = Rule.define({
  name: "valid-action-link",
  meta: Rule.meta({
    type: "problem",
    description:
      "Validate Action.link(normalizedPath, hashedKey) arity and static key constraints.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const trackerRef = yield* Ref.make(createBotImportTracker());

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Ref.update(trackerRef, (tracker) => recordBotImportDeclaration(tracker, node)),
      ),
      Visitor.on("CallExpression", (node) =>
        Effect.gen(function* () {
          if (node.callee.type === "Super") {
            return;
          }

          const tracker = yield* Ref.get(trackerRef);
          const call = resolveMemberCall(tracker, node.callee);

          if (
            Option.isNone(call) ||
            call.value.symbol !== "Action" ||
            call.value.method !== "link"
          ) {
            return;
          }

          if (node.arguments.length !== 2) {
            yield* ctx.report(
              Diagnostic.make({
                node,
                message:
                  "Action.link expects exactly 2 arguments: (normalizedPath, hashedKey). Prefer generated ActionLinks from conducord.actions.gen.ts.",
              }),
            );

            return;
          }

          const pathArg = node.arguments[0];
          const keyArg = node.arguments[1];

          let hasArgError = false;

          if (pathArg !== undefined && pathArg.type !== "SpreadElement") {
            const pathVal = extractStaticString(pathArg);

            if (Option.isSome(pathVal) && pathVal.value.trim().length === 0) {
              hasArgError = true;
              yield* ctx.report(
                Diagnostic.make({
                  node: pathArg,
                  message: "Action.link normalizedPath must be a non-empty string.",
                }),
              );
            }
          }

          if (keyArg !== undefined && keyArg.type !== "SpreadElement") {
            const keyVal = extractStaticString(keyArg);

            if (Option.isSome(keyVal)) {
              if (keyVal.value.trim().length === 0) {
                hasArgError = true;
                yield* ctx.report(
                  Diagnostic.make({
                    node: keyArg,
                    message: "Action.link hashedKey must be a non-empty string.",
                  }),
                );
              } else if (keyVal.value.includes(":")) {
                hasArgError = true;
                yield* ctx.report(
                  Diagnostic.make({
                    node: keyArg,
                    message: 'Action.link hashedKey must not contain the ":" customId delimiter.',
                  }),
                );
              } else if (new TextEncoder().encode(keyVal.value).length > MAX_CUSTOM_ID_BYTES) {
                hasArgError = true;
                yield* ctx.report(
                  Diagnostic.make({
                    node: keyArg,
                    message: "Action.link hashedKey exceeds Discord's 100-byte custom_id limit.",
                  }),
                );
              }
            }
          }

          if (!hasArgError && !isGeneratedActionManifestFile(ctx.filename)) {
            yield* ctx.report(
              Diagnostic.make({
                node,
                message:
                  "Avoid calling Action.link() manually; import typed action links from the generated conducord.actions.gen.ts manifest instead.",
              }),
            );
          }
        }),
      ),
    );
  },
});

export const validMiddlewareResponderRule: CreateRule = Rule.define({
  name: "valid-middleware-responder",
  meta: Rule.meta({
    type: "problem",
    description:
      "Disallow interaction responders inside pre-ack or autocomplete-scoped Middleware.make handlers.",
  }),
  create: function* () {
    const ctx = yield* RuleContext;
    const trackerRef = yield* Ref.make(createBotImportTracker());

    return Visitor.merge(
      Visitor.on("ImportDeclaration", (node) =>
        Ref.update(trackerRef, (tracker) => recordBotImportDeclaration(tracker, node)),
      ),
      Visitor.on("CallExpression", (node) =>
        Effect.gen(function* () {
          if (node.callee.type === "Super") {
            return;
          }

          const tracker = yield* Ref.get(trackerRef);
          const call = resolveMemberCall(tracker, node.callee);

          if (
            Option.isNone(call) ||
            call.value.symbol !== "Middleware" ||
            call.value.method !== "make"
          ) {
            return;
          }

          const firstArg = node.arguments[0];

          if (firstArg === undefined || firstArg.type === "SpreadElement") {
            return;
          }

          const configExpr = unwrapExpression(firstArg);

          if (configExpr.type !== "ObjectExpression") {
            return;
          }

          const phaseProp = findObjectProperty(configExpr, "phase");
          const scopeProp = findObjectProperty(configExpr, "scope");

          const phase = Option.flatMap(phaseProp, extractStaticString);
          const scope = Option.flatMap(scopeProp, extractStaticString);

          const isPreAck = Option.isSome(phase) && phase.value === "pre-ack";

          const isAutocompleteScope =
            Option.isSome(scope) && (scope.value === "all" || scope.value === "autocomplete");

          if (!isPreAck && !isAutocompleteScope) {
            return;
          }

          const runProp = findObjectProperty(configExpr, "run");

          if (Option.isNone(runProp)) {
            return;
          }

          const refs = collectResponderReferences(tracker, runProp.value);

          for (const ref of refs) {
            yield* ctx.report(
              Diagnostic.make({
                node: ref.node,
                message: `Middleware with ${isPreAck ? 'phase: "pre-ack"' : `scope: "${Option.getOrElse(scope, () => "all")}"`} cannot access ${ref.responder}.`,
              }),
            );
          }
        }),
      ),
    );
  },
});
