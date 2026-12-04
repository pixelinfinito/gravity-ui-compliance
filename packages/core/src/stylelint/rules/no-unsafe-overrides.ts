import path from 'node:path';
import type { AtRule, Rule } from 'postcss';
import selectorParser from 'postcss-selector-parser';
import stylelint from 'stylelint';

export const NO_UNSAFE_OVERRIDES_RULE = 'gravity-compliance/no-unsafe-overrides';

const messages = stylelint.utils.ruleMessages(NO_UNSAFE_OVERRIDES_RULE, {
  forbiddenClass: (className: string, prefix: string) =>
    `Selector targeting forbidden Gravity internal class ".${className}" (matches prefix ".${prefix}*") is not allowed in application styles.`,
  forbiddenAttr: (selectorText: string, prefix: string) =>
    `Attribute selector "${selectorText}" targeting forbidden Gravity class prefix ".${prefix}*" is not allowed in application styles.`,
  forbiddenCustomProperty: (propName: string, prefix: string) =>
    `Declaring CSS custom property "${propName}" (matches forbidden prefix "${prefix}*") is not allowed in application styles.`,
  unanalysableCustomProperty: (propName: string) =>
    `Unanalysable CSS custom property "${propName}" cannot be verified against forbidden custom-property prefixes.`,
  forbiddenTypeSelector: (tagName: string) =>
    `CSS type selector "${tagName}" is forbidden by policy.forbiddenCssTypeSelectors in application styles.`,
  unanalysableSelector: (selectorText: string) =>
    `Unanalysable CSS selector "${selectorText}" cannot be verified against policy selector restrictions.`,
});

interface RuleOptions {
  forbiddenClassPrefixes?: string[];
  allowedThemeRoots?: string[];
  forbiddenCustomPropertyPrefixes?: string[];
  forbiddenCssTypeSelectors?: string[];
  designSystemPath?: string;
  cwd?: string;
}

const SELECTOR_ARGUMENT_PSEUDOS = new Set([
  ':is',
  ':where',
  ':has',
  ':not',
  ':matches',
  ':-webkit-any',
  ':-moz-any',
  ':any',
  ':host',
  ':host-context',
  '::slotted',
  '::cue',
  ':cue',
  '::cue-region',
  ':global',
  ':local',
]);

const NTH_OF_SELECTOR_PSEUDOS = new Set([':nth-child', ':nth-last-child']);

function asciiLowerCase(value: string): string {
  return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function rawSelectorTokenValue(node: { value: string; raws?: { value?: string } }): string {
  return node.raws?.value ?? node.value;
}

function normalizeClassToken(token: string): string {
  return token.startsWith('.') ? token.slice(1) : token;
}

/** Decodes CSS Syntax Level 3 escape sequences in an identifier (e.g. `--\67 -foo` -> `--g-foo`). */
function decodeCssIdent(raw: string): string {
  if (!raw.includes('\\')) return raw;
  return raw.replace(
    /\\([0-9a-fA-F]{1,6})[\t\n\f\r ]?|\\([^\n\r\f])/g,
    (_, hex: string | undefined, ch: string | undefined) => {
      if (hex) {
        const cp = Number.parseInt(hex, 16);
        if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
          return '\uFFFD';
        }
        return String.fromCodePoint(cp);
      }
      return ch ?? '';
    },
  );
}

/**
 * Compares stylesheet path and `designSystemPath` strictly in the lexical workspace path space
 * (matching ESLint's `getRelativeFilePath` + `isInsideDesignSystem`), without consulting working-tree
 * symlinks so `--staged` checks stay isolated from unstaged filesystem state and symlinked
 * design-system directories match their configured path.
 */
