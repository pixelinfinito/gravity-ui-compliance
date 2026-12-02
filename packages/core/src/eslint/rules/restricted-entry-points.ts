import fs from 'node:fs';
import path from 'node:path';
import type { Rule } from 'eslint';
import type { NormalizedPolicy, RestrictedEntryPointPolicy } from '../../policy/index.js';
import {
  extractKnownLeadingStringPrefix,
  extractStaticStringExpression,
  extractTsImportTypeSpecifier,
  isModuleLoaderCall,
} from '../ast-helpers.js';
import {
  getPackageNameFromSpecifier,
  getRelativeFilePath,
  getRuleSettings,
  matchesAppPatterns,
  toPosixPath,
} from '../context.js';

type AnyNode = Record<string, any>;

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const INDEX_FILE_RE = /^index\.[cm]?[jt]sx?$/i;

export interface ResolvedEntryModule {
  exactFiles: string[];
  directories: string[];
}

interface ParsedPackageManifest {
  exports?: unknown;
  types?: unknown;
  typings?: unknown;
  module?: unknown;
  main?: unknown;
}

export interface ManifestCache {
  loaded: boolean;
  manifest: ParsedPackageManifest | null;
}

function decodeExportSegmentForReservedCheck(segment: string): string {
  // Decode percent-encoded bytes (excluding `%2f`/`%5c` path-separator escapes) to mirror
  // Node's reserved-segment check for `.`, `..`, and case-insensitive `node_modules`.
  return segment.replace(/%([0-9a-f]{2})/gi, (match, hex: string) => {
    const code = Number.parseInt(hex, 16);
    if (code === 0x2f || code === 0x5c) return match;
    return String.fromCharCode(code);
  });
}

function isValidExportTargetString(target: string): boolean {
  if (!target.startsWith('./')) return false;
  for (const segment of target.slice(2).split(/[\\/]/)) {
    const decoded = decodeExportSegmentForReservedCheck(segment).toLowerCase();
    if (decoded === '.' || decoded === '..' || decoded === 'node_modules') {
      return false;
    }
  }
  return true;
}

function isArrayIndexKey(key: string): boolean {
  if (!/^(?:0|[1-9]\d*)$/.test(key)) return false;
  const num = Number(key);
  return num >= 0 && num < 0xffffffff;
}

type ExportEvalOutcome =
  | { kind: 'target'; target: string }
  | { kind: 'null' }
  | { kind: 'undefined' }
  | { kind: 'invalid' }
  | { kind: 'config-error' };

interface ExportEvalState {
  outcome: ExportEvalOutcome;
  env: ReadonlyMap<string, boolean>;
}

const MAX_EXPORT_EVAL_STATES = 1024;

function withCondition(
  env: ReadonlyMap<string, boolean>,
  key: string,
  active: boolean,
): Map<string, boolean> {
  const next = new Map(env);
  next.set(key, active);
  return next;
}

/**
 * Symbolically evaluates a Node `exports` target value across condition assignments,
 * following Node's `PACKAGE_TARGET_RESOLVE` rules:
 * - `'target'`: resolved valid target path (stops enclosing object & array).
 * - `'config-error'`: invalid conditional object (e.g. contains an array-index key) —
 *   aborts resolution across enclosing objects and arrays without fallback.
 * - `'null'` / `'invalid'`: explicit `null`, empty array `[]`, invalid target string, or
 *   non-object primitive (stops enclosing object, falls through enclosing array).
 * - `'undefined'`: conditional object with no matching key, or nonempty array where every
 *   alternative evaluated to `'undefined'` (falls through both enclosing object and array).
 * - Conditional object keys are evaluated in JSON insertion order; `"default"` is always active
 *   and shadows later keys unless it evaluates to `'undefined'`.
 */
