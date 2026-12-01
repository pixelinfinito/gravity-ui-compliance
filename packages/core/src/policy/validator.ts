import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
} from './types.js';

export const EXACT_SEMVER_PATTERN =
  '^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$';
const EXACT_SEMVER_RE = new RegExp(EXACT_SEMVER_PATTERN);
const GRAVITY_PKG_RE = /^@gravity-ui\/[a-z0-9._-]+$/;
const BARE_PACKAGE_NAME_PATTERN =
  '^(?:@(?:[a-zA-Z0-9-_~][a-zA-Z0-9-._~]*|\\.[a-zA-Z0-9-_~][a-zA-Z0-9-._~]*|\\.\\.[a-zA-Z0-9-._~]+)/[a-zA-Z0-9-_~][a-zA-Z0-9-._~]*|[a-zA-Z0-9-~][a-zA-Z0-9-._~]*)$';
const BARE_PACKAGE_NAME_RE = new RegExp(BARE_PACKAGE_NAME_PATTERN);
const CLASS_PREFIX_RE = /^\.?[a-zA-Z_-][a-zA-Z0-9_-]*$/;
const THEME_ROOT_RE = /^\.[a-zA-Z_][a-zA-Z0-9_-]*$/;
const PROP_PATTERN_RE = /^[a-zA-Z_$][a-zA-Z0-9_$-]*\*?$/;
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
const TRUECANVAS_KEYS = new Set(['enabled', 'canvasGlobs', 'routeDir']);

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

/**
 * Extracts the static leading directory prefix before the first glob metacharacter.
 */
function staticDirPrefix(glob: string): string {
  const norm = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = norm.split('/');
  const prefix: string[] = [];
  for (const part of parts) {
    if (/[*?[\]{}()!+@]/.test(part)) break;
    prefix.push(part);
  }
  return prefix.join('/');
}

const MAX_BRACE_EXPANSIONS = 64;

/**
 * Expands comma-separated brace alternations like `*.{ts,tsx}` with a bounded total budget.
 * Leaves non-alternation braces (such as `{canvas}`, which picomatch treats literally) intact,
 * and returns `null` if expansion would exceed `budget`. Iterative (no recursion), and the
 * budget counts pending branches, so many consecutive groups fail closed before doing work.
 */
function expandSupportedBraces(glob: string, budget = MAX_BRACE_EXPANSIONS): string[] | null {
  const done: string[] = [];
  const pending: string[] = [glob];
  while (pending.length > 0) {
    const current = pending.pop()!;
    const match = /\{([^{}]+,[^{}]+)\}/.exec(current);
    if (!match || !match[1]) {
      done.push(current);
      continue;
    }
    const items = match[1].split(',');
    // Every pending branch yields at least one result.
    if (done.length + pending.length + items.length > budget) return null;
    const before = current.slice(0, match.index);
    const after = current.slice(match.index + match[0].length);
    for (let k = items.length - 1; k >= 0; k--) {
      pending.push(`${before}${items[k]}${after}`);
    }
  }
  return done;
}

const GLOB_META_RE = /[*?[\]{}()!+@]/;

/**
 * Extracts a deterministic literal trailing suffix (e.g. `.canvas.tsx`, `.tsx`, `.test.ts`)
 * ONLY when no glob metacharacters appear in that suffix.
 */
