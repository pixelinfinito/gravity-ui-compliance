import type { Rule } from 'eslint';
import { extractVarReferences } from '../../checks/colors.js';
import { getRuleSettings } from '../context.js';

type AnyNode = Record<string, any>;

function extractStaticString(node: AnyNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral' && (node.expressions?.length ?? 0) === 0) {
    return node.quasis?.[0]?.value?.cooked ?? null;
  }
  return null;
}

export const noUnknownTokensEslintRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Flag var(--...) references matching policy-listed Gravity package token prefixes when absent from the extracted registry.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { registry } = settings;

    const declaredSet = new Set(registry.allDeclaredCssVariables);
    const ownedPrefixes = registry.allOwnedTokenPrefixes;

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

    return {
      JSXAttribute(node: AnyNode) {
        if (node.name?.type !== 'JSXIdentifier' || node.name.name !== 'style') return;
        if (node.value?.type !== 'JSXExpressionContainer') return;
        const expr = node.value.expression;
        if (expr?.type !== 'ObjectExpression') return;
        for (const prop of expr.properties ?? []) {
          if (prop.type !== 'Property') continue;
          const strVal = extractStaticString(prop.value);
          if (strVal) checkValue(prop.value, strVal);
        }
      },
    };
  },
};
