import type { Rule } from 'eslint';
import {
  evaluateIntrinsicSelector,
  StaticAttributeLookup,
} from '../../policy/index.js';
import {
  buildMessageWithGuidance,
  formatReplacementMessage,
  getRelativeFilePath,
  getRuleSettings,
  isAccessibilityExceptionFile,
  isInsideDesignSystem,
} from '../context.js';

type AnyNode = Record<string, any>;

function extractStaticJsxAttrValue(attrNode: AnyNode): StaticAttributeLookup {
  if (!attrNode.value) {
    return { status: 'present-static', value: true };
  }
  if (attrNode.value.type === 'Literal') {
    return { status: 'present-static', value: attrNode.value.value };
  }
  if (attrNode.value.type === 'JSXExpressionContainer') {
    const expr = attrNode.value.expression;
    if (expr.type === 'Literal') {
      return { status: 'present-static', value: expr.value };
    }
    if (expr.type === 'TemplateLiteral' && (expr.expressions?.length ?? 0) === 0) {
      return { status: 'present-static', value: expr.quasis?.[0]?.value?.cooked ?? '' };
    }
    return { status: 'unanalysable' };
  }
  return { status: 'unanalysable' };
}

function extractStaticObjectPropValue(propNode: AnyNode): StaticAttributeLookup {
  const val = propNode.value;
  if (!val) return { status: 'unanalysable' };
  if (val.type === 'Literal') {
    return { status: 'present-static', value: val.value };
  }
  if (val.type === 'TemplateLiteral' && (val.expressions?.length ?? 0) === 0) {
    return { status: 'present-static', value: val.quasis?.[0]?.value?.cooked ?? '' };
  }
  return { status: 'unanalysable' };
}

function isCreateElementCall(node: AnyNode): boolean {
  if (node.callee?.type === 'Identifier' && node.callee.name === 'createElement') {
    return true;
  }
  if (
    node.callee?.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.property?.type === 'Identifier' &&
    node.callee.property.name === 'createElement'
  ) {
    return true;
  }
  return false;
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

    const stringTagBindings = new Map<string, string>();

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
      VariableDeclarator(node: AnyNode) {
        if (
          node.id?.type === 'Identifier' &&
          node.init?.type === 'Literal' &&
          typeof node.init.value === 'string' &&
          /^[a-z][a-z0-9-]*$/.test(node.init.value)
        ) {
          stringTagBindings.set(node.id.name as string, node.init.value as string);
        }
      },

      JSXOpeningElement(node: AnyNode) {
        if (node.name?.type !== 'JSXIdentifier') return;
        const rawName = node.name.name as string;
        const tagName = /^[a-z]/.test(rawName) ? rawName : stringTagBindings.get(rawName);
        if (!tagName) return;

        const attrs = new Map<string, StaticAttributeLookup>();
        let hasOpaqueSpread = false;

        for (const attr of node.attributes ?? []) {
          if (attr.type === 'JSXSpreadAttribute') {
            hasOpaqueSpread = true;
          } else if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier') {
            attrs.set(attr.name.name as string, extractStaticJsxAttrValue(attr));
          }
        }

        checkTag(node, tagName, hasOpaqueSpread, (attrName) => attrs.get(attrName) ?? { status: 'missing' });
      },

      CallExpression(node: AnyNode) {
        if (!isCreateElementCall(node)) return;
        const tagArg = node.arguments?.[0];
        if (!tagArg) return;

        let tagName: string | null = null;
        if (tagArg.type === 'Literal' && typeof tagArg.value === 'string') {
          tagName = tagArg.value;
        } else if (tagArg.type === 'TemplateLiteral' && (tagArg.expressions?.length ?? 0) === 0) {
          tagName = tagArg.quasis?.[0]?.value?.cooked ?? '';
        } else if (tagArg.type === 'Identifier') {
          const bound = stringTagBindings.get(tagArg.name as string);
          if (bound) {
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
          // Allow React component namespace member expressions like UI.Button (PascalCase property)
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
        let hasOpaqueSpread = false;

        if (propsArg && propsArg.type === 'ObjectExpression') {
          for (const prop of propsArg.properties ?? []) {
            if (prop.type === 'SpreadElement') {
              hasOpaqueSpread = true;
            } else if (prop.type === 'Property' && !prop.computed) {
              const keyName =
                prop.key?.type === 'Identifier'
                  ? (prop.key.name as string)
                  : prop.key?.type === 'Literal'
                    ? String(prop.key.value)
                    : null;
              if (keyName) {
                attrs.set(keyName, extractStaticObjectPropValue(prop));
              }
            } else if (prop.type === 'Property' && prop.computed) {
              hasOpaqueSpread = true;
            }
          }
        } else if (
          propsArg &&
          !(propsArg.type === 'Literal' && propsArg.value === null) &&
          !(propsArg.type === 'Identifier' && propsArg.name === 'undefined')
        ) {
          hasOpaqueSpread = true;
        }

        checkTag(node, tagName, hasOpaqueSpread, (attrName) => attrs.get(attrName) ?? { status: 'missing' });
      },
    };
  },
};