function fixedTrailingSuffix(glob: string): string | null {
  const base = glob.split('/').pop() ?? '';
  if (!base || base === '**' || base === '*') return null;
  const lastStar = base.lastIndexOf('*');
  if (lastStar === -1) {
    return GLOB_META_RE.test(base) ? null : base;
  }
  const suffix = base.slice(lastStar + 1);
  if (!suffix || GLOB_META_RE.test(suffix)) return null;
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
  if (!GLOB_META_RE.test(normGlob)) {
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
  const normCanvas = canvasGlob.replace(/\\/g, '/').replace(/^\.\//, '');
  const cleanedIncludes = includeGlobs.map((g) => g.replace(/\\/g, '/').replace(/^\.\//, ''));
  // Identical patterns cover each other regardless of their syntax.
  if (cleanedIncludes.includes(normCanvas)) return true;
  const canvasAlternatives = expandSupportedBraces(normCanvas);
  if (canvasAlternatives === null) return false;
  return canvasAlternatives.every((alt) => isSingleCanvasGlobCovered(alt, cleanedIncludes));
}

function isSingleCanvasGlobCovered(normCanvas: string, cleanedIncludes: string[]): boolean {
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
      if (/[?[\]{}()!+@]/.test(inc)) continue;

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
        if (!litSuffix.includes('*') && !litSuffix.includes('/') && !GLOB_META_RE.test(litSuffix)) {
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
          if (!litSuffix.includes('*') && !litSuffix.includes('/') && !GLOB_META_RE.test(litSuffix)) {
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

/**
 * Fail-closed check proving whether an exclude pattern can intersect non-routeDir files
 * matched by `canvasGlob`. Returns true (rejects) whenever intersection cannot be ruled out
 * (including negated excludes `!foo` and unexpandable brace explosions).
 */
function excludeCanIntersectCanvasGlob(
  excludeGlob: string,
  canvasGlob: string,
  routeDir: string,
): boolean {
  const normCanvasGlob = canvasGlob.replace(/\\/g, '/').replace(/^\.\//, '');
  const canvasAlternatives = expandSupportedBraces(normCanvasGlob);
  if (canvasAlternatives === null) return true;
  return canvasAlternatives.some((alt) => excludeCanIntersectSingleCanvasGlob(excludeGlob, alt, routeDir));
}

function excludeCanIntersectSingleCanvasGlob(
  excludeGlob: string,
  normCanvas: string,
  routeDir: string,
): boolean {
  const canvasPrefix = staticDirPrefix(normCanvas);
  const canvasSuffix = fixedTrailingSuffix(normCanvas);
  const normRouteDir = routeDir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

  const cleaned = excludeGlob.replace(/\\/g, '/').replace(/^\.\//, '');
  if (cleaned.startsWith('!')) {
    // Negated excludes match everything outside their target — fail closed
    return true;
  }

  const expanded = expandSupportedBraces(cleaned);
  if (expanded === null) {
    // Unprovable expansion budget — fail closed
    return true;
  }

  for (const ex of expanded) {
    if (ex.startsWith('!')) return true;

    const exPrefix = staticDirPrefix(ex);
    if (normRouteDir && exPrefix && isDirPrefixOf(normRouteDir, exPrefix)) {
      continue;
    }
    if (exPrefix && canvasPrefix && dirsAreDisjoint(exPrefix, canvasPrefix)) {
      continue;
    }

    const exSuffix = fixedTrailingSuffix(ex);
    if (
      exSuffix &&
      canvasSuffix &&
      !canvasSuffix.endsWith(exSuffix) &&
      !exSuffix.endsWith(canvasSuffix)
    ) {
      continue;
    }

    return true;
  }
  return false;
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

        if (enabled && includeGlobs.length > 0 && canvasGlobs.length > 0) {
          for (const canvasGlob of canvasGlobs) {
            const canvasPrefix = staticDirPrefix(canvasGlob);
            // Skip inclusion/exclusion check for canvas globs wholly inside generated routeDir
            if (routeDir && canvasPrefix && isDirPrefixOf(routeDir, canvasPrefix)) {
              continue;
            }
            if (!isCanvasGlobCoveredByIncludes(canvasGlob, includeGlobs)) {
              issues.push({
                path: 'sources.include',
                code: 'TRUECANVAS_UNCOVERED_CANVAS_GLOB',
                message: `Truecanvas is enabled, but "sources.include" cannot be proven to cover all canvas files matching "${canvasGlob}".`,
              });
            }

            for (const ex of excludeGlobs) {
              if (excludeCanIntersectCanvasGlob(ex, canvasGlob, routeDir)) {
                issues.push({
                  path: 'sources.exclude',
                  code: 'TRUECANVAS_EXCLUDED_CANVAS_GLOB',
                  message: `Truecanvas is enabled, and "sources.exclude" entry "${ex}" may exclude non-routeDir canvas files matching "${canvasGlob}".`,
                });
              }
            }
          }
        }

        truecanvas = {
          enabled,
          canvasGlobs,
          routeDir,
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
      },
    },
  },
} as const;
