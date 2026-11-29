import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { ComplianceViolation } from '../eslint/context.js';
import type { NormalizedPolicy } from '../policy/index.js';
import { walkFilesSorted } from '../registry/css-extractor.js';

type DepSection = 'dependencies' | 'devDependencies' | 'peerDependencies' | 'optionalDependencies';

const DEP_SECTIONS: DepSection[] = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

const NON_UI_TOOLING_GRAVITY_PACKAGES = new Set([
  '@gravity-ui/eslint-config',
  '@gravity-ui/stylelint-config',
  '@gravity-ui/prettier-config',
  '@gravity-ui/tsconfig',
  '@gravity-ui/babel-preset',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Resolves `npm:<pkg>@<version>` alias specifiers into the underlying package name and version.
 */
function resolveDependencyIdentity(
  depKey: string,
  versionSpec: string,
): { targetPackage: string; targetVersion: string; isAlias: boolean } {
  if (!versionSpec.startsWith('npm:')) {
    return { targetPackage: depKey, targetVersion: versionSpec, isAlias: false };
  }
  const rest = versionSpec.slice('npm:'.length);
  if (rest.startsWith('@')) {
    const slashIdx = rest.indexOf('/');
    const atIdx = slashIdx !== -1 ? rest.indexOf('@', slashIdx + 1) : -1;
    if (atIdx !== -1) {
      return {
        targetPackage: rest.slice(0, atIdx),
        targetVersion: rest.slice(atIdx + 1),
        isAlias: true,
      };
    }
    return { targetPackage: rest, targetVersion: '', isAlias: true };
  }
  const atIdx = rest.indexOf('@');
  if (atIdx !== -1) {
    return {
      targetPackage: rest.slice(0, atIdx),
      targetVersion: rest.slice(atIdx + 1),
      isAlias: true,
    };
  }
  return { targetPackage: rest, targetVersion: '', isAlias: true };
}

/**
 * Locates the exact 1-based line and column of `manifest[section][depKey]` via TypeScript's JSON AST.
 */
function findJsonKeyLocation(
  rawText: string,
  section: string,
  depKey: string,
): { line: number; column: number } {
  const sf = ts.parseJsonText('package.json', rawText);
  const rootExpr = sf.statements[0]?.expression;
  if (!rootExpr || !ts.isObjectLiteralExpression(rootExpr)) {
    return { line: 1, column: 1 };
  }

  for (const prop of rootExpr.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const secName = ts.isStringLiteral(prop.name) ? prop.name.text : prop.name.getText(sf);
    if (secName !== section) continue;
    if (!ts.isObjectLiteralExpression(prop.initializer)) continue;

    for (const depProp of prop.initializer.properties) {
      if (!ts.isPropertyAssignment(depProp)) continue;
      const keyName = ts.isStringLiteral(depProp.name)
        ? depProp.name.text
        : depProp.name.getText(sf);
      if (keyName === depKey) {
        const pos = sf.getLineAndCharacterOfPosition(depProp.name.getStart(sf));
        return { line: pos.line + 1, column: pos.character + 1 };
      }
    }
  }
  return { line: 1, column: 1 };
}

/**
 * Recursively enumerates all installed `@gravity-ui/*` package instances inside `node_modules`
 * directories under `workspaceRoot`.
 */
function findInstalledGravityPackages(workspaceRoot: string): string[] {
  const found: string[] = [];

  function scanNodeModules(nmDir: string, visitedReal = new Set<string>()): void {
    if (!fs.existsSync(nmDir)) return;
    let realPath: string;
    try {
      realPath = fs.realpathSync(nmDir);
    } catch {
      return;
    }
    if (visitedReal.has(realPath)) return;
    visitedReal.add(realPath);

    const gravityScope = path.join(nmDir, '@gravity-ui');
    if (fs.existsSync(gravityScope)) {
      let entries: fs.Dirent[];
      try {
        entries = fs
          .readdirSync(gravityScope, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        entries = [];
      }
      for (const ent of entries) {
        if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
        const pkgJson = path.join(gravityScope, ent.name, 'package.json');
        if (fs.existsSync(pkgJson) && fs.statSync(pkgJson).isFile()) {
          found.push(pkgJson);
        }
        const nestedNm = path.join(gravityScope, ent.name, 'node_modules');
        if (fs.existsSync(nestedNm)) {
          scanNodeModules(nestedNm, visitedReal);
        }
      }
    }
  }

  // Scan root node_modules plus any workspace-local node_modules directories
  scanNodeModules(path.join(workspaceRoot, 'node_modules'));

  const walkForNodeModules = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === '.git') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules') {
          scanNodeModules(full);
        } else {
          walkForNodeModules(full);
        }
      }
    }
  };
  walkForNodeModules(workspaceRoot);

  return [...new Set(found)].sort();
}

