import path from 'node:path';
import type { Rule } from 'eslint';
import picomatch from 'picomatch';
import type { NormalizedPolicy } from '../policy/index.js';
import type { ComplianceRegistry } from '../registry/index.js';

export interface ComplianceRuleSettings {
  policy: NormalizedPolicy;
  registry: ComplianceRegistry;
  cwd: string;
  /**
   * When present (e.g. during `check --staged`), maps repo-relative POSIX paths of Git-indexed
   * `package.json` files to their staged contents so rules never read working-tree manifests.
   */
  stagedManifests?: ReadonlyMap<string, string>;
  /**
   * When present (e.g. during `check --staged`), the complete set of repo-relative POSIX file
   * paths in the Git index so rules resolve file existence strictly against the staged snapshot.
   */
  stagedFiles?: ReadonlySet<string>;
}

export interface ViolationReplacement {
  package: string;
  export: string;
}

export interface ComplianceViolation {
  ruleId: string;
  file: string;
  line: number;
  column: number;
  message: string;
  severity: 'error' | 'warning';
  replacement: ViolationReplacement | null;
}

export function getRuleSettings(context: Rule.RuleContext): ComplianceRuleSettings | null {
  const fromSettings = (context.settings as Record<string, unknown> | undefined)?.[
    'gravity-compliance'
  ] as ComplianceRuleSettings | undefined;
  if (fromSettings?.policy) {
    return fromSettings;
  }
  const fromOptions = context.options?.[0] as ComplianceRuleSettings | undefined;
  if (fromOptions?.policy) {
    return fromOptions;
  }
  return null;
}

export function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/');
}

export function getRelativeFilePath(context: Rule.RuleContext, cwd: string): string {
  const filename = context.filename ?? context.getFilename?.() ?? '';
  if (!filename || filename === '<input>' || filename === '<text>') {
    return filename;
  }
  const abs = path.isAbsolute(filename) ? filename : path.resolve(cwd, filename);
  return toPosixPath(path.relative(cwd, abs));
}

export function isInsideDesignSystem(relPath: string, policy: NormalizedPolicy): boolean {
  const dsPath = toPosixPath(policy.designSystem.path).replace(/\/+$/, '');
  return relPath === dsPath || relPath.startsWith(`${dsPath}/`);
}

export function isAccessibilityExceptionFile(relPath: string, policy: NormalizedPolicy): boolean {
  if (!policy.accessibilityException) return false;
  const normRel = toPosixPath(relPath);
  const normEx = toPosixPath(policy.accessibilityException.path).replace(/\/+$/, '');
  return normRel === normEx || normRel.startsWith(`${normEx}/`);
}

export function matchesAppPatterns(relPath: string, patterns: string[]): boolean {
  if (patterns.length === 0) return false;
  const normalized = toPosixPath(relPath);
  const expanded = patterns.flatMap((p) => {
    const clean = toPosixPath(p).replace(/^\.\//, '').replace(/\/+$/, '');
    if (/[*?[\]{}]/.test(clean)) return [clean];
    return [clean, `${clean}/**`];
  });
  const matcher = picomatch(expanded, { dot: true });
  return matcher(normalized);
}

export function getPackageNameFromSpecifier(specifier: string): string | null {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/')) {
    return null;
  }
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`;
    }
    return null;
  }
  return specifier.split('/')[0] ?? null;
}

export function resolveDesignSystemReplacement(
  candidateName: string | undefined,
  policy: NormalizedPolicy,
  registry: ComplianceRegistry,
): ViolationReplacement | null {
  if (!candidateName) return null;
  if (registry.designSystem.exports.includes(candidateName)) {
    return {
      package: policy.designSystem.package,
      export: candidateName,
    };
  }
  return null;
}

export function formatReplacementMessage(
  candidateName: string | undefined,
  policy: NormalizedPolicy,
  registry: ComplianceRegistry,
  { allowUnverifiedExplicit = false }: { allowUnverifiedExplicit?: boolean } = {},
): { text: string; replacement: ViolationReplacement | null } {
  const found = resolveDesignSystemReplacement(candidateName, policy, registry);
  if (found) {
    return {
      text: `Use "${found.export}" from "${found.package}" instead.`,
      replacement: found,
    };
  }
  if (allowUnverifiedExplicit && candidateName && !registry.designSystem.found) {
    return {
      text: `Use "${candidateName}" from "${policy.designSystem.package}" instead.`,
      replacement: { package: policy.designSystem.package, export: candidateName },
    };
  }
  return {
    text: `Add and export this primitive in "${policy.designSystem.package}" (${policy.designSystem.path}) before using it in application code.`,
    replacement: null,
  };
}

/**
 * Encodes optional replacement metadata in a parseable bracket suffix when needed,
 * OR keeps clean human text that the CLI can also map cleanly.
 */
export function buildMessageWithGuidance(base: string, guidance: string): string {
  return `${base} ${guidance}`;
}
