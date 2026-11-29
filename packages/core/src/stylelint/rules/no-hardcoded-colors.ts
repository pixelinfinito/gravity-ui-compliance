import stylelint from 'stylelint';
import { detectForbiddenColorLiterals, suggestColorToken } from '../../checks/colors.js';
import type { ColorLiteralKind } from '../../policy/index.js';

export const NO_HARDCODED_COLORS_RULE = 'gravity-compliance/no-hardcoded-colors';

const messages = stylelint.utils.ruleMessages(NO_HARDCODED_COLORS_RULE, {
  rejected: (kind: string, value: string, suggestion: string) =>
    `Hardcoded ${kind} color literal "${value}" is forbidden by policy. Use ${suggestion} instead.`,
});

interface RuleOptions {
  forbiddenColorLiterals?: ColorLiteralKind[];
}

const ruleFunction: stylelint.Rule = (primaryOption, secondaryOptions?: RuleOptions) => {
  return (root, result) => {
    if (!primaryOption) return;
    const forbiddenKinds = secondaryOptions?.forbiddenColorLiterals ?? [];
    if (forbiddenKinds.length === 0) return;

    root.walkDecls((decl) => {
      const matches = detectForbiddenColorLiterals(decl.value, forbiddenKinds, decl.prop);
      for (const match of matches) {
        stylelint.utils.report({
          ruleName: NO_HARDCODED_COLORS_RULE,
          result,
          node: decl,
          word: match.value,
          message: messages.rejected(match.kind, match.value, suggestColorToken(decl.prop)),
        });
      }
    });
  };
};

ruleFunction.ruleName = NO_HARDCODED_COLORS_RULE;
ruleFunction.messages = messages;
ruleFunction.meta = {
  url: 'https://github.com/pixelinfinito/gravity-ui-compliance#no-hardcoded-colors',
  fixable: false,
};

export const noHardcodedColorsStylelintPlugin = stylelint.createPlugin(
  NO_HARDCODED_COLORS_RULE,
  ruleFunction,
);
