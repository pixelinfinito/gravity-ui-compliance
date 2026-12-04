import type { Rule, Scope } from 'eslint';

type AnyNode = Record<string, any>;

export interface ReactFactoryTracker {
  isReactCreateElementCall(node: AnyNode, context: Rule.RuleContext): boolean;
  isReactCloneElementCall(node: AnyNode, context: Rule.RuleContext): boolean;
}

export function unwrapTsExpression(node: AnyNode | null | undefined): AnyNode | null | undefined {
  let cur = node;
  while (
    cur &&
    (cur.type === 'ParenthesizedExpression' ||
      cur.type === 'TSAsExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'TSTypeAssertion')
  ) {
    cur = cur.expression;
  }
  return cur;
}

/**
 * Extracts the string module specifier from a TypeScript `TSImportType` node
 * (`import('pkg').Type`) across `@typescript-eslint/parser` AST versions.
 */
export function extractTsImportTypeSpecifier(node: AnyNode | null | undefined): string | null {
  if (!node || node.type !== 'TSImportType') return null;
  if (typeof node.source?.value === 'string') return node.source.value as string;
  if (typeof node.argument?.literal?.value === 'string') {
    return node.argument.literal.value as string;
  }
  if (typeof node.argument?.value === 'string') return node.argument.value as string;
  return null;
}

function getStaticString(
  rawNode: AnyNode | null | undefined,
  context?: Rule.RuleContext,
): string | null {
  const node = unwrapTsExpression(rawNode);
  if (!node) return null;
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
  rawNode: AnyNode | null | undefined,
  context?: Rule.RuleContext,
): { text: string; complete: boolean } {
  const node = unwrapTsExpression(rawNode);
  if (!node) return { text: '', complete: false };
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
  return collectFragmentsOnce(node, context).parts;
}

/**
 * Single-traversal fragment collector: each node is visited once. `complete === true` means the
 * node folded entirely to `parts[0]` (or `''` when `parts` is empty).
 */
function collectFragmentsOnce(
  rawNode: AnyNode | null | undefined,
  context?: Rule.RuleContext,
): { parts: string[]; complete: boolean } {
  const node = unwrapTsExpression(rawNode);
  if (!node) return { parts: [], complete: false };
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return { parts: [node.value], complete: true };
  }
  if (node.type === 'TemplateLiteral') {
    const quasis: AnyNode[] = node.quasis ?? [];
    const exprs: AnyNode[] = node.expressions ?? [];
    const out: string[] = [];
    let current = '';
    let complete = true;
    for (let i = 0; i < quasis.length; i++) {
      current += String(quasis[i]?.value?.cooked ?? quasis[i]?.value?.raw ?? '');
      if (i < exprs.length) {
        const sub = collectFragmentsOnce(exprs[i], context);
        if (sub.complete) {
          current += sub.parts[0] ?? '';
        } else {
          complete = false;
          if (current.length > 0) out.push(current);
          current = '';
          out.push(...sub.parts);
        }
      }
    }
    if (complete) return { parts: [current], complete: true };
    if (current.length > 0) out.push(current);
    return { parts: out, complete: false };
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = collectFragmentsOnce(node.left, context);
    const right = collectFragmentsOnce(node.right, context);
    if (left.complete && right.complete) {
      return { parts: [(left.parts[0] ?? '') + (right.parts[0] ?? '')], complete: true };
    }
    return { parts: [...left.parts, ...right.parts], complete: false };
  }
  if (context && node.type === 'Identifier') {
    const bound = resolveConstStringBinding(context, node, node.name as string);
    if (bound !== null) return { parts: [bound], complete: true };
  }
  return { parts: [], complete: false };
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

/**
 * True when an ESLint scope definition is a TypeScript ambient `declare` declaration
 * (e.g. `declare const require: ...`, `declare function require(...): ...`, or a declaration
 * inside an ambient `declare namespace/module`), which emits no runtime binding.
 */
function isAmbientDefinition(def: Scope.Definition): boolean {
  const defNode = def.node as AnyNode | undefined;
  const defParent = def.parent as AnyNode | undefined;
  if (def.type === 'Variable') {
    if (defParent?.type === 'VariableDeclaration' && defParent.declare === true) {
      return true;
    }
  } else if (def.type === 'FunctionName') {
    if (
      (defNode?.type === 'TSDeclareFunction' || defNode?.type === 'FunctionDeclaration') &&
      defNode.declare === true
    ) {
      return true;
    }
  }
  if (def.type === 'Variable' || def.type === 'FunctionName') {
    for (let cur = defParent ?? defNode?.parent; cur; cur = cur.parent) {
      if (cur.type === 'TSModuleDeclaration' && cur.declare === true) {
        return true;
      }
    }
  }
  return false;
}

export function isUnshadowedGlobal(
  context: Rule.RuleContext,
  node: AnyNode,
  name: string,
): boolean {
  const scope = getScopeForNode(context, node);
  if (!scope) return true;
  const variable = findVariableInScope(scope, name);
  return !variable || variable.defs.length === 0 || variable.defs.every(isAmbientDefinition);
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
 * Resolves a lexical single-definition simple-identifier `const` VariableDeclarator for
 * `identName` at `referenceNode`. Returns `null` for non-const, destructured, multi-def,
 * or unbound identifiers.
 */
export function resolveSingleConstDeclarator(
  context: Rule.RuleContext,
  referenceNode: AnyNode,
  identName: string,
): AnyNode | null {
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
  return declarator;
}

/**
 * Resolves a lexical `const` variable binding at `referenceNode` if and only if the binding
 * has a single simple-identifier `const` declarator initialized to a statically resolvable
 * string expression (literal, statically foldable template literal, string concatenation, or
 * alias to another such `const` binding).
 */
export function resolveConstStringBinding(
  context: Rule.RuleContext,
  referenceNode: AnyNode,
  identName: string,
): string | null {
  const declarator = resolveSingleConstDeclarator(context, referenceNode, identName);
  if (!declarator) return null;
  // Follow constant aliases (`const a = 'x'; const b = a;`) with a guard against cyclic bindings.
  if (resolvingDeclarators.has(declarator)) return null;
  resolvingDeclarators.add(declarator);
  try {
    return getStaticString(declarator.init, context);
  } finally {
    resolvingDeclarators.delete(declarator);
  }
}

const resolvingDeclarators = new Set<AnyNode>();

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
    const importedName = importedNameOf(spec) ?? name;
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

const LOOP_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
]);

