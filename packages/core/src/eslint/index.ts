import fs from 'node:fs';
import path from 'node:path';
import gravityBaseConfig from '@gravity-ui/eslint-config';
import gravityA11yConfig from '@gravity-ui/eslint-config/a11y';
import gravityReactConfig from '@gravity-ui/eslint-config/react';
import typescriptParser from '@typescript-eslint/parser';
import type { ESLint, Linter } from 'eslint';
import { PACKAGE_NAME, PACKAGE_VERSION } from '../package-info.js';
import {
  loadPolicyFile,
  NormalizedPolicy,
  resolvePolicyPath,
} from '../policy/index.js';
import { ComplianceRegistry, loadRegistry } from '../registry/index.js';
import type { ComplianceRuleSettings } from './context.js';
import { noDeniedImportSpecifiersRule } from './rules/no-denied-import-specifiers.js';
import { noDirectGravityImportRule } from './rules/no-direct-gravity-import.js';
import { noForbiddenIntrinsicElementsRule } from './rules/no-forbidden-intrinsic-elements.js';
import { noForbiddenIntrinsicPropsRule } from './rules/no-forbidden-intrinsic-props.js';
import { noHardcodedColorsEslintRule } from './rules/no-hardcoded-colors.js';
import { noRawSuppressionsRule } from './rules/no-raw-suppressions.js';
import { noRestyleRule } from './rules/no-restyle.js';
import { noUnknownTokensEslintRule } from './rules/no-unknown-tokens.js';
import { noUnsafeOverridesEslintRule } from './rules/no-unsafe-overrides.js';
import { restrictedEntryPointsRule } from './rules/restricted-entry-points.js';
import { validComponentPropsRule } from './rules/valid-component-props.js';

export * from './context.js';

export const eslintPlugin: ESLint.Plugin = {
  meta: {
    name: PACKAGE_NAME,
    version: PACKAGE_VERSION,
  },
  rules: {
    'no-denied-import-specifiers': noDeniedImportSpecifiersRule,
    'no-direct-gravity-import': noDirectGravityImportRule,
    'restricted-entry-points': restrictedEntryPointsRule,
    'no-forbidden-intrinsic-elements': noForbiddenIntrinsicElementsRule,
    'no-forbidden-intrinsic-props': noForbiddenIntrinsicPropsRule,
    'no-restyle': noRestyleRule,
    'valid-component-props': validComponentPropsRule,
    'no-hardcoded-colors': noHardcodedColorsEslintRule,
    'no-unknown-tokens': noUnknownTokensEslintRule,
    'no-unsafe-overrides': noUnsafeOverridesEslintRule,
    'no-raw-suppressions': noRawSuppressionsRule,
  },
};

const BOUNDARY_LANGUAGE_OPTIONS: Linter.LanguageOptions = {
  parser: typescriptParser as unknown as Linter.Parser,
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: {
      jsx: true,
    },
  },
};

const DENIED_SPECIFIERS_IGNORES = ['**/node_modules/**', '**/.git/**'];

function isGlobalIgnoreOnlyConfig(config: Linter.Config): boolean {
  return Object.keys(config).every((key) => key === 'ignores' || key === 'name');
}

export interface CreateEslintConfigOptions {
  policyPath?: string;
  policy?: NormalizedPolicy;
  registry?: ComplianceRegistry;
  cwd?: string;
  typeChecked?: boolean;
  tsconfigPath?: string;
  extendGravityConfig?: boolean;
  stagedManifests?: ReadonlyMap<string, string>;
  stagedFiles?: ReadonlySet<string>;
}

const STYLESHEET_EXT_RE = /\.(css|scss|less|sass)$/i;
// Must accept exactly the extensions the CLI routes to ESLint (`/\.[cm]?[jt]sx?$/` in cli/runner.ts).
const JS_TS_FILES_GLOB = '**/*.{js,jsx,mjs,cjs,mjsx,cjsx,ts,tsx,mts,cts,mtsx,ctsx}';

