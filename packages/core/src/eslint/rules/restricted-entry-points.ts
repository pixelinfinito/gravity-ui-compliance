import fs from 'node:fs';
import path from 'node:path';
import type { Rule } from 'eslint';
import type { NormalizedPolicy, RestrictedEntryPointPolicy } from '../../policy/index.js';
import { findDesignSystemEntryFile } from '../../registry/design-system-extractor.js';
import {
  extractKnownLeadingStringPrefix,
  extractStaticStringExpression,
  isModuleLoaderCall,
} from '../ast-helpers.js';
import {
  getPackageNameFromSpecifier,
  getRelativeFilePath,
  getRuleSettings,
  isInsideDesignSystem,
  matchesAppPatterns,
  toPosixPath,
} from '../context.js';

type AnyNode = Record<string, any>;

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const INDEX_FILE_RE = /^index\.[cm]?[jt]sx?$/i;

interface ResolvedEntryModule {
  exactFiles: string[];
  directories: string[];
}

function collectExportTargetStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectExportTargetStrings(item, out);
    }
    return;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const preferredOrder = ['source', 'development', 'import', 'default', 'require', 'types'];
    const seen = new Set<string>();
    for (const key of preferredOrder) {
      if (key in record) {
        seen.add(key);
        collectExportTargetStrings(record[key], out);
      }
    }
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) {
        collectExportTargetStrings(record[key], out);
      }
    }
  }
}

