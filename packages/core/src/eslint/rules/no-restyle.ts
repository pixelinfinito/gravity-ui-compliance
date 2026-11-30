import type { Rule } from 'eslint';
import {
  createReactFactoryTracker,
  isUnshadowedUndefined,
  resolveImportBinding,
  resolveObjectPropertyKey,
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
        'Forbid passing className or style props to components imported from the configured design-system package.',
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

    function resolveDsComponentName(nameNode: AnyNode): string | null {
      if (nameNode?.type === 'JSXIdentifier' || nameNode?.type === 'Identifier') {
        const binding = resolveDsBinding(nameNode);
        if (!binding || binding.kind === 'namespace') return null;
        return binding.kind === 'default' ? binding.localName : binding.importedName;
      }
      const isMember =
        (nameNode?.type === 'JSXMemberExpression' &&
          nameNode.object?.type === 'JSXIdentifier' &&
          nameNode.property?.type === 'JSXIdentifier') ||
        (nameNode?.type === 'MemberExpression' &&
          !nameNode.computed &&
          nameNode.object?.type === 'Identifier' &&
          nameNode.property?.type === 'Identifier');
      if (isMember && resolveDsBinding(nameNode.object)?.kind === 'namespace') {
        return nameNode.property.name as string;
      }
      return null;
    }

    return {
      ImportDeclaration(node: AnyNode) {
        reactTracker.onImportDeclaration(node);
      },

      VariableDeclarator(node: AnyNode) {
        reactTracker.onVariableDeclarator(node);
      },

      JSXOpeningElement(node: AnyNode) {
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
        if (!reactTracker.isReactCreateElementCall(node, context)) return;
        const compName = resolveDsComponentName(node.arguments?.[0]);
        if (!compName) return;

        const propsArg = node.arguments?.[1];
        if (!propsArg) return;
        if (propsArg.type === 'Literal' && propsArg.value === null) return;
        if (isUnshadowedUndefined(context, propsArg)) return;

        if (propsArg.type !== 'ObjectExpression') {
          context.report({
            node: propsArg as any,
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
      },
    };
  },
};
