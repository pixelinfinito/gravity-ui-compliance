import type { Rule } from 'eslint';
import {
  createReactFactoryTracker,
  extractStaticStringExpression,
  isUnshadowedUndefined,
  resolveConstStringBinding,
  resolveObjectPropertyKey,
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

/** True when every name matched by `forbidden` is also matched by some pattern in `allowed`. */
function patternCoveredBy(forbidden: string, allowed: string[]): boolean {
  const forbiddenPrefix = forbidden.endsWith('*') ? forbidden.slice(0, -1) : null;
  for (const pat of allowed) {
    if (pat.endsWith('*')) {
      const prefix = pat.slice(0, -1);
      if ((forbiddenPrefix ?? forbidden).startsWith(prefix)) return true;
    } else if (forbiddenPrefix === null && forbidden === pat) {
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
    if (isInsideDesignSystem(relPath, policy) && !policy.designSystem.enforceIntrinsicProps) {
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

    function reportForbidden(node: AnyNode, propName: string, tagName: string): void {
      context.report({
        node: node as any,
        message: `Forbidden intrinsic prop "${propName}" on <${tagName}>. Interactive and accessible primitives must come from "${policy.designSystem.package}".`,
      });
    }

    /**
     * The exception exempts every forbidden prop when it lists no subset, or when its allowed
     * patterns cover the whole forbidden set; only then can an opaque member never violate.
     */
    const exemptsAll =
      inA11yException &&
      (allowedExceptionProps.length === 0 ||
        policy.forbiddenIntrinsicProps.every((p) => patternCoveredBy(p, allowedExceptionProps)));
    function exceptionExemptsAll(): boolean {
      return exemptsAll;
    }

    /**
     * Checks an object's statically known keys; opaque members (non-static computed keys,
     * nested spreads, non-object values) are reported unless the exception exempts every prop.
     */
    function checkPropsObject(
      objNode: AnyNode,
      tagName: string,
      opaqueMessage: string,
    ): void {
      if (objNode?.type !== 'ObjectExpression') {
        if (!exceptionExemptsAll()) {
          context.report({ node: objNode as any, message: opaqueMessage });
        }
        return;
      }
      for (const prop of objNode.properties ?? []) {
        if (prop.type === 'SpreadElement') {
          checkPropsObject(prop.argument, tagName, opaqueMessage);
          continue;
        }
        if (prop.type !== 'Property') continue;
        const propName = resolveObjectPropertyKey(context, prop);
        if (propName === null) {
          if (!exceptionExemptsAll()) {
            context.report({ node: prop as any, message: opaqueMessage });
          }
          continue;
        }
        if (matchesPropPattern(propName, policy.forbiddenIntrinsicProps) && !isExempted(propName)) {
          reportForbidden(prop, propName, tagName);
        }
      }
    }

    return {
      JSXOpeningElement(node: AnyNode) {
        if (node.name?.type !== 'JSXIdentifier') return;
        const rawName = node.name.name as string;
        const tagName = /^[a-z]/.test(rawName)
          ? rawName
          : resolveConstStringBinding(context, node.name, rawName);
        if (!tagName || !/^[a-z]/.test(tagName)) return;

        for (const attr of node.attributes ?? []) {
          if (attr.type === 'JSXSpreadAttribute') {
            checkPropsObject(
              attr.argument,
              tagName,
              `Unanalysable spread props on intrinsic <${tagName}> bypass forbidden intrinsic prop checks (${policy.forbiddenIntrinsicProps.join(', ')}). Use a component from "${policy.designSystem.package}" instead.`,
            );
            continue;
          }

          if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier') {
            const propName = attr.name.name as string;
            if (matchesPropPattern(propName, policy.forbiddenIntrinsicProps) && !isExempted(propName)) {
              reportForbidden(attr, propName, tagName);
            }
          }
        }
      },

      CallExpression(node: AnyNode) {
        if (!reactTracker.isReactCreateElementCall(node, context)) return;
        const tagArg = node.arguments?.[0];
        if (!tagArg) return;
        let tagName = extractStaticStringExpression(tagArg, context);
        if (tagName === null && tagArg.type === 'Identifier') {
          tagName = resolveConstStringBinding(context, tagArg, tagArg.name as string);
        }
        if (!tagName || !/^[a-z]/.test(tagName)) return;

        const propsArg = node.arguments?.[1];
        if (!propsArg) return;
        if (propsArg.type === 'Literal' && propsArg.value === null) return;
        if (isUnshadowedUndefined(context, propsArg)) return;

        checkPropsObject(
          propsArg,
          tagName,
          `Unanalysable props on createElement("${tagName}") bypass forbidden intrinsic prop checks. Use a component from "${policy.designSystem.package}" instead.`,
        );
      },
    };
  },
};