function matchPackageExportSubpath(
  exportsField: unknown,
  subpath: string,
): string[] | null {
  if (typeof exportsField === 'string') {
    return subpath === '.' ? [exportsField] : null;
  }
  if (!exportsField || typeof exportsField !== 'object' || Array.isArray(exportsField)) {
    return null;
  }
  const record = exportsField as Record<string, unknown>;
  const keys = Object.keys(record);
  const isSubpathMap = keys.some((k) => k.startsWith('.'));

  if (!isSubpathMap) {
    if (subpath !== '.') return null;
    const out: string[] = [];
    collectExportTargetStrings(record, out);
    return out;
  }

  if (subpath in record) {
    const out: string[] = [];
    collectExportTargetStrings(record[subpath], out);
    return out;
  }

  // Wildcard subpath patterns (e.g. "./*": "./src/*/index.ts")
  for (const key of keys) {
    const starIdx = key.indexOf('*');
    if (starIdx === -1) continue;
    const prefix = key.slice(0, starIdx);
    const suffix = key.slice(starIdx + 1);
    if (subpath.startsWith(prefix) && subpath.endsWith(suffix) && subpath.length >= prefix.length + suffix.length) {
      const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
      const rawTargets: string[] = [];
      collectExportTargetStrings(record[key], rawTargets);
      return rawTargets.map((t) => t.replace(/\*/g, matched));
    }
  }

  return null;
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
    } else if (/\.cjs$/i.test(p)) {
      candidates.add(p.replace(/\.cjs$/i, '.cts'));
    } else if (/\.js$/i.test(p)) {
      candidates.add(p.replace(/\.js$/i, '.ts'));
      candidates.add(p.replace(/\.js$/i, '.tsx'));
      candidates.add(p.replace(/\.js$/i, '.jsx'));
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

function resolveEntryPointModule(
  cwd: string,
  policy: NormalizedPolicy,
  entryPoint: string,
  pkgExportsCache: { loaded: boolean; exportsField: unknown },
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

  if (!pkgExportsCache.loaded) {
    pkgExportsCache.loaded = true;
    const pkgJsonPath = path.join(dsDir, 'package.json');
    if (fs.existsSync(pkgJsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { exports?: unknown };
        pkgExportsCache.exportsField = parsed.exports;
      } catch {
        pkgExportsCache.exportsField = undefined;
      }
    }
  }

  const exactFiles = new Set<string>();
  const directories = new Set<string>();

  const matchedTargets = matchPackageExportSubpath(pkgExportsCache.exportsField, subpath);
  if (matchedTargets && matchedTargets.length > 0) {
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

  // Fallback when package.json does not explicitly map this subpath
  if (subpath === '.') {
    const entryFile = fs.existsSync(dsDir) ? findDesignSystemEntryFile(dsDir) : null;
    if (entryFile) {
      exactFiles.add(toPosixPath(path.relative(cwd, entryFile)));
    }
    for (const ext of SOURCE_EXTENSIONS) {
      exactFiles.add(`${dsPath}/src/index${ext}`);
      exactFiles.add(`${dsPath}/index${ext}`);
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

function isFileInEntryModule(relPath: string, resolved: ResolvedEntryModule): boolean {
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

function isTypeOnlyImportDeclaration(node: AnyNode): boolean {
  if (node.importKind === 'type') return true;
  const specs: AnyNode[] = node.specifiers ?? [];
  return specs.length > 0 && specs.every((s) => s.importKind === 'type');
}

function isTypeOnlyExportDeclaration(node: AnyNode): boolean {
  if (node.exportKind === 'type') return true;
  const specs: AnyNode[] = node.specifiers ?? [];
  return specs.length > 0 && specs.every((s) => s.exportKind === 'type');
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
    const { policy, cwd } = settings;
    if (policy.restrictedEntryPoints.length === 0) return {};

    const relPath = getRelativeFilePath(context, cwd);
    const inDesignSystem = isInsideDesignSystem(relPath, policy);
    const pkgExportsCache = { loaded: false, exportsField: undefined as unknown };
    const resolvedEntryCache = new Map<string, ResolvedEntryModule>();

    function getResolvedEntry(entryPoint: string): ResolvedEntryModule {
      let hit = resolvedEntryCache.get(entryPoint);
      if (!hit) {
        hit = resolveEntryPointModule(cwd, policy, entryPoint, pkgExportsCache);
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

    function checkPackageOwnership(node: AnyNode, pkgName: string): void {
      const owners = packageOwners.get(pkgName);
      if (!owners || owners.length === 0) return;

      const allowedHere = owners.some((r) => isFileInEntryModule(relPath, getResolvedEntry(r.entryPoint)));
      if (!allowedHere) {
        const entryLabels = owners.map((r) => `"${r.entryPoint}"`).join(' or ');
        const firstReason = owners.find((r) => r.reason)?.reason;
        const reasonSuffix = firstReason ? ` (${firstReason})` : '';
        context.report({
          node: node as any,
          message: `Package "${pkgName}" may only be imported within restricted entry point ${entryLabels} (not from "${relPath}")${reasonSuffix}.`,
        });
      }
    }

    function checkImport(
      node: AnyNode,
      specifier: string,
      opts: { isDynamicImport: boolean; isTypeOnly: boolean },
    ): void {
      // 1. Entry-point restrictions (allowedApps, deniedApps, loading: "route")
      for (const restriction of policy.restrictedEntryPoints) {
        const matchesEntry =
          specifier === restriction.entryPoint ||
          specifier.startsWith(`${restriction.entryPoint}/`);

        if (matchesEntry) {
          const isDenied =
            restriction.deniedApps.length > 0 && matchesAppPatterns(relPath, restriction.deniedApps);
          const notAllowed =
            restriction.allowedApps.length > 0 && !matchesAppPatterns(relPath, restriction.allowedApps);

          if (isDenied || notAllowed) {
            const reasonSuffix = restriction.reason ? ` (${restriction.reason})` : '';
            context.report({
              node: node as any,
              message: `Importing restricted entry point "${restriction.entryPoint}" is not permitted from "${relPath}"${reasonSuffix}.`,
            });
            continue;
          }

          if (restriction.loading === 'route' && !opts.isDynamicImport && !opts.isTypeOnly) {
            const reasonSuffix = restriction.reason ? ` (${restriction.reason})` : '';
            context.report({
              node: node as any,
              message: `Restricted entry point "${restriction.entryPoint}" requires route-level dynamic loading ("loading": "route"). Use dynamic import() instead of static import/require in "${relPath}"${reasonSuffix}.`,
            });
          }
          continue;
        }

        // Prevent accidental static re-export/import of a route-loaded entry via relative path
        // inside designSystem.path (e.g. root barrel exporting `./editor`).
        if (
          inDesignSystem &&
          restriction.loading === 'route' &&
          !opts.isDynamicImport &&
          !opts.isTypeOnly &&
          specifier.startsWith('.')
        ) {
          const resolved = getResolvedEntry(restriction.entryPoint);
          if (
            !isFileInEntryModule(relPath, resolved) &&
            relativeSpecifierTargetsEntryModule(relPath, specifier, resolved)
          ) {
            const reasonSuffix = restriction.reason ? ` (${restriction.reason})` : '';
            context.report({
              node: node as any,
              message: `Restricted entry point "${restriction.entryPoint}" requires route-level dynamic loading ("loading": "route"). Do not statically import or re-export its module from "${relPath}"${reasonSuffix}.`,
            });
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
      isDynamicImport: boolean,
    ): void {
      if (!exprNode) return;
      const staticSpec = extractStaticStringExpression(exprNode, context);
      if (staticSpec !== null) {
        checkImport(reportNode, staticSpec, { isDynamicImport, isTypeOnly: false });
        return;
      }

      const leadingText = extractKnownLeadingStringPrefix(exprNode, context).text;
      if (!leadingText) return;

      for (const restriction of policy.restrictedEntryPoints) {
        if (
          leadingText === restriction.entryPoint ||
          leadingText.startsWith(`${restriction.entryPoint}/`)
        ) {
          checkImport(reportNode, leadingText, { isDynamicImport, isTypeOnly: false });
        }
      }

      for (const pkgName of packageOwners.keys()) {
        if (leadingText === pkgName || leadingText.startsWith(`${pkgName}/`)) {
          checkPackageOwnership(reportNode, pkgName);
        }
      }
    }

    return {
      ImportDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value, {
            isDynamicImport: false,
            isTypeOnly: isTypeOnlyImportDeclaration(node),
          });
        }
      },

      TSImportEqualsDeclaration(node: AnyNode) {
        if (node.moduleReference?.type === 'TSExternalModuleReference') {
          checkDynamicOrStaticExpression(node, node.moduleReference.expression, false);
        }
      },

      ExportNamedDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value, {
            isDynamicImport: false,
            isTypeOnly: isTypeOnlyExportDeclaration(node),
          });
        }
      },

      ExportAllDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value, {
            isDynamicImport: false,
            isTypeOnly: node.exportKind === 'type',
          });
        }
      },

      ImportExpression(node: AnyNode) {
        checkDynamicOrStaticExpression(node, node.source, true);
      },

      CallExpression(node: AnyNode) {
        if (!isModuleLoaderCall(context, node)) return;
        checkDynamicOrStaticExpression(node, node.arguments?.[0], false);
      },
    };
  },
};
