import fs from 'node:fs';
import path from 'node:path';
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
  ':global',
  ':local',
]);

const NTH_OF_SELECTOR_PSEUDOS = new Set([':nth-child', ':nth-last-child']);

function normalizeClassToken(token: string): string {
  return token.startsWith('.') ? token.slice(1) : token;
}

function realpathOfExistingPrefix(p: string): string {
  let current = path.resolve(p);
  const rest: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(p);
    rest.unshift(path.basename(current));
    current = parent;
  }
  try {
    return path.join(fs.realpathSync(current), ...rest);
  } catch {
    return path.resolve(p);
  }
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

function isStylesheetInsideDesignSystem(
  filePath: string | undefined,
  cwd: string | undefined,
  designSystemPath: string | undefined,
): boolean {
  if (!filePath || !cwd || !designSystemPath) return false;
  if (filePath === '<input>' || filePath === '<text>') return false;
  const absCwd = path.resolve(cwd);
  const absFile = path.isAbsolute(filePath) ? filePath : path.resolve(absCwd, filePath);
  const compareCwd = realpathOfExistingPrefix(absCwd);
  const compareFile = realpathOfExistingPrefix(absFile);
  const rawRel = path.relative(compareCwd, compareFile);
  const rel = path.sep === '\\' ? rawRel.replace(/\\/g, '/') : rawRel;
  if (rel === '..' || rel.startsWith('../')) return false;
  const dsPath = designSystemPath.replace(/\\/g, '/').replace(/\/+$/, '');
  return rel === dsPath || rel.startsWith(`${dsPath}/`);
}

function isInsideKeyframes(ruleNode: { parent?: any }): boolean {
  let cur = ruleNode.parent;
  while (cur) {
    if (cur.type === 'atrule' && typeof cur.name === 'string' && /^(?:-[a-z]+-)?keyframes$/i.test(cur.name)) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

/**
 * Walks only real CSS type selector tag nodes (including inside selector-taking pseudo-classes
 * such as `:is(...)`, `:where(...)`, `:has(...)`, `:not(...)`, and `:nth-child(An+B of S)`),
 * without descending into non-selector functional pseudos like `:lang(a)` or `::part(button)`.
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
      const pseudoName = node.value.toLowerCase();
      if (SELECTOR_ARGUMENT_PSEUDOS.has(pseudoName)) {
        for (const sub of node.nodes) {
          visitNode(sub);
        }
      } else if (NTH_OF_SELECTOR_PSEUDOS.has(pseudoName) && node.nodes.length > 0) {
        const firstSel = node.nodes[0]!;
        if (firstSel.type === 'selector') {
          const ofIdx = firstSel.nodes.findIndex(
            (n) => n.type === 'tag' && n.value.toLowerCase() === 'of',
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

function checkCustomPropertyName(
  rawPropName: string,
  forbiddenPrefixes: string[],
): { kind: 'forbidden'; prefix: string } | { kind: 'unanalysable' } | null {
  const propName = decodeCssIdent(rawPropName);
  if (!propName.startsWith('--')) return null;
  const matchedPrefix = forbiddenPrefixes.find((prefix) => propName.startsWith(prefix));
  if (matchedPrefix) {
    return { kind: 'forbidden', prefix: matchedPrefix };
  }
  const interpIdx = propName.indexOf('#{');
  if (interpIdx !== -1) {
    const leading = propName.slice(0, interpIdx);
    if (forbiddenPrefixes.some((prefix) => prefix.startsWith(leading) || leading.startsWith(prefix))) {
      return { kind: 'unanalysable' };
    }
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
      (secondaryOptions?.forbiddenCssTypeSelectors ?? []).map((t) => t.toLowerCase()),
    );

    const isInsideDs = isStylesheetInsideDesignSystem(
      root.source?.input?.file,
      secondaryOptions?.cwd,
      secondaryOptions?.designSystemPath,
    );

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

    root.walkRules((ruleNode) => {
      if (isInsideKeyframes(ruleNode)) return;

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

      if (checkClasses) {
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
      }

      if (checkTypeSelectors) {
        walkSelectorTypeTags(ast, (tagNode) => {
          const normalized = tagNode.value.toLowerCase();
          if (forbiddenTypeSelectors.has(normalized)) {
            stylelint.utils.report({
              ruleName: NO_UNSAFE_OVERRIDES_RULE,
              result,
              node: ruleNode,
              word: tagNode.value,
              message: messages.forbiddenTypeSelector(tagNode.value),
            });
          }
        });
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