function evalExportTargetSymbolic(
  value: unknown,
  env: ReadonlyMap<string, boolean>,
  budget: { remaining: number },
): ExportEvalState[] {
  if (value === null) {
    return [{ outcome: { kind: 'null' }, env }];
  }
  if (typeof value === 'string') {
    return [
      {
        outcome: isValidExportTargetString(value)
          ? { kind: 'target', target: value }
          : { kind: 'invalid' },
        env,
      },
    ];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return [{ outcome: { kind: 'null' }, env }];
    }
    type FallbackKind = 'undefined' | 'null' | 'invalid';
    let active: Array<{ env: ReadonlyMap<string, boolean>; fallback: FallbackKind }> = [
      { env, fallback: 'undefined' },
    ];
    const results: ExportEvalState[] = [];
    for (const item of value) {
      if (active.length === 0) break;
      const nextActive: Array<{ env: ReadonlyMap<string, boolean>; fallback: FallbackKind }> = [];
      for (const cur of active) {
        const branchStates = evalExportTargetSymbolic(item, cur.env, budget);
        for (const state of branchStates) {
          if (state.outcome.kind === 'target' || state.outcome.kind === 'config-error') {
            results.push(state);
          } else {
            // In Node, a nonempty array returns `undefined` only if every element returned `undefined`;
            // any `null` or `invalid` element records a non-undefined fallback that stops an enclosing object.
            const nextFallback: FallbackKind =
              state.outcome.kind === 'undefined' ? cur.fallback : state.outcome.kind;
            nextActive.push({ env: state.env, fallback: nextFallback });
          }
        }
      }
      active = nextActive;
    }
    for (const cur of active) {
      results.push({ outcome: { kind: cur.fallback }, env: cur.env });
    }
    return results;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.some(isArrayIndexKey)) {
      return [{ outcome: { kind: 'config-error' }, env }];
    }
    let activeEnvs: ReadonlyMap<string, boolean>[] = [env];
    const results: ExportEvalState[] = [];

    for (const key of keys) {
      if (activeEnvs.length === 0) break;
      const nextActiveEnvs: ReadonlyMap<string, boolean>[] = [];

      for (const curEnv of activeEnvs) {
        const known = key === 'default' ? true : curEnv.get(key);

        if (known === true) {
          const branchStates = evalExportTargetSymbolic(record[key], curEnv, budget);
          for (const state of branchStates) {
            if (state.outcome.kind === 'undefined') {
              nextActiveEnvs.push(state.env);
            } else {
              results.push(state);
            }
          }
        } else if (known === false) {
          nextActiveEnvs.push(curEnv);
        } else if (budget.remaining > 0) {
          budget.remaining -= 1;
          const trueEnv = withCondition(curEnv, key, true);
          const branchStates = evalExportTargetSymbolic(record[key], trueEnv, budget);
          for (const state of branchStates) {
            if (state.outcome.kind === 'undefined') {
              nextActiveEnvs.push(state.env);
            } else {
              results.push(state);
            }
          }
          nextActiveEnvs.push(withCondition(curEnv, key, false));
        } else {
          // Budget exhausted: carry env forward without further splitting so `default`/later known keys still run.
          nextActiveEnvs.push(curEnv);
        }
      }
      activeEnvs = nextActiveEnvs;
    }

    for (const curEnv of activeEnvs) {
      results.push({ outcome: { kind: 'undefined' }, env: curEnv });
    }
    return results;
  }
  return [{ outcome: { kind: 'invalid' }, env }];
}

const ENCODED_SEPARATOR_RE = /%2f|%5c/i;

function collectExportTargetStrings(value: unknown, out: string[]): void {
  const seen = new Set<string>(out);
  const states = evalExportTargetSymbolic(value, new Map(), { remaining: MAX_EXPORT_EVAL_STATES });
  for (const state of states) {
    if (
      state.outcome.kind === 'target' &&
      // Targets with encoded path separators (`%2f`/`%5c`) stop array fallback in Node, then fail
      // with `ERR_INVALID_MODULE_SPECIFIER`, so exclude them from ownership after selection.
      !ENCODED_SEPARATOR_RE.test(state.outcome.target) &&
      !seen.has(state.outcome.target)
    ) {
      seen.add(state.outcome.target);
      out.push(state.outcome.target);
    }
  }
}

/**
 * Node's PATTERN_KEY_COMPARE: a longer static prefix before `*` wins; if equal, a longer total
 * pattern key (longer suffix after `*`) wins. Returns positive when `keyA` is more specific.
 */
function compareExportPatternSpecificity(keyA: string, keyB: string): number {
  const baseA = keyA.indexOf('*');
  const baseB = keyB.indexOf('*');
  if (baseA !== baseB) return baseA - baseB;
  return keyA.length - keyB.length;
}

/**
 * Matches `subpath` against a package.json `exports` field following Node's rules:
 * - Returns `null` when `exports` is absent or top-level `null` (Node falls back to `main`).
 * - Otherwise `exports` is authoritative: returns expanded `string[]` targets when matched, or
 *   `[]` when explicitly blocked (e.g. `"./editor": null`) OR omitted from the exports map.
 */
