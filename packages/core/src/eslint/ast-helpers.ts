import type { Rule, Scope } from 'eslint';

type AnyNode = Record<string, any>;

export interface ReactFactoryTracker {
  onImportDeclaration(node: AnyNode): void;
  onVariableDeclarator(node: AnyNode): void;
  isReactCreateElementCall(node: AnyNode, context: Rule.RuleContext): boolean;
}

function getStaticString(node: AnyNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral' && (node.expressions?.length ?? 0) === 0) {
    return node.quasis?.[0]?.value?.cooked ?? null;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = getStaticString(node.left);
    const right = getStaticString(node.right);
    if (left !== null && right !== null) return left + right;
  }
  return null;
}

export function extractStaticStringExpression(node: AnyNode | null | undefined): string | null {
  return getStaticString(node);
}

/**
 * Collects all static string fragments inside a dynamic template literal or `+` concatenation
 * so dynamic imports/requires mentioning `@gravity-ui/` can fail closed.
 */
export function collectStaticStringFragments(node: AnyNode | null | undefined): string[] {
  if (!node) return [];
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return [node.value];
  }
  if (node.type === 'TemplateLiteral') {
    return (node.quasis ?? []).map((q: AnyNode) => String(q.value?.cooked ?? q.value?.raw ?? ''));
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return [
      ...collectStaticStringFragments(node.left),
      ...collectStaticStringFragments(node.right),
    ];
  }
  if (node.type === 'ParenthesizedExpression') {
    return collectStaticStringFragments(node.expression);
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

/**
 * Resolves a lexical `const` variable binding at `referenceNode` if and only if the binding
 * has a single `const` initializer to a static string literal (no shadowing bleed across scopes).
 */
export function resolveConstStringBinding(
  context: Rule.RuleContext,
  referenceNode: AnyNode,
  identName: string,
): string | null {
  let scope: Scope.Scope | null = null;
  try {
    scope = context.sourceCode.getScope(referenceNode as any);
  } catch {
    return null;
  }
  const variable = findVariableInScope(scope, identName);
  if (!variable || variable.defs.length !== 1) return null;
  const def = variable.defs[0]!;
  if (def.type !== 'Variable') return null;
  const parentDecl = (def.parent as AnyNode | undefined);
  if (parentDecl?.kind !== 'const') return null;
  const init = (def.node as AnyNode | undefined)?.init;
  return extractStaticStringExpression(init);
}

/**
 * Binding-aware tracker for React's `createElement` factory.
 * - Matches `import React from 'react'; React.createElement(...)`
 * - Matches `import * as R from 'react'; R.createElement(...)`
 * - Matches `import { createElement as h } from 'react'; h(...)`
 * - Matches `const React = require('react')` / `const { createElement: h } = require('react')`
 * - Matches unshadowed global `React.createElement(...)`
 * - NEVER matches `document.createElement(...)` or arbitrary `foo.createElement(...)`
 */
export function createReactFactoryTracker(): ReactFactoryTracker {
  const reactNamespaces = new Set<string>();
  const createElementLocals = new Set<string>();

  return {
    onImportDeclaration(node: AnyNode) {
      if (node.source?.value !== 'react') return;
      for (const spec of node.specifiers ?? []) {
        if (spec.type === 'ImportDefaultSpecifier' || spec.type === 'ImportNamespaceSpecifier') {
          if (spec.local?.name) reactNamespaces.add(spec.local.name as string);
        } else if (
          spec.type === 'ImportSpecifier' &&
          spec.imported?.name === 'createElement' &&
          spec.local?.name
        ) {
          createElementLocals.add(spec.local.name as string);
        }
      }
    },

    onVariableDeclarator(node: AnyNode) {
      const init = node.init;
      if (
        !init ||
        init.type !== 'CallExpression' ||
        init.callee?.type !== 'Identifier' ||
        init.callee.name !== 'require'
      ) {
        return;
      }
      const arg = extractStaticStringExpression(init.arguments?.[0]);
      if (arg !== 'react') return;

      if (node.id?.type === 'Identifier' && node.id.name) {
        reactNamespaces.add(node.id.name as string);
      } else if (node.id?.type === 'ObjectPattern') {
        for (const prop of node.id.properties ?? []) {
          if (
            prop.type === 'Property' &&
            !prop.computed &&
            prop.key?.type === 'Identifier' &&
            prop.key.name === 'createElement' &&
            prop.value?.type === 'Identifier' &&
            prop.value.name
          ) {
            createElementLocals.add(prop.value.name as string);
          }
        }
      }
    },

    isReactCreateElementCall(node: AnyNode, context: Rule.RuleContext): boolean {
      const callee = node.callee;
      if (!callee) return false;

      if (callee.type === 'Identifier') {
        return createElementLocals.has(callee.name as string);
      }

      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.object?.type === 'Identifier' &&
        callee.property?.type === 'Identifier' &&
        callee.property.name === 'createElement'
      ) {
        const objName = callee.object.name as string;
        if (reactNamespaces.has(objName)) return true;

        // Allow unshadowed global `React.createElement` (e.g. classic JSX globals),
        // but NEVER `document.createElement` or a local shadowed `React` binding.
        if (objName === 'React') {
          try {
            const scope = context.sourceCode.getScope(callee as any);
            const variable = findVariableInScope(scope, 'React');
            return !variable || variable.defs.length === 0;
          } catch {
            return true;
          }
        }
      }

      return false;
    },
  };
}
