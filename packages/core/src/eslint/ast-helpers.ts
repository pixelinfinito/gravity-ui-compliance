import type { Rule, Scope } from 'eslint';

type AnyNode = Record<string, any>;

export interface ReactFactoryTracker {
  onImportDeclaration(node: AnyNode): void;
  onVariableDeclarator(node: AnyNode): void;
  isReactCreateElementCall(node: AnyNode, context: Rule.RuleContext): boolean;
}

function getStaticString(
  node: AnyNode | null | undefined,
  context?: Rule.RuleContext,
): string | null {
  if (!node) return null;
  if (node.type === 'ParenthesizedExpression') {
    return getStaticString(node.expression, context);
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral') {
    const quasis: AnyNode[] = node.quasis ?? [];
    const exprs: AnyNode[] = node.expressions ?? [];
    let acc = '';
    for (let i = 0; i < quasis.length; i++) {
      acc += String(quasis[i]?.value?.cooked ?? quasis[i]?.value?.raw ?? '');
      if (i < exprs.length) {
        const evaluated = getStaticString(exprs[i], context);
        if (evaluated === null) return null;
        acc += evaluated;
      }
    }
    return acc;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = getStaticString(node.left, context);
    const right = getStaticString(node.right, context);
    if (left !== null && right !== null) return left + right;
  }
  if (context && node.type === 'Identifier') {
    return resolveConstStringBinding(context, node, node.name as string);
  }
  return null;
}

export function extractStaticStringExpression(
  node: AnyNode | null | undefined,
  context?: Rule.RuleContext,
): string | null {
  return getStaticString(node, context);
}

/**
 * Extracts the folded static leading string prefix before the first dynamic operand.
 * Returns `{ text, complete }`, where `complete === true` means the entire expression folded statically.
 */
export function extractKnownLeadingStringPrefix(
  node: AnyNode | null | undefined,
  context?: Rule.RuleContext,
): { text: string; complete: boolean } {
  if (!node) return { text: '', complete: false };
  if (node.type === 'ParenthesizedExpression') {
    return extractKnownLeadingStringPrefix(node.expression, context);
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return { text: node.value, complete: true };
  }
  if (node.type === 'TemplateLiteral') {
    const quasis: AnyNode[] = node.quasis ?? [];
    const exprs: AnyNode[] = node.expressions ?? [];
    let acc = '';
    for (let i = 0; i < quasis.length; i++) {
      acc += String(quasis[i]?.value?.cooked ?? quasis[i]?.value?.raw ?? '');
      if (i < exprs.length) {
        const part = extractKnownLeadingStringPrefix(exprs[i], context);
        acc += part.text;
        if (!part.complete) {
          return { text: acc, complete: false };
        }
      }
    }
    return { text: acc, complete: true };
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = extractKnownLeadingStringPrefix(node.left, context);
    if (!left.complete) return left;
    const right = extractKnownLeadingStringPrefix(node.right, context);
    return { text: left.text + right.text, complete: right.complete };
  }
  if (context && node.type === 'Identifier') {
    const bound = resolveConstStringBinding(context, node, node.name as string);
    if (bound !== null) return { text: bound, complete: true };
  }
  return { text: '', complete: false };
}

/**
 * Collects static string fragments inside a dynamic template literal or `+` concatenation
 * in source order, folding statically known template substitutions into adjacent fragments.
 */
export function collectStaticStringFragments(
  node: AnyNode | null | undefined,
  context?: Rule.RuleContext,
): string[] {
  if (!node) return [];
  if (node.type === 'ParenthesizedExpression') {
    return collectStaticStringFragments(node.expression, context);
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return [node.value];
  }
  if (node.type === 'TemplateLiteral') {
    const quasis: AnyNode[] = node.quasis ?? [];
    const exprs: AnyNode[] = node.expressions ?? [];
    const out: string[] = [];
    let current = '';
    for (let i = 0; i < quasis.length; i++) {
      current += String(quasis[i]?.value?.cooked ?? quasis[i]?.value?.raw ?? '');
      if (i < exprs.length) {
        const staticExpr = getStaticString(exprs[i], context);
        if (staticExpr !== null) {
          current += staticExpr;
        } else {
          if (current.length > 0) out.push(current);
          current = '';
          out.push(...collectStaticStringFragments(exprs[i], context));
        }
      }
    }
    if (current.length > 0) out.push(current);
    return out;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const staticAll = getStaticString(node, context);
    if (staticAll !== null) return [staticAll];
    return [
      ...collectStaticStringFragments(node.left, context),
      ...collectStaticStringFragments(node.right, context),
    ];
  }
  if (context && node.type === 'Identifier') {
    const bound = resolveConstStringBinding(context, node, node.name as string);
    if (bound !== null) return [bound];
  }
  return [];
}