function isStylesheetInsideDesignSystem(
  filePath: string | undefined,
  cwd: string | undefined,
  designSystemPath: string | undefined,
): boolean {
  if (!filePath || !cwd || !designSystemPath) return false;
  if (filePath === '<input>' || filePath === '<text>') return false;
  const absCwd = path.resolve(cwd);
  const absFile = path.isAbsolute(filePath) ? filePath : path.resolve(absCwd, filePath);
  const rawRel = path.relative(absCwd, absFile);
  const rel = path.sep === '\\' ? rawRel.replace(/\\/g, '/') : rawRel;
  if (rel === '..' || rel.startsWith('../')) return false;
  const dsPath = designSystemPath.replace(/\\/g, '/').replace(/\/+$/, '');
  return rel === dsPath || rel.startsWith(`${dsPath}/`);
}

function isInsideKeyframes(ruleNode: { parent?: any }): boolean {
  let cur = ruleNode.parent;
  while (cur) {
    if (
      cur.type === 'atrule' &&
      typeof cur.name === 'string' &&
      /^(?:-[a-z]+-)?keyframes$/i.test(cur.name)
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

/**
 * Extracts parenthesized selector clauses from a CSS `@scope` prelude, e.g.:
 * `@scope (.card) to (:is(button, input))` -> `['.card', ':is(button, input)']`.
 */
function extractScopePreludeSelectors(params: string): Array<{ text: string; offset: number }> {
  const results: Array<{ text: string; offset: number }> = [];
  let i = 0;
  while (i < params.length) {
    const ch = params[i]!;
    if (ch === '/' && params[i + 1] === '*') {
      const end = params.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i++;
      while (i < params.length && params[i] !== ch) {
        i += params[i] === '\\' ? 2 : 1;
      }
      i++;
      continue;
    }
    if (ch === '(') {
      const start = i + 1;
      let depth = 1;
      i++;
      while (i < params.length && depth > 0) {
        const c = params[i]!;
        if (c === '/' && params[i + 1] === '*') {
          const end = params.indexOf('*/', i + 2);
          if (end === -1) {
            i = params.length;
            break;
          }
          i = end + 2;
          continue;
        }
        if (c === '"' || c === "'") {
          i++;
          while (i < params.length && params[i] !== c) {
            i += params[i] === '\\' ? 2 : 1;
          }
          i++;
          continue;
        }
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '(') depth++;
        else if (c === ')') depth--;
        i++;
      }
      const end = depth === 0 ? i - 1 : i;
      const text = params.slice(start, end);
      if (text.trim().length > 0) {
        results.push({ text, offset: start });
      }
      continue;
    }
    i++;
  }
  return results;
}

/**
 * Walks only real CSS type selector tag nodes (including inside selector-taking pseudo-classes
 * such as `:is(...)`, `:where(...)`, `:has(...)`, `:not(...)`, `::cue(...)`, and
 * `:nth-child(An+B of S)`), without descending into non-selector functional pseudos such as
 * `:lang(a)` or `::part(button)`.
 */
function walkSelectorTypeTags(
  rootNode: selectorParser.Root,
  onTag: (tagNode: selectorParser.Tag) => void,
): void {
  const visitNode = (node: selectorParser.Node): void => {
    if (node.type === 'selector') {
      for (const child of node.nodes) {
        visitNode(child);
      }
      return;
    }
    if (node.type === 'tag') {
      onTag(node);
      return;
    }
    if (node.type === 'pseudo') {
      const pseudoName = asciiLowerCase(node.value);
      if (SELECTOR_ARGUMENT_PSEUDOS.has(pseudoName)) {
        for (const sub of node.nodes) {
          visitNode(sub);
        }
      } else if (NTH_OF_SELECTOR_PSEUDOS.has(pseudoName) && node.nodes.length > 0) {
        const firstSel = node.nodes[0]!;
        if (firstSel.type === 'selector') {
          const ofIdx = firstSel.nodes.findIndex(
            (n) => n.type === 'tag' && asciiLowerCase(n.value) === 'of',
          );
          if (ofIdx !== -1) {
            for (let i = ofIdx + 1; i < firstSel.nodes.length; i++) {
              visitNode(firstSel.nodes[i]!);
            }
            for (let s = 1; s < node.nodes.length; s++) {
              visitNode(node.nodes[s]!);
            }
          }
        }
      }
    }
  };

  for (const child of rootNode.nodes) {
    visitNode(child);
  }
}

/**
 * Finds the index of the first unescaped Sass interpolation marker (`#{`) in a raw CSS/SCSS
 * identifier, skipping CSS backslash escape sequences so escaped literal punctuation such as
 * `\#\{x` is never misclassified as interpolation.
 */
function findUnescapedSassInterpolation(raw: string): number {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\') {
      let j = i + 1;
      let hexCount = 0;
      while (j < raw.length && hexCount < 6 && /[0-9a-fA-F]/.test(raw[j]!)) {
        j++;
        hexCount++;
      }
      if (hexCount > 0) {
        if (j < raw.length && /[\t\n\f\r ]/.test(raw[j]!)) j++;
        i = j - 1;
      } else if (j < raw.length) {
        i = j;
      }
      continue;
    }
    if (raw[i] === '#' && raw[i + 1] === '{') {
      return i;
    }
  }
  return -1;
}

