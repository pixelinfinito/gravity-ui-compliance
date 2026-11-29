import type { Rule } from 'eslint';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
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
    const dsLocalComponents = new Map<string, string>();
    const dsNamespaces = new Set<string>();
    const reactTracker = createReactFactoryTracker();

    function resolveDsComponentName(jsxName: AnyNode): string | null {
      if (jsxName?.type === 'JSXIdentifier') {
        return dsLocalComponents.get(jsxName.name as string) ?? null;
      }
      if (
        jsxName?.type === 'JSXMemberExpression' &&
        jsxName.object?.type === 'JSXIdentifier' &&
        dsNamespaces.has(jsxName.object.name as string) &&
        jsxName.property?.type === 'JSXIdentifier'
      ) {
        return jsxName.property.name as string;
      }
      return null;
    }

    return {
      ImportDeclaration(node: AnyNode) {
        reactTracker.onImportDeclaration(node);

        if (typeof node.source?.value !== 'string') return;
        if (!matchesDesignSystemSpecifier(node.source.value, policy.designSystem.package)) return;

        for (const spec of node.specifiers ?? []) {
          if (spec.type === 'ImportSpecifier' && spec.local?.name && spec.imported?.name) {
            dsLocalComponents.set(spec.local.name as string, spec.imported.name as string);
          } else if (spec.type === 'ImportDefaultSpecifier' && spec.local?.name) {
            dsLocalComponents.set(spec.local.name as string, spec.local.name as string);
          } else if (spec.type === 'ImportNamespaceSpecifier' && spec.local?.name) {
            dsNamespaces.add(spec.local.name as string);
          }
        }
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
        const compArg = node.arguments?.[0];
        let compName: string | null = null;
        if (compArg?.type === 'Identifier') {
          compName = dsLocalComponents.get(compArg.name as string) ?? null;
        } else if (
          compArg?.type === 'MemberExpression' &&
          !compArg.computed &&
          compArg.object?.type === 'Identifier' &&
          dsNamespaces.has(compArg.object.name as string) &&
          compArg.property?.type === 'Identifier'
        ) {
          compName = compArg.property.name as string;
        }
        if (!compName) return;

        const propsArg = node.arguments?.[1];
        if (!propsArg) return;
        if (propsArg.type === 'Literal' && propsArg.value === null) return;
        if (propsArg.type === 'Identifier' && propsArg.name === 'undefined') return;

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
          if (prop.type === 'Property' && prop.computed) {
            const staticKey = extractStaticStringExpression(prop.key);
            if (staticKey === null) {
              context.report({
                node: prop as any,
                message: `Unanalysable computed property key on design-system component <${compName}> bypasses no-restyle enforcement.`,
              });
            } else if (forbiddenProps.has(staticKey)) {
              context.report({
                node: prop as any,
                message: `Restyling design-system component <${compName}> via "${staticKey}" is forbidden. Expose a supported variant or prop in "${policy.designSystem.package}" instead.`,
              });
            }
            continue;
          }
          if (prop.type === 'Property' && !prop.computed) {
            const propName =
              prop.key?.type === 'Identifier'
                ? (prop.key.name as string)
                : prop.key?.type === 'Literal'
                  ? String(prop.key.value)
                  : null;
            if (propName && forbiddenProps.has(propName)) {
              context.report({
                node: prop as any,
                message: `Restyling design-system component <${compName}> via "${propName}" is forbidden. Expose a supported variant or prop in "${policy.designSystem.package}" instead.`,
              });
            }
          }
        }
      },
    };
  },
};