function matchPackageExportSubpath(
  exportsField: unknown,
  subpath: string,
): string[] | null {
  if (exportsField === undefined || exportsField === null) return null;
  if (typeof exportsField === 'string') {
    return subpath === '.' &&
      isValidExportTargetString(exportsField) &&
      !ENCODED_SEPARATOR_RE.test(exportsField)
      ? [exportsField]
      : [];
  }
  if (Array.isArray(exportsField)) {
    if (subpath !== '.') return [];
    const out: string[] = [];
    collectExportTargetStrings(exportsField, out);
    return out;
  }
  if (typeof exportsField !== 'object') {
    // Invalid non-object primitives (e.g. boolean/number) are blocked, never legacy fallback.
    return [];
  }
  const record = exportsField as Record<string, unknown>;
  const keys = Object.keys(record);
  const isSubpathMap = keys.some((k) => k.startsWith('.'));
  if (isSubpathMap && keys.some((k) => !k.startsWith('.'))) {
    // Node rejects exports objects that mix subpath keys (`.`-prefixed) with condition/other keys.
    return [];
  }

  if (!isSubpathMap) {
    if (subpath !== '.') return [];
    const out: string[] = [];
    collectExportTargetStrings(record, out);
    return out;
  }

  if (subpath in record) {
    const out: string[] = [];
    collectExportTargetStrings(record[subpath], out);
    return out;
  }

  // Wildcard subpath patterns (e.g. "./features/*": "./src/features/*/index.ts").
  // Node requires `*` to match at least one character (`>`), and ranks matches by PATTERN_KEY_COMPARE.
  let bestKey: string | null = null;
  let bestMatched = '';
  for (const key of keys) {
    const starIdx = key.indexOf('*');
    if (starIdx === -1 || key.indexOf('*', starIdx + 1) !== -1) continue;
    const prefix = key.slice(0, starIdx);
    const suffix = key.slice(starIdx + 1);
    if (
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix) &&
      subpath.length > prefix.length + suffix.length
    ) {
      if (bestKey === null || compareExportPatternSpecificity(key, bestKey) > 0) {
        bestKey = key;
        bestMatched = subpath.slice(prefix.length, subpath.length - suffix.length);
      }
    }
  }

  if (bestKey !== null) {
    const rawTargets: string[] = [];
    collectExportTargetStrings(record[bestKey], rawTargets);
    return rawTargets.map((t) => t.replace(/\*/g, bestMatched));
  }

  // Authoritative exports map does not expose this subpath.
  return [];
}

function expandTargetToSourceCandidates(relTarget: string, dsPath: string): string[] {
  const candidates = new Set<string>();
  const addWithExtVariants = (p: string) => {
    candidates.add(p);
    const dtsMatch = /^(.*)\.d\.([cm]?)ts$/i.exec(p);
    if (dtsMatch && dtsMatch[1] !== undefined) {
      const base = dtsMatch[1];
      const mod = dtsMatch[2] ?? '';
      if (mod === 'm') {
        candidates.add(`${base}.mts`);
      } else if (mod === 'c') {
        candidates.add(`${base}.cts`);
      } else {
        candidates.add(`${base}.ts`);
        candidates.add(`${base}.tsx`);
      }
      return;
    }
    if (/\.mjs$/i.test(p)) {
      candidates.add(p.replace(/\.mjs$/i, '.mts'));
      candidates.add(p.replace(/\.mjs$/i, '.d.mts'));
    } else if (/\.cjs$/i.test(p)) {
      candidates.add(p.replace(/\.cjs$/i, '.cts'));
      candidates.add(p.replace(/\.cjs$/i, '.d.cts'));
    } else if (/\.js$/i.test(p)) {
      candidates.add(p.replace(/\.js$/i, '.ts'));
      candidates.add(p.replace(/\.js$/i, '.tsx'));
      candidates.add(p.replace(/\.js$/i, '.d.ts'));
      candidates.add(p.replace(/\.js$/i, '.jsx'));
    } else if (/\.jsx$/i.test(p)) {
      candidates.add(p.replace(/\.jsx$/i, '.tsx'));
      candidates.add(p.replace(/\.jsx$/i, '.ts'));
      candidates.add(p.replace(/\.jsx$/i, '.d.ts'));
    }
  };

  addWithExtVariants(relTarget);

  // Map built dist/ or build/ targets back to src/ source equivalents
  const relInsideDs = relTarget.startsWith(`${dsPath}/`) ? relTarget.slice(dsPath.length + 1) : '';
  const buildPrefixMatch = /^(?:dist|build\/esm|build\/cjs|build)\/(.+)$/.exec(relInsideDs);
  if (buildPrefixMatch && buildPrefixMatch[1]) {
    const mapped = `${dsPath}/src/${buildPrefixMatch[1]}`;
    addWithExtVariants(mapped);
  }

  return [...candidates];
}

