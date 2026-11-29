import type { Rule } from 'eslint';
import { extractVarReferences } from '../../checks/colors.js';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
} from '../ast-helpers.js';
import { getRuleSettings } from '../context.js';

type AnyNode = Record<string, any>;

export const noUnknownTokensEslintRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Flag var(--...) references matching policy-listed Gravity package token prefixes when absent from the extracted registry across JSX and React.createElement inline styles.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { registry } = settings;

    const declaredSet = new Set(registry.allDeclaredCssVariables);
    const ownedPrefixes = registry.allOwnedTokenPrefixes;
    const reactTracker = createReactFactoryTracker();

    function checkValue(node: AnyNode, strVal: string): void {
      const refs = extractVarReferences(strVal);
      for (const token of refs) {
        if (token.startsWith('--_')) {
          context.report({
            node: node as any,
            message: `Internal calculation CSS variable "${token}" is private to Gravity UI and cannot be referenced in application code.`,
          });
          continue;
        }
        const owned = ownedPrefixes.some((p) => token.startsWith(p));
        if (owned && !declaredSet.has(token)) {
          context.report({
            node: node as any,
            message: `Unknown Gravity CSS token "${token}". It does not exist in the policy-scoped Gravity package registry.`,
          });
        }
      }
    }

    function checkStyleObject(objNode: AnyNode): void {
      if (objNode?.type !== 'ObjectExpression') return;
      for (const prop of objNode.properties ?? []) {
        if (prop.type !== 'Property') continue;
        const strVal = extractStaticStringExpression(prop.value);
        if (strVal) checkValue(prop.value, strVal);
      }
    }

    return {
      ImportDeclaration(node: AnyNode) {
        reactTracker.onImportDeclaration(node);
      },

      VariableDeclarator(node: AnyNode) {
        reactTracker.onVariableDeclarator(node);
      },

      JSXAttribute(node: AnyNode) {
        if (node.name?.type !== 'JSXIdentifier' || node.name.name !== 'style') return;
        if (node.value?.type !== 'JSXExpressionContainer') return;
        checkStyleObject(node.value.expression);
      },

      CallExpression(node: AnyNode) {
        if (!reactTracker.isReactCreateElementCall(node, context)) return;
        const propsArg = node.arguments?.[1];
        if (!propsArg || propsArg.type !== 'ObjectExpression') return;
        for (const prop of propsArg.properties ?? []) {
          if (prop.type !== 'Property' || prop.computed) continue;
          const keyName =
            prop.key?.type === 'Identifier'
              ? (prop.key.name as string)
              : prop.key?.type === 'Literal'
                ? String(prop.key.value)
                : null;
          if (keyName === 'style') {
            checkStyleObject(prop.value);
          }
        }
      },
    };
  },
};
