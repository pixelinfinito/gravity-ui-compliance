import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const moduleCache = new Map<string, unknown>();

function extractExportTarget(entry: unknown): string | null {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') {
    const rec = entry as Record<string, unknown>;
    for (const key of ['import', 'default', 'require']) {
      const candidate = extractExportTarget(rec[key]);
      if (candidate) return candidate;
    }
  }
  return null;
}

function resolveFromPackageDir(pkgDir: string, subpath: string): string | null {
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
      main?: unknown;
      exports?: unknown;
    };
    let target: string | null = null;
    if (typeof pkg.exports === 'string') {
      target = subpath === '.' ? pkg.exports : null;
    } else if (pkg.exports && typeof pkg.exports === 'object' && !Array.isArray(pkg.exports)) {
      const exportsObj = pkg.exports as Record<string, unknown>;
      if (subpath in exportsObj) {
        target = extractExportTarget(exportsObj[subpath]);
      } else if (subpath === '.' && !Object.keys(exportsObj).some((k) => k.startsWith('.'))) {
        target = extractExportTarget(exportsObj);
      }
    } else if (subpath === '.' && typeof pkg.main === 'string') {
      target = pkg.main;
    }
    if (!target) return null;
    const resolved = path.resolve(pkgDir, target);
    const rel = path.relative(pkgDir, resolved);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return null;
    }
    return fs.existsSync(resolved) && fs.statSync(resolved).isFile() ? resolved : null;
  } catch {
    return null;
  }
}

function findPeerInAncestry(
  startDir: string,
  packageName: string,
  subpath: string,
): string | null {
  const pkgSegments = packageName.split('/');
  let cur = path.resolve(startDir);
  for (;;) {
    const candidateDir = path.join(cur, 'node_modules', ...pkgSegments);
    const resolved = resolveFromPackageDir(candidateDir, subpath);
    if (resolved) return resolved;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/**
 * Resolves an optional peer package entry (`subpath` is `'.'` or `'./react'`, etc.)
 * first from `cwd`'s `node_modules` ancestry, then from this package's own `node_modules`
 * ancestry (supporting pnpm strict peer isolation and Vitest), and finally via
 * `import.meta.resolve`. Returns `null` if the optional peer is not installed.
 */
export function resolveOptionalPeerPath(
  packageName: string,
  subpath: string,
  cwd: string,
): string | null {
  const fromCwd = findPeerInAncestry(cwd, packageName, subpath);
  if (fromCwd) return fromCwd;

  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const fromSelf = findPeerInAncestry(selfDir, packageName, subpath);
  if (fromSelf) return fromSelf;

  const fullSpecifier = subpath === '.' ? packageName : `${packageName}/${subpath.slice(2)}`;
  try {
    const resolvedUrl = import.meta.resolve(fullSpecifier);
    if (resolvedUrl.startsWith('file:')) {
      const filePath = fileURLToPath(resolvedUrl);
      if (fs.existsSync(filePath)) return filePath;
    }
  } catch {
    // Optional peer is not installed in this package's dependency tree either.
  }

  return null;
}

export async function loadOptionalPeerDefaultAsync<T>(
  packageName: string,
  subpath: string,
  cwd: string,
  missingMessage: string,
): Promise<T> {
  const filePath = resolveOptionalPeerPath(packageName, subpath, cwd);
  if (!filePath) {
    throw new Error(missingMessage);
  }
  if (moduleCache.has(filePath)) {
    return moduleCache.get(filePath) as T;
  }
  const mod = (await import(pathToFileURL(filePath).href)) as { default?: T };
  const value = (mod.default ?? mod) as T;
  moduleCache.set(filePath, value);
  return value;
}

export function loadOptionalPeerDefaultSync<T>(
  packageName: string,
  subpath: string,
  cwd: string,
  missingMessage: string,
  asyncApiHint: string,
): T {
  const filePath = resolveOptionalPeerPath(packageName, subpath, cwd);
  if (!filePath) {
    throw new Error(missingMessage);
  }
  if (moduleCache.has(filePath)) {
    return moduleCache.get(filePath) as T;
  }
  const req = createRequire(import.meta.url);
  try {
    const mod = req(filePath) as { default?: T };
    const value = (mod.default ?? mod) as T;
    moduleCache.set(filePath, value);
    return value;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ERR_REQUIRE_ESM') {
      throw new Error(
        `Synchronous loading of ESM optional peer "${packageName}" requires Node.js >=20.19.0. Use ${asyncApiHint} or upgrade Node.js.`,
      );
    }
    throw err;
  }
}
