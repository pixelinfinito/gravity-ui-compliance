import selectorParser from 'postcss-selector-parser';
import stylelint from 'stylelint';

export const NO_UNSAFE_OVERRIDES_RULE = 'gravity-compliance/no-unsafe-overrides';

const messages = stylelint.utils.ruleMessages(NO_UNSAFE_OVERRIDES_RULE, {
  forbiddenClass: (className: string, prefix: string) =>
    `Selector targeting forbidden Gravity internal class ".${className}" (matches prefix ".${prefix}*") is not allowed in application styles.`,
  forbiddenAttr: (selectorText: string, prefix: string) =>
    `Attribute selector "${selectorText}" targeting forbidden Gravity class prefix ".${prefix}*" is not allowed in application styles.`,
  unanalysableSelector: (selectorText: string) =>
    `Unanalysable CSS selector "${selectorText}" cannot be verified against forbidden class prefixes.`,
});

interface RuleOptions {
  forbiddenClassPrefixes?: string[];
  allowedThemeRoots?: string[];
}

function normalizeClassToken(token: string): string {
  return token.startsWith('.') ? token.slice(1) : token;
}

const ruleFunction: stylelint.Rule = (primaryOption, secondaryOptions?: RuleOptions) => {
  return (root, result) => {
    if (!primaryOption) return;
    const forbiddenPrefixes = (secondaryOptions?.forbiddenClassPrefixes ?? []).map(
      normalizeClassToken,
    );
    if (forbiddenPrefixes.length === 0) return;

    const allowedThemeRoots = new Set(
      (secondaryOptions?.allowedThemeRoots ?? []).map(normalizeClassToken),
    );

    const processor = selectorParser();

    root.walkRules((ruleNode) => {
      let ast: selectorParser.Root;
      try {
        ast = processor.astSync(ruleNode.selector);
      } catch {
        stylelint.utils.report({
          ruleName: NO_UNSAFE_OVERRIDES_RULE,
          result,
          node: ruleNode,
          message: messages.unanalysableSelector(ruleNode.selector),
        });
        return;
      }

      ast.walkClasses((clsNode) => {
        const clsName = clsNode.value;
        if (allowedThemeRoots.has(clsName)) return;
        const matchedPrefix = forbiddenPrefixes.find((prefix) => clsName.startsWith(prefix));
        if (matchedPrefix) {
          stylelint.utils.report({
            ruleName: NO_UNSAFE_OVERRIDES_RULE,
            result,
            node: ruleNode,
            word: `.${clsName}`,
            message: messages.forbiddenClass(clsName, matchedPrefix),
          });
        }
      });

      ast.walkAttributes((attrNode) => {
        if (attrNode.attribute.toLowerCase() !== 'class') return;
        const rawVal = attrNode.value ?? '';
        const unquoted = rawVal.replace(/^['"]|['"]$/g, '');
        if (!unquoted) return;
        if (allowedThemeRoots.has(unquoted)) return;

        const matchedPrefix = forbiddenPrefixes.find(
          (prefix) =>
            unquoted.startsWith(prefix) ||
            unquoted.includes(` ${prefix}`) ||
            unquoted.includes(`.${prefix}`) ||
            (attrNode.operator === '|=' && `${unquoted}-` === prefix),
        );
        if (matchedPrefix) {
          stylelint.utils.report({
            ruleName: NO_UNSAFE_OVERRIDES_RULE,
            result,
            node: ruleNode,
            word: attrNode.toString(),
            message: messages.forbiddenAttr(attrNode.toString(), matchedPrefix),
          });
        }
      });
    });
  };
};

ruleFunction.ruleName = NO_UNSAFE_OVERRIDES_RULE;
ruleFunction.messages = messages;
ruleFunction.meta = {
  url: 'https://github.com/pixelinfinito/gravity-ui-compliance#no-unsafe-overrides',
  fixable: false,
};

export const noUnsafeOverridesStylelintPlugin = stylelint.createPlugin(
  NO_UNSAFE_OVERRIDES_RULE,
  ruleFunction,
);
