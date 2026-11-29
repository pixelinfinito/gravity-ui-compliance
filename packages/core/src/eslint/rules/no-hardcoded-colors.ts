import type { Rule } from 'eslint';
import { detectForbiddenColorLiterals, suggestColorToken } from '../../checks/colors.js';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
} from '../ast-helpers.js';
import { getRuleSettings } from '../context.js';

type AnyNode = Record<string, any>;

export const noHardcodedColorsEslintRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Flag policy-configured hardcoded color literals in inline JSX and React.createElement styles and suggest semantic Gravity tokens without auto-fixing.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy } = settings;
    if (policy.forbiddenColorLiterals.length === 0) return {};

    const reactTracker = createReactFactoryTracker();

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
        const strVal = extractStaticStringExpression(prop.value);
        if (!strVal) continue;

        const matches = detectForbiddenColorLiterals(
          strVal,
          policy.forbiddenColorLiterals,
          propName,
        );
        for (const match of matches) {
          context.report({
            node: prop.value as any,
            message: `Hardcoded ${match.kind} color literal "${match.value}" is forbidden by policy. Use ${suggestColorToken(propName)} instead.`,
          });
        }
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
        if (node.value?.type === 'JSXExpressionContainer') {
          checkStyleObject(node.value.expression);
        }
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
