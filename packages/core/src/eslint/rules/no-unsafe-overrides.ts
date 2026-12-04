import type { Rule } from 'eslint';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
  isUnshadowedUndefined,
  resolveObjectPropertyKey,
  unwrapTsExpression,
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
    const forbiddenCustomPropertyPrefixes = policy.forbiddenCustomPropertyPrefixes ?? [];

    if (forbiddenPrefixes.length === 0 && forbiddenCustomPropertyPrefixes.length === 0) return {};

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
      const expr = unwrapTsExpression(rawExpr);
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
     * Checks inline JSX / React.createElement / React.cloneElement `style` objects for
     * custom-property declarations matching `policy.forbiddenCustomPropertyPrefixes` and
     * rejects unanalysable computed keys. Non-object expressions such as `style={layoutVar}`
     * on plain layout elements are allowed.
     */
    function checkStyleExpression(rawExpr: AnyNode | null | undefined): void {
      if (forbiddenCustomPropertyPrefixes.length === 0) return;
      const expr = unwrapTsExpression(rawExpr);
      if (!expr) return;

      if (expr.type === 'ConditionalExpression') {
        checkStyleExpression(expr.consequent);
        checkStyleExpression(expr.alternate);
        return;
      }

      if (expr.type === 'LogicalExpression') {
        if (expr.operator === '&&') {
          checkStyleExpression(expr.right);
        } else {
          checkStyleExpression(expr.left);
          checkStyleExpression(expr.right);
        }
        return;
      }

      if (expr.type !== 'ObjectExpression') return;

      for (const prop of expr.properties ?? []) {
        if (prop.type === 'SpreadElement') {
          checkStyleExpression(prop.argument);
          continue;
        }
        if (prop.type !== 'Property') continue;

        const propName = resolveObjectPropertyKey(context, prop);
        if (propName === null) {
          context.report({
            node: prop as any,
            message: `Unanalysable computed key in inline style object cannot be verified against forbiddenCustomPropertyPrefixes (${forbiddenCustomPropertyPrefixes.join(', ')}). Use static property names instead.`,
          });
          continue;
        }

        const matchedPrefix = forbiddenCustomPropertyPrefixes.find((prefix) =>
          propName.startsWith(prefix),
        );
        if (matchedPrefix) {
          context.report({
            node: prop as any,
            message: `Inline style custom property "${propName}" matches forbidden prefix "${matchedPrefix}*" and is not allowed in application code.`,
          });
        }
      }
    }

    interface PropsWriteState {
      classes: Map<string, Set<AnyNode>>;
      styles: Set<AnyNode>;
    }

    function createEmptyPropsState(): PropsWriteState {
      return {
        classes: new Map(),
        styles: new Set(),
      };
    }

    function clonePropsState(state: PropsWriteState): PropsWriteState {
      const classes = new Map<string, Set<AnyNode>>();
      for (const [k, v] of state.classes.entries()) {
        classes.set(k, new Set(v));
      }
      return {
        classes,
        styles: new Set(state.styles),
      };
    }

    function mergePropsStates(a: PropsWriteState, b: PropsWriteState): PropsWriteState {
      const merged = clonePropsState(a);
      for (const [k, vals] of b.classes.entries()) {
        let bucket = merged.classes.get(k);
        if (!bucket) {
          bucket = new Set();
          merged.classes.set(k, bucket);
        }
        for (const expr of vals) bucket.add(expr);
      }
      for (const expr of b.styles) merged.styles.add(expr);
      return merged;
    }

    function replaceState(target: PropsWriteState, next: PropsWriteState): void {
      target.classes = next.classes;
      target.styles = next.styles;
    }

    function staticTruthiness(rawNode: AnyNode | null | undefined): boolean | null {
      const node = unwrapTsExpression(rawNode);
      if (!node) return null;
      if (node.type === 'Literal') return Boolean(node.value);
      if (node.type === 'TemplateLiteral') {
        const quasis = (node.quasis ?? []) as AnyNode[];
        if ((node.expressions ?? []).length === 0) {
          return Boolean(quasis[0]?.value?.cooked ?? quasis[0]?.value?.raw ?? '');
        }
        if (quasis.some((q) => (q.value?.cooked ?? q.value?.raw ?? '').length > 0)) {
          return true;
        }
        return null;
      }
      if (
        node.type === 'ObjectExpression' ||
        node.type === 'ArrayExpression' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression' ||
        node.type === 'ClassExpression' ||
        node.type === 'JSXElement' ||
        node.type === 'JSXFragment'
      ) {
        return true;
      }
      if (node.type === 'Identifier' && isUnshadowedUndefined(context, node)) {
        return false;
      }
      if (node.type === 'UnaryExpression') {
        if (node.operator === '!') {
          const inner = staticTruthiness(node.argument);
          return inner === null ? null : !inner;
        }
        if (node.operator === 'void') return false;
      }
      return null;
    }

    function staticNullishness(rawNode: AnyNode | null | undefined): boolean | null {
      const node = unwrapTsExpression(rawNode);
      if (!node) return null;
      if (node.type === 'Literal') return node.value === null;
      if (node.type === 'Identifier' && isUnshadowedUndefined(context, node)) {
        return true;
      }
      if (node.type === 'UnaryExpression') {
        if (node.operator === 'void') return true;
        if (
          node.operator === '!' ||
          node.operator === 'typeof' ||
          node.operator === '+' ||
          node.operator === '-' ||
          node.operator === '~'
        ) {
          return false;
        }
      }
      if (
        node.type === 'ObjectExpression' ||
        node.type === 'ArrayExpression' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression' ||
        node.type === 'ClassExpression' ||
        node.type === 'JSXElement' ||
        node.type === 'JSXFragment' ||
        node.type === 'TemplateLiteral'
      ) {
        return false;
      }
      return null;
    }

    /**
     * Applies statically known `className` / `class` / `style` writes from an inline props
     * expression (including nested spreads and conditional/logical branches) in source order
     * so unconditional later writes overwrite all earlier branch outcomes.
     */
    function applyPropsObjectWrites(
      rawObj: AnyNode | null | undefined,
      state: PropsWriteState,
    ): void {
      const objNode = unwrapTsExpression(rawObj);
      if (!objNode) return;

      if (objNode.type === 'ConditionalExpression') {
        const testTruthy = staticTruthiness(objNode.test);
        if (testTruthy === true) {
          applyPropsObjectWrites(objNode.consequent, state);
          return;
        }
        if (testTruthy === false) {
          applyPropsObjectWrites(objNode.alternate, state);
          return;
        }
        const leftState = clonePropsState(state);
        const rightState = clonePropsState(state);
        applyPropsObjectWrites(objNode.consequent, leftState);
        applyPropsObjectWrites(objNode.alternate, rightState);
        replaceState(state, mergePropsStates(leftState, rightState));
        return;
      }

      if (objNode.type === 'LogicalExpression') {
        if (objNode.operator === '&&') {
          const leftTruthy = staticTruthiness(objNode.left);
          if (leftTruthy === false) return;
          if (leftTruthy === true) {
            applyPropsObjectWrites(objNode.right, state);
            return;
          }
          const truthyState = clonePropsState(state);
          applyPropsObjectWrites(objNode.right, truthyState);
          replaceState(state, mergePropsStates(state, truthyState));
        } else if (objNode.operator === '||') {
          const leftTruthy = staticTruthiness(objNode.left);
          if (leftTruthy === true) {
            applyPropsObjectWrites(objNode.left, state);
            return;
          }
          if (leftTruthy === false) {
            applyPropsObjectWrites(objNode.right, state);
            return;
          }
          const leftState = clonePropsState(state);
          const rightState = clonePropsState(state);
          applyPropsObjectWrites(objNode.left, leftState);
          applyPropsObjectWrites(objNode.right, rightState);
          replaceState(state, mergePropsStates(leftState, rightState));
        } else {
          const leftNullish = staticNullishness(objNode.left);
          if (leftNullish === false) {
            applyPropsObjectWrites(objNode.left, state);
            return;
          }
          if (leftNullish === true) {
            applyPropsObjectWrites(objNode.right, state);
            return;
          }
          const leftState = clonePropsState(state);
          const rightState = clonePropsState(state);
          applyPropsObjectWrites(objNode.left, leftState);
          applyPropsObjectWrites(objNode.right, rightState);
          replaceState(state, mergePropsStates(leftState, rightState));
        }
        return;
      }

      if (objNode.type !== 'ObjectExpression') return;

      for (const prop of objNode.properties ?? []) {
        if (prop.type === 'SpreadElement') {
          applyPropsObjectWrites(prop.argument, state);
          continue;
        }
        if (prop.type !== 'Property') continue;
        const propName = resolveObjectPropertyKey(context, prop);
        if (propName === 'className' || propName === 'class') {
          state.classes.set(propName, new Set([prop.value]));
        } else if (propName === 'style') {
          state.styles = new Set([prop.value]);
        }
      }
    }

    function reportPropsState(state: PropsWriteState): void {
      if (forbiddenPrefixes.length > 0) {
        const reportedClassExprs = new Set<AnyNode>();
        for (const exprSet of state.classes.values()) {
          for (const expr of exprSet) {
            if (reportedClassExprs.has(expr)) continue;
            reportedClassExprs.add(expr);
            checkClassExpression(expr, expr);
          }
        }
      }
      for (const expr of state.styles) {
        checkStyleExpression(expr);
      }
    }

    return {
      JSXOpeningElement(node: AnyNode) {
        const state = createEmptyPropsState();
        for (const attr of node.attributes ?? []) {
          if (attr.type === 'JSXSpreadAttribute') {
            applyPropsObjectWrites(attr.argument, state);
          } else if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier') {
            const attrName = attr.name.name as string;
            if (attrName === 'className' || attrName === 'class') {
              if (!attr.value) {
                state.classes.delete(attrName);
              } else if (attr.value.type === 'Literal' && typeof attr.value.value === 'string') {
                state.classes.set(attrName, new Set([attr.value]));
              } else if (attr.value.type === 'JSXExpressionContainer') {
                state.classes.set(attrName, new Set([attr.value.expression]));
              } else {
                state.classes.delete(attrName);
              }
            } else if (attrName === 'style') {
              if (attr.value?.type === 'JSXExpressionContainer') {
                state.styles = new Set([attr.value.expression]);
              } else {
                state.styles = new Set();
              }
            }
          }
        }
        reportPropsState(state);
      },

      CallExpression(node: AnyNode) {
        if (
          !reactTracker.isReactCreateElementCall(node, context) &&
          !reactTracker.isReactCloneElementCall(node, context)
        ) {
          return;
        }
        const state = createEmptyPropsState();
        applyPropsObjectWrites(node.arguments?.[1], state);
        reportPropsState(state);
      },
    };
  },
};
