import type { Rule } from 'eslint';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
  resolveConstStringBinding,
} from '../ast-helpers.js';
import {
  getRelativeFilePath,
  getRuleSettings,
  isAccessibilityExceptionFile,
  isInsideDesignSystem,
} from '../context.js';

type AnyNode = Record<string, any>;

function matchesPropPattern(propName: string, patterns: string[]): boolean {
  for (const pat of patterns) {
    if (pat.endsWith('*')) {
      const prefix = pat.slice(0, -1);
      if (propName.startsWith(prefix)) return true;
    } else if (propName === pat) {
      return true;
    }
  }
  return false;
}

export const noForbiddenIntrinsicPropsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid policy-declared interactive/accessibility intrinsic props on raw HTML elements outside the single configured accessibility-exception path.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy, cwd } = settings;
    if (policy.forbiddenIntrinsicProps.length === 0) return {};

    const relPath = getRelativeFilePath(context, cwd);
    if (isInsideDesignSystem(relPath, policy)) {
      return {};
    }

    const inA11yException = isAccessibilityExceptionFile(relPath, policy);
    const allowedExceptionProps = policy.accessibilityException?.allowedIntrinsicProps ?? [];
    const reactTracker = createReactFactoryTracker();

    function isExempted(propName: string): boolean {
      if (!inA11yException) return false;
      if (allowedExceptionProps.length === 0) return true;
      return matchesPropPattern(propName, allowedExceptionProps);
    }

    return {
      ImportDeclaration(node: AnyNode) {
        reactTracker.onImportDeclaration(node);
      },

      VariableDeclarator(node: AnyNode) {
        reactTracker.onVariableDeclarator(node);
      },

      JSXOpeningElement(node: AnyNode) {
        if (node.name?.type !== 'JSXIdentifier') return;
        const rawName = node.name.name as string;
        const tagName = /^[a-z]/.test(rawName)
          ? rawName
          : resolveConstStringBinding(context, node.name, rawName);
        if (!tagName || !/^[a-z]/.test(tagName)) return;

        for (const attr of node.attributes ?? []) {
          if (attr.type === 'JSXSpreadAttribute') {
            if (!inA11yException) {
              context.report({
                node: attr as any,
                message: `Unanalysable spread props on intrinsic <${tagName}> bypass forbidden intrinsic prop checks (${policy.forbiddenIntrinsicProps.join(', ')}). Use a component from "${policy.designSystem.package}" instead.`,
              });
            }
            continue;
          }

          if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier') {
            const propName = attr.name.name as string;
            if (matchesPropPattern(propName, policy.forbiddenIntrinsicProps) && !isExempted(propName)) {
              context.report({
                node: attr as any,
                message: `Forbidden intrinsic prop "${propName}" on <${tagName}>. Interactive and accessible primitives must come from "${policy.designSystem.package}".`,
              });
            }
          }
        }
      },

      CallExpression(node: AnyNode) {
        if (!reactTracker.isReactCreateElementCall(node, context)) return;
        const tagArg = node.arguments?.[0];
        if (!tagArg) return;
        let tagName = extractStaticStringExpression(tagArg);
        if (tagName === null && tagArg.type === 'Identifier') {
          tagName = resolveConstStringBinding(context, tagArg, tagArg.name as string);
        }
        if (!tagName || !/^[a-z]/.test(tagName)) return;

        const propsArg = node.arguments?.[1];
        if (!propsArg) return;
        if (propsArg.type === 'Literal' && propsArg.value === null) return;
        if (propsArg.type === 'Identifier' && propsArg.name === 'undefined') return;

        if (propsArg.type !== 'ObjectExpression') {
          if (!inA11yException) {
            context.report({
              node: propsArg as any,
              message: `Unanalysable props object on createElement("${tagName}") bypasses forbidden intrinsic prop checks. Use a component from "${policy.designSystem.package}" instead.`,
            });
          }
          return;
        }

        for (const prop of propsArg.properties ?? []) {
          if (prop.type === 'SpreadElement') {
            if (!inA11yException) {
              context.report({
                node: prop as any,
                message: `Unanalysable spread props on createElement("${tagName}") bypass forbidden intrinsic prop checks.`,
              });
            }
            continue;
          }
          if (prop.type === 'Property' && prop.computed) {
            const staticKey = extractStaticStringExpression(prop.key);
            if (staticKey === null) {
              if (!inA11yException) {
                context.report({
                  node: prop as any,
                  message: `Unanalysable computed property key on createElement("${tagName}") bypasses forbidden intrinsic prop checks.`,
                });
              }
            } else if (
              matchesPropPattern(staticKey, policy.forbiddenIntrinsicProps) &&
              !isExempted(staticKey)
            ) {
              context.report({
                node: prop as any,
                message: `Forbidden intrinsic prop "${staticKey}" on <${tagName}>. Interactive and accessible primitives must come from "${policy.designSystem.package}".`,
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
            if (
              propName &&
              matchesPropPattern(propName, policy.forbiddenIntrinsicProps) &&
              !isExempted(propName)
            ) {
              context.report({
                node: prop as any,
                message: `Forbidden intrinsic prop "${propName}" on <${tagName}>. Interactive and accessible primitives must come from "${policy.designSystem.package}".`,
              });
            }
          }
        }
      },
    };
  },
};
