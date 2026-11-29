import fs from 'node:fs';
import path from 'node:path';
import { CssVariableClassification, PackageCssMetadata } from './types.js';

export function walkFilesSorted(
  dir: string,
  predicate: (fullPath: string, name: string) => boolean,
  maxFiles = 2000,
  results: string[] = [],
): string[] {
  if (!fs.existsSync(dir) || results.length >= maxFiles) return results;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return results;
  }
  for (const ent of entries) {
    if (results.length >= maxFiles) break;
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFilesSorted(full, predicate, maxFiles, results);
    } else if (ent.isFile() && predicate(full, ent.name)) {
      results.push(full);
    }
  }
  return results;
}

const PUBLIC_SEMANTIC_RE =
  /^--(?:g-(?:color-(?:base|text|line|sfx|infographics|scroll)|text|font|spacing|border-radius|scrollbar)-|gil-)/;

export function classifyCssVariables(variables: Iterable<string>): CssVariableClassification {
  const publicSemanticTokens: string[] = [];
  const componentVars: string[] = [];
  const privatePaletteTokens: string[] = [];
  const internalCalcVars: string[] = [];

  for (const v of [...variables].sort()) {
    if (v.startsWith('--_')) {
      internalCalcVars.push(v);
    } else if (v.startsWith('--g-color-private-')) {
      privatePaletteTokens.push(v);
    } else if (PUBLIC_SEMANTIC_RE.test(v)) {
      publicSemanticTokens.push(v);
    } else {
      componentVars.push(v);
    }
  }

  return {
    publicSemanticTokens,
    componentVars,
    privatePaletteTokens,
    internalCalcVars,
  };
}

export function extractPackageCssMetadata(pkgDir: string): PackageCssMetadata {
  let cssFiles = walkFilesSorted(pkgDir, (f) => f.endsWith('.css'), 500);
  let styleSource: PackageCssMetadata['styleSource'] = 'css';
  if (cssFiles.length === 0) {
    cssFiles = walkFilesSorted(pkgDir, (f) => f.endsWith('.scss'), 500);
    styleSource = cssFiles.length > 0 ? 'scss-fallback' : 'none';
  }

  const declaredVars = new Set<string>();
  const classNames = new Set<string>();

  for (const file of cssFiles) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    text = text.replace(/\/\*[\s\S]*?\*\//g, '');

    let m: RegExpExecArray | null;
    const declRe = /(--[a-zA-Z0-9_-]+)\s*:/g;
    while ((m = declRe.exec(text)) !== null) {
      if (m[1]) declaredVars.add(m[1]);
    }

    const selRe = /([^{};@]+)\{/g;
    while ((m = selRe.exec(text)) !== null) {
      const sel = m[1] ?? '';
      let cm: RegExpExecArray | null;
      const clsRe = /\.([a-zA-Z_][a-zA-Z0-9_-]*)/g;
      while ((cm = clsRe.exec(sel)) !== null) {
        let cls = cm[1] ?? '';
        const modMatch = cls.match(
          /^[A-Za-z0-9_-]+-module__([a-zA-Z][a-zA-Z0-9_-]*?)___[A-Za-z0-9_-]+$/,
        );
        if (modMatch && modMatch[1]) {
          cls = modMatch[1];
        }
        if (cls && !/^\d/.test(cls)) {
          classNames.add(cls);
        }
      }
    }
  }

  const varPrefixes = new Set<string>();
  for (const v of declaredVars) {
    if (v.startsWith('--_')) continue;
    const m = v.match(/^(--(?:g-(?:aikit|md|table|date|dc|df|charts|nl|pc|nav)-|[a-zA-Z0-9]+-))/);
    if (m && m[1]) {
      varPrefixes.add(m[1]);
    }
  }

  const classPrefixCounts = new Map<string, number>();
  for (const c of classNames) {
    const shortMatch = c.match(/^([a-zA-Z]+-)/);
    if (!shortMatch || !shortMatch[1]) continue;
    const shortPrefix = shortMatch[1];
    const seg2Match = c.match(/^([a-zA-Z]+-[a-zA-Z]+-)/);
    const seg2 = seg2Match?.[1];
    const key =
      shortPrefix === 'g-' && seg2 && /^g-(aikit|md|table|date|dc|df|charts|nl|pc|nav|icon)-/.test(seg2)
        ? seg2
        : shortPrefix;
    classPrefixCounts.set(key, (classPrefixCounts.get(key) ?? 0) + 1);
  }

  // Keep dominant/well-known kit prefixes (count >= 1, sorted deterministically)
  const internalClassPrefixes = [...classPrefixCounts.keys()].sort();
  const sortedVars = [...declaredVars].sort();

  return {
    styleSource,
    cssFileCount: cssFiles.length,
    declaredCssVariables: sortedVars,
    variablePrefixes: [...varPrefixes].sort(),
    internalClassPrefixes,
    classification: classifyCssVariables(sortedVars),
  };
}