function containsRange(outer: AnyNode, inner: AnyNode): boolean {
  return (
    Array.isArray(outer.range) &&
    Array.isArray(inner.range) &&
    outer.range[0] <= inner.range[0] &&
    inner.range[1] <= outer.range[1]
  );
}

/**
 * True when a write other than the initializer can reach `useNode`. A write cannot reach it only
 * when the write and the use run in the binding's own function scope (not a nested function that
 * could be invoked earlier), the write is located after the use, and no loop enclosing the use
 * also contains the write.
 */
function hasReachingExtraWrites(
  context: Rule.RuleContext,
  variable: Scope.Variable,
  initIdent: AnyNode | undefined,
  useNode: AnyNode,
): boolean {
  const extraWrites = variable.references.filter(
    (ref) => ref.isWrite() && ref.identifier !== initIdent,
  );
  if (extraWrites.length === 0) return false;

  const bindingFnScope = variable.scope.variableScope;
  const useScope = getScopeForNode(context, useNode);
  if (!useScope || useScope.variableScope !== bindingFnScope) return true;

  const loops: AnyNode[] = [];
  for (let cur = (useNode as AnyNode).parent; cur; cur = cur.parent) {
    if (LOOP_TYPES.has(cur.type)) loops.push(cur);
  }

  for (const ref of extraWrites) {
    const writeIdent = ref.identifier as AnyNode;
    if (ref.from.variableScope !== bindingFnScope) return true;
    if (!Array.isArray(writeIdent.range) || !Array.isArray(useNode.range)) return true;
    if (writeIdent.range[0] < useNode.range[1]) return true;
    if (loops.some((loop) => containsRange(loop, writeIdent))) return true;
  }
  return false;
}

function importedNameOf(spec: AnyNode | undefined): string | null {
  if (!spec || spec.type !== 'ImportSpecifier') return null;
  if (spec.imported?.type === 'Identifier') return spec.imported.name as string;
  if (spec.imported?.type === 'Literal') return String(spec.imported.value);
  return null;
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

function isBindingToReactMember(
  context: Rule.RuleContext,
  identNode: AnyNode,
  useNode: AnyNode,
  memberName: string,
): boolean {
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
      importedNameOf(spec) === memberName
    );
  }

  if (def.type === 'Variable') {
    if (hasReachingExtraWrites(context, variable, def.name as AnyNode, useNode)) return false;
    const declarator = def.node as AnyNode | undefined;
    if (!declarator || declarator.type !== 'VariableDeclarator') return false;
    if (!isUnshadowedReactRequireCall(context, declarator.init)) return false;
    if (declarator.id?.type === 'ObjectPattern') {
      for (const prop of declarator.id.properties ?? []) {
        if (prop.type !== 'Property') continue;
        const keyName = resolveObjectPropertyKey(context, prop);
        if (keyName === memberName && prop.value === def.name) {
          return true;
        }
      }
    }
  }

  return false;
}

