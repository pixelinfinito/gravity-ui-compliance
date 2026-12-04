import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { ComplianceViolation } from '../eslint/context.js';
import type { NormalizedPolicy } from '../policy/index.js';
import { walkFilesSorted } from '../registry/css-extractor.js';
import { resolvePackageDir } from '../registry/gravity-extractor.js';
import {
  createPnpmCatalogResolver,
  parseCatalogProtocol,
  type PnpmCatalogResolution,
  type StagedWorkspaceManifestValue,
} from './pnpm-catalog.js';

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
 * Lazily builds a per-manifest JSON location index (parsed at most once on demand) so
 * reporting dependency violations is O(1) per violation and O(0) for clean manifests.
 */
function createManifestLocationResolver(rawText: string) {
  let locMap: Map<string, { line: number; column: number }> | null = null;

  return (section: string, depKey: string): { line: number; column: number } => {
    if (!locMap) {
      locMap = new Map();
      const sf = ts.parseJsonText('package.json', rawText);
      const rootExpr = sf.statements[0]?.expression;
      if (rootExpr && ts.isObjectLiteralExpression(rootExpr)) {
        for (const prop of rootExpr.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const secName = ts.isStringLiteral(prop.name) ? prop.name.text : prop.name.getText(sf);
          if (!ts.isObjectLiteralExpression(prop.initializer)) continue;
          for (const depProp of prop.initializer.properties) {
            if (!ts.isPropertyAssignment(depProp)) continue;
            const keyName = ts.isStringLiteral(depProp.name)
              ? depProp.name.text
              : depProp.name.getText(sf);
            const pos = sf.getLineAndCharacterOfPosition(depProp.name.getStart(sf));
            locMap.set(`${secName}\0${keyName}`, {
              line: pos.line + 1,
              column: pos.character + 1,
            });
          }
        }
      }
    }
    return locMap.get(`${section}\0${depKey}`) ?? { line: 1, column: 1 };
  };
}

interface InstalledScanResult {
  packageJsonPaths: string[];
  scanErrors: ComplianceViolation[];
}

/**
 * Recursively enumerates ALL installed `@gravity-ui/*` package instances across:
 * 1. Workspace and nested `node_modules` (including beneath non-Gravity packages such as
 *    `node_modules/widget/node_modules/@gravity-ui/uikit`), and
 * 2. Hoisted ancestor `node_modules` resolved from `workspaceRoot` and `policy.designSystem.path`.
 * Distinguishes absent directories from read failures (reporting read failures as violations).
 */
