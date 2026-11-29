import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashPolicy, NormalizedPolicy } from '../policy/index.js';
import { walkFilesSorted } from './css-extractor.js';
import { extractDesignSystemMetadata } from './design-system-extractor.js';
import { extractGravityPackage } from './gravity-extractor.js';
import {
  ComplianceRegistry,
  GravityPackageMetadata,
  LoadRegistryOptions,
  LoadRegistryResult,
  REGISTRY_EXTRACTOR_VERSION,
  REGISTRY_SCHEMA_VERSION,
} from './types.js';

export * from './types.js';
export { classifyCssVariables, extractPackageCssMetadata } from './css-extractor.js';

const LOCKFILE_CANDIDATES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'package.json'];

function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function resolveLockfile(workspaceRoot: string): {
  path: string;
  name: string;
  hash: string;
} {
  let cur = path.resolve(workspaceRoot);
  for (let i = 0; i < 6; i++) {
    for (const candidate of LOCKFILE_CANDIDATES) {
      const full = path.join(cur, candidate);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        return {
          path: full,
          name: candidate,
          hash: sha256Buffer(fs.readFileSync(full)),
        };
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return {
    path: path.resolve(workspaceRoot, 'package.json'),
    name: 'none',
    hash: sha256Buffer('no-lockfile'),
  };
}

export function computeDesignSystemHash(workspaceRoot: string, dsRelativePath: string): string {
  const dsDir = path.resolve(workspaceRoot, dsRelativePath);
  if (!fs.existsSync(dsDir)) {
    return sha256Buffer(`missing:${dsRelativePath}`);
  }
  const files = walkFilesSorted(
    dsDir,
    (fullPath, name) => {
      if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) return false;
      if (fullPath.includes(`${path.sep}dist${path.sep}`) || fullPath.includes(`${path.sep}__tests__${path.sep}`)) {
        return false;
      }
      return (
        name === 'package.json' ||
        /\.(ts|tsx|d\.ts|mts|cts|js|mjs|cjs)$/.test(name)
      );
    },
    1000,
  );

  const hash = crypto.createHash('sha256');
  for (const file of files) {
    const rel = path.relative(dsDir, file).replace(/\\/g, '/');
    hash.update(rel);
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function computeRegistryCacheKey(inputs: {
  lockfileName: string;
  lockfileHash: string;
  policyHash: string;
  designSystemHash: string;
}): string {
  return sha256Buffer(
    `${REGISTRY_EXTRACTOR_VERSION}:${inputs.lockfileName}:${inputs.lockfileHash}:${inputs.policyHash}:${inputs.designSystemHash}`,
  ).slice(0, 20);
}

export function loadRegistry(
  workspaceRoot: string,
  policy: NormalizedPolicy,
  options: LoadRegistryOptions = {},
): LoadRegistryResult {
  const absRoot = path.resolve(workspaceRoot);
  const lock = resolveLockfile(absRoot);
  const policyHash = hashPolicy(policy);
  const designSystemHash = computeDesignSystemHash(absRoot, policy.designSystem.path);
  const cacheKey = computeRegistryCacheKey({
    lockfileName: lock.name,
    lockfileHash: lock.hash,
    policyHash,
    designSystemHash,
  });

  const cacheDir = path.join(absRoot, 'node_modules', '.cache', 'gravity-ui-compliance');
  const cachePath = path.join(cacheDir, `registry-${cacheKey}.json`);

  if (!options.bypassCache && fs.existsSync(cachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as ComplianceRegistry;
      if (
        cached.schemaVersion === REGISTRY_SCHEMA_VERSION &&
        cached.extractorVersion === REGISTRY_EXTRACTOR_VERSION &&
        cached.cacheKey === cacheKey
      ) {
        return { cacheHit: true, cachePath, cacheKey, registry: cached };
      }
    } catch {
      // Corrupt cache entry: regenerate deterministically
    }
  }

  const gravityPackages: Record<string, GravityPackageMetadata> = {};
  for (const [pkgName, expectedVersion] of Object.entries(policy.gravityAllowlist).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    gravityPackages[pkgName] = extractGravityPackage(
      absRoot,
      policy.designSystem.path,
      pkgName,
      expectedVersion,
    );
  }

  const designSystem = extractDesignSystemMetadata(
    absRoot,
    policy.designSystem.package,
    policy.designSystem.path,
    gravityPackages,
  );

  const allDeclaredCssVariables = [
    ...new Set(Object.values(gravityPackages).flatMap((p) => p.css.declaredCssVariables)),
  ].sort();

  const allOwnedTokenPrefixes = [
    ...new Set(Object.values(gravityPackages).flatMap((p) => p.css.variablePrefixes)),
  ].sort();

  const allInternalClassPrefixes = [
    ...new Set(Object.values(gravityPackages).flatMap((p) => p.css.internalClassPrefixes)),
  ].sort();

  const registry: ComplianceRegistry = {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    extractorVersion: REGISTRY_EXTRACTOR_VERSION,
    cacheKey,
    lockfile: lock.name,
    lockfileHash: lock.hash,
    policyHash,
    designSystemHash,
    gravityPackages,
    designSystem,
    allDeclaredCssVariables,
    allOwnedTokenPrefixes,
    allInternalClassPrefixes,
  };

  if (options.writeCache !== false) {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(registry, null, 2) + '\n', 'utf8');
  }

  return { cacheHit: false, cachePath, cacheKey, registry };
}

export function syncRegistry(
  workspaceRoot: string,
  policy: NormalizedPolicy,
): LoadRegistryResult {
  return loadRegistry(workspaceRoot, policy, { bypassCache: true, writeCache: true });
}