function findVariableInScope(scope: Scope.Scope | null, name: string): Scope.Variable | null {
  let cur: Scope.Scope | null = scope;
  while (cur) {
    const found = cur.set.get(name);
    if (found) return found;
    cur = cur.upper;
  }
  return null;
}

function getScopeForNode(context: Rule.RuleContext, node: AnyNode): Scope.Scope | null {
  try {
    return context.sourceCode.getScope(node as any);
  } catch {
    return null;
  }
}

export function isUnshadowedGlobal(
  context: Rule.RuleContext,
  node: AnyNode,
  name: string,
): boolean {
  const scope = getScopeForNode(context, node);
  if (!scope) return true;
  const variable = findVariableInScope(scope, name);
  return !variable || variable.defs.length === 0;
}

export function isUnshadowedUndefined(
  context: Rule.RuleContext,
  node: AnyNode | null | undefined,
): boolean {
  return Boolean(
    node &&
      node.type === 'Identifier' &&
      node.name === 'undefined' &&
      isUnshadowedGlobal(context, node, 'undefined'),
  );
}

/**
 * Resolves a lexical `const` variable binding at `referenceNode` if and only if the binding
 * has a single simple-identifier `const` declarator initialized to a static string literal.
 */
export function resolveConstStringBinding(
  context: Rule.RuleContext,
  referenceNode: AnyNode,
  identName: string,
): string | null {
  const scope = getScopeForNode(context, referenceNode);
  if (!scope) return null;
  const variable = findVariableInScope(scope, identName);
  if (!variable || variable.defs.length !== 1) return null;
  const def = variable.defs[0]!;
  if (def.type !== 'Variable') return null;
  const parentDecl = def.parent as AnyNode | undefined;
  if (parentDecl?.kind !== 'const') return null;
  const declarator = def.node as AnyNode | undefined;
  if (
    !declarator ||
    declarator.type !== 'VariableDeclarator' ||
    declarator.id?.type !== 'Identifier' ||
    declarator.id.name !== identName
  ) {
    return null;
  }
  return getStaticString(declarator.init);
}

/**
 * Resolves an ObjectExpression Property's key name, including static computed keys
 * (`['style']`) and `const`-bound identifier keys (`const k = 'color'; { [k]: 'red' }`).
 */
export function resolveObjectPropertyKey(
  context: Rule.RuleContext,
  propNode: AnyNode,
): string | null {
  if (!propNode || propNode.type !== 'Property') return null;
  if (!propNode.computed) {
    if (propNode.key?.type === 'Identifier') return propNode.key.name as string;
    if (propNode.key?.type === 'Literal') return String(propNode.key.value);
    return null;
  }
  const staticStr = getStaticString(propNode.key, context);
  if (staticStr !== null) return staticStr;
  if (propNode.key?.type === 'Literal') return String(propNode.key.value);
  return null;
}

export interface ResolvedImportBinding {
  kind: 'named' | 'default' | 'namespace';
  source: string;
  importedName: string;
  localName: string;
}

/**
 * Resolves an `Identifier` or `JSXIdentifier` through its lexical ESLint scope to its
 * `ImportDeclaration` specifier. Returns `null` when shadowed by a local parameter/variable
 * or not imported.
 */
export function resolveImportBinding(
  context: Rule.RuleContext,
  identNode: AnyNode | null | undefined,
): ResolvedImportBinding | null {
  if (!identNode || (identNode.type !== 'Identifier' && identNode.type !== 'JSXIdentifier')) {
    return null;
  }
  const name = identNode.name as string;
  const scope = getScopeForNode(context, identNode);
  if (!scope) return null;
  const variable = findVariableInScope(scope, name);
  if (!variable || variable.defs.length !== 1) return null;
  const def = variable.defs[0]!;
  if (def.type !== 'ImportBinding') return null;
  const decl = def.parent as AnyNode | undefined;
  if (!decl || decl.type !== 'ImportDeclaration' || typeof decl.source?.value !== 'string') {
    return null;
  }
  const source = decl.source.value as string;
  const spec = def.node as AnyNode | undefined;
  if (!spec) return null;

  if (spec.type === 'ImportSpecifier') {
    const importedName =
      spec.imported?.type === 'Identifier'
        ? (spec.imported.name as string)
        : spec.imported?.type === 'Literal'
          ? String(spec.imported.value)
          : name;
    return { kind: 'named', source, importedName, localName: name };
  }
  if (spec.type === 'ImportDefaultSpecifier') {
    return { kind: 'default', source, importedName: 'default', localName: name };
  }
  if (spec.type === 'ImportNamespaceSpecifier') {
    return { kind: 'namespace', source, importedName: '*', localName: name };
  }
  return null;
}

