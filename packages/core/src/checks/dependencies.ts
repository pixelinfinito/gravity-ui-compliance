import fs from 'node:fs';
import path from 'node:path';
import type { ComplianceViolation } from '../eslint/context.js';
import type { NormalizedPolicy } from '../policy/index.js';
import { walkFilesSorted } from '../registry/css-extractor.js';
import { resolvePackageDir } from '../registry/gravity-extractor.js';

interface ManifestShape {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

const DEP_SECTIONS: Array<keyof ManifestShape> = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

function findLineNumber(rawText: string, pkgName: string): number {
  const lines = rawText.split(/\r?\n/);
  const needle = `"${pkgName}"`;
  const idx = lines.findIndex((line) => line.includes(needle));
  return idx === -1 ? 1 : idx + 1;
}

export function checkDependencyPolicy(
  workspaceRoot: string,
  policy: NormalizedPolicy,
  options: { manifestOverrides?: Map<string, string> } = {},
): ComplianceViolation[] {
  const absRoot = path.resolve(workspaceRoot);
  const violations: ComplianceViolation[] = [];
  const routeDir = policy.truecanvas?.enabled ? policy.truecanvas.routeDir : null;
  const deniedMap = new Map(policy.deniedLibraries.map((d) => [d.package, d]));

  const manifestFiles = walkFilesSorted(
    absRoot,
    (fullPath, name) => {
      if (name !== 'package.json') return false;
      const rel = path.relative(absRoot, fullPath).replace(/\\/g, '/');
      if (rel.startsWith('dist/') || rel.includes('/dist/')) return false;
      if (routeDir && (rel === routeDir || rel.startsWith(`${routeDir}/`))) return false;
      return true;
    },
    500,
  );

  // Include any staged/virtual manifest files not yet on disk
  const seenRel = new Set(manifestFiles.map((f) => path.relative(absRoot, f).replace(/\\/g, '/')));
  const allTargets: Array<{ rel: string; abs: string }> = manifestFiles.map((abs) => ({
    rel: path.relative(absRoot, abs).replace(/\\/g, '/'),
    abs,
  }));
  if (options.manifestOverrides) {
    for (const rel of options.manifestOverrides.keys()) {
      if (path.posix.basename(rel) === 'package.json' && !seenRel.has(rel)) {
        allTargets.push({ rel, abs: path.resolve(absRoot, rel) });
      }
    }
  }

  for (const target of allTargets.sort((a, b) => a.rel.localeCompare(b.rel))) {
    let rawText: string;
    try {
      rawText = options.manifestOverrides?.get(target.rel) ?? fs.readFileSync(target.abs, 'utf8');
    } catch {
      continue;
    }

    let manifest: ManifestShape;
    try {
      manifest = JSON.parse(rawText) as ManifestShape;
    } catch (err) {
      violations.push({
        ruleId: 'gravity-compliance/manifest-parse-error',
        file: target.rel,
        line: 1,
        column: 1,
        message: `Failed to parse package.json: ${(err as Error).message}`,
        severity: 'error',
        replacement: null,
      });
      continue;
    }

    for (const section of DEP_SECTIONS) {
      const deps = manifest[section];
      if (!deps || typeof deps !== 'object') continue;

      for (const [pkg, versionSpec] of Object.entries(deps).sort(([a], [b]) => a.localeCompare(b))) {
        const line = findLineNumber(rawText, pkg);

        const denied = deniedMap.get(pkg);
        if (denied) {
          const reasonSuffix = denied.reason ? ` (${denied.reason})` : '';
          violations.push({
            ruleId: 'gravity-compliance/denied-library',
            file: target.rel,
            line,
            column: 1,
            message: `Dependency "${pkg}" in ${section} is blocked by policy.deniedLibraries${reasonSuffix}. Use "${policy.designSystem.package}" instead.`,
            severity: 'error',
            replacement: null,
          });
          continue;
        }

        if (!pkg.startsWith('@gravity-ui/')) continue;

        const expectedPin = policy.gravityAllowlist[pkg];
        if (!expectedPin) {
          violations.push({
            ruleId: 'gravity-compliance/gravity-allowlist',
            file: target.rel,
            line,
            column: 1,
            message: `Package "${pkg}" in ${section} is not listed in policy.gravityAllowlist.`,
            severity: 'error',
            replacement: null,
          });
        } else if (versionSpec !== expectedPin) {
          violations.push({
            ruleId: 'gravity-compliance/gravity-version-pin',
            file: target.rel,
            line,
            column: 1,
            message: `Package "${pkg}" in ${section} specifies "${versionSpec}", but policy.gravityAllowlist pins exact version "${expectedPin}".`,
            severity: 'error',
            replacement: null,
          });
        }
      }
    }
  }

  // Also verify installed @gravity-ui/* versions in node_modules match exact pins when present
  for (const [pkg, expectedPin] of Object.entries(policy.gravityAllowlist).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const pkgDir = resolvePackageDir(absRoot, policy.designSystem.path, pkg);
    if (!pkgDir) continue;
    try {
      const installedJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as {
        version?: string;
      };
      if (installedJson.version && installedJson.version !== expectedPin) {
        violations.push({
          ruleId: 'gravity-compliance/gravity-version-pin',
          file: path.relative(absRoot, path.join(pkgDir, 'package.json')).replace(/\\/g, '/'),
          line: 1,
          column: 1,
          message: `Installed "${pkg}@${installedJson.version}" mismatches policy.gravityAllowlist pin "${expectedPin}".`,
          severity: 'error',
          replacement: null,
        });
      }
    } catch {
      // Ignore unreadable package.json
    }
  }

  return violations;
}