function buildManifestFieldProbeCandidates(relTarget: string, dsPath: string): string[] {
  const candidates = new Set<string>();
  const addProbesForPath = (p: string) => {
    candidates.add(p);
    if (/\.d\.[cm]?ts$/i.test(p)) {
      for (const expanded of expandTargetToSourceCandidates(p, dsPath)) {
        candidates.add(expanded);
      }
      return;
    }
    if (/\.mjs$/i.test(p)) {
      candidates.add(p.replace(/\.mjs$/i, '.mts'));
      candidates.add(p.replace(/\.mjs$/i, '.d.mts'));
      return;
    }
    if (/\.cjs$/i.test(p)) {
      candidates.add(p.replace(/\.cjs$/i, '.cts'));
      candidates.add(p.replace(/\.cjs$/i, '.d.cts'));
      return;
    }
    if (/\.js$/i.test(p)) {
      candidates.add(p.replace(/\.js$/i, '.ts'));
      candidates.add(p.replace(/\.js$/i, '.tsx'));
      candidates.add(p.replace(/\.js$/i, '.d.ts'));
      candidates.add(p.replace(/\.js$/i, '.jsx'));
      return;
    }
    if (/\.jsx$/i.test(p)) {
      candidates.add(p.replace(/\.jsx$/i, '.tsx'));
      candidates.add(p.replace(/\.jsx$/i, '.ts'));
      candidates.add(p.replace(/\.jsx$/i, '.d.ts'));
      return;
    }
    if (/\.[cm]?tsx?$/i.test(p)) {
      return;
    }
    // Extensionless path: probe file extensions then directory index files
    for (const suffix of [
      '.ts',
      '.tsx',
      '.mts',
      '.cts',
      '.d.ts',
      '.d.mts',
      '.d.cts',
      '.js',
      '.jsx',
      '.mjs',
      '.cjs',
      '/index.ts',
      '/index.tsx',
      '/index.mts',
      '/index.cts',
      '/index.d.ts',
      '/index.d.mts',
      '/index.d.cts',
      '/index.js',
      '/index.jsx',
      '/index.mjs',
      '/index.cjs',
    ]) {
      candidates.add(`${p}${suffix}`);
    }
  };

  addProbesForPath(relTarget);

  // Also probe mapped `src/` equivalents before abandoning a field pointing into `dist/` or `build/`
  const relInsideDs = relTarget.startsWith(`${dsPath}/`) ? relTarget.slice(dsPath.length + 1) : '';
  const buildPrefixMatch = /^(?:dist|build\/esm|build\/cjs|build)\/(.+)$/.exec(relInsideDs);
  if (buildPrefixMatch && buildPrefixMatch[1]) {
    addProbesForPath(`${dsPath}/src/${buildPrefixMatch[1]}`);
  }

  return [...candidates];
}

/**
 * Probes an explicit manifest field (e.g. `main: "./dist/public.js"` or `main: "./src/public"`)
 * identically across working-tree and staged snapshots using `fileExists`.
 */
function resolveManifestFieldFile(
  dsPath: string,
  dsDir: string,
  cwd: string,
  rawField: unknown,
  fileExists: ((relPath: string) => boolean) | null,
): string[] | null {
  if (typeof rawField !== 'string' || !rawField.trim()) return null;
  const absTarget = path.resolve(dsDir, rawField);
  const relTarget = toPosixPath(path.relative(cwd, absTarget));
  if (relTarget !== dsPath && !relTarget.startsWith(`${dsPath}/`)) return null;

  if (fileExists === null) {
    // Caller supplied `stagedManifests` without `stagedFiles`: resolve targets with a recognized
    // JS/TS/declaration extension statically, and fail closed (`[]`) otherwise so lower-priority
    // manifest fields or conventional `src/index.*` are not incorrectly granted ownership.
    if (/\.(?:d\.[cm]?ts|[cm]?[jt]sx?)$/i.test(relTarget)) {
      return expandTargetToSourceCandidates(relTarget, dsPath);
    }
    return [];
  }

  const probeCandidates = buildManifestFieldProbeCandidates(relTarget, dsPath);
  for (const cand of probeCandidates) {
    if (fileExists(cand)) {
      return expandTargetToSourceCandidates(cand, dsPath);
    }
  }
  return null;
}

