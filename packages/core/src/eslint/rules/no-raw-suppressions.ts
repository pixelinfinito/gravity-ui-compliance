import type { Rule } from 'eslint';

const ESLINT_DISABLE_RE = /\beslint-(?:disable(?:-next-line|-line)?|enable)\b/;
const TS_SUPPRESSION_RE = /@ts-(?:ignore|expect-error|nocheck)\b/;

export const noRawSuppressionsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Unconditionally forbid raw eslint-disable* directives (blanket or rule-named) and @ts-ignore / @ts-expect-error / @ts-nocheck comments.',
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const text = comment.value;
          const eslintMatch = ESLINT_DISABLE_RE.exec(text);
          if (eslintMatch) {
            context.report({
              loc: comment.loc!,
              message: `Unauthorized raw suppression directive "${eslintMatch[0]}". Fix the underlying compliance or lint issue instead of disabling rules inline.`,
            });
            continue;
          }

          const tsMatch = TS_SUPPRESSION_RE.exec(text);
          if (tsMatch) {
            context.report({
              loc: comment.loc!,
              message: `Unauthorized TypeScript suppression comment "${tsMatch[0]}". Fix the underlying type error instead of suppressing TypeScript checks.`,
            });
          }
        }
      },
    };
  },
};