function checkCustomPropertyName(
  rawPropName: string,
  forbiddenPrefixes: string[],
): { kind: 'forbidden'; prefix: string } | { kind: 'unanalysable' } | null {
  const interpIdx = findUnescapedSassInterpolation(rawPropName);
  if (interpIdx !== -1) {
    const leading = decodeCssIdent(rawPropName.slice(0, interpIdx));
    const matchedExact = forbiddenPrefixes.find((prefix) => leading.startsWith(prefix));
    if (matchedExact) {
      return { kind: 'forbidden', prefix: matchedExact };
    }
    if (forbiddenPrefixes.some((prefix) => prefix.startsWith(leading))) {
      return { kind: 'unanalysable' };
    }
    return null;
  }

  const propName = decodeCssIdent(rawPropName);
  if (!propName.startsWith('--')) return null;
  const matchedPrefix = forbiddenPrefixes.find((prefix) => propName.startsWith(prefix));
  if (matchedPrefix) {
    return { kind: 'forbidden', prefix: matchedPrefix };
  }
  return null;
}

const ruleFunction: stylelint.Rule = (primaryOption, secondaryOptions?: RuleOptions) => {
  return (root, result) => {
    if (!primaryOption) return;
    const forbiddenPrefixes = (secondaryOptions?.forbiddenClassPrefixes ?? []).map(
      normalizeClassToken,
    );
    const forbiddenCustomPropertyPrefixes = secondaryOptions?.forbiddenCustomPropertyPrefixes ?? [];
    const forbiddenTypeSelectors = new Set(
      (secondaryOptions?.forbiddenCssTypeSelectors ?? []).map(asciiLowerCase),
    );

    const hasAppOnlyChecks =
      forbiddenCustomPropertyPrefixes.length > 0 || forbiddenTypeSelectors.size > 0;
    const isInsideDs = hasAppOnlyChecks
      ? isStylesheetInsideDesignSystem(
          root.source?.input?.file,
          secondaryOptions?.cwd,
          secondaryOptions?.designSystemPath,
        )
      : false;

    const checkClasses = forbiddenPrefixes.length > 0;
    const checkCustomProps = !isInsideDs && forbiddenCustomPropertyPrefixes.length > 0;
    const checkTypeSelectors = !isInsideDs && forbiddenTypeSelectors.size > 0;

    if (!checkClasses && !checkCustomProps && !checkTypeSelectors) return;

    const allowedThemeRoots = new Set(
      (secondaryOptions?.allowedThemeRoots ?? []).map(normalizeClassToken),
    );

    if (checkCustomProps) {
      root.walkDecls((decl) => {
        const hit = checkCustomPropertyName(decl.prop, forbiddenCustomPropertyPrefixes);
        if (!hit) return;
        stylelint.utils.report({
          ruleName: NO_UNSAFE_OVERRIDES_RULE,
          result,
          node: decl,
          word: decl.prop,
          message:
            hit.kind === 'forbidden'
              ? messages.forbiddenCustomProperty(decl.prop, hit.prefix)
              : messages.unanalysableCustomProperty(decl.prop),
        });
      });

      root.walkAtRules(/^property$/i, (atRule) => {
        const propName = atRule.params.trim();
        const hit = checkCustomPropertyName(propName, forbiddenCustomPropertyPrefixes);
        if (!hit) return;
        stylelint.utils.report({
          ruleName: NO_UNSAFE_OVERRIDES_RULE,
          result,
          node: atRule,
          word: propName,
          message:
            hit.kind === 'forbidden'
              ? messages.forbiddenCustomProperty(propName, hit.prefix)
              : messages.unanalysableCustomProperty(propName),
        });
      });
    }

    if (!checkClasses && !checkTypeSelectors) return;

    const processor = selectorParser();

    const checkSelectorText = (
      reportNode: Rule | AtRule,
      selectorText: string,
      baseOffset: number,
    ): void => {
      let ast: selectorParser.Root;
      try {
        ast = processor.astSync(selectorText);
      } catch {
        stylelint.utils.report({
          ruleName: NO_UNSAFE_OVERRIDES_RULE,
          result,
          node: reportNode,
          index: baseOffset,
          endIndex: baseOffset + selectorText.length,
          message: messages.unanalysableSelector(selectorText),
        });
        return;
      }

      if (checkClasses) {
        ast.walkClasses((clsNode) => {
          const clsName = clsNode.value;
          if (allowedThemeRoots.has(clsName)) return;
          const matchedPrefix = forbiddenPrefixes.find((prefix) => clsName.startsWith(prefix));
          if (matchedPrefix) {
            const rawCls = rawSelectorTokenValue(clsNode as { value: string; raws?: { value?: string } });
            const start = baseOffset + clsNode.sourceIndex;
            stylelint.utils.report({
              ruleName: NO_UNSAFE_OVERRIDES_RULE,
              result,
              node: reportNode,
              index: start,
              endIndex: start + 1 + rawCls.length,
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
            const rawAttr = attrNode.toString().trim();
            const start = baseOffset + attrNode.sourceIndex;
            stylelint.utils.report({
              ruleName: NO_UNSAFE_OVERRIDES_RULE,
              result,
              node: reportNode,
              index: start,
              endIndex: start + rawAttr.length,
              message: messages.forbiddenAttr(rawAttr, matchedPrefix),
            });
          }
        });
      }

      if (checkTypeSelectors) {
        walkSelectorTypeTags(ast, (tagNode) => {
          const normalized = asciiLowerCase(tagNode.value);
          if (forbiddenTypeSelectors.has(normalized)) {
            const rawTag = rawSelectorTokenValue(tagNode as { value: string; raws?: { value?: string } });
            const start = baseOffset + tagNode.sourceIndex;
            stylelint.utils.report({
              ruleName: NO_UNSAFE_OVERRIDES_RULE,
              result,
              node: reportNode,
              index: start,
              endIndex: start + rawTag.length,
              message: messages.forbiddenTypeSelector(tagNode.value),
            });
          }
        });
      }
    };

    root.walkRules((ruleNode) => {
      if (isInsideKeyframes(ruleNode)) return;
      const rawSelector = ruleNode.raws.selector?.raw ?? ruleNode.selector;
      checkSelectorText(ruleNode, rawSelector, 0);
    });

    root.walkAtRules(/^scope$/i, (atRule) => {
      const rawParams = atRule.raws.params?.raw ?? atRule.params;
      const clauses = extractScopePreludeSelectors(rawParams);
      if (clauses.length === 0) return;
      const paramsOffset = 1 + atRule.name.length + (atRule.raws.afterName ?? ' ').length;
      for (const clause of clauses) {
        checkSelectorText(atRule, clause.text, paramsOffset + clause.offset);
      }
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
