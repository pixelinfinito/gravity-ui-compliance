import path from 'node:path';
import gravityStylelintConfig from '@gravity-ui/stylelint-config';
import type { Config } from 'stylelint';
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

export function createStylelintConfig(options: CreateStylelintConfigOptions = {}): Config {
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
    ignoreFiles.push(`${policy.truecanvas.routeDir}/**`);
  }

  const basePlugins =
    options.extendGravityConfig === false
      ? []
      : Array.isArray(gravityStylelintConfig.plugins)
        ? [...gravityStylelintConfig.plugins]
        : [];

  const baseRules =
    options.extendGravityConfig === false ? {} : { ...(gravityStylelintConfig.rules ?? {}) };

  // Defer color-named enforcement to our policy-driven no-hardcoded-colors rule
  // so only policy-configured forbiddenColorLiterals are flagged (with semantic suggestions).
  baseRules['color-named'] = null;

  return {
    ...(options.extendGravityConfig === false ? {} : gravityStylelintConfig),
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
        },
      ],
      [NO_RAW_STYLELINT_SUPPRESSIONS_RULE]: true,
    },
  };
}

export default createStylelintConfig;
