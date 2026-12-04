import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashPolicy, NormalizedPolicy } from '../policy/index.js';
import { walkFilesSorted } from './css-extractor.js';
import { extractDesignSystemMetadata } from './design-system-extractor.js';
import { extractGravityPackage, resolvePackageDir } from './gravity-extractor.js';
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

const REAL_LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'];

function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toPosixRel(nativeRel: string): string {
  return path.sep === '\\' ? nativeRel.replace(/\\/g, '/') : nativeRel;
}

function compareWalkPaths(a: string, b: string): number {
  const segA = a.split('/');
  const segB = b.split('/');
  const len = Math.min(segA.length, segB.length);
  for (let i = 0; i < len; i++) {
    const cmp = segA[i]!.localeCompare(segB[i]!);
    if (cmp !== 0) return cmp;
  }
  return segA.length - segB.length;
}

/**
 * Searches ancestors for a real lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`)
 * before falling back to the nearest `package.json`, so workspace packages inside a monorepo
 * track the shared parent lockfile instead of being shadowed by their own `package.json`.
 */
export function resolveLockfile(
  workspaceRoot: string,
  stagedManifests?: ReadonlyMap<string, string>,
): {
  path: string;
  name: string;
  hash: string;
} {
  const absRoot = path.resolve(workspaceRoot);
  const dirs: string[] = [];
  let cur = absRoot;
  for (let i = 0; i < 10; i++) {
    dirs.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  for (const dir of dirs) {
    for (const candidate of REAL_LOCKFILES) {
      const full = path.join(dir, candidate);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        return {
          path: full,
          name: candidate,
          hash: sha256Buffer(fs.readFileSync(full)),
        };
      }
    }
  }

  for (const dir of dirs) {
    const pkgPath = path.join(dir, 'package.json');
    if (stagedManifests !== undefined) {
      const rel = toPosixRel(path.relative(absRoot, pkgPath));
      if (!rel.startsWith('../') && rel !== '..') {
        const staged = stagedManifests.get(rel);
        if (staged !== undefined) {
          return {
            path: pkgPath,
            name: 'package.json',
            hash: sha256Buffer(staged),
          };
        }
        continue;
      }
    }
    if (fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()) {
      return {
        path: pkgPath,
        name: 'package.json',
        hash: sha256Buffer(fs.readFileSync(pkgPath)),
      };
    }
  }

  return {
    path: path.resolve(workspaceRoot, 'package.json'),
    name: 'none',
    hash: sha256Buffer('no-lockfile'),
  };
}

function isDesignSystemSourceFile(fullPath: string, name: string): boolean {
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) return false;
  if (fullPath.includes(`${path.sep}__tests__${path.sep}`)) return false;
  return /\.(ts|tsx|jsx|d\.ts|d\.mts|d\.cts|mts|cts|js|mjs|cjs)$/.test(name);
}

/**
 * Hashes ALL source, declaration, built-entry, and manifest files under the design-system package
 * (including `dist/` declarations/JS when present, with zero file-count truncation).
 * When `stagedManifests` is provided (e.g. in `--staged` mode), `package.json` entries under the
 * design-system directory are hashed strictly from `stagedManifests` rather than the working tree.
 */
