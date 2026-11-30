import type { Rule } from 'eslint';
import {
  evaluateIntrinsicSelector,
  StaticAttributeLookup,
} from '../../policy/index.js';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
  isUnshadowedUndefined,
  resolveConstStringBinding,
  resolveObjectPropertyKey,
} from '../ast-helpers.js';
import {
  buildMessageWithGuidance,
  formatReplacementMessage,
  getRelativeFilePath,
  getRuleSettings,
  isAccessibilityExceptionFile,
  isInsideDesignSystem,
} from '../context.js';

type AnyNode = Record<string, any>;

function extractStaticJsxAttrValue(
  context: Rule.RuleContext,
  attrNode: AnyNode,
): StaticAttributeLookup {
  if (!attrNode.value) {
    return { status: 'present-static', value: true, mayBeOverriddenBySpread: false };
  }
  if (attrNode.value.type === 'Literal') {
    return { status: 'present-static', value: attrNode.value.value, mayBeOverriddenBySpread: false };
  }
  if (attrNode.value.type === 'JSXExpressionContainer') {
    const expr = attrNode.value.expression;
    if (expr.type === 'Literal') {
      return { status: 'present-static', value: expr.value, mayBeOverriddenBySpread: false };
    }
    if (isUnshadowedUndefined(context, expr)) {
      return { status: 'present-static', value: undefined, mayBeOverriddenBySpread: false };
    }
    const str = extractStaticStringExpression(expr, context);
    if (str !== null) {
      return { status: 'present-static', value: str, mayBeOverriddenBySpread: false };
    }
    return { status: 'unanalysable' };
  }
  return { status: 'unanalysable' };
}

function extractStaticObjectPropValue(
  context: Rule.RuleContext,
  propNode: AnyNode,
): StaticAttributeLookup {
  const val = propNode.value;
  if (!val) return { status: 'unanalysable' };
  if (val.type === 'Literal') {
    return { status: 'present-static', value: val.value, mayBeOverriddenBySpread: false };
  }
  if (isUnshadowedUndefined(context, val)) {
    return { status: 'present-static', value: undefined, mayBeOverriddenBySpread: false };
  }
  const str = extractStaticStringExpression(val, context);
  if (str !== null) {
    return { status: 'present-static', value: str, mayBeOverriddenBySpread: false };
  }
  return { status: 'unanalysable' };
}

export const noForbiddenIntrinsicElementsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Enforce policy-declared forbidden intrinsic HTML elements and attribute conditions across JSX and React.createElement.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy, registry, cwd } = settings;
    if (policy.forbiddenIntrinsicElements.length === 0) return {};

    const relPath = getRelativeFilePath(context, cwd);
    if (isInsideDesignSystem(relPath, policy)) {
      return {};
    }

    const inA11yException = isAccessibilityExceptionFile(relPath, policy);
    const allowedExceptionTags = new Set(
      policy.accessibilityException?.allowedIntrinsicElements ?? [],
    );

    const reactTracker = createReactFactoryTracker();

    function checkTag(
      node: AnyNode,
      tagName: string,
      hasOpaqueSpread: boolean,
      getAttr: (attrName: string) => StaticAttributeLookup,
    ): void {
      if (
        inA11yException &&
        (allowedExceptionTags.size === 0 || allowedExceptionTags.has(tagName))
      ) {
        return;
      }

      for (const entry of policy.forbiddenIntrinsicElements) {
        const res = evaluateIntrinsicSelector(entry.selector, tagName, hasOpaqueSpread, getAttr);
        if (res.unanalysable) {
          context.report({
            node: node as any,
            message: `Unanalysable construct on <${tagName}>: ${res.reason}`,
          });
          return;
        }
        if (res.matched) {
          const { text } = formatReplacementMessage(entry.replacement, policy, registry);
          const reasonPart = entry.reason ? ` (${entry.reason})` : '';
          context.report({
            node: node as any,
            message: buildMessageWithGuidance(
              `Forbidden intrinsic element <${tagName}> matches policy selector "${entry.selector.raw}"${reasonPart}.`,
              text,
            ),
          });
          return;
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

      JSXOpeningElement(node: AnyNode) {
        if (node.name?.type !== 'JSXIdentifier') return;
        const rawName = node.name.name as string;
        let tagName: string | null = null;
        if (/^[a-z]/.test(rawName)) {
          tagName = rawName;
        } else {
          const bound = resolveConstStringBinding(context, node.name, rawName);
          if (bound && /^[a-z][a-z0-9-]*$/.test(bound)) {
            tagName = bound;
          }
        }
        if (!tagName) return;

        // Track attribute status & spread override precedence in exact source order
        const attrs = new Map<string, StaticAttributeLookup>();
        let seenSpread = false;

        for (const attr of node.attributes ?? []) {
          if (attr.type === 'JSXSpreadAttribute') {
            seenSpread = true;
            for (const [k, existing] of attrs.entries()) {
              if (existing.status === 'present-static') {
                attrs.set(k, { ...existing, mayBeOverriddenBySpread: true });
              }
            }
          } else if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier') {
            attrs.set(attr.name.name as string, extractStaticJsxAttrValue(context, attr));
          }
        }

        checkTag(
          node,
          tagName,
          seenSpread,
          (attrName) => attrs.get(attrName) ?? { status: 'missing', mayBeSuppliedBySpread: seenSpread },
        );
      },

      CallExpression(node: AnyNode) {
        if (!reactTracker.isReactCreateElementCall(node, context)) return;
        const tagArg = node.arguments?.[0];
        if (!tagArg) return;

        let tagName: string | null = null;
        const staticTag = extractStaticStringExpression(tagArg);
        if (staticTag !== null) {
          tagName = staticTag;
        } else if (tagArg.type === 'Identifier') {
          const bound = resolveConstStringBinding(context, tagArg, tagArg.name as string);
          if (bound && /^[a-z][a-z0-9-]*$/.test(bound)) {
            tagName = bound;
          } else if (!/^[A-Z]/.test(tagArg.name as string)) {
            context.report({
              node: tagArg as any,
              message: `Unanalysable dynamic tag "${tagArg.name}" passed to createElement. Use a static component from "${policy.designSystem.package}" instead.`,
            });
            return;
          } else {
            return;
          }
        } else if (tagArg.type === 'MemberExpression') {
          if (
            !tagArg.computed &&
            tagArg.property?.type === 'Identifier' &&
            /^[A-Z]/.test(tagArg.property.name as string)
          ) {
            return;
          }
          context.report({
            node: tagArg as any,
            message: `Unanalysable dynamic tag passed to createElement. Use a static component from "${policy.designSystem.package}" instead.`,
          });
          return;
        } else {
          context.report({
            node: tagArg as any,
            message: `Unanalysable dynamic tag passed to createElement. Use a static component from "${policy.designSystem.package}" instead.`,
          });
          return;
        }

        if (!tagName || !/^[a-z]/.test(tagName)) return;

        const propsArg = node.arguments?.[1];
        const attrs = new Map<string, StaticAttributeLookup>();
        let seenSpread = false;

        if (propsArg && propsArg.type === 'ObjectExpression') {
          for (const prop of propsArg.properties ?? []) {
            if (prop.type === 'SpreadElement') {
              seenSpread = true;
              for (const [k, existing] of attrs.entries()) {
                if (existing.status === 'present-static') {
                  attrs.set(k, { ...existing, mayBeOverriddenBySpread: true });
                }
              }
            } else if (prop.type === 'Property') {
              const keyName = resolveObjectPropertyKey(context, prop);
              if (keyName) {
                attrs.set(keyName, extractStaticObjectPropValue(context, prop));
              } else {
                seenSpread = true;
                for (const [k, existing] of attrs.entries()) {
                  if (existing.status === 'present-static') {
                    attrs.set(k, { ...existing, mayBeOverriddenBySpread: true });
                  }
                }
              }
            }
          }
        } else if (
          propsArg &&
          !(propsArg.type === 'Literal' && propsArg.value === null) &&
          !isUnshadowedUndefined(context, propsArg)
        ) {
          seenSpread = true;
        }

        checkTag(
          node,
          tagName,
          seenSpread,
          (attrName) => attrs.get(attrName) ?? { status: 'missing', mayBeSuppliedBySpread: seenSpread },
        );
      },
    };
  },
};
