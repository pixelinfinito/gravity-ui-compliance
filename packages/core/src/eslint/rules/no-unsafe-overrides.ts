import type { Rule } from 'eslint';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
  resolveObjectPropertyKey,
} from '../ast-helpers.js';
import {
  getRelativeFilePath,
  getRuleSettings,
  isInsideDesignSystem,
} from '../context.js';

type AnyNode = Record<string, any>;

function normalizeClassToken(token: string): string {
  return token.startsWith('.') ? token.slice(1) : token;
}

export const noUnsafeOverridesEslintRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid policy-configured forbiddenClassPrefixes (and extracted Gravity internal class prefixes) on static className values in application code, while allowing configured allowedThemeRoots.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy, registry, cwd } = settings;

    const relPath = getRelativeFilePath(context, cwd);
    if (isInsideDesignSystem(relPath, policy)) {
      return {};
    }

    const forbiddenPrefixes = [
      ...new Set([
        ...policy.forbiddenClassPrefixes.map(normalizeClassToken),
        ...registry.allInternalClassPrefixes.map(normalizeClassToken),
      ]),
    ].sort();

    if (forbiddenPrefixes.length === 0) return {};

    const allowedThemeRoots = new Set(policy.allowedThemeRoots.map(normalizeClassToken));
    const reactTracker = createReactFactoryTracker();

    function checkClassString(reportNode: AnyNode, rawValue: string): void {
      const tokens = rawValue.split(/\s+/).filter(Boolean);
      for (const token of tokens) {
        if (allowedThemeRoots.has(token)) continue;
        const matchedPrefix = forbiddenPrefixes.find((prefix) => token.startsWith(prefix));
        if (matchedPrefix) {
          context.report({
            node: reportNode as any,
            message: `Class name "${token}" matches forbidden prefix "${matchedPrefix}*" and is not allowed in application code.`,
          });
        }
      }
    }

    /**
     * Checks static className expressions, including string literals, const string bindings,
     * static concatenations/templates, conditional/logical branches, and static token prefixes
     * inside dynamic template literals (e.g. `` `foo g-button_${size}` ``).
     */
    function checkClassExpression(expr: AnyNode | null | undefined, reportNode: AnyNode): void {
      if (!expr) return;
      if (expr.type === 'ParenthesizedExpression') {
        checkClassExpression(expr.expression, reportNode);
        return;
      }

      const staticVal = extractStaticStringExpression(expr, context);
      if (staticVal !== null) {
        checkClassString(reportNode, staticVal);
        return;
      }

      if (expr.type === 'ConditionalExpression') {
        checkClassExpression(expr.consequent, expr.consequent);
        checkClassExpression(expr.alternate, expr.alternate);
        return;
      }

      if (expr.type === 'LogicalExpression') {
        if (expr.operator === '&&') {
          checkClassExpression(expr.right, expr.right);
        } else {
          checkClassExpression(expr.left, expr.left);
          checkClassExpression(expr.right, expr.right);
        }
        return;
      }

      if (expr.type === 'TemplateLiteral') {
        const quasis: AnyNode[] = expr.quasis ?? [];
        const exprs: AnyNode[] = expr.expressions ?? [];
        for (let i = 0; i < quasis.length; i++) {
          const raw = String(quasis[i]?.value?.cooked ?? quasis[i]?.value?.raw ?? '');
          // A quasi after a dynamic expression starts mid-token unless it begins with whitespace.
          if (i === 0) {
            checkClassString(reportNode, raw);
          } else {
            const wsIdx = raw.search(/\s/);
            if (wsIdx !== -1) {
              checkClassString(reportNode, raw.slice(wsIdx));
            }
          }
          if (i < exprs.length) {
            // Check nested conditional/logical string branches inside `${cond ? 'g-foo' : ''}`
            // ONLY when the dynamic slot starts a new token (preceded by start or whitespace).
            const startsNewToken = raw.length === 0 ? i === 0 : /\s$/.test(raw);
            const slotExpr = exprs[i];
            if (startsNewToken && slotExpr) {
              checkClassExpression(slotExpr, slotExpr);
            }
          }
        }
      }
    }

    return {
      JSXAttribute(node: AnyNode) {
        if (
          node.name?.type !== 'JSXIdentifier' ||
          (node.name.name !== 'className' && node.name.name !== 'class')
        ) {
          return;
        }
        if (!node.value) return;
        if (node.value.type === 'Literal' && typeof node.value.value === 'string') {
          checkClassString(node.value, node.value.value);
        } else if (node.value.type === 'JSXExpressionContainer') {
          checkClassExpression(node.value.expression, node.value.expression);
        }
      },

      CallExpression(node: AnyNode) {
        if (!reactTracker.isReactCreateElementCall(node, context)) return;
        const propsArg = node.arguments?.[1];
        if (!propsArg || propsArg.type !== 'ObjectExpression') return;
        for (const prop of propsArg.properties ?? []) {
          if (prop.type !== 'Property') continue;
          const propName = resolveObjectPropertyKey(context, prop);
          if (propName === 'className' || propName === 'class') {
            checkClassExpression(prop.value, prop.value);
          }
        }
      },
    };
  },
};
