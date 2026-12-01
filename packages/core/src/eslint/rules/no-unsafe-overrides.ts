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

/**
 * HTML splits `class` attribute values strictly on ASCII whitespace (U+0009 TAB, U+000A LF,
 * U+000C FF, U+000D CR, U+0020 SPACE), NOT JavaScript `\s` (which includes NBSP `\u00a0`, etc.).
 */
const HTML_ASCII_WHITESPACE_SPLIT_RE = /[\t\n\f\r ]+/;
const HTML_ASCII_WHITESPACE_RE = /[\t\n\f\r ]/;
const HTML_ASCII_WHITESPACE_END_RE = /[\t\n\f\r ]$/;

function normalizeClassToken(token: string): string {
  return token.startsWith('.') ? token.slice(1) : token;
}

function unwrapExpression(node: AnyNode | null | undefined): AnyNode | null | undefined {
  let cur = node;
  while (
    cur &&
    (cur.type === 'ParenthesizedExpression' ||
      cur.type === 'TSAsExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'TSTypeAssertion')
  ) {
    cur = cur.expression;
  }
  return cur;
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
      const tokens = rawValue.split(HTML_ASCII_WHITESPACE_SPLIT_RE).filter(Boolean);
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
     * Checks static className expressions, including string literals, TypeScript expression
     * wrappers (`as const`, `satisfies`, `!`), const string bindings, static concatenations/templates,
     * conditional/logical branches, and static token prefixes inside dynamic template literals.
     */
    function checkClassExpression(rawExpr: AnyNode | null | undefined, reportNode: AnyNode): void {
      const expr = unwrapExpression(rawExpr);
      if (!expr) return;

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
          // A quasi after a dynamic expression starts mid-token unless it begins with ASCII whitespace.
          if (i === 0) {
            checkClassString(reportNode, raw);
          } else {
            const wsIdx = raw.search(HTML_ASCII_WHITESPACE_RE);
            if (wsIdx !== -1) {
              checkClassString(reportNode, raw.slice(wsIdx));
            }
          }
          if (i < exprs.length) {
            // Check nested conditional/logical string branches inside `${cond ? 'g-foo' : ''}`
            // ONLY when the dynamic slot starts a new token (preceded by start or ASCII whitespace).
            const startsNewToken = raw.length === 0 ? i === 0 : HTML_ASCII_WHITESPACE_END_RE.test(raw);
            const slotExpr = exprs[i];
            if (startsNewToken && slotExpr) {
              checkClassExpression(slotExpr, slotExpr);
            }
          }
        }
      }
    }

    /**
     * Inspects statically known `className` / `class` properties inside an inline object literal
     * (including nested inline spread objects).
     */
    function checkPropsObject(rawObj: AnyNode | null | undefined): void {
      const objNode = unwrapExpression(rawObj);
      if (!objNode || objNode.type !== 'ObjectExpression') return;
      for (const prop of objNode.properties ?? []) {
        if (prop.type === 'SpreadElement') {
          checkPropsObject(prop.argument);
          continue;
        }
        if (prop.type !== 'Property') continue;
        const propName = resolveObjectPropertyKey(context, prop);
        if (propName === 'className' || propName === 'class') {
          checkClassExpression(prop.value, prop.value);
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

      JSXSpreadAttribute(node: AnyNode) {
        checkPropsObject(node.argument);
      },

      CallExpression(node: AnyNode) {
        if (!reactTracker.isReactCreateElementCall(node, context)) return;
        checkPropsObject(node.arguments?.[1]);
      },
    };
  },
};
