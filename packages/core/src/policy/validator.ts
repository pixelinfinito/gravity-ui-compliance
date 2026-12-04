import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import picomatch from 'picomatch';
import { parseIntrinsicSelector } from './selector.js';
import {
  COLOR_LITERAL_KINDS,
  ColorLiteralKind,
  DEFAULT_POLICY_FILENAME,
  DeniedImportSpecifierPolicy,
  DeniedLibraryPolicy,
  LoadedPolicy,
  NormalizedForbiddenIntrinsicElement,
  NormalizedPolicy,
  PolicyValidationError,
  PolicyValidationIssue,
  RestrictedEntryPointLoading,
  RestrictedEntryPointPolicy,
  SUPPORTED_POLICY_SCHEMA_VERSION,
  TruecanvasAcknowledgedExcludePolicy,
} from './types.js';

export const EXACT_SEMVER_PATTERN =
  '^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$';
const EXACT_SEMVER_RE = new RegExp(EXACT_SEMVER_PATTERN);
const GRAVITY_PKG_RE = /^@gravity-ui\/[a-z0-9._-]+$/;
const BARE_PACKAGE_NAME_PATTERN =
  '^(?:@(?:[a-zA-Z0-9-_~][a-zA-Z0-9-._~]*|\\.[a-zA-Z0-9-_~][a-zA-Z0-9-._~]*|\\.\\.[a-zA-Z0-9-._~]+)/[a-zA-Z0-9-_~][a-zA-Z0-9-._~]*|[a-zA-Z0-9-~][a-zA-Z0-9-._~]*)$';
const BARE_PACKAGE_NAME_RE = new RegExp(BARE_PACKAGE_NAME_PATTERN);
const CLASS_PREFIX_RE = /^\.?[a-zA-Z_-][a-zA-Z0-9_-]*$/;
const CUSTOM_PROPERTY_PREFIX_PATTERN = '^--(?:[a-zA-Z0-9_-]|[^\\u0000-\\u007F\\s])+$';
const CUSTOM_PROPERTY_PREFIX_RE = new RegExp(CUSTOM_PROPERTY_PREFIX_PATTERN);
const CSS_TYPE_SELECTOR_PATTERN = '^[a-zA-Z](?:[a-zA-Z0-9_-]|[^\\u0000-\\u007F\\s])*$';
const CSS_TYPE_SELECTOR_RE = new RegExp(CSS_TYPE_SELECTOR_PATTERN);
const THEME_ROOT_RE = /^\.[a-zA-Z_][a-zA-Z0-9_-]*$/;
const PROP_PATTERN_RE = /^[a-zA-Z_$][a-zA-Z0-9_$-]*\*?$/;
const ACKNOWLEDGED_EXCLUDE_PATTERN = '^(?!\\s*(?:\\.[\\\\/])*!)(?=.*\\S).+$';
const ACKNOWLEDGED_EXCLUDE_RE = new RegExp(ACKNOWLEDGED_EXCLUDE_PATTERN);
const COLOR_KIND_SET = new Set<string>(COLOR_LITERAL_KINDS);

const TOP_LEVEL_KEYS = new Set([
  'schemaVersion',
  'designSystem',
  'gravityAllowlist',
  'sources',
  'forbiddenIntrinsicElements',
  'forbiddenIntrinsicProps',
  'noRestyle',
  'forbiddenClassPrefixes',
  'forbiddenCustomPropertyPrefixes',
  'forbiddenCssTypeSelectors',
  'allowedThemeRoots',
  'forbiddenColorLiterals',
  'restrictedEntryPoints',
  'deniedLibraries',
  'deniedImportSpecifiers',
  'accessibilityException',
  'truecanvas',
]);

const DESIGN_SYSTEM_KEYS = new Set(['package', 'path', 'entryPoints', 'enforceIntrinsicProps']);
const SOURCES_KEYS = new Set(['include', 'exclude']);
const INTRINSIC_OBJ_KEYS = new Set(['selector', 'replacement', 'reason']);
const NO_RESTYLE_KEYS = new Set(['enabled', 'forbiddenProps']);
const RESTRICTED_ENTRY_KEYS = new Set([
  'entryPoint',
  'allowedApps',
  'deniedApps',
  'loading',
  'package',
  'reason',
]);
const DENIED_LIB_OBJ_KEYS = new Set(['package', 'reason']);
const DENIED_SPECIFIER_OBJ_KEYS = new Set(['specifier', 'reason']);
const A11Y_EXCEPTION_KEYS = new Set([
  'path',
  'allowedIntrinsicElements',
  'allowedIntrinsicProps',
  'reason',
]);
const TRUECANVAS_KEYS = new Set(['enabled', 'canvasGlobs', 'routeDir', 'acknowledgedExcludes']);
const TRUECANVAS_ACK_EXCLUDE_OBJ_KEYS = new Set(['pattern', 'reason']);

export function isBarePackageName(name: string): boolean {
  if (!name || name.trim() !== name) return false;
  return BARE_PACKAGE_NAME_RE.test(name);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizePosixRelativePath(input: string): string {
  const slashNormalized = input.replace(/\\/g, '/');
  return path.posix.normalize(slashNormalized).replace(/^\.\//, '').replace(/\/+$/, '');
}

function isSafeRelativePath(input: string): boolean {
  if (!input || input.trim() !== input) return false;
  if (input.includes('\0')) return false;
  const slashNormalized = input.replace(/\\/g, '/');
  if (
    slashNormalized.startsWith('/') ||
    /^[A-Za-z]:/.test(slashNormalized) ||
    path.isAbsolute(input)
  ) {
    return false;
  }
  const finalStored = normalizePosixRelativePath(input);
  if (
    !finalStored ||
    finalStored === '.' ||
    finalStored === '..' ||
    finalStored.startsWith('../') ||
    finalStored.startsWith('/') ||
    /^[A-Za-z]:/.test(finalStored)
  ) {
    return false;
  }
  return true;
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  prefix: string,
  issues: PolicyValidationIssue[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      const fullPath = prefix ? `${prefix}.${key}` : key;
      issues.push({
        path: fullPath,
        code: 'UNKNOWN_FIELD',
        message: `Unknown policy field "${fullPath}" is not permitted (additionalProperties: false).`,
      });
    }
  }
}

function validateStringArray(
  value: unknown,
  fieldPath: string,
  issues: PolicyValidationIssue[],
  { required = false, allowEmpty = true } = {},
): string[] {
  if (value === undefined) {
    if (required) {
      issues.push({
        path: fieldPath,
        code: 'REQUIRED_FIELD',
        message: `Field "${fieldPath}" is required.`,
      });
    }
    return [];
  }
  if (!Array.isArray(value)) {
    issues.push({
      path: fieldPath,
      code: 'INVALID_TYPE',
      message: `Field "${fieldPath}" must be an array of strings.`,
    });
    return [];
  }
  if (!allowEmpty && value.length === 0) {
    issues.push({
      path: fieldPath,
      code: 'EMPTY_ARRAY',
      message: `Field "${fieldPath}" must contain at least one entry.`,
    });
    return [];
  }
  const out: string[] = [];
  value.forEach((item, idx) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      issues.push({
        path: `${fieldPath}[${idx}]`,
        code: 'INVALID_STRING',
        message: `Field "${fieldPath}[${idx}]" must be a non-empty string.`,
      });
    } else {
      out.push(item);
    }
  });
  return out;
}

const GLOB_META_CORE_RE = /[*?[\]{}()]/;

/**
 * Returns true when `input` contains actual glob syntax (`*`, `?`, `[...]`, `{...}`,
 * extglob `(...)`, or a leading `!` negation). Bare `@`, `+`, or non-leading `!` without `(`
 * are literal path characters (e.g. `apps/@team/start.canvas.tsx`).
 */
function hasGlobMeta(input: string, { allowLeadingBang = false } = {}): boolean {
  if (GLOB_META_CORE_RE.test(input)) return true;
  if (!allowLeadingBang && input.startsWith('!')) return true;
  return false;
}

/**
 * Extracts the static leading directory prefix before the first glob metacharacter.
 */
function staticDirPrefix(glob: string): string {
  const norm = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = norm.split('/');
  const prefix: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (hasGlobMeta(part, { allowLeadingBang: i > 0 })) break;
    prefix.push(part);
  }
  return prefix.join('/').replace(/\/+$/, '');
}

const MAX_BRACE_EXPANSIONS = 64;

function findInnermostBraceGroup(
  str: string,
  respectEscapes: boolean,
): { start: number; end: number; commas: number[] } | null {
  let inBracket = false;
  let bracketStart = -1;
  const stack: Array<{ start: number; commas: number[] }> = [];

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (respectEscapes && ch === '\\') {
      i += 1;
      continue;
    }
    if (inBracket) {
      // POSIX bracket classes (`[:alpha:]`), equivalence classes (`[=a=]`), and collating
      // symbols (`[.ch.]`) contain an inner `]` that does NOT close the outer `[...]`.
      if (
        ch === '[' &&
        i + 1 < str.length &&
        (str[i + 1] === ':' || str[i + 1] === '=' || str[i + 1] === '.')
      ) {
        const delim = str[i + 1]!;
        const closeIdx = str.indexOf(`${delim}]`, i + 2);
        if (closeIdx !== -1) {
          i = closeIdx + 1;
          continue;
        }
        // Unclosed POSIX bracket class consumes the rest of the pattern.
        break;
      }
      const isFirstBracketChar =
        i === bracketStart + 1 ||
        (i === bracketStart + 2 && (str[bracketStart + 1] === '!' || str[bracketStart + 1] === '^'));
      if (ch === ']' && !isFirstBracketChar) {
        inBracket = false;
      }
      continue;
    }
    if (ch === '[') {
      inBracket = true;
      bracketStart = i;
      continue;
    }
    if (ch === '{') {
      stack.push({ start: i, commas: [] });
      continue;
    }
    if (ch === ',' && stack.length > 0) {
      stack[stack.length - 1]!.commas.push(i);
      continue;
    }
    if (ch === '}' && stack.length > 0) {
      const frame = stack.pop()!;
      if (frame.commas.length > 0) {
        return { start: frame.start, end: i, commas: frame.commas };
      }
    }
  }
  return null;
}