export interface CheckDependencyPolicyOptions {
  /**
   * When provided (e.g. in `--staged` mode), ONLY these index manifests are checked
   * (complete snapshot; working-tree manifests are NOT read).
   */
  stagedManifests?: Map<string, string>;
  /**
   * Whether to also inspect installed `node_modules/@gravity-ui/*` packages on disk.
   * Defaults to true when not in staged-only mode.
   */
  checkInstalledNodeModules?: boolean;
}

export function checkDependencyPolicy(
  workspaceRoot: string,
  policy: NormalizedPolicy,
  options: CheckDependencyPolicyOptions = {},
): ComplianceViolation[] {
  const absRoot = path.resolve(workspaceRoot);
  const violations: ComplianceViolation[] = [];
  const routeDir = policy.truecanvas?.enabled ? policy.truecanvas.routeDir : null;
  const deniedMap = new Map(policy.deniedLibraries.map((d) => [d.package, d]));

  const targets: Array<{ rel: string; abs: string; content?: string }> = [];

  if (options.stagedManifests) {
    for (const [rel, content] of [...options.stagedManifests.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (routeDir && (rel === routeDir || rel.startsWith(`${routeDir}/`))) continue;
      targets.push({ rel, abs: path.resolve(absRoot, rel), content });
    }
  } else {
    const manifestFiles = walkFilesSorted(absRoot, (fullPath, name) => {
      if (name !== 'package.json') return false;
      const rel = path.relative(absRoot, fullPath).replace(/\\/g, '/');
      if (routeDir && (rel === routeDir || rel.startsWith(`${routeDir}/`))) return false;
      return true;
    });
    for (const abs of manifestFiles) {
      targets.push({
        rel: path.relative(absRoot, abs).replace(/\\/g, '/'),
        abs,
      });
    }
  }

  for (const target of targets) {
    let rawText: string;
    try {
      rawText = target.content !== undefined ? target.content : fs.readFileSync(target.abs, 'utf8');
    } catch (err) {
      violations.push({
        ruleId: 'gravity-compliance/manifest-read-error',
        file: target.rel,
        line: 1,
        column: 1,
        message: `Failed to read package.json: ${(err as Error).message}`,
        severity: 'error',
        replacement: null,
      });
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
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

    if (!isPlainObject(parsed)) {
      violations.push({
        ruleId: 'gravity-compliance/manifest-parse-error',
        file: target.rel,
        line: 1,
        column: 1,
        message: 'Invalid package.json root: expected a JSON object.',
        severity: 'error',
        replacement: null,
      });
      continue;
    }

    for (const section of DEP_SECTIONS) {
      const deps = parsed[section];
      if (deps === undefined) continue;
      if (!isPlainObject(deps)) {
        violations.push({
          ruleId: 'gravity-compliance/manifest-parse-error',
          file: target.rel,
          line: 1,
          column: 1,
          message: `Invalid package.json "${section}" field: expected a JSON object.`,
          severity: 'error',
          replacement: null,
        });
        continue;
      }

      for (const [depKey, rawVersion] of Object.entries(deps).sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        if (typeof rawVersion !== 'string') continue;
        const { targetPackage, targetVersion, isAlias } = resolveDependencyIdentity(
          depKey,
          rawVersion,
        );
        const loc = findJsonKeyLocation(rawText, section, depKey);

        // Check denied libraries on BOTH the dependency key and resolved npm: alias target
        const denied = deniedMap.get(targetPackage) ?? deniedMap.get(depKey);
        if (denied) {
          const reasonSuffix = denied.reason ? ` (${denied.reason})` : '';
          const aliasNote = isAlias ? ` (via alias "${depKey}")` : '';
          violations.push({
            ruleId: 'gravity-compliance/denied-library',
            file: target.rel,
            line: loc.line,
            column: loc.column,
            message: `Dependency "${denied.package}"${aliasNote} in ${section} is blocked by policy.deniedLibraries${reasonSuffix}. Use "${policy.designSystem.package}" instead.`,
            severity: 'error',
            replacement: null,
          });
          continue;
        }

        const gravityPkg = targetPackage.startsWith('@gravity-ui/')
          ? targetPackage
          : depKey.startsWith('@gravity-ui/')
            ? depKey
            : null;
        if (!gravityPkg) continue;

        const expectedPin = policy.gravityAllowlist[gravityPkg];
        if (!expectedPin) {
          violations.push({
            ruleId: 'gravity-compliance/gravity-allowlist',
            file: target.rel,
            line: loc.line,
            column: loc.column,
            message: `Package "${gravityPkg}" in ${section} is not listed in policy.gravityAllowlist.`,
            severity: 'error',
            replacement: null,
          });
        } else if (targetVersion !== expectedPin) {
          violations.push({
            ruleId: 'gravity-compliance/gravity-version-pin',
            file: target.rel,
            line: loc.line,
            column: loc.column,
            message: `Package "${gravityPkg}" in ${section} specifies "${rawVersion}", but policy.gravityAllowlist pins exact version "${expectedPin}".`,
            severity: 'error',
            replacement: null,
          });
        }
      }
    }
  }

  // Enumerate all installed @gravity-ui/* instances in workspace node_modules
  const shouldCheckInstalled = options.checkInstalledNodeModules ?? !options.stagedManifests;
  if (shouldCheckInstalled) {
    for (const pkgJsonPath of findInstalledGravityPackages(absRoot)) {
      const rel = path.relative(absRoot, pkgJsonPath).replace(/\\/g, '/');
      let installedJson: unknown;
      try {
        installedJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      } catch (err) {
        violations.push({
          ruleId: 'gravity-compliance/manifest-parse-error',
          file: rel,
          line: 1,
          column: 1,
          message: `Failed to read installed package manifest: ${(err as Error).message}`,
          severity: 'error',
          replacement: null,
        });
        continue;
      }
      if (!isPlainObject(installedJson) || typeof installedJson.name !== 'string') continue;

      const pkgName = installedJson.name;
      if (!pkgName.startsWith('@gravity-ui/')) continue;
      const expectedPin = policy.gravityAllowlist[pkgName];

      // Skip non-UI lint/build tooling unless explicitly pinned in gravityAllowlist
      if (!expectedPin && NON_UI_TOOLING_GRAVITY_PACKAGES.has(pkgName)) {
        continue;
      }

      if (!expectedPin) {
        violations.push({
          ruleId: 'gravity-compliance/gravity-allowlist',
          file: rel,
          line: 1,
          column: 1,
          message: `Installed package "${pkgName}" is not listed in policy.gravityAllowlist.`,
          severity: 'error',
          replacement: null,
        });
      } else if (
        typeof installedJson.version === 'string' &&
        installedJson.version !== expectedPin
      ) {
        violations.push({
          ruleId: 'gravity-compliance/gravity-version-pin',
          file: rel,
          line: 1,
          column: 1,
          message: `Installed "${pkgName}@${installedJson.version}" mismatches policy.gravityAllowlist pin "${expectedPin}".`,
          severity: 'error',
          replacement: null,
        });
      }
    }
  }

  return violations;
}