function expandCommaBracesBounded(pattern: string, maxExpansions = 64): string[] {
  const results: string[] = [];
  const queue: string[] = [pattern];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    let start = -1;
    let end = -1;
    for (let i = 0; i < cur.length; i++) {
      if (cur[i] === '{') {
        start = i;
      } else if (cur[i] === '}' && start !== -1) {
        const inner = cur.slice(start + 1, i);
        if (inner.includes(',')) {
          end = i;
          break;
        }
        start = -1;
      }
    }
    if (start === -1 || end === -1) {
      results.push(cur);
      continue;
    }
    const prefix = cur.slice(0, start);
    const suffix = cur.slice(end + 1);
    const parts = cur.slice(start + 1, end).split(',');
    if (results.length + queue.length + parts.length > maxExpansions) {
      return [pattern];
    }
    for (const part of parts) {
      queue.push(`${prefix}${part}${suffix}`);
    }
  }
  return results;
}

/**
 * Narrows policy include globs to JS/TS sources. Each emitted entry is an ESLint AND-pattern
 * (`[glob, JS_TS_FILES_GLOB]`), so the compliance config can never apply to a stylesheet whatever
 * the glob's spelling; globs that are provably stylesheet-only are dropped entirely.
 */
function toJsTsGlobs(includeGlobs: string[]): string[][] {
  return toCandidateJsTsGlobs(includeGlobs).map((glob) => [glob, JS_TS_FILES_GLOB]);
}

/**
 * A glob is dropped only when every branch provably targets stylesheets. Everything else is kept
 * verbatim (never rewritten), because the AND-pattern with `JS_TS_FILES_GLOB` already removes
 * stylesheets. Negated globs and globs containing escapes are never treated as stylesheet-only.
 */
function isStylesheetOnlyGlob(glob: string): boolean {
  if (glob.startsWith('!') || glob.includes('\\')) {
    return false;
  }
  const expanded = expandCommaBracesBounded(glob);
  return expanded.every((g) => STYLESHEET_EXT_RE.test(g));
}

function toCandidateJsTsGlobs(includeGlobs: string[]): string[] {
  return includeGlobs.filter((glob) => !isStylesheetOnlyGlob(glob));
}