/**
 * Expands comma-separated brace alternations like `*.{ts,tsx}` with a bounded total budget.
 * Respects bracket character classes (`[{a,b}]` is not expanded), leaves non-alternation
 * braces (such as `{canvas}`, which picomatch treats literally) intact, and returns `null`
 * if expansion would exceed `budget`. Iterative (no recursion), and the budget counts
 * pending branches so many consecutive groups fail closed before doing work.
 */
function expandSupportedBraces(
  glob: string,
  budget = MAX_BRACE_EXPANSIONS,
  { respectEscapes = false } = {},
): string[] | null {
  const done: string[] = [];
  const pending: string[] = [glob];
  while (pending.length > 0) {
    const current = pending.pop()!;
    const group = findInnermostBraceGroup(current, respectEscapes);
    if (!group) {
      done.push(current);
      continue;
    }
    const items: string[] = [];
    let segStart = group.start + 1;
    for (const commaIdx of group.commas) {
      items.push(current.slice(segStart, commaIdx));
      segStart = commaIdx + 1;
    }
    items.push(current.slice(segStart, group.end));
    // Every pending branch yields at least one result.
    if (done.length + pending.length + items.length > budget) return null;
    const before = current.slice(0, group.start);
    const after = current.slice(group.end + 1);
    for (let k = items.length - 1; k >= 0; k--) {
      pending.push(`${before}${items[k]}${after}`);
    }
  }
  return done;
}

/**
 * Extracts a deterministic literal trailing suffix (e.g. `.canvas.tsx`, `.tsx`, `.test.ts`)
 * ONLY when no glob metacharacters appear in that suffix.
 */
function fixedTrailingSuffix(glob: string): string | null {
  const base = glob.split('/').pop() ?? '';
  if (!base || base === '**' || base === '*') return null;
  const lastStar = base.lastIndexOf('*');
  if (lastStar === -1) {
    return hasGlobMeta(base, { allowLeadingBang: glob.includes('/') }) ? null : base;
  }
  const suffix = base.slice(lastStar + 1);
  if (!suffix || hasGlobMeta(suffix, { allowLeadingBang: true })) return null;
  return suffix;
}

function isDirPrefixOf(parentDir: string, childDir: string): boolean {
  if (!parentDir) return true;
  if (!childDir) return false;
  return childDir === parentDir || childDir.startsWith(`${parentDir}/`);
}

function dirsAreDisjoint(dirA: string, dirB: string): boolean {
  if (!dirA || !dirB) return false;
  return !isDirPrefixOf(dirA, dirB) && !isDirPrefixOf(dirB, dirA);
}

/** Directory that statically contains every path matched by a normalized glob. */
function staticContainingDir(normGlob: string): string {
  if (!hasGlobMeta(normGlob)) {
    // A literal path: its static prefix would include the filename itself.
    const idx = normGlob.lastIndexOf('/');
    return idx === -1 ? '' : normGlob.slice(0, idx);
  }
  return staticDirPrefix(normGlob);
}

/**
 * Fail-closed symbolic containment check proving that at least one pattern in `includeGlobs`
 * structurally covers EVERY path matched by `canvasGlob` (never trusting synthetic sample probes).
 * Brace alternatives in the canvas glob must each be covered.
 */
