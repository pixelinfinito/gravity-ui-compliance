import stylelint from 'stylelint';

export const NO_RAW_STYLELINT_SUPPRESSIONS_RULE = 'gravity-compliance/no-raw-suppressions';

const STYLELINT_DISABLE_DIRECTIVE_RE = /^\s*(stylelint-disable(?:-next-line|-line)?)(?:\s|$)/;

const messages = stylelint.utils.ruleMessages(NO_RAW_STYLELINT_SUPPRESSIONS_RULE, {
  rejected: (directive: string) =>
    `Unauthorized raw suppression directive "${directive}". Fix the underlying stylesheet violation instead of disabling Stylelint inline.`,
});

const ruleFunction: stylelint.Rule = (primaryOption) => {
  return (root, result) => {
    if (!primaryOption) return;

    root.walkComments((comment) => {
      const match = STYLELINT_DISABLE_DIRECTIVE_RE.exec(comment.text);
      if (match && match[1]) {
        stylelint.utils.report({
          ruleName: NO_RAW_STYLELINT_SUPPRESSIONS_RULE,
          result,
          node: comment,
          message: messages.rejected(match[1]),
        });
      }
    });
  };
};

ruleFunction.ruleName = NO_RAW_STYLELINT_SUPPRESSIONS_RULE;
ruleFunction.messages = messages;
ruleFunction.meta = {
  url: 'https://github.com/pixelinfinito/gravity-ui-compliance#no-raw-suppressions',
  fixable: false,
};

export const noRawStylelintSuppressionsPlugin = stylelint.createPlugin(
  NO_RAW_STYLELINT_SUPPRESSIONS_RULE,
  ruleFunction,
);
