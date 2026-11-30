import type { Rule } from 'eslint';

/**
 * Matches ESLint suppression directives ONLY in directive position (start of comment body),
 * and excludes `eslint-enable` (which restores checking rather than suppressing it).
 */
const ESLINT_DISABLE_DIRECTIVE_RE = /^\s*(eslint-disable(?:-next-line|-line)?)(?:\s|$)/;

/**
 * Matches TypeScript suppression directives in directive position (leading whitespace, optional
 * extra slashes, or start of a block comment line).
 * - `@ts-ignore` / `@ts-expect-error` are comment directives that TypeScript prefix-matches, so no
 *   particular suffix is required (`@ts-ignore: why`, `@ts-ignore.` both apply).
 * - `@ts-nocheck` is a file-level pragma whose name must end at whitespace or end of comment, so
 *   `@ts-nochecked` is not a suppression.
 */
const TS_SUPPRESSION_DIRECTIVE_RE =
  /(?:^|\n)\s*(?:\/+\s*|\*\s*)?(@ts-(?:ignore|expect-error)|@ts-nocheck(?=\s|$))/;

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

          const eslintMatch = ESLINT_DISABLE_DIRECTIVE_RE.exec(text);
          if (eslintMatch && eslintMatch[1]) {
            context.report({
              loc: comment.loc!,
              message: `Unauthorized raw suppression directive "${eslintMatch[1]}". Fix the underlying compliance or lint issue instead of disabling rules inline.`,
            });
            continue;
          }

          const tsMatch = TS_SUPPRESSION_DIRECTIVE_RE.exec(text);
          if (tsMatch && tsMatch[1]) {
            context.report({
              loc: comment.loc!,
              message: `Unauthorized TypeScript suppression comment "${tsMatch[1]}". Fix the underlying type error instead of suppressing TypeScript checks.`,
            });
          }
        }
      },
    };
  },
};
