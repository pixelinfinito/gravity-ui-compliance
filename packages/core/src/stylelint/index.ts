import path from 'node:path';
import postcssScss from 'postcss-scss';
import type { Config } from 'stylelint';
import {
  loadOptionalPeerDefaultAsync,
  loadOptionalPeerDefaultSync,
} from '../optional-peer.js';
import {
  loadPolicyFile,
  NormalizedPolicy,
  resolvePolicyPath,
} from '../policy/index.js';
import { ComplianceRegistry, loadRegistry } from '../registry/index.js';
import {
  NO_HARDCODED_COLORS_RULE,
  noHardcodedColorsStylelintPlugin,
} from './rules/no-hardcoded-colors.js';
import {
  NO_RAW_STYLELINT_SUPPRESSIONS_RULE,
  noRawStylelintSuppressionsPlugin,
} from './rules/no-raw-suppressions.js';
import {
  NO_UNKNOWN_TOKENS_RULE,
  noUnknownTokensStylelintPlugin,
} from './rules/no-unknown-tokens.js';
import {
  NO_UNSAFE_OVERRIDES_RULE,
  noUnsafeOverridesStylelintPlugin,
} from './rules/no-unsafe-overrides.js';

export const stylelintPlugins = [
  noHardcodedColorsStylelintPlugin,
  noUnknownTokensStylelintPlugin,
  noUnsafeOverridesStylelintPlugin,
  noRawStylelintSuppressionsPlugin,
];

export {
  NO_HARDCODED_COLORS_RULE,
  NO_RAW_STYLELINT_SUPPRESSIONS_RULE,
  NO_UNKNOWN_TOKENS_RULE,
  NO_UNSAFE_OVERRIDES_RULE,
  noHardcodedColorsStylelintPlugin,
  noRawStylelintSuppressionsPlugin,
  noUnknownTokensStylelintPlugin,
  noUnsafeOverridesStylelintPlugin,
};

export interface CreateStylelintConfigOptions {
  policyPath?: string;
  policy?: NormalizedPolicy;
  registry?: ComplianceRegistry;
  cwd?: string;
  extendGravityConfig?: boolean;
}

const GRAVITY_STYLELINT_MISSING_MSG =
  'Default Stylelint mode requires optional peer "@gravity-ui/stylelint-config", which is not installed. ' +
  'Install "@gravity-ui/stylelint-config" (Stylelint 16) or run with "--boundary-only" / "extendGravityConfig: false" ' +
  '(required for Stylelint 17+ or boundary-only installs).';

function buildStylelintConfig(
  options: CreateStylelintConfigOptions,
  gravityStylelintConfig: Config | null,
): Config {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const policy =
    options.policy ?? loadPolicyFile(resolvePolicyPath(cwd, options.policyPath)).policy;
  const registry = options.registry ?? loadRegistry(cwd, policy).registry;

  const forbiddenClassPrefixes = [
    ...new Set([
      ...policy.forbiddenClassPrefixes,
      ...registry.allInternalClassPrefixes,
    ]),
  ].sort();

  const ignoreFiles = [...policy.sources.exclude];
  if (policy.truecanvas?.enabled && policy.truecanvas.routeDir) {
    const escapedRouteDir = policy.truecanvas.routeDir
      .replace(/[\\*?[\]{}()!+@|"]/g, '\\$&')
      .replace(/^#/, '\\#');
    ignoreFiles.push(`${escapedRouteDir}/**`);
  }

  const extendGravity = gravityStylelintConfig !== null;

  const basePlugins =
    !extendGravity
      ? []
      : Array.isArray(gravityStylelintConfig.plugins)
        ? [...gravityStylelintConfig.plugins]
        : [];

  const baseRules = !extendGravity ? {} : { ...(gravityStylelintConfig.rules ?? {}) };

  if (extendGravity) {
    // Defer color-named enforcement to our policy-driven no-hardcoded-colors rule
    // so only policy-configured forbiddenColorLiterals are flagged (with semantic suggestions).
    baseRules['color-named'] = null;
  }

  return {
    ...(extendGravity ? gravityStylelintConfig : { customSyntax: postcssScss }),
    ignoreFiles,
    plugins: [...basePlugins, ...stylelintPlugins],
    rules: {
      ...baseRules,
      [NO_HARDCODED_COLORS_RULE]: [
        true,
        {
          forbiddenColorLiterals: policy.forbiddenColorLiterals,
        },
      ],
      [NO_UNKNOWN_TOKENS_RULE]: [
        true,
        {
          declaredCssVariables: registry.allDeclaredCssVariables,
          ownedTokenPrefixes: registry.allOwnedTokenPrefixes,
        },
      ],
      [NO_UNSAFE_OVERRIDES_RULE]: [
        true,
        {
          forbiddenClassPrefixes,
          allowedThemeRoots: policy.allowedThemeRoots,
          forbiddenCustomPropertyPrefixes: policy.forbiddenCustomPropertyPrefixes,
          forbiddenCssTypeSelectors: policy.forbiddenCssTypeSelectors,
          designSystemPath: policy.designSystem.path,
          cwd,
        },
      ],
      [NO_RAW_STYLELINT_SUPPRESSIONS_RULE]: true,
    },
  };
}

export function createStylelintConfig(options: CreateStylelintConfigOptions = {}): Config {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const extendGravity = options.extendGravityConfig !== false;
  const gravityConfig = extendGravity
    ? loadOptionalPeerDefaultSync<Config>(
        '@gravity-ui/stylelint-config',
        '.',
        cwd,
        GRAVITY_STYLELINT_MISSING_MSG,
        'createStylelintConfigAsync()',
      )
    : null;
  return buildStylelintConfig(options, gravityConfig);
}

export async function createStylelintConfigAsync(
  options: CreateStylelintConfigOptions = {},
): Promise<Config> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const extendGravity = options.extendGravityConfig !== false;
  const gravityConfig = extendGravity
    ? await loadOptionalPeerDefaultAsync<Config>(
        '@gravity-ui/stylelint-config',
        '.',
        cwd,
        GRAVITY_STYLELINT_MISSING_MSG,
      )
    : null;
  return buildStylelintConfig(options, gravityConfig);
}

export default createStylelintConfig;
