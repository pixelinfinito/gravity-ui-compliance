import fs from 'node:fs';
import path from 'node:path';
import { CssVariableClassification, PackageCssMetadata } from './types.js';

export interface WalkOptions {
  /**
   * Optional hard cap for sampling callers. Omit (default Infinity) for complete scans.
   * When finite and exceeded with `throwOnLimit: true`, throws an Error instead of silently truncating.
   */
  maxFiles?: number;
  throwOnLimit?: boolean;
}

/** Returns the index just past the `}` closing an SCSS `#{` interpolation starting at `start`. */
function skipScssInterpolation(input: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < input.length && depth > 0) {
    const c = input[i]!;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < input.length && input[i] !== c) {
        i += input[i] === '\\' ? 2 : 1;
      }
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    i++;
  }
  return i;
}

export function walkFilesSorted(
  dir: string,
  predicate: (fullPath: string, name: string) => boolean,
  optionsOrMax: number | WalkOptions = {},
  results: string[] = [],
): string[] {
  const opts: WalkOptions =
    typeof optionsOrMax === 'number'
      ? { maxFiles: optionsOrMax, throwOnLimit: false }
      : optionsOrMax;
  const maxFiles = opts.maxFiles ?? Number.POSITIVE_INFINITY;
  const throwOnLimit = opts.throwOnLimit ?? false;

  if (!throwOnLimit && results.length >= maxFiles) return results;
  if (!fs.existsSync(dir)) return results;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    throw new Error(`Failed to enumerate directory "${dir}": ${(err as Error).message}`);
  }

  for (const ent of entries) {
    if (!throwOnLimit && results.length >= maxFiles) return results;
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFilesSorted(full, predicate, opts, results);
      if (!throwOnLimit && results.length >= maxFiles) return results;
    } else if (ent.isFile() && predicate(full, ent.name)) {
      if (results.length >= maxFiles) {
        if (throwOnLimit) {
          throw new Error(`File scan exceeded maximum limit of ${maxFiles} files under "${dir}".`);
        }
        return results;
      }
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

function stripCssCommentsAndStrings(input: string, isScss: boolean): string {
  // Replace quoted strings and comments with spaces so regex extraction cannot match inside them
  let out = '';
  let i = 0;
  const n = input.length;
  while (i < n) {
    const ch = input[i]!;
    const next = input[i + 1];
    if (ch === '\\') {
      // Preserve CSS escapes outside strings (e.g. `.a\"b`) so escaped quotes do not start string literals
      out += ch;
      if (i + 1 < n) {
        out += input[i + 1]!;
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = input.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      out += ' ';
      continue;
    }
    if (isScss && ch === '/' && next === '/') {
      const end = input.indexOf('\n', i + 2);
      if (end === -1) break;
      i = end;
      continue;
    }
    if (
      (ch === 'u' || ch === 'U') &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(input[i - 1]!)) &&
      input.slice(i, i + 4).toLowerCase() === 'url('
    ) {
      let j = i + 4;
      while (j < n && /\s/.test(input[j]!)) j++;
      if (j < n && input[j] !== '"' && input[j] !== "'") {
        // Consume unquoted CSS url(...) token so `//` in `url(https://...)` is not treated as an SCSS
        // comment. SCSS interpolation (`#{...}`, which may contain strings and parentheses) and
        // nested parentheses are skipped as units so their `)` does not end the URL early.
        let parenDepth = 0;
        while (j < n) {
          const c = input[j]!;
          if (c === '\\') {
            j += 2;
            continue;
          }
          if (isScss && c === '#' && input[j + 1] === '{') {
            j = skipScssInterpolation(input, j + 2);
            continue;
          }
          if (c === '(') {
            parenDepth++;
          } else if (c === ')') {
            if (parenDepth === 0) break;
            parenDepth--;
          }
          j++;
        }
        i = j < n ? j + 1 : n;
        out += 'url()';
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < n) {
        if (input[i] === '\\') {
          i += 2;
          continue;
        }
        if (input[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += '""';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function extractPackageCssMetadata(pkgDir: string): PackageCssMetadata {
  let cssFiles = walkFilesSorted(pkgDir, (f) => f.endsWith('.css'));
  let styleSource: PackageCssMetadata['styleSource'] = 'css';
  if (cssFiles.length === 0) {
    cssFiles = walkFilesSorted(pkgDir, (f) => f.endsWith('.scss'));
    styleSource = cssFiles.length > 0 ? 'scss-fallback' : 'none';
  }

  const declaredVars = new Set<string>();
  const classNames = new Set<string>();
  const isScss = styleSource === 'scss-fallback';

  for (const file of cssFiles) {
    let rawText: string;
    try {
      rawText = fs.readFileSync(file, 'utf8');
    } catch (err) {
      throw new Error(`Failed to read stylesheet "${file}": ${(err as Error).message}`);
    }

    const text = stripCssCommentsAndStrings(rawText, isScss);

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