export function computeDesignSystemHash(
  workspaceRoot: string,
  dsRelativePath: string,
  stagedManifests?: ReadonlyMap<string, string>,
): string {
  const absRoot = path.resolve(workspaceRoot);
  const dsDir = path.resolve(absRoot, dsRelativePath);
  if (!fs.existsSync(dsDir)) {
    return sha256Buffer(`missing:${dsRelativePath}`);
  }

  type HashEntry =
    | { rel: string; kind: 'disk'; filePath: string }
    | { rel: string; kind: 'memory'; content: string };

  const entries: HashEntry[] = [];
  let sawRootManifest = false;

  const diskFiles = walkFilesSorted(dsDir, (fullPath, name) => {
    if (stagedManifests === undefined && name === 'package.json') {
      return !fullPath.includes(`${path.sep}__tests__${path.sep}`);
    }
    return isDesignSystemSourceFile(fullPath, name);
  });
  for (const filePath of diskFiles) {
    const rel = toPosixRel(path.relative(dsDir, filePath));
    if (rel === 'package.json') sawRootManifest = true;
    entries.push({ rel, kind: 'disk', filePath });
  }

  if (stagedManifests === undefined) {
    // walkFilesSorted skips symlinks, whereas findDesignSystemEntryFile follows a symlinked
    // top-level package.json; validate and hash it explicitly so the cache key matches extraction.
    const rootPkgPath = path.join(dsDir, 'package.json');
    if (!sawRootManifest) {
      let stat: fs.Stats | null = null;
      try {
        stat = fs.statSync(rootPkgPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          throw new Error(
            `Failed to read design-system manifest "${rootPkgPath}": ${(err as Error).message}`,
          );
        }
      }
      if (stat !== null) {
        if (!stat.isFile()) {
          throw new Error(`Invalid design-system manifest "${rootPkgPath}": expected a regular file.`);
        }
        entries.push({ rel: 'package.json', kind: 'disk', filePath: rootPkgPath });
      }
    }
  } else {
    for (const [manifestRel, content] of stagedManifests.entries()) {
      const absManifest = path.resolve(absRoot, manifestRel);
      const relFromDs = toPosixRel(path.relative(dsDir, absManifest));
      if (relFromDs === '' || relFromDs === '..' || relFromDs.startsWith('../')) continue;
      const segments = relFromDs.split('/');
      if (
        segments.includes('node_modules') ||
        segments.includes('.git') ||
        segments.includes('__tests__')
      ) {
        continue;
      }
      entries.push({ rel: relFromDs, kind: 'memory', content });
    }
  }

  entries.sort((a, b) => compareWalkPaths(a.rel, b.rel));
  const hash = crypto.createHash('sha256');
  for (const entry of entries) {
    hash.update(entry.rel);
    hash.update('\0');
    hash.update(entry.kind === 'disk' ? fs.readFileSync(entry.filePath) : entry.content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * Hashes the resolved presence, location, and version of every allowlisted Gravity package
 * so installing/removing packages without modifying the lockfile invalidates stale cache entries.
 */
export function computeInstalledStateHash(
  workspaceRoot: string,
  policy: NormalizedPolicy,
): string {
  const hash = crypto.createHash('sha256');
  for (const pkgName of Object.keys(policy.gravityAllowlist).sort()) {
    const pkgDir = resolvePackageDir(workspaceRoot, policy.designSystem.path, pkgName);
    hash.update(pkgName);
    hash.update('\0');
    if (!pkgDir) {
      hash.update('missing');
    } else {
      const pkgJsonPath = path.join(pkgDir, 'package.json');
      const relPkgDir = path.relative(path.resolve(workspaceRoot), pkgDir).replace(/\\/g, '/');
      hash.update(relPkgDir);
      hash.update('\0');
      hash.update(fs.readFileSync(pkgJsonPath));
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function computeRegistryCacheKey(inputs: {
  lockfileName: string;
  lockfileHash: string;
  policyHash: string;
  designSystemHash: string;
  installedStateHash: string;
}): string {
  return sha256Buffer(
    `${REGISTRY_EXTRACTOR_VERSION}:${inputs.lockfileName}:${inputs.lockfileHash}:${inputs.policyHash}:${inputs.designSystemHash}:${inputs.installedStateHash}`,
  ).slice(0, 20);
}

export function loadRegistry(
  workspaceRoot: string,
  policy: NormalizedPolicy,
  options: LoadRegistryOptions = {},
): LoadRegistryResult {
  const absRoot = path.resolve(workspaceRoot);
  if (options.stagedManifests !== undefined && options.stagedManifestErrors !== undefined) {
    const localDir = path.resolve(absRoot, policy.designSystem.path);
    if (fs.existsSync(localDir)) {
      const dsManifestRel = toPosixRel(path.relative(absRoot, path.join(localDir, 'package.json')));
      const manifestError = options.stagedManifestErrors.get(dsManifestRel);
      if (manifestError) {
        throw new Error(
          `Failed to read staged design-system manifest "${dsManifestRel}": ${manifestError}`,
        );
      }
    }
  }
  const lock = resolveLockfile(absRoot, options.stagedManifests);
  const policyHash = hashPolicy(policy);
  const designSystemHash = computeDesignSystemHash(
    absRoot,
    policy.designSystem.path,
    options.stagedManifests,
  );
  const installedStateHash = computeInstalledStateHash(absRoot, policy);
  const cacheKey = computeRegistryCacheKey({
    lockfileName: lock.name,
    lockfileHash: lock.hash,
    policyHash,
    designSystemHash,
    installedStateHash,
  });

  const cacheDir = path.join(absRoot, 'node_modules', '.cache', 'gravity-ui-compliance');
  const cachePath = path.join(cacheDir, `registry-${cacheKey}.json`);

  if (!options.bypassCache && fs.existsSync(cachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as ComplianceRegistry;
      if (
        cached.schemaVersion === REGISTRY_SCHEMA_VERSION &&
        cached.extractorVersion === REGISTRY_EXTRACTOR_VERSION &&
        cached.cacheKey === cacheKey &&
        cached.installedStateHash === installedStateHash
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
    {
      stagedManifests: options.stagedManifests,
      stagedManifestErrors: options.stagedManifestErrors,
    },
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
    installedStateHash,
    gravityPackages,
    designSystem,
    allDeclaredCssVariables,
    allOwnedTokenPrefixes,
    allInternalClassPrefixes,
  };

  const shouldWriteCache = options.writeCache ?? options.stagedManifests === undefined;
  if (shouldWriteCache) {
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