function isBindingToReactNamespace(
  context: Rule.RuleContext,
  identNode: AnyNode,
  useNode: AnyNode,
): boolean {
  const name = identNode.name as string;
  const scope = getScopeForNode(context, identNode);
  if (!scope) return name === 'React';
  const variable = findVariableInScope(scope, name);

  // Unshadowed global `React.createElement` (e.g. classic JSX globals or ambient `declare`),
  // never `document.createElement` or a local shadowed `React` binding.
  if (!variable || variable.defs.length === 0 || variable.defs.every(isAmbientDefinition)) {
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
    if (hasReachingExtraWrites(context, variable, def.name as AnyNode, useNode)) return false;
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

function isReactMemberCall(
  node: AnyNode,
  context: Rule.RuleContext,
  memberName: string,
): boolean {
  const callee = unwrapTsExpression(node.callee);
  if (!callee) return false;

  if (callee.type === 'Identifier') {
    return isBindingToReactMember(context, callee, node, memberName);
  }

  if (callee.type === 'MemberExpression') {
    const obj = unwrapTsExpression(callee.object);
    if (obj?.type === 'Identifier') {
      const propName = callee.computed
        ? getStaticString(callee.property, context)
        : callee.property?.type === 'Identifier'
          ? (callee.property.name as string)
          : null;
      if (propName === memberName) {
        return isBindingToReactNamespace(context, obj, node);
      }
    }
  }

  return false;
}

/**
 * Scope-aware tracker for React's `createElement` and `cloneElement` factories.
 * Resolves the callee or receiver at the exact call site via ESLint's lexical scope,
 * handling hoisted calls before `import`, shadowing parameters, shadowed `require`,
 * and reassigned CommonJS bindings (`let R = require('react'); R = document;`).
 */
export function createReactFactoryTracker(): ReactFactoryTracker {
  return {
    isReactCreateElementCall(node: AnyNode, context: Rule.RuleContext): boolean {
      return isReactMemberCall(node, context, 'createElement');
    },
    isReactCloneElementCall(node: AnyNode, context: Rule.RuleContext): boolean {
      return isReactMemberCall(node, context, 'cloneElement');
    },
  };
}

const NODE_MODULE_SOURCES = new Set(['module', 'node:module']);

function isCreateRequireCallee(context: Rule.RuleContext, callee: AnyNode | undefined): boolean {
  if (!callee) return false;
  if (callee.type === 'Identifier') {
    const binding = resolveImportBinding(context, callee);
    return Boolean(
      binding &&
        NODE_MODULE_SOURCES.has(binding.source) &&
        binding.kind === 'named' &&
        binding.importedName === 'createRequire',
    );
  }
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property?.type === 'Identifier' &&
    callee.property.name === 'createRequire'
  ) {
    const obj = callee.object as AnyNode;
    if (obj?.type === 'Identifier') {
      const binding = resolveImportBinding(context, obj);
      return Boolean(
        binding &&
          NODE_MODULE_SOURCES.has(binding.source) &&
          (binding.kind === 'namespace' || binding.kind === 'default'),
      );
    }
    if (obj?.type === 'CallExpression') {
      return (
        obj.callee?.type === 'Identifier' &&
        obj.callee.name === 'require' &&
        isUnshadowedGlobal(context, obj.callee, 'require') &&
        NODE_MODULE_SOURCES.has(getStaticString(obj.arguments?.[0], context) ?? '')
      );
    }
  }
  return false;
}

/**
 * True when `callNode` invokes a CommonJS module loader: the unshadowed global `require`, or a
 * binding initialized once from `createRequire(...)` imported from `node:module`. Unrelated local
 * functions that merely share the name are ignored.
 */
export function isModuleLoaderCall(context: Rule.RuleContext, callNode: AnyNode): boolean {
  const callee = callNode?.callee as AnyNode | undefined;
  if (!callee || callee.type !== 'Identifier') return false;
  const name = callee.name as string;
  if (name === 'require' && isUnshadowedGlobal(context, callee, 'require')) return true;

  const scope = getScopeForNode(context, callee);
  if (!scope) return false;
  const variable = findVariableInScope(scope, name);
  if (!variable || variable.defs.length !== 1) return false;
  const def = variable.defs[0]!;
  if (def.type !== 'Variable') return false;
  const declarator = def.node as AnyNode | undefined;
  if (
    !declarator ||
    declarator.type !== 'VariableDeclarator' ||
    declarator.id?.type !== 'Identifier' ||
    declarator.init?.type !== 'CallExpression'
  ) {
    return false;
  }
  if (hasReachingExtraWrites(context, variable, def.name as AnyNode, callNode)) return false;
  return isCreateRequireCallee(context, declarator.init.callee);
}