function hasExtraWrites(variable: Scope.Variable, initIdent: AnyNode | undefined): boolean {
  for (const ref of variable.references) {
    if (ref.isWrite() && ref.identifier !== initIdent) {
      return true;
    }
  }
  return false;
}

function isUnshadowedReactRequireCall(context: Rule.RuleContext, expr: AnyNode | undefined): boolean {
  if (
    !expr ||
    expr.type !== 'CallExpression' ||
    expr.callee?.type !== 'Identifier' ||
    expr.callee.name !== 'require'
  ) {
    return false;
  }
  if (!isUnshadowedGlobal(context, expr.callee, 'require')) {
    return false;
  }
  return getStaticString(expr.arguments?.[0], context) === 'react';
}

function isBindingToReactCreateElement(context: Rule.RuleContext, identNode: AnyNode): boolean {
  const scope = getScopeForNode(context, identNode);
  if (!scope) return false;
  const variable = findVariableInScope(scope, identNode.name as string);
  if (!variable || variable.defs.length !== 1) return false;
  const def = variable.defs[0]!;

  if (def.type === 'ImportBinding') {
    const decl = def.parent as AnyNode | undefined;
    const spec = def.node as AnyNode | undefined;
    return (
      decl?.type === 'ImportDeclaration' &&
      decl.source?.value === 'react' &&
      spec?.type === 'ImportSpecifier' &&
      spec.imported?.name === 'createElement'
    );
  }

  if (def.type === 'Variable') {
    if (hasExtraWrites(variable, def.name as AnyNode)) return false;
    const declarator = def.node as AnyNode | undefined;
    if (!declarator || declarator.type !== 'VariableDeclarator') return false;
    if (!isUnshadowedReactRequireCall(context, declarator.init)) return false;
    if (declarator.id?.type === 'ObjectPattern') {
      for (const prop of declarator.id.properties ?? []) {
        if (prop.type !== 'Property') continue;
        const keyName = resolveObjectPropertyKey(context, prop);
        if (keyName === 'createElement' && prop.value === def.name) {
          return true;
        }
      }
    }
  }

  return false;
}

function isBindingToReactNamespace(context: Rule.RuleContext, identNode: AnyNode): boolean {
  const name = identNode.name as string;
  const scope = getScopeForNode(context, identNode);
  if (!scope) return name === 'React';
  const variable = findVariableInScope(scope, name);

  // Unshadowed global `React.createElement` (e.g. classic JSX globals),
  // never `document.createElement` or a local shadowed `React` binding.
  if (!variable || variable.defs.length === 0) {
    return name === 'React';
  }
  if (variable.defs.length !== 1) return false;

  const def = variable.defs[0]!;
  if (def.type === 'ImportBinding') {
    const decl = def.parent as AnyNode | undefined;
    const spec = def.node as AnyNode | undefined;
    return (
      decl?.type === 'ImportDeclaration' &&
      decl.source?.value === 'react' &&
      (spec?.type === 'ImportDefaultSpecifier' || spec?.type === 'ImportNamespaceSpecifier')
    );
  }

  if (def.type === 'Variable') {
    if (hasExtraWrites(variable, def.name as AnyNode)) return false;
    const declarator = def.node as AnyNode | undefined;
    if (
      !declarator ||
      declarator.type !== 'VariableDeclarator' ||
      declarator.id !== def.name
    ) {
      return false;
    }
    return isUnshadowedReactRequireCall(context, declarator.init);
  }

  return false;
}

/**
 * Scope-aware tracker for React's `createElement` factory.
 * Resolves the callee or receiver at the exact call site via ESLint's lexical scope,
 * handling hoisted calls before `import`, shadowing parameters, shadowed `require`,
 * and reassigned CommonJS bindings (`let R = require('react'); R = document;`).
 */
export function createReactFactoryTracker(): ReactFactoryTracker {
  return {
    onImportDeclaration() {
      // Resolution is performed lexically at each call site via ESLint's scope manager
    },

    onVariableDeclarator() {
      // Resolution is performed lexically at each call site via ESLint's scope manager
    },

    isReactCreateElementCall(node: AnyNode, context: Rule.RuleContext): boolean {
      const callee = node.callee;
      if (!callee) return false;

      if (callee.type === 'Identifier') {
        return isBindingToReactCreateElement(context, callee);
      }

      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.object?.type === 'Identifier' &&
        callee.property?.type === 'Identifier' &&
        callee.property.name === 'createElement'
      ) {
        return isBindingToReactNamespace(context, callee.object);
      }

      return false;
    },
  };
}