/**
 * Unified root-entry fallback shared between working-tree and `--staged` runs:
 * resolves the first existing target from `types` -> `typings` -> `module` -> `main`,
 * falling back to conventional `src/index.*` / `index.*` files.
 */
function resolveRootEntryFallback(
  dsPath: string,
  dsDir: string,
  cwd: string,
  manifest: ParsedPackageManifest | null,
  fileExists: ((relPath: string) => boolean) | null,
): string[] {
  if (manifest) {
    for (const field of [manifest.types, manifest.typings, manifest.module, manifest.main]) {
      const resolved = resolveManifestFieldFile(dsPath, dsDir, cwd, field, fileExists);
      if (resolved) {
        return resolved;
      }
    }
  }

  if (fileExists !== null) {
    const conventionalOrder = [
      `${dsPath}/src/index.ts`,
      `${dsPath}/src/index.tsx`,
      `${dsPath}/index.ts`,
      `${dsPath}/index.tsx`,
      `${dsPath}/index.d.ts`,
      `${dsPath}/src/index.mts`,
      `${dsPath}/src/index.cts`,
      `${dsPath}/src/index.js`,
      `${dsPath}/src/index.jsx`,
      `${dsPath}/src/index.mjs`,
      `${dsPath}/src/index.cjs`,
      `${dsPath}/index.mts`,
      `${dsPath}/index.cts`,
      `${dsPath}/index.js`,
      `${dsPath}/index.jsx`,
      `${dsPath}/index.mjs`,
      `${dsPath}/index.cjs`,
    ];
    for (const cand of conventionalOrder) {
      if (fileExists(cand)) {
        return expandTargetToSourceCandidates(cand, dsPath);
      }
    }
  }

  // Virtual lintText fallback when no files exist yet
  return SOURCE_EXTENSIONS.flatMap((ext) => [`${dsPath}/src/index${ext}`, `${dsPath}/index${ext}`]);
}

function loadDesignSystemManifest(
  dsPath: string,
  dsDir: string,
  stagedManifests: ReadonlyMap<string, string> | undefined,
  cache: ManifestCache,
): ParsedPackageManifest | null {
  if (cache.loaded) return cache.manifest;
  cache.loaded = true;

  let rawText: string | null = null;
  if (stagedManifests !== undefined) {
    // Staged snapshot mode: strictly read the Git-indexed manifest, never working-tree disk.
    rawText = stagedManifests.get(`${dsPath}/package.json`) ?? null;
  } else {
    const pkgJsonPath = path.join(dsDir, 'package.json');
    if (fs.existsSync(pkgJsonPath)) {
      try {
        rawText = fs.readFileSync(pkgJsonPath, 'utf8');
      } catch {
        rawText = null;
      }
    }
  }

  if (rawText !== null) {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        cache.manifest = parsed as ParsedPackageManifest;
      }
    } catch {
      cache.manifest = null;
    }
  }
  return cache.manifest;
}