function resolveReactVersion(cwd: string): string {
  let cur = path.resolve(cwd);
  for (let i = 0; i < 6; i++) {
    const reactPkg = path.join(cur, 'node_modules', 'react', 'package.json');
    if (fs.existsSync(reactPkg)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(reactPkg, 'utf8')) as { version?: string };
        if (parsed.version) return parsed.version;
      } catch {
        // Fallback below
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '19.0';
}

export function createEslintConfig(options: CreateEslintConfigOptions = {}): Linter.Config[] {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const policy =
    options.policy ?? loadPolicyFile(resolvePolicyPath(cwd, options.policyPath)).policy;
  const registry = options.registry ?? loadRegistry(cwd, policy).registry;

  const settings: ComplianceRuleSettings = {
    policy,
    registry,
    cwd,
    ...(options.stagedManifests !== undefined ? { stagedManifests: options.stagedManifests } : {}),
    ...(options.stagedFiles !== undefined ? { stagedFiles: options.stagedFiles } : {}),
  };

  const files = toJsTsGlobs(policy.sources.include);
  const ignores = [...policy.sources.exclude];
  if (policy.truecanvas?.enabled && policy.truecanvas.routeDir) {
    ignores.push(`${policy.truecanvas.routeDir}/**`);
  }

  const hasDeniedSpecifiers = policy.deniedImportSpecifiers.length > 0;
  const extendGravity = options.extendGravityConfig !== false;
  const rawBaseConfigs: Linter.Config[] = extendGravity
    ? [...gravityBaseConfig, ...gravityReactConfig, ...gravityA11yConfig]
    : [];

  // When deniedImportSpecifiers is configured, its file scope is sources.include minus
  // node_modules (independent of sources.exclude), so sources.exclude is applied as a
  // per-config ignore on baseConfigs + complianceConfig rather than a global ignore.
  const baseConfigs: Linter.Config[] =
    hasDeniedSpecifiers && ignores.length > 0
      ? rawBaseConfigs.map((cfg) =>
          isGlobalIgnoreOnlyConfig(cfg)
            ? cfg
            : {
                ...cfg,
                ignores: [...(cfg.ignores ?? []), ...ignores],
              },
        )
      : rawBaseConfigs;

  const ignoresConfig: Linter.Config = {
    name: 'gravity-compliance/ignores',
    ignores: hasDeniedSpecifiers ? [...DENIED_SPECIFIERS_IGNORES] : ignores,
  };

  // Do NOT broaden ESLint scope to the entire repo if policy.sources.include has zero JS/TS globs
  if (files.length === 0) {
    return [ignoresConfig, ...baseConfigs];
  }

  const tsSafetyRules: Linter.RulesRecord = {};
  if (extendGravity) {
    tsSafetyRules['react/react-in-jsx-scope'] = 'off';
    tsSafetyRules['@typescript-eslint/ban-ts-comment'] = [
      'error',
      {
        'ts-expect-error': true,
        'ts-ignore': true,
        'ts-nocheck': true,
        'ts-check': false,
      },
    ];
    tsSafetyRules['@typescript-eslint/no-explicit-any'] = 'error';

    if (options.typeChecked) {
      tsSafetyRules['@typescript-eslint/no-unsafe-assignment'] = 'error';
      tsSafetyRules['@typescript-eslint/no-unsafe-argument'] = 'error';
      tsSafetyRules['@typescript-eslint/no-unsafe-member-access'] = 'error';
      tsSafetyRules['@typescript-eslint/no-unsafe-call'] = 'error';
      tsSafetyRules['@typescript-eslint/no-unsafe-return'] = 'error';
    }
  }

  const complianceConfig: Linter.Config = {
    name: 'gravity-compliance/gate',
    files,
    ignores,
    linterOptions: {
      noInlineConfig: true,
    },
    plugins: {
      'gravity-compliance': eslintPlugin,
    },
    settings: {
      'gravity-compliance': settings,
      ...(extendGravity
        ? {
            react: {
              version: resolveReactVersion(cwd),
            },
          }
        : {}),
    },
    ...(extendGravity
      ? options.typeChecked
        ? {
            languageOptions: {
              parserOptions: {
                project: options.tsconfigPath ?? './tsconfig.json',
                tsconfigRootDir: cwd,
              },
            },
          }
        : {}
      : {
          languageOptions: BOUNDARY_LANGUAGE_OPTIONS,
        }),
    rules: {
      ...tsSafetyRules,
      'gravity-compliance/no-direct-gravity-import': 'error',
      'gravity-compliance/restricted-entry-points': 'error',
      'gravity-compliance/no-forbidden-intrinsic-elements': 'error',
      'gravity-compliance/no-forbidden-intrinsic-props': 'error',
      'gravity-compliance/no-restyle': policy.noRestyle.enabled ? 'error' : 'off',
      'gravity-compliance/valid-component-props': 'error',
      'gravity-compliance/no-hardcoded-colors':
        policy.forbiddenColorLiterals.length > 0 ? 'error' : 'off',
      'gravity-compliance/no-unknown-tokens': 'error',
      'gravity-compliance/no-unsafe-overrides': 'error',
      'gravity-compliance/no-raw-suppressions': 'error',
    },
  };

  if (!hasDeniedSpecifiers) {
    return [ignoresConfig, ...baseConfigs, complianceConfig];
  }

  // Fallback parser for files excluded by sources.exclude (e.g. tests) that still match
  // sources.include; placed before baseConfigs so non-excluded files keep Gravity's parsers.
  const deniedSpecifiersParserConfig: Linter.Config = {
    name: 'gravity-compliance/denied-import-specifiers-parser',
    files,
    ignores: [...DENIED_SPECIFIERS_IGNORES],
    languageOptions: BOUNDARY_LANGUAGE_OPTIONS,
  };

  const deniedSpecifiersConfig: Linter.Config = {
    name: 'gravity-compliance/denied-import-specifiers',
    files,
    ignores: [...DENIED_SPECIFIERS_IGNORES],
    linterOptions: {
      noInlineConfig: true,
    },
    plugins: {
      'gravity-compliance': eslintPlugin,
    },
    settings: {
      'gravity-compliance': settings,
    },
    rules: {
      'gravity-compliance/no-denied-import-specifiers': 'error',
    },
  };

  return [
    ignoresConfig,
    deniedSpecifiersParserConfig,
    ...baseConfigs,
    complianceConfig,
    deniedSpecifiersConfig,
  ];
}

export default createEslintConfig;