function isCanvasGlobCoveredByIncludes(canvasGlob: string, includeGlobs: string[]): boolean {
  // Identical raw patterns cover each other regardless of their syntax.
  if (includeGlobs.includes(canvasGlob)) return true;
  // Backslashes are ambiguous between Windows separators and POSIX glob escapes — fail closed.
  if (canvasGlob.includes('\\')) return false;

  // Strip at most one leading `./` to match ESLint flat config (which does not strip `././`).
  const normCanvas = canvasGlob.replace(/^\.\//, '');
  const cleanedIncludes = includeGlobs
    .filter((g) => !g.includes('\\'))
    .map((g) => g.replace(/^\.\//, ''))
    .filter((g) => !hasDotOrDotDotSegment(g));
  if (cleanedIncludes.includes(normCanvas)) return true;
  const canvasAlternatives = expandSupportedBraces(normCanvas);
  if (canvasAlternatives === null) return false;
  return canvasAlternatives.every((alt) => isSingleCanvasGlobCovered(alt, cleanedIncludes));
}

function isSingleCanvasGlobCovered(normCanvas: string, cleanedIncludes: string[]): boolean {
  if (hasDotOrDotDotSegment(normCanvas)) {
    return cleanedIncludes.includes(normCanvas);
  }
  const canvasDir = staticContainingDir(normCanvas);
  const canvasSuffix = fixedTrailingSuffix(normCanvas);
  const canvasRemainder = canvasDir ? normCanvas.slice(canvasDir.length + 1) : normCanvas;
  // Single-level only when everything after the static directory is one path segment.
  const canvasIsSingleLevel = !canvasRemainder.includes('/') && !canvasRemainder.includes('**');

  for (const cleaned of cleanedIncludes) {
    if (cleaned.startsWith('!')) continue;
    const expanded = expandSupportedBraces(cleaned);
    if (expanded === null) continue;

    for (const inc of expanded) {
      if (inc === normCanvas) return true;
      // Reject any remaining non-wildcard glob operators (including literal braces `{canvas}`, `?`, `[...]`)
      if (/[?[\]{}()]/.test(inc) || inc.startsWith('!')) continue;

      const incPrefix = staticDirPrefix(inc);
      if (!isDirPrefixOf(incPrefix, canvasDir)) continue;

      const incRemainder = incPrefix ? inc.slice(incPrefix.length + 1) : inc;

      // Exact recursive catch-all forms: `**` or `**/*`
      if (incRemainder === '**' || incRemainder === '**/*') {
        return true;
      }

      // Recursive suffix form: `**/*<literalSuffix>` (single `*` after `**/`, no other `*`)
      if (incRemainder.startsWith('**/*')) {
        const litSuffix = incRemainder.slice(4);
        if (!litSuffix.includes('*') && !litSuffix.includes('/') && !hasGlobMeta(litSuffix, { allowLeadingBang: true })) {
          if (canvasSuffix !== null && canvasSuffix.endsWith(litSuffix)) {
            return true;
          }
        }
        continue;
      }

      // Single-level form: only covers a single-level canvas glob in the exact same directory.
      if (canvasIsSingleLevel && incPrefix === canvasDir) {
        if (incRemainder === '*') return true;
        if (incRemainder.startsWith('*')) {
          const litSuffix = incRemainder.slice(1);
          if (!litSuffix.includes('*') && !litSuffix.includes('/') && !hasGlobMeta(litSuffix, { allowLeadingBang: true })) {
            if (canvasSuffix !== null && canvasSuffix.endsWith(litSuffix)) {
              return true;
            }
          }
        }
      }
    }
  }
  return false;
}

function normalizeGlobForComparison(glob: string): string {
  return glob.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

function hasDotOrDotDotSegment(p: string): boolean {
  return /(?:^|\/)\.\.?(?:$|\/)/.test(p);
}

/**
 * Returns true only when `normCanvas` is a clean, canonical relative literal file path
 * with no glob metacharacters, no leading/trailing slashes, no drive prefix, and no
 * `.`/`..`/`//` segments.
 */
function isLiteralCanvasFilePath(normCanvas: string): boolean {
  if (!normCanvas || hasGlobMeta(normCanvas)) return false;
  if (normCanvas.startsWith('/') || normCanvas.endsWith('/') || /^[A-Za-z]:/.test(normCanvas)) {
    return false;
  }
  if (!isSafeRelativePath(normCanvas)) return false;
  return normalizePosixRelativePath(normCanvas) === normCanvas;
}

// Builds the literal file path plus every ancestor directory (both bare and trailing-slash)
// so literal-path matching catches both picomatch file rules and ESLint global `ignores`
// directory rules (e.g. `apps/demo/canvas`, `apps/demo/canvas/`, `**/canvas`, or a pattern
// like `**/*.test.*` matching an ancestor directory).
function literalPathAndAncestorCandidates(literalPath: string): string[] {
  const parts = literalPath.split('/');
  const candidates: string[] = [literalPath];
  for (let i = 1; i < parts.length; i++) {
    const ancestor = parts.slice(0, i).join('/');
    candidates.push(ancestor, `${ancestor}/`);
  }
  return candidates;
}

function dirAndAncestorCandidates(dirPath: string): string[] {
  const parts = dirPath.split('/');
  const candidates: string[] = [];
  for (let i = 1; i <= parts.length; i++) {
    const ancestor = parts.slice(0, i).join('/');
    candidates.push(ancestor, `${ancestor}/`);
  }
  return candidates;
}

function addExcludeVariants(out: Set<string>, pattern: string): void {
  out.add(pattern);
  const collapsed = pattern.replace(/\/+/g, '/').replace(/^\/+/, '');
  if (collapsed && collapsed !== pattern) {
    out.add(collapsed);
  }
  for (const current of [...out]) {
    if (current.includes('[!')) {
      out.add(current.replace(/\[!/g, '[^'));
    }
  }
}

interface PreparedExcludeBranch {
  ex: string;
  exPrefix: string;
  exHasNonCanonicalSlashes: boolean;
  exSuffix: string | null;
  /** True when the basename has a wildcard file-extension suffix (e.g. `*.test.ts`). */
  hasWildcardExtensionSuffix: boolean;
  /** Compiled matchers for this branch alone, or null if this branch is unanalysable. */
  matchers: Array<(input: string) => boolean> | null;
}

type PreparedExclude =
  | { kind: 'unanalysable'; raw: string }
  | {
      kind: 'ready';
      raw: string;
      rawHasBackslash: boolean;
      branches: PreparedExcludeBranch[];
      /** Compiled matchers for raw backslash-preserving branches when `rawHasBackslash`, or null if unanalysable. */
      rawMatchers: Array<(input: string) => boolean> | null;
    };

/**
 * Returns true if `pattern` contains `{` or `}` outside a valid `[...]` character class
 * (including POSIX classes like `[:alpha:]`), or contains an unclosed `[...]`.
 * Braces inside a character class are literal characters, whereas braces outside a class
 * (e.g. `{a..z}` range expressions) are rejected as unanalysable.
 */
function hasBracesOutsideBrackets(pattern: string, respectEscapes = false): boolean {
  let inBracket = false;
  let bracketStart = -1;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (respectEscapes && ch === '\\') {
      i += 1;
      continue;
    }
    if (inBracket) {
      if (
        ch === '[' &&
        i + 1 < pattern.length &&
        (pattern[i + 1] === ':' || pattern[i + 1] === '=' || pattern[i + 1] === '.')
      ) {
        const delim = pattern[i + 1]!;
        const closeIdx = pattern.indexOf(`${delim}]`, i + 2);
        if (closeIdx !== -1) {
          i = closeIdx + 1;
          continue;
        }
        // Unclosed POSIX bracket class — fail closed
        return true;
      }
      const isFirstBracketChar =
        i === bracketStart + 1 ||
        (i === bracketStart + 2 &&
          (pattern[bracketStart + 1] === '!' || pattern[bracketStart + 1] === '^'));
      if (ch === ']' && !isFirstBracketChar) {
        inBracket = false;
      }
      continue;
    }
    if (ch === '[') {
      inBracket = true;
      bracketStart = i;
      continue;
    }
    if (ch === '{' || ch === '}') {
      return true;
    }
  }
  return inBracket;
}

function compilePatternVariants(
  pattern: string,
  { respectEscapes = false } = {},
): Array<(input: string) => boolean> | null {
  if (hasBracesOutsideBrackets(pattern, respectEscapes) || hasDotOrDotDotSegment(pattern)) {
    return null;
  }
  const variants = new Set<string>();
  addExcludeVariants(variants, pattern);
  const compiled: Array<(input: string) => boolean> = [];
  for (const variant of variants) {
    try {
      compiled.push(picomatch(variant, { dot: true }));
    } catch {
      return null;
    }
  }
  return compiled;
}

function hasWildcardFileExtension(ex: string, exSuffix: string | null): boolean {
  if (!exSuffix || !exSuffix.startsWith('.')) return false;
  const base = ex.split('/').pop() ?? '';
  return base.includes('*') && base.endsWith(exSuffix);
}

/**
 * Expands and compiles a `sources.exclude` pattern once so it can be reused across all
 * `canvasGlobs` and brace alternatives without repeated expansion or matcher compilation.
 * Matcher validity is tracked per branch so an unsupported branch under a disjoint directory
 * (e.g. `{docs/{1..3}/**,apps/canvas/*.test.tsx}`) does not poison unrelated branches.
 */
function prepareExclude(rawExcludeGlob: string): PreparedExclude {
  const cleaned = normalizeGlobForComparison(rawExcludeGlob);
  if (cleaned.startsWith('!')) {
    return { kind: 'unanalysable', raw: rawExcludeGlob };
  }

  const expanded = expandSupportedBraces(cleaned);
  if (expanded === null) {
    return { kind: 'unanalysable', raw: rawExcludeGlob };
  }

  const branches: PreparedExcludeBranch[] = [];
  for (const ex of expanded) {
    if (ex.startsWith('!')) {
      return { kind: 'unanalysable', raw: rawExcludeGlob };
    }
    const exSuffix = fixedTrailingSuffix(ex);
    branches.push({
      ex,
      exPrefix: staticDirPrefix(ex),
      exHasNonCanonicalSlashes: ex.startsWith('/') || ex.includes('//'),
      exSuffix,
      hasWildcardExtensionSuffix: hasWildcardFileExtension(ex, exSuffix),
      matchers: compilePatternVariants(ex),
    });
  }

  const rawHasBackslash = rawExcludeGlob.includes('\\');
  let rawMatchers: Array<(input: string) => boolean> | null = [];
  if (rawHasBackslash) {
    const rawTrimmed = rawExcludeGlob.replace(/^(?:\.\/)+/, '');
    const rawExpanded = expandSupportedBraces(rawTrimmed, MAX_BRACE_EXPANSIONS, {
      respectEscapes: true,
    });
    if (rawExpanded === null) {
      rawMatchers = null;
    } else {
      const compiledRaw: Array<(input: string) => boolean> = [];
      for (const rawEx of rawExpanded) {
        if (rawEx.startsWith('!')) {
          rawMatchers = null;
          break;
        }
        const rawBranchMatchers = compilePatternVariants(rawEx, { respectEscapes: true });
        if (rawBranchMatchers === null) {
          rawMatchers = null;
          break;
        }
        compiledRaw.push(...rawBranchMatchers);
      }
      if (rawMatchers !== null) {
        rawMatchers = compiledRaw;
      }
    }
  }

  return {
    kind: 'ready',
    raw: rawExcludeGlob,
    rawHasBackslash,
    branches,
    rawMatchers,
  };
}

function collectCandidateMatchers(
  preparedExclude: Extract<PreparedExclude, { kind: 'ready' }>,
  candidateBranches: PreparedExcludeBranch[],
): Array<(input: string) => boolean> | null {
  if (preparedExclude.rawHasBackslash && preparedExclude.rawMatchers === null) {
    return null;
  }
  const matchers: Array<(input: string) => boolean> = [];
  for (const branch of candidateBranches) {
    if (branch.matchers === null) {
      return null;
    }
    matchers.push(...branch.matchers);
  }
  if (preparedExclude.rawHasBackslash && preparedExclude.rawMatchers) {
    matchers.push(...preparedExclude.rawMatchers);
  }
  return matchers;
}

function matchersHitAny(
  matchers: Array<(input: string) => boolean>,
  candidates: string[],
): boolean {
  for (const matcher of matchers) {
    if (candidates.some((c) => matcher(c))) {
      return true;
    }
  }
  return false;
}

function pickNeutralTokens(avoidA: string, avoidB: string, count: number): string[] {
  const tokens: string[] = [];
  let idx = 0;
  while (tokens.length < count) {
    const tok = `gucwitness${idx}`;
    idx += 1;
    if (!avoidA.includes(tok) && !avoidB.includes(tok)) {
      tokens.push(tok);
    }
  }
  return tokens;
}

function pickSingleCharWitnesses(avoid: string, count: number): string[] {
  const alphabet = 'xyzabc0123456789defghijklmnopqrstuvw';
  const picked: string[] = [];
  for (const ch of alphabet) {
    if (!avoid.includes(ch)) {
      picked.push(ch);
      if (picked.length >= count) return picked;
    }
  }
  for (const ch of alphabet) {
    if (!picked.includes(ch)) {
      picked.push(ch);
      if (picked.length >= count) return picked;
    }
  }
  return picked;
}

/**
 * Synthesizes verified concrete relative file paths matched by a simple wildcard `normCanvas`
 * (using only `*`, `**`, `?`, and literal path characters) that lie outside `normRouteDir`.
 * Each returned path is verified with `picomatch(normCanvas, { dot: true })`, so finding a
 * witness not matched by an exclude constitutes a constructive proof that the exclude does
 * not totally cover `normCanvas`.
 */
function synthesizeWildcardWitnesses(
  normCanvas: string,
  normRouteDir: string,
  rawExclude: string,
): string[] {
  if (
    !normCanvas ||
    /[[\]{}()]/.test(normCanvas) ||
    normCanvas.startsWith('!') ||
    normCanvas.startsWith('/') ||
    normCanvas.endsWith('/') ||
    normCanvas.includes('//') ||
    hasDotOrDotDotSegment(normCanvas)
  ) {
    return [];
  }

  let canvasMatcher: (input: string) => boolean;
  try {
    canvasMatcher = picomatch(normCanvas, { dot: true });
  } catch {
    return [];
  }

  const tokens = pickNeutralTokens(rawExclude, normRouteDir, 2);
  const singleChars = pickSingleCharWitnesses(rawExclude, 4);
  const witnesses = new Set<string>();

  for (let i = 0; i < Math.max(tokens.length, singleChars.length); i++) {
    const tok = tokens[i % tokens.length]!;
    const ch = singleChars[i % singleChars.length]!;

    const shallow = normCanvas
      .replace(/\/\*\*\//g, '/')
      .replace(/^\*\*\//, '')
      .replace(/\/\*\*$/, `/${tok}`)
      .replace(/\*\*/g, tok)
      .replace(/\*/g, tok)
      .replace(/\?/g, ch);

    const nested = normCanvas
      .replace(/\*\*/g, `${tok}dir`)
      .replace(/\*/g, tok)
      .replace(/\?/g, ch);

    const deep = normCanvas
      .replace(/\*\*/g, `${tok}dir/${tok}sub`)
      .replace(/\*/g, tok)
      .replace(/\?/g, ch);

    for (const candidate of [shallow, nested, deep]) {
      if (!isLiteralCanvasFilePath(candidate)) continue;
      if (normRouteDir && isDirPrefixOf(normRouteDir, candidate)) continue;
      if (canvasMatcher(candidate)) {
        witnesses.add(candidate);
      }
    }
  }

  return [...witnesses];
}

type ExcludeCanvasIntersection = 'none' | 'partial' | 'total' | 'unanalysable';

function mergeIntersection(
  a: ExcludeCanvasIntersection,
  b: ExcludeCanvasIntersection,
): ExcludeCanvasIntersection {
  const rank: Record<ExcludeCanvasIntersection, number> = {
    none: 0,
    partial: 1,
    total: 2,
    unanalysable: 3,
  };
  return rank[a] >= rank[b] ? a : b;
}

function branchIsInsideRouteDir(
  branch: PreparedExcludeBranch,
  rawHasBackslash: boolean,
  normRouteDir: string,
): boolean {
  return (
    !rawHasBackslash &&
    !branch.exHasNonCanonicalSlashes &&
    Boolean(normRouteDir) &&
    Boolean(branch.exPrefix) &&
    !hasDotOrDotDotSegment(branch.exPrefix) &&
    isDirPrefixOf(normRouteDir, branch.exPrefix)
  );
}

/**
 * Fail-closed check classifying whether a prepared exclude pattern can intersect non-routeDir
 * files matched by `canvasGlob`:
 * - `'none'`: proven disjoint (literal canvas paths are tested directly against the exclude).
 * - `'partial'`: wildcard canvas glob has a verified non-routeDir witness not excluded by `ex`
 *   (acknowledgeable via `truecanvas.acknowledgedExcludes`).
 * - `'total'`: exclude directly matches a literal canvas path or is formally proven to cover
 *   the canvas glob or its static containing directory (cannot be acknowledged).
 * - `'unanalysable'`: negated exclude, brace explosion, ambiguous escapes, unprovable syntax,
 *   or no surviving witness found without a formal containment proof (fail closed; cannot be
 *   acknowledged).
 */
function classifyExcludeCanvasIntersection(
  preparedExclude: PreparedExclude,
  canvasGlob: string,
  routeDir: string,
): ExcludeCanvasIntersection {
  const normRouteDir = normalizeGlobForComparison(routeDir).replace(/\/+$/, '');

  // Backslashes in a canvas glob are ambiguous between Windows separators and POSIX glob
  // escapes (e.g. `apps/start\.canvas.tsx`). Never trust slash-normalized prefixes/suffixes.
  if (canvasGlob.includes('\\')) {
    if (
      preparedExclude.kind === 'ready' &&
      preparedExclude.branches.every((b) =>
        branchIsInsideRouteDir(b, preparedExclude.rawHasBackslash, normRouteDir),
      )
    ) {
      return 'none';
    }
    return 'unanalysable';
  }

  // Strip at most one leading `./` to match ESLint flat config semantics.
  const normCanvasGlob = canvasGlob.replace(/^\.\//, '');
  const canvasAlternatives = expandSupportedBraces(normCanvasGlob);
  if (canvasAlternatives === null) return 'unanalysable';

  let result: ExcludeCanvasIntersection = 'none';
  for (const alt of canvasAlternatives) {
    const altPrefix = staticDirPrefix(alt);
    if (
      normRouteDir &&
      altPrefix &&
      !hasDotOrDotDotSegment(altPrefix) &&
      isDirPrefixOf(normRouteDir, altPrefix)
    ) {
      continue;
    }
    if (preparedExclude.kind === 'unanalysable') {
      return 'unanalysable';
    }
    const single = classifyExcludeSingleCanvasGlob(preparedExclude, alt, normRouteDir);
    result = mergeIntersection(result, single);
    if (result === 'unanalysable') return result;
  }
  return result;
}

// Verifies that every non-routeDir wildcard alternative of `canvasGlob` has at least one
// common concrete non-routeDir witness file that survives ALL `acknowledgedExcludes` at once
// (preventing complementary acknowledged excludes like `apps/*.tsx` + `apps/*/**/*.tsx` from
// jointly excluding every file matched by `apps/**/*.tsx`).
function hasCommonSurvivingWitness(
  acknowledgedExcludes: Array<Extract<PreparedExclude, { kind: 'ready' }>>,
  canvasGlob: string,
  routeDir: string,
): boolean {
  if (canvasGlob.includes('\\')) return false;
  const normRouteDir = normalizeGlobForComparison(routeDir).replace(/\/+$/, '');
  const normCanvasGlob = canvasGlob.replace(/^\.\//, '');
  const canvasAlternatives = expandSupportedBraces(normCanvasGlob);
  if (canvasAlternatives === null) return false;

  const combinedAvoid = acknowledgedExcludes.map((p) => p.raw).join(' ');

  for (const alt of canvasAlternatives) {
    const altPrefix = staticDirPrefix(alt);
    if (
      normRouteDir &&
      altPrefix &&
      !hasDotOrDotDotSegment(altPrefix) &&
      isDirPrefixOf(normRouteDir, altPrefix)
    ) {
      continue;
    }
    if (isLiteralCanvasFilePath(alt)) continue;

    // Collect matchers from acknowledged excludes that can actually affect `alt` BEFORE
    // demanding a synthetic witness; if every exclude is disjoint from `alt` (e.g.
    // `{docs/[ab]*.tsx,apps/*.tsx}` with `apps/first.tsx` + `apps/second.tsx`), `alt` is
    // unaffected and needs no witness.
    const combinedMatchers: Array<(input: string) => boolean> = [];
    for (const prepared of acknowledgedExcludes) {
      const nonRouteBranches = prepared.branches.filter(
        (b) => !branchIsInsideRouteDir(b, prepared.rawHasBackslash, normRouteDir),
      );
      const candidateBranches = nonRouteBranches.filter(
        (b) =>
          !(
            !prepared.rawHasBackslash &&
            !b.exHasNonCanonicalSlashes &&
            Boolean(b.exPrefix) &&
            Boolean(altPrefix) &&
            !hasDotOrDotDotSegment(b.exPrefix) &&
            !hasDotOrDotDotSegment(altPrefix) &&
            dirsAreDisjoint(b.exPrefix, altPrefix)
          ),
      );
      if (candidateBranches.length === 0) continue;
      const matchers = collectCandidateMatchers(prepared, candidateBranches);
      if (matchers === null) return false;
      combinedMatchers.push(...matchers);
    }

    if (combinedMatchers.length === 0) continue;

    const witnesses = synthesizeWildcardWitnesses(alt, normRouteDir, combinedAvoid);
    if (witnesses.length === 0) return false;

    const surviving = witnesses.some(
      (w) => !matchersHitAny(combinedMatchers, literalPathAndAncestorCandidates(w)),
    );
    if (!surviving) {
      return false;
    }
  }
  return true;
}

function classifyExcludeSingleCanvasGlob(
  preparedExclude: Extract<PreparedExclude, { kind: 'ready' }>,
  normCanvas: string,
  normRouteDir: string,
): ExcludeCanvasIntersection {
  const canvasPrefix = staticDirPrefix(normCanvas);
  const canvasDir = staticContainingDir(normCanvas);
  const canvasSuffix = fixedTrailingSuffix(normCanvas);
  const isLiteral = isLiteralCanvasFilePath(normCanvas);

  const nonRouteBranches = preparedExclude.branches.filter(
    (b) => !branchIsInsideRouteDir(b, preparedExclude.rawHasBackslash, normRouteDir),
  );
  if (nonRouteBranches.length === 0) {
    return 'none';
  }

  const branchDisjointByPrefix = (b: PreparedExcludeBranch): boolean =>
    !preparedExclude.rawHasBackslash &&
    !b.exHasNonCanonicalSlashes &&
    Boolean(b.exPrefix) &&
    Boolean(canvasPrefix) &&
    !hasDotOrDotDotSegment(b.exPrefix) &&
    !hasDotOrDotDotSegment(canvasPrefix) &&
    dirsAreDisjoint(b.exPrefix, canvasPrefix);

  const candidateBranches = nonRouteBranches.filter((b) => !branchDisjointByPrefix(b));
  if (candidateBranches.length === 0) {
    return 'none';
  }

  const candidateMatchers = collectCandidateMatchers(preparedExclude, candidateBranches);

  if (isLiteral) {
    if (candidateMatchers === null) {
      return 'unanalysable';
    }
    const candidates = literalPathAndAncestorCandidates(normCanvas);
    return matchersHitAny(candidateMatchers, candidates) ? 'total' : 'none';
  }

  // Wildcard canvas glob: synthesize verified concrete non-routeDir witnesses.
  const witnesses = synthesizeWildcardWitnesses(normCanvas, normRouteDir, preparedExclude.raw);
  const canvasRemainder = canvasDir ? normCanvas.slice(canvasDir.length + 1) : normCanvas;
  const canvasIsSingleLevel = !canvasRemainder.includes('/') && !canvasRemainder.includes('**');

  const staticDirHit =
    candidateMatchers !== null &&
    Boolean(canvasDir) &&
    !hasDotOrDotDotSegment(canvasDir) &&
    matchersHitAny(candidateMatchers, dirAndAncestorCandidates(canvasDir));

  // Check whether every remaining branch is proven disjoint by an incompatible file extension
  // suffix. When `canvasIsSingleLevel` is true, every possible parent directory is statically
  // known in `canvasDir` and verified against `candidateMatchers` (no witness needed, so
  // single-level patterns like `apps/[ab]*.tsx` + `**/*.css` are proven disjoint). When wildcard
  // directory segments exist (`!canvasIsSingleLevel`), only allow the suffix shortcut for
  // wildcard file-extension globs (e.g. `**/*.test.ts`, which cannot match a `.canvas.tsx` file
  // under per-config ESLint/picomatch/micromatch ignores), never bare segment names like
  // `**/cache.tmp` or `**/generated`.
  if (
    candidateMatchers !== null &&
    (canvasIsSingleLevel || witnesses.length > 0) &&
    !preparedExclude.rawHasBackslash &&
    canvasSuffix !== null
  ) {
    const allSuffixDisjoint = candidateBranches.every(
      (b) =>
        !b.exHasNonCanonicalSlashes &&
        b.exSuffix !== null &&
        (canvasIsSingleLevel ? b.exSuffix.includes('.') : b.hasWildcardExtensionSuffix) &&
        !canvasSuffix.endsWith(b.exSuffix) &&
        !b.exSuffix.endsWith(canvasSuffix),
    );
    if (allSuffixDisjoint) {
      const witnessAncestorHit = witnesses.some((w) => {
        const ancestors = literalPathAndAncestorCandidates(w).slice(1);
        return ancestors.length > 0 && matchersHitAny(candidateMatchers, ancestors);
      });
      if (!staticDirHit && !witnessAncestorHit) {
        return 'none';
      }
    }
  }

  // Not proven disjoint. Check formal total-containment proofs first (`isSingleCanvasGlobCovered`
  // or `staticDirHit`), then require a verified non-excluded witness to classify as acknowledgeable
  // `'partial'`. If all sampled witnesses are excluded without a formal containment proof, return
  // `'unanalysable'` rather than asserting `'total'`.
  if (
    isSingleCanvasGlobCovered(
      normCanvas,
      candidateBranches.map((b) => b.ex),
    ) ||
    staticDirHit
  ) {
    return 'total';
  }

  if (candidateMatchers === null || witnesses.length === 0) {
    return 'unanalysable';
  }

  const hasNonExcludedWitness = witnesses.some(
    (w) => !matchersHitAny(candidateMatchers, literalPathAndAncestorCandidates(w)),
  );
  return hasNonExcludedWitness ? 'partial' : 'unanalysable';
}

export function validatePolicy(input: unknown): NormalizedPolicy {
  const issues: PolicyValidationIssue[] = [];

  if (!isPlainObject(input)) {
    throw new PolicyValidationError('Policy must be a JSON object.', [
      {
        path: '$',
        code: 'INVALID_ROOT',
        message: 'Policy document root must be a JSON object.',
      },
    ]);
  }

  // Validate schemaVersion first (fail closed immediately on missing/unsupported version)
  if (!('schemaVersion' in input) || input.schemaVersion === undefined) {
    issues.push({
      path: 'schemaVersion',
      code: 'MISSING_SCHEMA_VERSION',
      message: `Policy must declare "schemaVersion": ${SUPPORTED_POLICY_SCHEMA_VERSION}.`,
    });
  } else if (
    typeof input.schemaVersion !== 'number' ||
    !Number.isInteger(input.schemaVersion) ||
    input.schemaVersion !== SUPPORTED_POLICY_SCHEMA_VERSION
  ) {
    issues.push({
      path: 'schemaVersion',
      code: 'UNSUPPORTED_SCHEMA_VERSION',
      message: `Unsupported policy schemaVersion "${String(input.schemaVersion)}". Supported version: ${SUPPORTED_POLICY_SCHEMA_VERSION}.`,
    });
  }

  checkUnknownKeys(input, TOP_LEVEL_KEYS, '', issues);

  // designSystem
  let dsPackage = '';
  let dsPath = '';
  let dsEntryPoints: string[] = [];
  let dsEnforceIntrinsicProps = false;
  if (!isPlainObject(input.designSystem)) {
    issues.push({
      path: 'designSystem',
      code: 'REQUIRED_FIELD',
      message: 'Field "designSystem" must be an object with "package" and "path".',
    });
  } else {
    checkUnknownKeys(input.designSystem, DESIGN_SYSTEM_KEYS, 'designSystem', issues);
    if (
      typeof input.designSystem.package !== 'string' ||
      !input.designSystem.package.trim() ||
      input.designSystem.package.trim() !== input.designSystem.package
    ) {
      issues.push({
        path: 'designSystem.package',
        code: 'INVALID_STRING',
        message: 'Field "designSystem.package" must be a non-empty trimmed package name.',
      });
    } else if (input.designSystem.package.startsWith('@gravity-ui/')) {
      issues.push({
        path: 'designSystem.package',
        code: 'INVALID_DESIGN_SYSTEM_PACKAGE',
        message:
          'Field "designSystem.package" must name the consumer wrapper package, not a direct "@gravity-ui/*" package.',
      });
    } else {
      dsPackage = input.designSystem.package;
    }

    if (typeof input.designSystem.path !== 'string' || !isSafeRelativePath(input.designSystem.path)) {
      issues.push({
        path: 'designSystem.path',
        code: 'INVALID_PATH',
        message: 'Field "designSystem.path" must be a valid relative path inside the repository.',
      });
    } else {
      dsPath = normalizePosixRelativePath(input.designSystem.path);
    }

    dsEntryPoints = validateStringArray(
      input.designSystem.entryPoints,
      'designSystem.entryPoints',
      issues,
    );

    if (input.designSystem.enforceIntrinsicProps !== undefined) {
      if (typeof input.designSystem.enforceIntrinsicProps !== 'boolean') {
        issues.push({
          path: 'designSystem.enforceIntrinsicProps',
          code: 'INVALID_TYPE',
          message: 'Field "designSystem.enforceIntrinsicProps" must be a boolean.',
        });
      } else {
        dsEnforceIntrinsicProps = input.designSystem.enforceIntrinsicProps;
      }
    }
  }

  // gravityAllowlist (strict SemVer exact version pins required)
  const gravityAllowlist: Record<string, string> = {};
  if (!isPlainObject(input.gravityAllowlist)) {
    issues.push({
      path: 'gravityAllowlist',
      code: 'REQUIRED_FIELD',
      message:
        'Field "gravityAllowlist" must be an object mapping "@gravity-ui/*" package names to exact pinned versions.',
    });
  } else {
    const entries = Object.entries(input.gravityAllowlist);
    if (entries.length === 0) {
      issues.push({
        path: 'gravityAllowlist',
        code: 'EMPTY_ALLOWLIST',
        message: 'Field "gravityAllowlist" must declare at least one pinned "@gravity-ui/*" package.',
      });
    }
    for (const [pkg, ver] of entries.sort(([a], [b]) => a.localeCompare(b))) {
      if (!GRAVITY_PKG_RE.test(pkg)) {
        issues.push({
          path: `gravityAllowlist.${pkg}`,
          code: 'INVALID_GRAVITY_PACKAGE',
          message: `gravityAllowlist key "${pkg}" must be a valid "@gravity-ui/*" package name.`,
        });
      }
      if (typeof ver !== 'string' || !EXACT_SEMVER_RE.test(ver)) {
        issues.push({
          path: `gravityAllowlist.${pkg}`,
          code: 'UNPINNED_VERSION',
          message: `gravityAllowlist["${pkg}"] must be a strict exact pinned SemVer version (e.g. "7.51.0"), received "${String(ver)}".`,
        });
      } else {
        gravityAllowlist[pkg] = ver;
      }
    }
  }

  // sources
  let includeGlobs: string[] = [];
  let excludeGlobs: string[] = [];
  if (!isPlainObject(input.sources)) {
    issues.push({
      path: 'sources',
      code: 'REQUIRED_FIELD',
      message: 'Field "sources" must be an object with "include" globs.',
    });
  } else {
    checkUnknownKeys(input.sources, SOURCES_KEYS, 'sources', issues);
    includeGlobs = validateStringArray(input.sources.include, 'sources.include', issues, {
      required: true,
      allowEmpty: false,
    });
    excludeGlobs = validateStringArray(input.sources.exclude, 'sources.exclude', issues, {
      required: false,
      allowEmpty: true,
    });
  }

  // forbiddenIntrinsicElements
  const forbiddenIntrinsicElements: NormalizedForbiddenIntrinsicElement[] = [];
  if (!Array.isArray(input.forbiddenIntrinsicElements)) {
    issues.push({
      path: 'forbiddenIntrinsicElements',
      code: 'REQUIRED_FIELD',
      message: 'Field "forbiddenIntrinsicElements" must be an array of selectors or selector objects.',
    });
  } else {
    input.forbiddenIntrinsicElements.forEach((entry, idx) => {
      const entryPath = `forbiddenIntrinsicElements[${idx}]`;
      if (typeof entry === 'string') {
        const parsed = parseIntrinsicSelector(entry);
        if (!parsed) {
          issues.push({
            path: entryPath,
            code: 'UNSUPPORTED_SELECTOR',
            message: `Unsupported intrinsic selector "${entry}". Supported grammar: tag, tag[attr], tag[attr=val], tag:not([attr]), tag:not([attr=val]).`,
          });
        } else {
          forbiddenIntrinsicElements.push({ selector: parsed });
        }
      } else if (isPlainObject(entry)) {
        checkUnknownKeys(entry, INTRINSIC_OBJ_KEYS, entryPath, issues);
        if (typeof entry.selector !== 'string') {
          issues.push({
            path: `${entryPath}.selector`,
            code: 'REQUIRED_FIELD',
            message: `Field "${entryPath}.selector" must be a selector string.`,
          });
          return;
        }
        const parsed = parseIntrinsicSelector(entry.selector);
        if (!parsed) {
          issues.push({
            path: `${entryPath}.selector`,
            code: 'UNSUPPORTED_SELECTOR',
            message: `Unsupported intrinsic selector "${entry.selector}". Supported grammar: tag, tag[attr], tag[attr=val], tag:not([attr]), tag:not([attr=val]).`,
          });
          return;
        }
        let replacement: string | undefined;
        if (entry.replacement !== undefined) {
          if (typeof entry.replacement !== 'string' || !entry.replacement.trim()) {
            issues.push({
              path: `${entryPath}.replacement`,
              code: 'INVALID_STRING',
              message: `Field "${entryPath}.replacement" must be a non-empty export name.`,
            });
          } else {
            replacement = entry.replacement.trim();
          }
        }
        let reason: string | undefined;
        if (entry.reason !== undefined) {
          if (typeof entry.reason !== 'string') {
            issues.push({
              path: `${entryPath}.reason`,
              code: 'INVALID_STRING',
              message: `Field "${entryPath}.reason" must be a string.`,
            });
          } else {
            reason = entry.reason;
          }
        }
        forbiddenIntrinsicElements.push({ selector: parsed, replacement, reason });
      } else {
        issues.push({
          path: entryPath,
          code: 'INVALID_TYPE',
          message: `Field "${entryPath}" must be a selector string or object.`,
        });
      }
    });
  }

  // forbiddenIntrinsicProps
  const rawForbiddenProps = validateStringArray(
    input.forbiddenIntrinsicProps,
    'forbiddenIntrinsicProps',
    issues,
    { required: true, allowEmpty: true },
  );
  const forbiddenIntrinsicProps: string[] = [];
  rawForbiddenProps.forEach((prop, idx) => {
    if (!PROP_PATTERN_RE.test(prop)) {
      issues.push({
        path: `forbiddenIntrinsicProps[${idx}]`,
        code: 'INVALID_PROP_PATTERN',
        message: `Unsupported intrinsic prop pattern "${prop}". Use an attribute name or prefix wildcard ending with "*" (e.g. "on*").`,
      });
    } else {
      forbiddenIntrinsicProps.push(prop);
    }
  });

  // noRestyle
  let noRestyleEnabled = true;
  let noRestyleProps = ['className', 'style'];
  if (input.noRestyle !== undefined) {
    if (!isPlainObject(input.noRestyle)) {
      issues.push({
        path: 'noRestyle',
        code: 'INVALID_TYPE',
        message: 'Field "noRestyle" must be an object.',
      });
    } else {
      checkUnknownKeys(input.noRestyle, NO_RESTYLE_KEYS, 'noRestyle', issues);
      if (input.noRestyle.enabled !== undefined) {
        if (typeof input.noRestyle.enabled !== 'boolean') {
          issues.push({
            path: 'noRestyle.enabled',
            code: 'INVALID_TYPE',
            message: 'Field "noRestyle.enabled" must be a boolean.',
          });
        } else {
          noRestyleEnabled = input.noRestyle.enabled;
        }
      }
      if (input.noRestyle.forbiddenProps !== undefined) {
        noRestyleProps = validateStringArray(
          input.noRestyle.forbiddenProps,
          'noRestyle.forbiddenProps',
          issues,
          { required: false, allowEmpty: false },
        );
      }
    }
  }

  // forbiddenClassPrefixes
  const rawClassPrefixes = validateStringArray(
    input.forbiddenClassPrefixes,
    'forbiddenClassPrefixes',
    issues,
    { required: true, allowEmpty: true },
  );
  const forbiddenClassPrefixes: string[] = [];
  rawClassPrefixes.forEach((prefix, idx) => {
    if (!CLASS_PREFIX_RE.test(prefix)) {
      issues.push({
        path: `forbiddenClassPrefixes[${idx}]`,
        code: 'INVALID_CLASS_PREFIX',
        message: `Invalid forbiddenClassPrefixes entry "${prefix}". Expected a class prefix like ".g-" or "g-".`,
      });
    } else {
      forbiddenClassPrefixes.push(prefix.startsWith('.') ? prefix.slice(1) : prefix);
    }
  });

  const asciiLowerCase = (value: string): string =>
    value.replace(/[A-Z]/g, (c) => c.toLowerCase());

  // forbiddenCustomPropertyPrefixes (preserve original input array indices in issues)
  const forbiddenCustomPropertyPrefixes: string[] = [];
  if (input.forbiddenCustomPropertyPrefixes !== undefined) {
    if (!Array.isArray(input.forbiddenCustomPropertyPrefixes)) {
      issues.push({
        path: 'forbiddenCustomPropertyPrefixes',
        code: 'INVALID_TYPE',
        message: 'Field "forbiddenCustomPropertyPrefixes" must be an array of strings.',
      });
    } else {
      input.forbiddenCustomPropertyPrefixes.forEach((item, idx) => {
        if (typeof item !== 'string' || item.trim().length === 0) {
          issues.push({
            path: `forbiddenCustomPropertyPrefixes[${idx}]`,
            code: 'INVALID_STRING',
            message: `Field "forbiddenCustomPropertyPrefixes[${idx}]" must be a non-empty string.`,
          });
        } else if (!CUSTOM_PROPERTY_PREFIX_RE.test(item)) {
          issues.push({
            path: `forbiddenCustomPropertyPrefixes[${idx}]`,
            code: 'INVALID_CUSTOM_PROPERTY_PREFIX',
            message: `Invalid forbiddenCustomPropertyPrefixes entry "${item}". Expected a CSS custom-property prefix starting with "--" (for example "--g-").`,
          });
        } else {
          forbiddenCustomPropertyPrefixes.push(item);
        }
      });
    }
  }

  // forbiddenCssTypeSelectors (preserve original input array indices in issues)
  const forbiddenCssTypeSelectors: string[] = [];
  if (input.forbiddenCssTypeSelectors !== undefined) {
    if (!Array.isArray(input.forbiddenCssTypeSelectors)) {
      issues.push({
        path: 'forbiddenCssTypeSelectors',
        code: 'INVALID_TYPE',
        message: 'Field "forbiddenCssTypeSelectors" must be an array of strings.',
      });
    } else {
      input.forbiddenCssTypeSelectors.forEach((item, idx) => {
        if (typeof item !== 'string' || item.trim().length === 0) {
          issues.push({
            path: `forbiddenCssTypeSelectors[${idx}]`,
            code: 'INVALID_STRING',
            message: `Field "forbiddenCssTypeSelectors[${idx}]" must be a non-empty string.`,
          });
        } else if (!CSS_TYPE_SELECTOR_RE.test(item)) {
          issues.push({
            path: `forbiddenCssTypeSelectors[${idx}]`,
            code: 'INVALID_CSS_TYPE_SELECTOR',
            message: `Invalid forbiddenCssTypeSelectors entry "${item}". Expected an HTML element tag name such as "button" or "input" (universal "*" is not allowed).`,
          });
        } else {
          forbiddenCssTypeSelectors.push(asciiLowerCase(item));
        }
      });
    }
  }

  // allowedThemeRoots
  const rawThemeRoots = validateStringArray(input.allowedThemeRoots, 'allowedThemeRoots', issues, {
    required: false,
    allowEmpty: true,
  });
  const allowedThemeRoots: string[] = [];
  rawThemeRoots.forEach((rootSel, idx) => {
    if (!THEME_ROOT_RE.test(rootSel)) {
      issues.push({
        path: `allowedThemeRoots[${idx}]`,
        code: 'INVALID_THEME_ROOT',
        message: `Invalid allowedThemeRoots selector "${rootSel}". Expected a single class selector such as ".g-root_theme_dark".`,
      });
    } else {
      allowedThemeRoots.push(rootSel.slice(1));
    }
  });

  // forbiddenColorLiterals
  const rawColorKinds = validateStringArray(
    input.forbiddenColorLiterals,
    'forbiddenColorLiterals',
    issues,
    { required: true, allowEmpty: true },
  );
  const forbiddenColorLiterals: ColorLiteralKind[] = [];
  rawColorKinds.forEach((kind, idx) => {
    if (!COLOR_KIND_SET.has(kind)) {
      issues.push({
        path: `forbiddenColorLiterals[${idx}]`,
        code: 'INVALID_COLOR_LITERAL_KIND',
        message: `Unsupported color literal kind "${kind}". Supported kinds: ${COLOR_LITERAL_KINDS.join(', ')}.`,
      });
    } else {
      forbiddenColorLiterals.push(kind as ColorLiteralKind);
    }
  });

  // restrictedEntryPoints
  const restrictedEntryPoints: RestrictedEntryPointPolicy[] = [];
  if (input.restrictedEntryPoints !== undefined) {
    if (!Array.isArray(input.restrictedEntryPoints)) {
      issues.push({
        path: 'restrictedEntryPoints',
        code: 'INVALID_TYPE',
        message: 'Field "restrictedEntryPoints" must be an array.',
      });
    } else {
      input.restrictedEntryPoints.forEach((item, idx) => {
        const itemPath = `restrictedEntryPoints[${idx}]`;
        if (!isPlainObject(item)) {
          issues.push({
            path: itemPath,
            code: 'INVALID_TYPE',
            message: `Field "${itemPath}" must be an object.`,
          });
          return;
        }
        checkUnknownKeys(item, RESTRICTED_ENTRY_KEYS, itemPath, issues);
        if (typeof item.entryPoint !== 'string' || !item.entryPoint.trim()) {
          issues.push({
            path: `${itemPath}.entryPoint`,
            code: 'REQUIRED_FIELD',
            message: `Field "${itemPath}.entryPoint" must be a non-empty module specifier.`,
          });
          return;
        }
        const allowedApps = validateStringArray(item.allowedApps, `${itemPath}.allowedApps`, issues);
        const deniedApps = validateStringArray(item.deniedApps, `${itemPath}.deniedApps`, issues);
        let loading: RestrictedEntryPointLoading | undefined;
        if (item.loading !== undefined) {
          if (item.loading !== 'route') {
            issues.push({
              path: `${itemPath}.loading`,
              code: 'INVALID_LOADING_MODE',
              message: `Field "${itemPath}.loading" must be "route", received "${String(item.loading)}".`,
            });
          } else {
            loading = item.loading;
          }
        }
        let restrictedPkg: string | undefined;
        if (item.package !== undefined) {
          if (typeof item.package !== 'string' || !isBarePackageName(item.package.trim())) {
            issues.push({
              path: `${itemPath}.package`,
              code: 'INVALID_PACKAGE_NAME',
              message: `Field "${itemPath}.package" must be a bare package name (not a subpath specifier).`,
            });
          } else {
            restrictedPkg = item.package.trim();
          }
        }
        if (
          allowedApps.length === 0 &&
          deniedApps.length === 0 &&
          loading === undefined &&
          restrictedPkg === undefined
        ) {
          issues.push({
            path: itemPath,
            code: 'MISSING_APP_RULE',
            message: `Field "${itemPath}" must specify at least one of "allowedApps", "deniedApps", "loading", or "package".`,
          });
        }
        let reason: string | undefined;
        if (item.reason !== undefined) {
          if (typeof item.reason !== 'string') {
            issues.push({
              path: `${itemPath}.reason`,
              code: 'INVALID_TYPE',
              message: `Field "${itemPath}.reason" must be a string.`,
            });
          } else {
            reason = item.reason;
          }
        }
        restrictedEntryPoints.push({
          entryPoint: item.entryPoint.trim(),
          allowedApps,
          deniedApps,
          ...(loading !== undefined ? { loading } : {}),
          ...(restrictedPkg !== undefined ? { package: restrictedPkg } : {}),
          reason,
        });
      });
    }
  }

  // deniedLibraries (bare package names only)
  const deniedLibraries: DeniedLibraryPolicy[] = [];
  if (input.deniedLibraries !== undefined) {
    if (!Array.isArray(input.deniedLibraries)) {
      issues.push({
        path: 'deniedLibraries',
        code: 'INVALID_TYPE',
        message: 'Field "deniedLibraries" must be an array.',
      });
    } else {
      input.deniedLibraries.forEach((item, idx) => {
        const itemPath = `deniedLibraries[${idx}]`;
        if (typeof item === 'string' && item.trim()) {
          const pkg = item.trim();
          if (!isBarePackageName(pkg)) {
            issues.push({
              path: itemPath,
              code: 'INVALID_PACKAGE_NAME',
              message: `Field "${itemPath}" ("${pkg}") must be a bare package name (not a subpath specifier). Use "deniedImportSpecifiers" to block a specific entry point or subpath.`,
            });
            return;
          }
          deniedLibraries.push({ package: pkg });
        } else if (isPlainObject(item)) {
          checkUnknownKeys(item, DENIED_LIB_OBJ_KEYS, itemPath, issues);
          if (typeof item.package !== 'string' || !item.package.trim()) {
            issues.push({
              path: `${itemPath}.package`,
              code: 'REQUIRED_FIELD',
              message: `Field "${itemPath}.package" must be a non-empty package name.`,
            });
            return;
          }
          const pkg = item.package.trim();
          if (!isBarePackageName(pkg)) {
            issues.push({
              path: `${itemPath}.package`,
              code: 'INVALID_PACKAGE_NAME',
              message: `Field "${itemPath}.package" ("${pkg}") must be a bare package name (not a subpath specifier). Use "deniedImportSpecifiers" to block a specific entry point or subpath.`,
            });
            return;
          }
          let reason: string | undefined;
          if (item.reason !== undefined) {
            if (typeof item.reason !== 'string') {
              issues.push({
                path: `${itemPath}.reason`,
                code: 'INVALID_TYPE',
                message: `Field "${itemPath}.reason" must be a string.`,
              });
            } else {
              reason = item.reason;
            }
          }
          deniedLibraries.push({ package: pkg, reason });
        } else {
          issues.push({
            path: itemPath,
            code: 'INVALID_TYPE',
            message: `Field "${itemPath}" must be a package name string or object.`,
          });
        }
      });
    }
  }

  // deniedImportSpecifiers (specifiers/subpaths blocked across sources.include minus node_modules)
  const deniedImportSpecifiers: DeniedImportSpecifierPolicy[] = [];
  if (input.deniedImportSpecifiers !== undefined) {
    if (!Array.isArray(input.deniedImportSpecifiers)) {
      issues.push({
        path: 'deniedImportSpecifiers',
        code: 'INVALID_TYPE',
        message: 'Field "deniedImportSpecifiers" must be an array.',
      });
    } else {
      input.deniedImportSpecifiers.forEach((item, idx) => {
        const itemPath = `deniedImportSpecifiers[${idx}]`;
        if (typeof item === 'string') {
          const normalized = item.trim().replace(/\/+$/, '');
          if (!normalized || /\s/.test(normalized)) {
            issues.push({
              path: itemPath,
              code: 'INVALID_STRING',
              message: `Field "${itemPath}" must be a non-empty import specifier without whitespace.`,
            });
            return;
          }
          deniedImportSpecifiers.push({ specifier: normalized });
        } else if (isPlainObject(item)) {
          checkUnknownKeys(item, DENIED_SPECIFIER_OBJ_KEYS, itemPath, issues);
          if (typeof item.specifier !== 'string') {
            issues.push({
              path: `${itemPath}.specifier`,
              code: 'REQUIRED_FIELD',
              message: `Field "${itemPath}.specifier" must be a non-empty import specifier.`,
            });
            return;
          }
          const normalized = item.specifier.trim().replace(/\/+$/, '');
          if (!normalized || /\s/.test(normalized)) {
            issues.push({
              path: `${itemPath}.specifier`,
              code: 'INVALID_STRING',
              message: `Field "${itemPath}.specifier" must be a non-empty import specifier without whitespace.`,
            });
            return;
          }
          let reason: string | undefined;
          if (item.reason !== undefined) {
            if (typeof item.reason !== 'string') {
              issues.push({
                path: `${itemPath}.reason`,
                code: 'INVALID_TYPE',
                message: `Field "${itemPath}.reason" must be a string.`,
              });
            } else {
              reason = item.reason;
            }
          }
          deniedImportSpecifiers.push({ specifier: normalized, reason });
        } else {
          issues.push({
            path: itemPath,
            code: 'INVALID_TYPE',
            message: `Field "${itemPath}" must be a specifier string or object.`,
          });
        }
      });
    }
  }

  // accessibilityException (concrete relative file or directory path)
  let accessibilityException: NormalizedPolicy['accessibilityException'] = null;
  if (input.accessibilityException !== undefined && input.accessibilityException !== null) {
    if (!isPlainObject(input.accessibilityException)) {
      issues.push({
        path: 'accessibilityException',
        code: 'INVALID_TYPE',
        message: 'Field "accessibilityException" must be an object or null.',
      });
    } else {
      checkUnknownKeys(
        input.accessibilityException,
        A11Y_EXCEPTION_KEYS,
        'accessibilityException',
        issues,
      );
      const exPath = input.accessibilityException.path;
      if (typeof exPath !== 'string' || !isSafeRelativePath(exPath)) {
        issues.push({
          path: 'accessibilityException.path',
          code: 'INVALID_PATH',
          message:
            'Field "accessibilityException.path" must be a relative file or directory path inside the repository.',
        });
      } else if (/[*?[\]{}]/.test(exPath)) {
        issues.push({
          path: 'accessibilityException.path',
          code: 'GLOB_NOT_ALLOWED',
          message:
            'Field "accessibilityException.path" must be a concrete file or directory path (glob wildcards are not permitted).',
        });
      } else {
        const allowedIntrinsicElements = validateStringArray(
          input.accessibilityException.allowedIntrinsicElements,
          'accessibilityException.allowedIntrinsicElements',
          issues,
        );
        const allowedIntrinsicProps = validateStringArray(
          input.accessibilityException.allowedIntrinsicProps,
          'accessibilityException.allowedIntrinsicProps',
          issues,
        );
        let reason: string | undefined;
        if (input.accessibilityException.reason !== undefined) {
          if (typeof input.accessibilityException.reason !== 'string') {
            issues.push({
              path: 'accessibilityException.reason',
              code: 'INVALID_TYPE',
              message: 'Field "accessibilityException.reason" must be a string.',
            });
          } else {
            reason = input.accessibilityException.reason;
          }
        }
        accessibilityException = {
          path: normalizePosixRelativePath(exPath),
          allowedIntrinsicElements,
          allowedIntrinsicProps,
          reason,
        };
      }
    }
  }

  // truecanvas (fail closed if enabled and canvas globs cannot be proven covered or non-excluded)
  let truecanvas: NormalizedPolicy['truecanvas'] = null;
  if (input.truecanvas !== undefined) {
    if (!isPlainObject(input.truecanvas)) {
      issues.push({
        path: 'truecanvas',
        code: 'INVALID_TYPE',
        message: 'Field "truecanvas" must be an object.',
      });
    } else {
      checkUnknownKeys(input.truecanvas, TRUECANVAS_KEYS, 'truecanvas', issues);
      if (typeof input.truecanvas.enabled !== 'boolean') {
        issues.push({
          path: 'truecanvas.enabled',
          code: 'REQUIRED_FIELD',
          message: 'Field "truecanvas.enabled" must be a boolean.',
        });
      } else {
        const enabled = input.truecanvas.enabled;
        const rawRouteDir = input.truecanvas.routeDir;
        let routeDir = '';
        if (typeof rawRouteDir !== 'string' || !isSafeRelativePath(rawRouteDir)) {
          issues.push({
            path: 'truecanvas.routeDir',
            code: 'INVALID_PATH',
            message: 'Field "truecanvas.routeDir" must be a non-empty relative path.',
          });
        } else {
          routeDir = normalizePosixRelativePath(rawRouteDir);
        }

        const canvasGlobs =
          input.truecanvas.canvasGlobs !== undefined
            ? validateStringArray(input.truecanvas.canvasGlobs, 'truecanvas.canvasGlobs', issues, {
                required: false,
                allowEmpty: false,
              })
            : ['canvas/**/*.canvas.tsx'];

        const acknowledgedExcludes: TruecanvasAcknowledgedExcludePolicy[] = [];
        const acknowledgedExcludeSet = new Set<string>();
        if (input.truecanvas.acknowledgedExcludes !== undefined) {
          if (!Array.isArray(input.truecanvas.acknowledgedExcludes)) {
            issues.push({
              path: 'truecanvas.acknowledgedExcludes',
              code: 'INVALID_TYPE',
              message: 'Field "truecanvas.acknowledgedExcludes" must be an array.',
            });
          } else {
            input.truecanvas.acknowledgedExcludes.forEach((item, idx) => {
              const itemPath = `truecanvas.acknowledgedExcludes[${idx}]`;
              if (typeof item === 'string') {
                if (item.trim().length === 0) {
                  issues.push({
                    path: itemPath,
                    code: 'INVALID_STRING',
                    message: `Field "${itemPath}" must be a non-empty exclude pattern string.`,
                  });
                  return;
                }
                if (!ACKNOWLEDGED_EXCLUDE_RE.test(item)) {
                  issues.push({
                    path: itemPath,
                    code: 'INVALID_PATTERN',
                    message: `Field "${itemPath}" ("${item}") cannot acknowledge a negated or multiline exclude pattern.`,
                  });
                  return;
                }
                acknowledgedExcludes.push({ pattern: item });
                acknowledgedExcludeSet.add(item);
              } else if (isPlainObject(item)) {
                checkUnknownKeys(item, TRUECANVAS_ACK_EXCLUDE_OBJ_KEYS, itemPath, issues);
                if (typeof item.pattern !== 'string' || item.pattern.trim().length === 0) {
                  issues.push({
                    path: `${itemPath}.pattern`,
                    code: 'INVALID_STRING',
                    message: `Field "${itemPath}.pattern" must be a non-empty exclude pattern string.`,
                  });
                  return;
                }
                if (!ACKNOWLEDGED_EXCLUDE_RE.test(item.pattern)) {
                  issues.push({
                    path: `${itemPath}.pattern`,
                    code: 'INVALID_PATTERN',
                    message: `Field "${itemPath}.pattern" ("${item.pattern}") cannot acknowledge a negated or multiline exclude pattern.`,
                  });
                  return;
                }
                let reason: string | undefined;
                if (item.reason !== undefined) {
                  if (typeof item.reason !== 'string') {
                    issues.push({
                      path: `${itemPath}.reason`,
                      code: 'INVALID_TYPE',
                      message: `Field "${itemPath}.reason" must be a string.`,
                    });
                  } else {
                    reason = item.reason;
                  }
                }
                acknowledgedExcludes.push({
                  pattern: item.pattern,
                  ...(reason !== undefined ? { reason } : {}),
                });
                acknowledgedExcludeSet.add(item.pattern);
              } else {
                issues.push({
                  path: itemPath,
                  code: 'INVALID_TYPE',
                  message: `Field "${itemPath}" must be an exclude pattern string or object.`,
                });
              }
            });
          }
        }

        if (enabled && includeGlobs.length > 0 && canvasGlobs.length > 0) {
          const preparedExcludes = excludeGlobs.map((ex) => prepareExclude(ex));
          for (const canvasGlob of canvasGlobs) {
            const canvasPrefix = staticDirPrefix(canvasGlob);
            // Skip inclusion/exclusion check for canvas globs wholly inside generated routeDir
            if (
              !canvasGlob.includes('\\') &&
              routeDir &&
              canvasPrefix &&
              !hasDotOrDotDotSegment(canvasPrefix) &&
              isDirPrefixOf(routeDir, canvasPrefix)
            ) {
              continue;
            }
            if (!isCanvasGlobCoveredByIncludes(canvasGlob, includeGlobs)) {
              issues.push({
                path: 'sources.include',
                code: 'TRUECANVAS_UNCOVERED_CANVAS_GLOB',
                message: `Truecanvas is enabled, but "sources.include" cannot be proven to cover all canvas files matching "${canvasGlob}".`,
              });
            }

            const acknowledgedPartials: Array<Extract<PreparedExclude, { kind: 'ready' }>> = [];
            for (const prepared of preparedExcludes) {
              const ex = prepared.raw;
              const intersection = classifyExcludeCanvasIntersection(
                prepared,
                canvasGlob,
                routeDir,
              );
              if (intersection === 'none') {
                continue;
              }
              const isAcknowledged = acknowledgedExcludeSet.has(ex);
              if (intersection === 'partial' && isAcknowledged && prepared.kind === 'ready') {
                acknowledgedPartials.push(prepared);
                continue;
              }
              const detail =
                isAcknowledged && intersection === 'total'
                  ? ' This exclusion cannot be acknowledged because it excludes the entire canvas glob or literal canvas path.'
                  : isAcknowledged && intersection === 'unanalysable'
                    ? ' This exclusion cannot be acknowledged because it is negated or cannot be statically analysed.'
                    : '';
              issues.push({
                path: 'sources.exclude',
                code: 'TRUECANVAS_EXCLUDED_CANVAS_GLOB',
                message: `Truecanvas is enabled, and "sources.exclude" entry "${ex}" may exclude non-routeDir canvas files matching "${canvasGlob}".${detail}`,
              });
            }

            if (
              acknowledgedPartials.length > 1 &&
              !hasCommonSurvivingWitness(acknowledgedPartials, canvasGlob, routeDir)
            ) {
              const ackList = acknowledgedPartials.map((p) => `"${p.raw}"`).join(', ');
              issues.push({
                path: 'sources.exclude',
                code: 'TRUECANVAS_EXCLUDED_CANVAS_GLOB',
                message: `Truecanvas is enabled, and acknowledged "sources.exclude" entries (${ackList}) together cannot be proven to leave non-routeDir canvas files matching "${canvasGlob}" in scope.`,
              });
            }
          }
        }

        truecanvas = {
          enabled,
          canvasGlobs,
          routeDir,
          ...(acknowledgedExcludes.length > 0 ? { acknowledgedExcludes } : {}),
        };
      }
    }
  }

  if (issues.length > 0) {
    const summary = issues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join('\n');
    throw new PolicyValidationError(`Policy validation failed (${issues.length} issue(s)):\n${summary}`, issues);
  }

  return {
    schemaVersion: 1,
    designSystem: {
      package: dsPackage,
      path: dsPath,
      entryPoints: dsEntryPoints,
      enforceIntrinsicProps: dsEnforceIntrinsicProps,
    },
    gravityAllowlist,
    sources: {
      include: includeGlobs,
      exclude: excludeGlobs,
    },
    forbiddenIntrinsicElements,
    forbiddenIntrinsicProps,
    noRestyle: {
      enabled: noRestyleEnabled,
      forbiddenProps: noRestyleProps,
    },
    forbiddenClassPrefixes,
    forbiddenCustomPropertyPrefixes,
    forbiddenCssTypeSelectors,
    allowedThemeRoots,
    forbiddenColorLiterals,
    restrictedEntryPoints,
    deniedLibraries,
    deniedImportSpecifiers,
    accessibilityException,
    truecanvas,
  };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashPolicy(policy: NormalizedPolicy): string {
  return crypto.createHash('sha256').update(stableStringify(policy)).digest('hex');
}

export function resolvePolicyPath(cwd: string, policyPath?: string): string {
  if (policyPath) {
    return path.resolve(cwd, policyPath);
  }
  return path.resolve(cwd, DEFAULT_POLICY_FILENAME);
}

export function loadPolicyFromString(rawText: string, sourceLabel: string): LoadedPolicy {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new PolicyValidationError(
      `Policy file is not valid JSON (${sourceLabel}): ${(err as Error).message}`,
      [
        {
          path: '$',
          code: 'INVALID_JSON',
          message: `Failed to parse policy JSON: ${(err as Error).message}`,
        },
      ],
    );
  }

  const policy = validatePolicy(parsed);
  return {
    policy,
    rawPolicy: parsed as Record<string, unknown>,
    policyPath: sourceLabel,
    policyHash: hashPolicy(policy),
  };
}

export function loadPolicyFile(policyPath: string): LoadedPolicy {
  const absPath = path.resolve(policyPath);
  if (!fs.existsSync(absPath)) {
    throw new PolicyValidationError(`Policy file not found: ${absPath}`, [
      {
        path: '$',
        code: 'POLICY_NOT_FOUND',
        message: `Policy file does not exist at "${absPath}".`,
      },
    ]);
  }
  return loadPolicyFromString(fs.readFileSync(absPath, 'utf8'), absPath);
}

export const POLICY_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Gravity UI Compliance Policy',
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'designSystem',
    'gravityAllowlist',
    'sources',
    'forbiddenIntrinsicElements',
    'forbiddenIntrinsicProps',
    'forbiddenClassPrefixes',
    'forbiddenColorLiterals',
  ],
  properties: {
    schemaVersion: { const: SUPPORTED_POLICY_SCHEMA_VERSION },
    designSystem: {
      type: 'object',
      additionalProperties: false,
      required: ['package', 'path'],
      properties: {
        package: { type: 'string', minLength: 1 },
        path: { type: 'string', minLength: 1 },
        entryPoints: { type: 'array', items: { type: 'string', minLength: 1 } },
        enforceIntrinsicProps: { type: 'boolean' },
      },
    },
    gravityAllowlist: {
      type: 'object',
      minProperties: 1,
      propertyNames: { pattern: '^@gravity-ui/[a-z0-9._-]+$' },
      additionalProperties: {
        type: 'string',
        pattern: EXACT_SEMVER_PATTERN,
      },
    },
    sources: {
      type: 'object',
      additionalProperties: false,
      required: ['include'],
      properties: {
        include: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
        exclude: { type: 'array', items: { type: 'string', minLength: 1 } },
      },
    },
    forbiddenIntrinsicElements: {
      type: 'array',
      items: {
        oneOf: [
          { type: 'string', minLength: 1 },
          {
            type: 'object',
            additionalProperties: false,
            required: ['selector'],
            properties: {
              selector: { type: 'string', minLength: 1 },
              replacement: { type: 'string', minLength: 1 },
              reason: { type: 'string' },
            },
          },
        ],
      },
    },
    forbiddenIntrinsicProps: {
      type: 'array',
      items: { type: 'string', pattern: '^[a-zA-Z_$][a-zA-Z0-9_$-]*\\*?$' },
    },
    noRestyle: {
      type: 'object',
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        forbiddenProps: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
      },
    },
    forbiddenClassPrefixes: {
      type: 'array',
      items: { type: 'string', pattern: '^\\.?[a-zA-Z_-][a-zA-Z0-9_-]*$' },
    },
    forbiddenCustomPropertyPrefixes: {
      type: 'array',
      items: { type: 'string', pattern: CUSTOM_PROPERTY_PREFIX_PATTERN },
    },
    forbiddenCssTypeSelectors: {
      type: 'array',
      items: { type: 'string', pattern: CSS_TYPE_SELECTOR_PATTERN },
    },
    allowedThemeRoots: {
      type: 'array',
      items: { type: 'string', pattern: '^\\.[a-zA-Z_][a-zA-Z0-9_-]*$' },
    },
    forbiddenColorLiterals: {
      type: 'array',
      items: { type: 'string', enum: [...COLOR_LITERAL_KINDS] },
    },
    restrictedEntryPoints: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['entryPoint'],
        anyOf: [
          { required: ['allowedApps'], properties: { allowedApps: { minItems: 1 } } },
          { required: ['deniedApps'], properties: { deniedApps: { minItems: 1 } } },
          { required: ['loading'] },
          { required: ['package'] },
        ],
        properties: {
          entryPoint: { type: 'string', minLength: 1 },
          allowedApps: { type: 'array', items: { type: 'string', minLength: 1 } },
          deniedApps: { type: 'array', items: { type: 'string', minLength: 1 } },
          loading: { type: 'string', enum: ['route'] },
          package: { type: 'string', pattern: BARE_PACKAGE_NAME_PATTERN },
          reason: { type: 'string' },
        },
      },
    },
    deniedLibraries: {
      type: 'array',
      items: {
        oneOf: [
          { type: 'string', pattern: BARE_PACKAGE_NAME_PATTERN },
          {
            type: 'object',
            additionalProperties: false,
            required: ['package'],
            properties: {
              package: { type: 'string', pattern: BARE_PACKAGE_NAME_PATTERN },
              reason: { type: 'string' },
            },
          },
        ],
      },
    },
    deniedImportSpecifiers: {
      type: 'array',
      items: {
        oneOf: [
          { type: 'string', minLength: 1 },
          {
            type: 'object',
            additionalProperties: false,
            required: ['specifier'],
            properties: {
              specifier: { type: 'string', minLength: 1 },
              reason: { type: 'string' },
            },
          },
        ],
      },
    },
    accessibilityException: {
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          additionalProperties: false,
          required: ['path'],
          properties: {
            path: { type: 'string', minLength: 1 },
            allowedIntrinsicElements: { type: 'array', items: { type: 'string', minLength: 1 } },
            allowedIntrinsicProps: { type: 'array', items: { type: 'string', minLength: 1 } },
            reason: { type: 'string' },
          },
        },
      ],
    },
    truecanvas: {
      type: 'object',
      additionalProperties: false,
      required: ['enabled', 'routeDir'],
      properties: {
        enabled: { type: 'boolean' },
        canvasGlobs: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
        routeDir: { type: 'string', minLength: 1 },
        acknowledgedExcludes: {
          type: 'array',
          items: {
            oneOf: [
              { type: 'string', minLength: 1, pattern: ACKNOWLEDGED_EXCLUDE_PATTERN },
              {
                type: 'object',
                additionalProperties: false,
                required: ['pattern'],
                properties: {
                  pattern: { type: 'string', minLength: 1, pattern: ACKNOWLEDGED_EXCLUDE_PATTERN },
                  reason: { type: 'string' },
                },
              },
            ],
          },
        },
      },
    },
  },
} as const;