export function resolveEntryPointModule(
  cwd: string,
  policy: NormalizedPolicy,
  entryPoint: string,
  stagedManifests: ReadonlyMap<string, string> | undefined,
  stagedFiles: ReadonlySet<string> | undefined,
  manifestCache: ManifestCache,
): ResolvedEntryModule {
  const dsPkg = policy.designSystem.package;
  let subpath: string;
  if (entryPoint === dsPkg) {
    subpath = '.';
  } else if (entryPoint.startsWith(`${dsPkg}/`)) {
    subpath = `./${entryPoint.slice(dsPkg.length + 1).replace(/\/+$/, '')}`;
  } else {
    return { exactFiles: [], directories: [] };
  }

  const dsPath = toPosixPath(policy.designSystem.path).replace(/\/+$/, '');
  const dsDir = path.resolve(cwd, dsPath);
  const manifest = loadDesignSystemManifest(dsPath, dsDir, stagedManifests, manifestCache);

  const exactFiles = new Set<string>();
  const directories = new Set<string>();

  const matchedTargets = matchPackageExportSubpath(manifest?.exports, subpath);
  if (matchedTargets !== null) {
    for (const rawTarget of matchedTargets) {
      const absTarget = path.resolve(dsDir, rawTarget);
      const relTarget = toPosixPath(path.relative(cwd, absTarget));
      if (relTarget !== dsPath && !relTarget.startsWith(`${dsPath}/`)) continue;

      for (const cand of expandTargetToSourceCandidates(relTarget, dsPath)) {
        exactFiles.add(cand);
        if (subpath !== '.' && INDEX_FILE_RE.test(path.posix.basename(cand))) {
          const dir = path.posix.dirname(cand);
          if (dir !== dsPath && dir !== `${dsPath}/src`) {
            directories.add(dir);
          }
        }
      }
    }
    return { exactFiles: [...exactFiles], directories: [...directories] };
  }

  // Fallback only when package.json has no authoritative `exports` map (absent or top-level `null`)
  const fileExists: ((relPath: string) => boolean) | null =
    stagedFiles !== undefined
      ? (relPath: string) => stagedFiles.has(relPath)
      : stagedManifests !== undefined
        ? null
        : (relPath: string) => {
            const abs = path.resolve(cwd, relPath);
            try {
              return fs.existsSync(abs) && fs.statSync(abs).isFile();
            } catch {
              return false;
            }
          };

  if (subpath === '.') {
    for (const cand of resolveRootEntryFallback(dsPath, dsDir, cwd, manifest, fileExists)) {
      exactFiles.add(cand);
    }
  } else {
    const cleanSub = subpath.slice(2);
    for (const ext of SOURCE_EXTENSIONS) {
      exactFiles.add(`${dsPath}/src/${cleanSub}${ext}`);
      exactFiles.add(`${dsPath}/${cleanSub}${ext}`);
    }
    directories.add(`${dsPath}/src/${cleanSub}`);
    directories.add(`${dsPath}/${cleanSub}`);
  }

  return { exactFiles: [...exactFiles], directories: [...directories] };
}

export function isFileInEntryModule(relPath: string, resolved: ResolvedEntryModule): boolean {
  if (resolved.exactFiles.includes(relPath)) return true;
  return resolved.directories.some((dir) => relPath.startsWith(`${dir}/`));
}

function relativeSpecifierTargetsEntryModule(
  fromRelPath: string,
  relSpecifier: string,
  resolved: ResolvedEntryModule,
): boolean {
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(fromRelPath), relSpecifier));
  if (resolved.directories.includes(joined)) return true;

  const candidates = new Set<string>([joined]);
  if (/\.mjs$/i.test(joined)) {
    candidates.add(joined.replace(/\.mjs$/i, '.mts'));
  } else if (/\.cjs$/i.test(joined)) {
    candidates.add(joined.replace(/\.cjs$/i, '.cts'));
  } else if (/\.js$/i.test(joined)) {
    candidates.add(joined.replace(/\.js$/i, '.ts'));
    candidates.add(joined.replace(/\.js$/i, '.tsx'));
    candidates.add(joined.replace(/\.js$/i, '.jsx'));
  } else {
    for (const ext of SOURCE_EXTENSIONS) {
      candidates.add(`${joined}${ext}`);
      candidates.add(`${joined}/index${ext}`);
    }
  }

  for (const cand of candidates) {
    if (isFileInEntryModule(cand, resolved)) return true;
  }
  return false;
}

/**
 * Only declaration-level `import type` / `export type` is unconditionally erased across all
 * TypeScript emit modes (under `verbatimModuleSyntax: true`, inline `import { type T }` and
 * `export { type T }` still emit runtime `import {}` / `export {}` side-effect statements).
 */
function isDeclarationLevelTypeImport(node: AnyNode): boolean {
  return node.importKind === 'type';
}

function isDeclarationLevelTypeExport(node: AnyNode): boolean {
  return node.exportKind === 'type';
}

