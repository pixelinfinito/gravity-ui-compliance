import type { Rule } from 'eslint';
import { detectForbiddenColorLiterals, suggestColorToken } from '../../checks/colors.js';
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

export const noHardcodedColorsEslintRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Flag policy-configured hardcoded color literals in inline JSX styles and suggest semantic Gravity tokens without auto-fixing.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy } = settings;
    if (policy.forbiddenColorLiterals.length === 0) return {};

    function checkStyleObject(objNode: AnyNode): void {
      if (objNode?.type !== 'ObjectExpression') return;
      for (const prop of objNode.properties ?? []) {
        if (prop.type !== 'Property') continue;
        const propName =
          prop.key?.type === 'Identifier'
            ? (prop.key.name as string)
            : prop.key?.type === 'Literal'
              ? String(prop.key.value)
              : undefined;
        const strVal = extractStaticString(prop.value);
        if (!strVal) continue;

        const matches = detectForbiddenColorLiterals(strVal, policy.forbiddenColorLiterals);
        for (const match of matches) {
          context.report({
            node: prop.value as any,
            message: `Hardcoded ${match.kind} color literal "${match.value}" is forbidden by policy. Use ${suggestColorToken(propName)} instead.`,
          });
        }
      }
    }

    return {
      JSXAttribute(node: AnyNode) {
        if (node.name?.type !== 'JSXIdentifier' || node.name.name !== 'style') return;
        if (node.value?.type === 'JSXExpressionContainer') {
          checkStyleObject(node.value.expression);
        }
      },
    };
  },
};
