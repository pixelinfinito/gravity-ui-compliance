import stylelint from 'stylelint';
import { extractVarReferences } from '../../checks/colors.js';

export const NO_UNKNOWN_TOKENS_RULE = 'gravity-compliance/no-unknown-tokens';

const messages = stylelint.utils.ruleMessages(NO_UNKNOWN_TOKENS_RULE, {
  unknown: (token: string) =>
    `Unknown Gravity CSS token "${token}". It does not exist in the policy-scoped Gravity package registry.`,
  internal: (token: string) =>
    `Internal calculation CSS variable "${token}" is private to Gravity UI and cannot be referenced.`,
});

interface RuleOptions {
  declaredCssVariables?: string[];
  ownedTokenPrefixes?: string[];
}

const ruleFunction: stylelint.Rule = (primaryOption, secondaryOptions?: RuleOptions) => {
  return (root, result) => {
    if (!primaryOption) return;
    const declaredSet = new Set(secondaryOptions?.declaredCssVariables ?? []);
    const ownedPrefixes = secondaryOptions?.ownedTokenPrefixes ?? [];

    root.walkDecls((decl) => {
      const refs = extractVarReferences(decl.value);
      for (const token of refs) {
        if (token.startsWith('--_')) {
          stylelint.utils.report({
            ruleName: NO_UNKNOWN_TOKENS_RULE,
            result,
            node: decl,
            word: token,
            message: messages.internal(token),
          });
          continue;
        }
        const owned = ownedPrefixes.some((prefix) => token.startsWith(prefix));
        if (owned && !declaredSet.has(token)) {
          stylelint.utils.report({
            ruleName: NO_UNKNOWN_TOKENS_RULE,
            result,
            node: decl,
            word: token,
            message: messages.unknown(token),
          });
        }
      }
    });
  };
};

ruleFunction.ruleName = NO_UNKNOWN_TOKENS_RULE;
ruleFunction.messages = messages;
ruleFunction.meta = {
  url: 'https://github.com/pixelinfinito/gravity-ui-compliance#no-unknown-tokens',
  fixable: false,
};

export const noUnknownTokensStylelintPlugin = stylelint.createPlugin(
  NO_UNKNOWN_TOKENS_RULE,
  ruleFunction,
);