function findInstalledGravityPackages(
  workspaceRoot: string,
  policy: NormalizedPolicy,
): InstalledScanResult {
  const found = new Set<string>();
  const scanErrors: ComplianceViolation[] = [];
  const visitedNmReal = new Set<string>();

  function scanError(target: string, prefix: string, err: unknown): ComplianceViolation {
    return {
      ruleId: 'gravity-compliance/install-scan-error',
      file: path.relative(workspaceRoot, target).replace(/\\/g, '/') || '.',
      line: 1,
      column: 1,
      message: `${prefix}: ${(err as Error)?.message ?? String(err)}`,
      severity: 'error',
      replacement: null,
    };
  }

  function scanNodeModules(nmDir: string): void {
    if (!fs.existsSync(nmDir)) return;
    let realPath: string;
    try {
      realPath = fs.realpathSync(nmDir);
    } catch (err) {
      scanErrors.push({
        ruleId: 'gravity-compliance/install-scan-error',
        file: path.relative(workspaceRoot, nmDir).replace(/\\/g, '/') || '.',
        line: 1,
        column: 1,
        message: `Failed to resolve node_modules directory "${nmDir}": ${(err as Error).message}`,
        severity: 'error',
        replacement: null,
      });
      return;
    }
    if (visitedNmReal.has(realPath)) return;
    visitedNmReal.add(realPath);

    let topEntries: fs.Dirent[];
    try {
      topEntries = fs
        .readdirSync(nmDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      scanErrors.push({
        ruleId: 'gravity-compliance/install-scan-error',
        file: path.relative(workspaceRoot, nmDir).replace(/\\/g, '/') || '.',
        line: 1,
        column: 1,
        message: `Failed to enumerate "${nmDir}": ${(err as Error).message}`,
        severity: 'error',
        replacement: null,
      });
      return;
    }

    for (const ent of topEntries) {
      if (ent.name === '.bin' || ent.name === '.cache') continue;
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const full = path.join(nmDir, ent.name);

      if (ent.name === '.pnpm') {
        // pnpm's isolated virtual store: each `<id>/node_modules` holds a package together with
        // its own dependencies as siblings, including transitive Gravity copies that are never
        // linked at the workspace root.
        let storeEntries: fs.Dirent[];
        try {
          storeEntries = fs
            .readdirSync(full, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        } catch (err) {
          scanErrors.push(scanError(full, `Failed to enumerate pnpm virtual store "${full}"`, err));
          continue;
        }
        for (const storeEnt of storeEntries) {
          if (!storeEnt.isDirectory() && !storeEnt.isSymbolicLink()) continue;
          const storeDir = path.join(full, storeEnt.name);
          // `.pnpm/node_modules` is pnpm's hoisted store directory and is itself a node_modules.
          const storeNm = storeEnt.name === 'node_modules' ? storeDir : path.join(storeDir, 'node_modules');
          if (fs.existsSync(storeNm)) scanNodeModules(storeNm);
        }
        continue;
      }

      if (ent.name.startsWith('@')) {
        // Scoped package directory (`@gravity-ui` or any other scope that may nest `node_modules`)
        let scopedEntries: fs.Dirent[];
        try {
          scopedEntries = fs
            .readdirSync(full, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        } catch (err) {
          // Any scope may contain packages with nested Gravity installs, so an unreadable scope
          // means the scan is incomplete.
          const label =
            ent.name === '@gravity-ui' ? 'installed Gravity scope' : `installed package scope`;
          scanErrors.push(scanError(full, `Failed to enumerate ${label} "${full}"`, err));
          continue;
        }
        for (const sub of scopedEntries) {
          if (!sub.isDirectory() && !sub.isSymbolicLink()) continue;
          const pkgDir = path.join(full, sub.name);
          if (ent.name === '@gravity-ui') {
            const pkgJson = path.join(pkgDir, 'package.json');
            if (fs.existsSync(pkgJson) && fs.statSync(pkgJson).isFile()) {
              found.add(pkgJson);
            }
          }
          const nestedNm = path.join(pkgDir, 'node_modules');
          if (fs.existsSync(nestedNm)) {
            scanNodeModules(nestedNm);
          }
        }
      } else {
        // Unscoped package: recurse into its nested `node_modules` if present
        const nestedNm = path.join(full, 'node_modules');
        if (fs.existsSync(nestedNm)) {
          scanNodeModules(nestedNm);
        }
      }
    }
  }

  // 1. Walk workspace tree downward to find all local node_modules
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
      if (ent.name === 'node_modules' && (ent.isDirectory() || ent.isSymbolicLink())) {
        // A linked `node_modules` (e.g. to a shared install) is scanned too; scanNodeModules
        // dedupes by realpath, so link cycles are safe.
        scanNodeModules(full);
      } else if (ent.isDirectory()) {
        walkForNodeModules(full);
      }
    }
  };
  walkForNodeModules(workspaceRoot);

  // 2. Include hoisted ancestor copies resolved for every allowlisted Gravity package
  for (const pkgName of Object.keys(policy.gravityAllowlist).sort()) {
    const resolvedDir = resolvePackageDir(workspaceRoot, policy.designSystem.path, pkgName);
    if (resolvedDir) {
      const pkgJson = path.join(resolvedDir, 'package.json');
      if (fs.existsSync(pkgJson) && fs.statSync(pkgJson).isFile()) {
        found.add(pkgJson);
      }
    }
  }

  return { packageJsonPaths: [...found].sort(), scanErrors };
}

export interface CheckDependencyPolicyOptions {
  /**
   * When provided (e.g. in `--staged` mode), ONLY these index manifests are checked
   * (complete snapshot; working-tree manifests are NOT read).
   */
  stagedManifests?: Map<string, string>;
  /**
   * Optional map of workspace-relative POSIX paths of Git-indexed `package.json` files
   * that could not be resolved from the index (e.g. dangling or escaping symlinks),
   * deferred so manifests under excluded directories like `truecanvas.routeDir` are skipped.
   */
  stagedManifestErrors?: ReadonlyMap<string, string>;
  /**
   * When provided (or whenever `stagedManifests` is provided in `--staged` mode),
   * maps workspace-relative POSIX paths (including ancestor `../pnpm-workspace.yaml`
   * inside the same Git repo) to their Git-indexed `pnpm-workspace.yaml` contents.
   * Working-tree `pnpm-workspace.yaml` files are never read in staged mode.
   */
  stagedWorkspaceManifests?: ReadonlyMap<string, StagedWorkspaceManifestValue>;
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
  const stagedWorkspaceMap =
    options.stagedWorkspaceManifests ??
    (options.stagedManifests !== undefined ? new Map<string, string>() : undefined);
  const catalogResolver = createPnpmCatalogResolver(absRoot, stagedWorkspaceMap);
  const reportedWorkspaceErrors = new Set<string>();

  const targets: Array<{ rel: string; abs: string; content?: string }> = [];

  if (options.stagedManifests) {
    for (const [rel, content] of [...options.stagedManifests.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (routeDir && (rel === routeDir || rel.startsWith(`${routeDir}/`))) continue;
      targets.push({ rel, abs: path.resolve(absRoot, rel), content });
    }
    if (options.stagedManifestErrors) {
      for (const [rel, errMessage] of [...options.stagedManifestErrors.entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        if (routeDir && (rel === routeDir || rel.startsWith(`${routeDir}/`))) continue;
        violations.push({
          ruleId: 'gravity-compliance/manifest-read-error',
          file: rel,
          line: 1,
          column: 1,
          message: `Failed to read package.json: ${errMessage}`,
          severity: 'error',
          replacement: null,
        });
      }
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

    const getLocation = createManifestLocationResolver(rawText);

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
        if (typeof rawVersion !== 'string') {
          const loc = getLocation(section, depKey);
          violations.push({
            ruleId: 'gravity-compliance/manifest-parse-error',
            file: target.rel,
            line: loc.line,
            column: loc.column,
            message: `Invalid version specifier for "${depKey}" in ${section}: expected a string, received ${rawVersion === null ? 'null' : typeof rawVersion}.`,
            severity: 'error',
            replacement: null,
          });
          continue;
        }

        const catalogName = parseCatalogProtocol(rawVersion);
        let effectiveSpec = rawVersion;
        let catalogResolution: PnpmCatalogResolution | null = null;
        if (catalogName !== null) {
          catalogResolution = catalogResolver.resolve(target.abs, depKey, catalogName);
          if (catalogResolution.ok) {
            effectiveSpec = catalogResolution.version;
          }
        }

        const { targetPackage, targetVersion, isAlias } = resolveDependencyIdentity(
          depKey,
          effectiveSpec,
        );

        const denied = deniedMap.get(targetPackage) ?? deniedMap.get(depKey);
        if (denied) {
          const loc = getLocation(section, depKey);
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
        if (!gravityPkg) {
          if (
            catalogResolution &&
            !catalogResolution.ok &&
            (catalogResolution.kind === 'parse-error' ||
              catalogResolution.kind === 'read-error' ||
              catalogResolution.kind === 'invalid-catalog') &&
            catalogResolution.workspaceRelPath
          ) {
            const errKey = `${catalogResolution.kind}\0${catalogResolution.workspaceRelPath}`;
            if (!reportedWorkspaceErrors.has(errKey)) {
              reportedWorkspaceErrors.add(errKey);
              violations.push({
                ruleId:
                  catalogResolution.kind === 'read-error'
                    ? 'gravity-compliance/manifest-read-error'
                    : 'gravity-compliance/manifest-parse-error',
                file: catalogResolution.workspaceRelPath,
                line: 1,
                column: 1,
                message: `Failed to load pnpm workspace catalog (${catalogResolution.reason}).`,
                severity: 'error',
                replacement: null,
              });
            }
          }
          continue;
        }

        const expectedPin = policy.gravityAllowlist[gravityPkg];
        if (!expectedPin) {
          const loc = getLocation(section, depKey);
          violations.push({
            ruleId: 'gravity-compliance/gravity-allowlist',
            file: target.rel,
            line: loc.line,
            column: loc.column,
            message: `Package "${gravityPkg}" in ${section} is not listed in policy.gravityAllowlist.`,
            severity: 'error',
            replacement: null,
          });
        } else if (catalogResolution && !catalogResolution.ok) {
          const loc = getLocation(section, depKey);
          violations.push({
            ruleId: 'gravity-compliance/gravity-version-pin',
            file: target.rel,
            line: loc.line,
            column: loc.column,
            message: `Package "${gravityPkg}" in ${section} specifies "${rawVersion}", which could not be resolved (${catalogResolution.reason}); policy.gravityAllowlist pins exact version "${expectedPin}".`,
            severity: 'error',
            replacement: null,
          });
        } else if (targetVersion !== expectedPin) {
          const loc = getLocation(section, depKey);
          const catalogDetail = catalogResolution?.ok
            ? ` (resolved to "${catalogResolution.version}" via ${
                catalogResolution.catalogName === 'default'
                  ? 'default catalog'
                  : `catalog "${catalogResolution.catalogName}"`
              } in "${catalogResolution.workspaceRelPath}")`
            : '';
          violations.push({
            ruleId: 'gravity-compliance/gravity-version-pin',
            file: target.rel,
            line: loc.line,
            column: loc.column,
            message: `Package "${gravityPkg}" in ${section} specifies "${rawVersion}"${catalogDetail}, but policy.gravityAllowlist pins exact version "${expectedPin}".`,
            severity: 'error',
            replacement: null,
          });
        }
      }
    }
  }

  // Enumerate all installed @gravity-ui/* instances (workspace, nested, and hoisted ancestors)
  const shouldCheckInstalled = options.checkInstalledNodeModules ?? !options.stagedManifests;
  if (shouldCheckInstalled) {
    const { packageJsonPaths, scanErrors } = findInstalledGravityPackages(absRoot, policy);
    violations.push(...scanErrors);

    for (const pkgJsonPath of packageJsonPaths) {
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
        typeof installedJson.version !== 'string' ||
        installedJson.version.trim().length === 0
      ) {
        violations.push({
          ruleId: 'gravity-compliance/gravity-version-pin',
          file: rel,
          line: 1,
          column: 1,
          message: `Installed package "${pkgName}" is missing a valid string "version" field; policy.gravityAllowlist pins exact version "${expectedPin}".`,
          severity: 'error',
          replacement: null,
        });
      } else if (installedJson.version !== expectedPin) {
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
