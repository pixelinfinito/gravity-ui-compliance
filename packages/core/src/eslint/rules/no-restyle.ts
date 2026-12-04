import type { Rule } from 'eslint';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
  isUnshadowedUndefined,
  resolveConstStringBinding,
  resolveImportBinding,
  resolveObjectPropertyKey,
  resolveSingleConstDeclarator,
  unwrapTsExpression,
} from '../ast-helpers.js';
import { getRelativeFilePath, getRuleSettings, isInsideDesignSystem } from '../context.js';

type AnyNode = Record<string, any>;

function matchesDesignSystemSpecifier(specifier: string, dsPackage: string): boolean {
  return specifier === dsPackage || specifier.startsWith(`${dsPackage}/`);
}

export const noRestyleRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid passing className or style props to design-system components (including via React.createElement and React.cloneElement) and forbid intrinsic <style> elements outside designSystem.path.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy, cwd } = settings;
    if (!policy.noRestyle.enabled) return {};

    const relPath = getRelativeFilePath(context, cwd);
    if (isInsideDesignSystem(relPath, policy)) {
      return {};
    }

    const forbiddenProps = new Set(policy.noRestyle.forbiddenProps);
    const reactTracker = createReactFactoryTracker();

    /** Resolves a reference through its lexical binding to a design-system import. */
    function resolveDsBinding(ident: AnyNode) {
      const binding = resolveImportBinding(context, ident);
      if (!binding || !matchesDesignSystemSpecifier(binding.source, policy.designSystem.package)) {
        return null;
      }
      return binding;
    }

    function resolveDsComponentName(rawNode: AnyNode | null | undefined): string | null {
      const nameNode = unwrapTsExpression(rawNode);
      if (!nameNode) return null;
      if (nameNode.type === 'JSXIdentifier' || nameNode.type === 'Identifier') {
        const binding = resolveDsBinding(nameNode);
        if (!binding || binding.kind === 'namespace') return null;
        return binding.kind === 'default' ? binding.localName : binding.importedName;
      }
      if (
        nameNode.type === 'JSXMemberExpression' &&
        nameNode.object?.type === 'JSXIdentifier' &&
        nameNode.property?.type === 'JSXIdentifier'
      ) {
        if (resolveDsBinding(nameNode.object)?.kind === 'namespace') {
          return nameNode.property.name as string;
        }
        return null;
      }
      if (nameNode.type === 'MemberExpression') {
        const obj = unwrapTsExpression(nameNode.object);
        if (obj?.type === 'Identifier' && resolveDsBinding(obj)?.kind === 'namespace') {
          const propName = nameNode.computed
            ? extractStaticStringExpression(nameNode.property, context)
            : nameNode.property?.type === 'Identifier'
              ? (nameNode.property.name as string)
              : null;
          if (propName) return propName;
        }
      }
      return null;
    }

    function asciiLowerCase(value: string): string {
      return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
    }

    function staticBooleanTest(rawNode: AnyNode | null | undefined): boolean | null {
      const node = unwrapTsExpression(rawNode);
      if (!node) return null;
      if (node.type === 'Literal') return Boolean(node.value);
      if (node.type === 'UnaryExpression' && node.operator === '!') {
        const inner = staticBooleanTest(node.argument);
        return inner === null ? null : !inner;
      }
      if (node.type === 'Identifier' && isUnshadowedUndefined(context, node)) return false;
      return null;
    }

    /**
     * Returns true when `rawNode` is statically guaranteed to evaluate to a truthy, non-nullish
     * value (e.g. a JSX element, `createElement`/`cloneElement` call, object/array literal, or a
     * `const` alias to one), meaning the fallback branch of `||` / `??` is unreachable.
     */
    function isStaticallyNonNullishTruthy(
      rawNode: AnyNode | null | undefined,
      memo: Map<AnyNode, boolean> = new Map(),
    ): boolean {
      const node = unwrapTsExpression(rawNode);
      if (!node) return false;
      if (
        node.type === 'JSXElement' ||
        node.type === 'JSXFragment' ||
        node.type === 'ObjectExpression' ||
        node.type === 'ArrayExpression'
      ) {
        return true;
      }
      if (node.type === 'CallExpression') {
        return (
          reactTracker.isReactCreateElementCall(node, context) ||
          reactTracker.isReactCloneElementCall(node, context)
        );
      }
      if (node.type === 'Identifier') {
        const declarator = resolveSingleConstDeclarator(context, node, node.name as string);
        if (!declarator) return false;
        if (memo.has(declarator)) return memo.get(declarator)!;
        memo.set(declarator, false);
        const result = isStaticallyNonNullishTruthy(declarator.init, memo);
        memo.set(declarator, result);
        return result;
      }
      return false;
    }

    /**
     * Resolves an element expression (passed as the first argument to `React.cloneElement` /
     * `cloneElement`) to the underlying design-system component name when it statically
     * originates from JSX (`<Button />`), `createElement(Button, ...)`, nested `cloneElement(...)`,
     * single-def `const` aliases, or conditional/logical branches.
     */
    function resolveDsElementName(
      rawNode: AnyNode | null | undefined,
      memo: Map<AnyNode, string | null> = new Map(),
    ): string | null {
      const node = unwrapTsExpression(rawNode);
      if (!node) return null;

      if (node.type === 'JSXElement') {
        return resolveDsComponentName(node.openingElement?.name);
      }

      if (node.type === 'CallExpression') {
        if (reactTracker.isReactCreateElementCall(node, context)) {
          return resolveDsComponentName(node.arguments?.[0]);
        }
        if (reactTracker.isReactCloneElementCall(node, context)) {
          return resolveDsElementName(node.arguments?.[0], memo);
        }
        return null;
      }

      if (node.type === 'ConditionalExpression') {
        const test = staticBooleanTest(node.test);
        if (test === true) return resolveDsElementName(node.consequent, memo);
        if (test === false) return resolveDsElementName(node.alternate, memo);
        return (
          resolveDsElementName(node.consequent, memo) ??
          resolveDsElementName(node.alternate, memo)
        );
      }

      if (node.type === 'LogicalExpression') {
        if (node.operator === '&&') {
          if (staticBooleanTest(node.left) === false) return null;
          return resolveDsElementName(node.right, memo);
        }
        const leftDs = resolveDsElementName(node.left, memo);
        if (leftDs) return leftDs;
        if (isStaticallyNonNullishTruthy(node.left)) return null;
        return resolveDsElementName(node.right, memo);
      }

      if (node.type === 'Identifier') {
        const declarator = resolveSingleConstDeclarator(context, node, node.name as string);
        if (!declarator) return null;
        if (memo.has(declarator)) return memo.get(declarator) ?? null;
        memo.set(declarator, null);
        const result = resolveDsElementName(declarator.init, memo);
        memo.set(declarator, result);
        return result;
      }

      return null;
    }

    function checkFactoryPropsArg(compName: string, rawPropsArg: AnyNode | null | undefined): void {
      if (!rawPropsArg) return;
      const propsArg = unwrapTsExpression(rawPropsArg);
      if (!propsArg) return;
      if (propsArg.type === 'Literal' && propsArg.value === null) return;
      if (isUnshadowedUndefined(context, propsArg)) return;

      if (propsArg.type !== 'ObjectExpression') {
        context.report({
          node: rawPropsArg as any,
          message: `Unanalysable props object on design-system component <${compName}> bypasses no-restyle enforcement.`,
        });
        return;
      }

      for (const prop of propsArg.properties ?? []) {
        if (prop.type === 'SpreadElement') {
          context.report({
            node: prop as any,
            message: `Unanalysable spread props on design-system component <${compName}> bypass no-restyle enforcement.`,
          });
          continue;
        }
        if (prop.type !== 'Property') continue;
        const propName = resolveObjectPropertyKey(context, prop);
        if (propName === null) {
          context.report({
            node: prop as any,
            message: `Unanalysable computed property key on design-system component <${compName}> bypasses no-restyle enforcement.`,
          });
        } else if (forbiddenProps.has(propName)) {
          context.report({
            node: prop as any,
            message: `Restyling design-system component <${compName}> via "${propName}" is forbidden. Expose a supported variant or prop in "${policy.designSystem.package}" instead.`,
          });
        }
      }
    }

    return {
      JSXOpeningElement(node: AnyNode) {
        if (node.name?.type === 'JSXIdentifier') {
          const tagName = node.name.name as string;
          if (tagName === 'style') {
            context.report({
              node: node as any,
              message: `Intrinsic <style> elements are forbidden outside "${policy.designSystem.path}" because inline stylesheets bypass Stylelint compliance rules.`,
            });
            return;
          }
          // In JSX, identifiers starting with ASCII lowercase (`a-z`) or containing `-` are
          // intrinsic tags; other identifiers (uppercase, `_`, `$`, or non-ASCII like `Ω`) are
          // value references that may resolve to `'style'`.
          if (!/^[a-z]/.test(tagName) && !tagName.includes('-')) {
            const resolvedTag = resolveConstStringBinding(context, node.name, tagName);
            if (resolvedTag && asciiLowerCase(resolvedTag) === 'style') {
              context.report({
                node: node as any,
                message: `Intrinsic <style> elements (via "${tagName}") are forbidden outside "${policy.designSystem.path}" because inline stylesheets bypass Stylelint compliance rules.`,
              });
              return;
            }
          }
        }

        const compName = resolveDsComponentName(node.name);
        if (!compName) return;

        for (const attr of node.attributes ?? []) {
          if (attr.type === 'JSXSpreadAttribute') {
            context.report({
              node: attr as any,
              message: `Unanalysable spread props on design-system component <${compName}> bypass no-restyle enforcement (${[...forbiddenProps].join(', ')}). Pass explicit props instead.`,
            });
            continue;
          }
          if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier') {
            const propName = attr.name.name as string;
            if (forbiddenProps.has(propName)) {
              context.report({
                node: attr as any,
                message: `Restyling design-system component <${compName}> via "${propName}" is forbidden. Expose a supported variant or prop in "${policy.designSystem.package}" instead.`,
              });
            }
          }
        }
      },

      CallExpression(node: AnyNode) {
        if (reactTracker.isReactCreateElementCall(node, context)) {
          const firstArg = node.arguments?.[0];
          const staticTag = extractStaticStringExpression(firstArg, context);
          if (staticTag && asciiLowerCase(staticTag) === 'style') {
            context.report({
              node: node as any,
              message: `Intrinsic <style> elements via createElement("style", ...) are forbidden outside "${policy.designSystem.path}" because inline stylesheets bypass Stylelint compliance rules.`,
            });
            return;
          }
          const compName = resolveDsComponentName(firstArg);
          if (!compName) return;
          checkFactoryPropsArg(compName, node.arguments?.[1]);
          return;
        }

        if (reactTracker.isReactCloneElementCall(node, context)) {
          const compName = resolveDsElementName(node.arguments?.[0]);
          if (!compName) return;
          checkFactoryPropsArg(compName, node.arguments?.[1]);
        }
      },
    };
  },
};