export const restrictedEntryPointsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Enforce per-app restricted entry points, route-only dynamic loading, and entry-scoped package ownership declared in the consumer policy.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy, cwd, stagedManifests, stagedFiles } = settings;
    if (policy.restrictedEntryPoints.length === 0) return {};

    const optionScope = (context.options?.[0] as { scope?: 'all' | 'package-only' } | undefined)
      ?.scope;
    const packageOnly = optionScope === 'package-only';

    const relPath = getRelativeFilePath(context, cwd);
    const manifestCache: ManifestCache = { loaded: false, manifest: null };
    const resolvedEntryCache = new Map<string, ResolvedEntryModule>();

    function getResolvedEntry(entryPoint: string): ResolvedEntryModule {
      let hit = resolvedEntryCache.get(entryPoint);
      if (!hit) {
        hit = resolveEntryPointModule(
          cwd,
          policy,
          entryPoint,
          stagedManifests,
          stagedFiles,
          manifestCache,
        );
        resolvedEntryCache.set(entryPoint, hit);
      }
      return hit;
    }

    // Group restricted entries that claim exclusive ownership of a package
    const packageOwners = new Map<string, RestrictedEntryPointPolicy[]>();
    for (const restriction of policy.restrictedEntryPoints) {
      if (!restriction.package) continue;
      const list = packageOwners.get(restriction.package) ?? [];
      list.push(restriction);
      packageOwners.set(restriction.package, list);
    }
    if (packageOnly && packageOwners.size === 0) return {};

    function isPackageAllowedHere(owners: RestrictedEntryPointPolicy[]): boolean {
      return owners.some((r) => isFileInEntryModule(relPath, getResolvedEntry(r.entryPoint)));
    }

    function checkPackageOwnership(
      node: AnyNode,
      pkgName: string,
      ambiguousPrefix?: string,
    ): void {
      const owners = packageOwners.get(pkgName);
      if (!owners || owners.length === 0) return;

      if (!isPackageAllowedHere(owners)) {
        const entryLabels = owners.map((r) => `"${r.entryPoint}"`).join(' or ');
        const firstReason = owners.find((r) => r.reason)?.reason;
        const reasonSuffix = firstReason ? ` (${firstReason})` : '';
        const message = ambiguousPrefix
          ? `Unanalysable dynamic import/require with prefix "${ambiguousPrefix}" may resolve to package "${pkgName}", which may only be imported within restricted entry point ${entryLabels} (not from "${relPath}")${reasonSuffix}.`
          : `Package "${pkgName}" may only be imported within restricted entry point ${entryLabels} (not from "${relPath}")${reasonSuffix}.`;
        context.report({
          node: node as any,
          message,
        });
      }
    }

    function checkSingleEntryRestriction(
      node: AnyNode,
      restriction: RestrictedEntryPointPolicy,
      opts: {
        isDynamicImport: boolean;
        isTypeOnly: boolean;
        viaRelativePath?: boolean;
        ambiguousPrefix?: string;
      },
    ): void {
      const isDenied =
        restriction.deniedApps.length > 0 && matchesAppPatterns(relPath, restriction.deniedApps);
      const notAllowed =
        restriction.allowedApps.length > 0 && !matchesAppPatterns(relPath, restriction.allowedApps);

      if (isDenied || notAllowed) {
        const reasonSuffix = restriction.reason ? ` (${restriction.reason})` : '';
        const message = opts.ambiguousPrefix
          ? `Unanalysable dynamic import/require with prefix "${opts.ambiguousPrefix}" may target restricted entry point "${restriction.entryPoint}", which is not permitted from "${relPath}"${reasonSuffix}.`
          : `Importing restricted entry point "${restriction.entryPoint}" is not permitted from "${relPath}"${reasonSuffix}.`;
        context.report({
          node: node as any,
          message,
        });
        return;
      }

      if (restriction.loading === 'route' && !opts.isDynamicImport && !opts.isTypeOnly) {
        const reasonSuffix = restriction.reason ? ` (${restriction.reason})` : '';
        const message = opts.ambiguousPrefix
          ? `Unanalysable dynamic require() with prefix "${opts.ambiguousPrefix}" may target route-loaded entry point "${restriction.entryPoint}" ("loading": "route"). Use dynamic import() in "${relPath}"${reasonSuffix}.`
          : opts.viaRelativePath
            ? `Restricted entry point "${restriction.entryPoint}" requires route-level dynamic loading ("loading": "route"). Do not statically import or re-export its module from "${relPath}"${reasonSuffix}.`
            : `Restricted entry point "${restriction.entryPoint}" requires route-level dynamic loading ("loading": "route"). Use dynamic import() instead of static import/require in "${relPath}"${reasonSuffix}.`;
        context.report({
          node: node as any,
          message,
        });
      }
    }

    function checkImport(
      node: AnyNode,
      specifier: string,
      opts: { isDynamicImport: boolean; isTypeOnly: boolean },
    ): void {
      // 1. Entry-point restrictions (allowedApps, deniedApps, loading: "route")
      if (!packageOnly) {
        for (const restriction of policy.restrictedEntryPoints) {
          const matchesEntry =
            specifier === restriction.entryPoint ||
            specifier.startsWith(`${restriction.entryPoint}/`);

          if (matchesEntry) {
            checkSingleEntryRestriction(node, restriction, opts);
            continue;
          }

          // Prevent bypassing entry-point restrictions or route-only loading via a relative path
          // from ANY file outside the entry's own module (whether inside designSystem.path or an app).
          if (specifier.startsWith('.')) {
            const resolved = getResolvedEntry(restriction.entryPoint);
            if (
              !isFileInEntryModule(relPath, resolved) &&
              relativeSpecifierTargetsEntryModule(relPath, specifier, resolved)
            ) {
              checkSingleEntryRestriction(node, restriction, {
                ...opts,
                viaRelativePath: true,
              });
            }
          }
        }
      }

      // 2. Entry-scoped package ownership (restriction.package)
      const pkgName = getPackageNameFromSpecifier(specifier);
      if (pkgName) {
        checkPackageOwnership(node, pkgName);
      }
    }

    function checkDynamicOrStaticExpression(
      reportNode: AnyNode,
      exprNode: AnyNode | undefined,
      opts: { isDynamicImport: boolean; isTypeOnly: boolean },
    ): void {
      if (!exprNode) return;
      const staticSpec = extractStaticStringExpression(exprNode, context);
      if (staticSpec !== null) {
        checkImport(reportNode, staticSpec, opts);
        return;
      }

      const leading = extractKnownLeadingStringPrefix(exprNode, context);
      const leadingText = leading.text;
      if (!leadingText) return;

      if (!packageOnly) {
        for (const restriction of policy.restrictedEntryPoints) {
          if (leadingText.startsWith(`${restriction.entryPoint}/`)) {
            // Definite subpath match (known slash boundary): evaluate ONLY this restriction once.
            checkSingleEntryRestriction(reportNode, restriction, opts);
          } else if (leadingText === restriction.entryPoint) {
            // Incomplete prefix without a slash boundary may continue the name (e.g. `editor-lite`)
            // or target the entry itself; report as unanalysable rather than a confirmed import.
            checkSingleEntryRestriction(reportNode, restriction, {
              ...opts,
              ambiguousPrefix: leadingText,
            });
          }
        }
      }

      for (const pkgName of packageOwners.keys()) {
        if (leadingText.startsWith(`${pkgName}/`)) {
          checkPackageOwnership(reportNode, pkgName);
        } else if (leadingText === pkgName) {
          checkPackageOwnership(reportNode, pkgName, leadingText);
        }
      }
    }

    return {
      ImportDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value, {
            isDynamicImport: false,
            isTypeOnly: isDeclarationLevelTypeImport(node),
          });
        }
      },

      TSImportEqualsDeclaration(node: AnyNode) {
        if (node.moduleReference?.type === 'TSExternalModuleReference') {
          checkDynamicOrStaticExpression(node, node.moduleReference.expression, {
            isDynamicImport: false,
            isTypeOnly: isDeclarationLevelTypeImport(node),
          });
        }
      },

      TSImportType(node: AnyNode) {
        const spec = extractTsImportTypeSpecifier(node);
        if (spec !== null) {
          checkImport(node, spec, {
            isDynamicImport: false,
            isTypeOnly: true,
          });
        }
      },

      ExportNamedDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value, {
            isDynamicImport: false,
            isTypeOnly: isDeclarationLevelTypeExport(node),
          });
        }
      },

      ExportAllDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value, {
            isDynamicImport: false,
            isTypeOnly: isDeclarationLevelTypeExport(node),
          });
        }
      },

      ImportExpression(node: AnyNode) {
        checkDynamicOrStaticExpression(node, node.source, {
          isDynamicImport: true,
          isTypeOnly: false,
        });
      },

      CallExpression(node: AnyNode) {
        if (!isModuleLoaderCall(context, node)) return;
        checkDynamicOrStaticExpression(node, node.arguments?.[0], {
          isDynamicImport: false,
          isTypeOnly: false,
        });
      },
    };
  },
};
