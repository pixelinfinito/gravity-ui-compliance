import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

export const PNPM_WORKSPACE_FILENAME = 'pnpm-workspace.yaml';

export type StagedWorkspaceManifestValue = string | { error: string };

export type PnpmCatalogFailureKind =
  | 'missing-workspace'
  | 'read-error'
  | 'parse-error'
  | 'invalid-catalog'
  | 'missing-catalog'
  | 'missing-entry'
  | 'invalid-entry';

export type PnpmCatalogResolution =
  | {
      ok: true;
      version: string;
      catalogName: string;
      workspaceRelPath: string;
    }
  | {
      ok: false;
      kind: PnpmCatalogFailureKind;
      catalogName: string;
      workspaceRelPath: string | null;
      reason: string;
    };

interface ParsedWorkspaceFileOk {
  ok: true;
  workspaceRelPath: string;
  defaultCatalog: Record<string, unknown> | null;
  catalogs: Record<string, Record<string, unknown>> | null;
}

interface ParsedWorkspaceFileError {
  ok: false;
  kind: 'read-error' | 'parse-error' | 'invalid-catalog';
  workspaceRelPath: string;
  reason: string;
}

type ParsedWorkspaceFile = ParsedWorkspaceFileOk | ParsedWorkspaceFileError;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPosixRel(nativeRel: string): string {
  return path.sep === '\\' ? nativeRel.replace(/\\/g, '/') : nativeRel;
}

/** Realpath of the deepest existing ancestor, with any non-existent remainder re-appended. */
function realpathOfExistingPrefix(p: string): string {
  let current = path.resolve(p);
  const rest: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(p);
    rest.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...rest);
}

function formatCatalogLabel(catalogName: string): string {
  return catalogName === 'default' ? 'default catalog' : `catalog "${catalogName}"`;
}

/**
 * Parses a pnpm `catalog:` protocol version specifier into the target catalog name.
 * Matches pnpm's semantics: `"catalog:"` and `"catalog:default"` both refer to `'default'`;
 * `"catalog:<name>"` refers to `<name>`. Returns `null` for non-catalog specifiers.
 */
export function parseCatalogProtocol(spec: string): string | null {
  if (!spec.startsWith('catalog:')) return null;
  const catalogName = spec.slice('catalog:'.length).trim();
  return catalogName.length === 0 ? 'default' : catalogName;
}

function parseWorkspaceYamlText(rawText: string, workspaceRelPath: string): ParsedWorkspaceFile {
  let doc: unknown;
  try {
    doc = yaml.load(rawText, { schema: yaml.CORE_SCHEMA });
  } catch (err) {
    return {
      ok: false,
      kind: 'parse-error',
      workspaceRelPath,
      reason: `failed to parse "${workspaceRelPath}": ${(err as Error).message}`,
    };
  }

  if (doc === undefined || doc === null) {
    return {
      ok: true,
      workspaceRelPath,
      defaultCatalog: null,
      catalogs: null,
    };
  }

  if (!isPlainObject(doc)) {
    return {
      ok: false,
      kind: 'parse-error',
      workspaceRelPath,
      reason: `invalid "${workspaceRelPath}" root: expected a YAML mapping`,
    };
  }

  const hasCatalogsField =
    Object.prototype.hasOwnProperty.call(doc, 'catalogs') &&
    doc.catalogs !== undefined &&
    doc.catalogs !== null;
  let validatedCatalogs: Record<string, Record<string, unknown>> | null = null;
  if (hasCatalogsField) {
    if (!isPlainObject(doc.catalogs)) {
      return {
        ok: false,
        kind: 'invalid-catalog',
        workspaceRelPath,
        reason: `invalid "catalogs" field in "${workspaceRelPath}": expected a YAML mapping`,
      };
    }
    validatedCatalogs = Object.create(null) as Record<string, Record<string, unknown>>;
    for (const [name, value] of Object.entries(doc.catalogs)) {
      if (value === undefined || value === null) continue;
      if (!isPlainObject(value)) {
        return {
          ok: false,
          kind: 'invalid-catalog',
          workspaceRelPath,
          reason: `invalid catalog "${name}" in "${workspaceRelPath}": expected a YAML mapping`,
        };
      }
      validatedCatalogs[name] = value;
    }
  }

  const hasTopCatalog =
    Object.prototype.hasOwnProperty.call(doc, 'catalog') &&
    doc.catalog !== undefined &&
    doc.catalog !== null;
  const hasNamedDefaultCatalog =
    validatedCatalogs !== null &&
    Object.prototype.hasOwnProperty.call(validatedCatalogs, 'default');

  if (hasTopCatalog && !isPlainObject(doc.catalog)) {
    return {
      ok: false,
      kind: 'invalid-catalog',
      workspaceRelPath,
      reason: `invalid "catalog" field in "${workspaceRelPath}": expected a YAML mapping`,
    };
  }

  if (hasTopCatalog && hasNamedDefaultCatalog) {
    return {
      ok: false,
      kind: 'invalid-catalog',
      workspaceRelPath,
      reason: `"${workspaceRelPath}" defines both "catalog" and "catalogs.default"; use only one to define the default catalog`,
    };
  }

  const defaultCatalog: Record<string, unknown> | null = hasTopCatalog
    ? (doc.catalog as Record<string, unknown>)
    : hasNamedDefaultCatalog && validatedCatalogs
      ? validatedCatalogs.default!
      : null;

  return {
    ok: true,
    workspaceRelPath,
    defaultCatalog,
    catalogs: validatedCatalogs,
  };
}

export interface PnpmCatalogResolver {
  resolve(absManifestPath: string, packageName: string, catalogName: string): PnpmCatalogResolution;
}

/**
 * Creates a cached resolver for pnpm workspace catalogs (`pnpm-workspace.yaml`).
 * When `stagedWorkspaceManifests` is provided (including an empty map in `--staged` mode),
 * resolution strictly uses the Git index snapshot and never reads working-tree files.
 */
export function createPnpmCatalogResolver(
  absRoot: string,
  stagedWorkspaceManifests?: ReadonlyMap<string, StagedWorkspaceManifestValue>,
): PnpmCatalogResolver {
  const parsedCache = new Map<string, ParsedWorkspaceFile>();
  const dirOwnerCache = new Map<string, ParsedWorkspaceFile | null>();
  let realAbsRoot: string | null = null;

  let stagedByRelDir: Map<string, { rel: string; value: StagedWorkspaceManifestValue }> | null =
    null;
  let maxStagedAncestorDepth = 0;
  if (stagedWorkspaceManifests !== undefined) {
    stagedByRelDir = new Map();
    for (const [relKey, value] of stagedWorkspaceManifests.entries()) {
      const normalizedRel = path.posix.normalize(toPosixRel(relKey));
      if (path.posix.basename(normalizedRel) !== PNPM_WORKSPACE_FILENAME) continue;
      const dir = path.posix.dirname(normalizedRel);
      const relDir = dir === '.' ? '' : dir;
      if (relDir === '..' || relDir.startsWith('../')) {
        const parts = relDir.split('/');
        if (parts.every((seg) => seg === '..')) {
          maxStagedAncestorDepth = Math.max(maxStagedAncestorDepth, parts.length);
        }
      }
      stagedByRelDir.set(relDir, { rel: normalizedRel, value });
    }
  }

  function cacheVisitedDirs(dirs: string[], result: ParsedWorkspaceFile | null): ParsedWorkspaceFile | null {
    for (const d of dirs) {
      dirOwnerCache.set(d, result);
    }
    return result;
  }

  function nextLogicalParentRelDir(relDir: string): string | null {
    if (relDir === '') {
      return maxStagedAncestorDepth >= 1 ? '..' : null;
    }
    if (relDir === '..' || relDir.startsWith('../')) {
      const depth = relDir.split('/').length;
      if (depth >= maxStagedAncestorDepth) return null;
      return `${relDir}/..`;
    }
    const parent = path.posix.dirname(relDir);
    return parent === '.' ? '' : parent;
  }

  function loadWorkspaceForManifest(absManifestPath: string): ParsedWorkspaceFile | null {
    if (stagedByRelDir !== null) {
      const rawRelDir = toPosixRel(path.relative(absRoot, path.dirname(path.resolve(absManifestPath))));
      const startRelDir = rawRelDir === '.' ? '' : rawRelDir;
      if (dirOwnerCache.has(startRelDir)) {
        return dirOwnerCache.get(startRelDir)!;
      }

      const visitedDirs: string[] = [];
      let curRelDir: string | null = startRelDir;
      while (curRelDir !== null) {
        if (dirOwnerCache.has(curRelDir)) {
          return cacheVisitedDirs(visitedDirs, dirOwnerCache.get(curRelDir)!);
        }
        visitedDirs.push(curRelDir);

        const cached = parsedCache.get(curRelDir);
        if (cached) {
          return cacheVisitedDirs(visitedDirs, cached);
        }

        const hit = stagedByRelDir.get(curRelDir);
        if (hit) {
          const parsed: ParsedWorkspaceFile =
            typeof hit.value === 'string'
              ? parseWorkspaceYamlText(hit.value, hit.rel)
              : {
                  ok: false,
                  kind: 'read-error',
                  workspaceRelPath: hit.rel,
                  reason: hit.value.error,
                };
          parsedCache.set(curRelDir, parsed);
          return cacheVisitedDirs(visitedDirs, parsed);
        }

        curRelDir = nextLogicalParentRelDir(curRelDir);
      }

      return cacheVisitedDirs(visitedDirs, null);
    }

    const startDir = realpathOfExistingPrefix(path.dirname(path.resolve(absManifestPath)));
    if (dirOwnerCache.has(startDir)) {
      return dirOwnerCache.get(startDir)!;
    }

    const visitedDirs: string[] = [];
    let cur = startDir;
    for (;;) {
      if (dirOwnerCache.has(cur)) {
        return cacheVisitedDirs(visitedDirs, dirOwnerCache.get(cur)!);
      }
      visitedDirs.push(cur);

      const candidate = path.join(cur, PNPM_WORKSPACE_FILENAME);
      const cached = parsedCache.get(candidate);
      if (cached) {
        return cacheVisitedDirs(visitedDirs, cached);
      }

      let stat: fs.Stats | null = null;
      try {
        stat = fs.statSync(candidate);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          const baseRoot = (realAbsRoot ??= realpathOfExistingPrefix(absRoot));
          const rel = toPosixRel(path.relative(baseRoot, candidate)) || PNPM_WORKSPACE_FILENAME;
          const parsed: ParsedWorkspaceFile = {
            ok: false,
            kind: 'read-error',
            workspaceRelPath: rel,
            reason: `failed to read "${rel}": ${(err as Error).message}`,
          };
          parsedCache.set(candidate, parsed);
          return cacheVisitedDirs(visitedDirs, parsed);
        }
      }
      if (stat?.isFile()) {
        const baseRoot = (realAbsRoot ??= realpathOfExistingPrefix(absRoot));
        const rel = toPosixRel(path.relative(baseRoot, candidate)) || PNPM_WORKSPACE_FILENAME;
        let rawText: string;
        try {
          rawText = fs.readFileSync(candidate, 'utf8');
        } catch (err) {
          const parsed: ParsedWorkspaceFile = {
            ok: false,
            kind: 'read-error',
            workspaceRelPath: rel,
            reason: `failed to read "${rel}": ${(err as Error).message}`,
          };
          parsedCache.set(candidate, parsed);
          return cacheVisitedDirs(visitedDirs, parsed);
        }
        const parsed = parseWorkspaceYamlText(rawText, rel);
        parsedCache.set(candidate, parsed);
        return cacheVisitedDirs(visitedDirs, parsed);
      }

      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }

    return cacheVisitedDirs(visitedDirs, null);
  }

  return {
    resolve(absManifestPath: string, packageName: string, catalogName: string): PnpmCatalogResolution {
      const workspace = loadWorkspaceForManifest(absManifestPath);
      if (!workspace) {
        return {
          ok: false,
          kind: 'missing-workspace',
          catalogName,
          workspaceRelPath: null,
          reason:
            stagedByRelDir !== null
              ? `no "${PNPM_WORKSPACE_FILENAME}" was found in the Git index for this workspace`
              : `no "${PNPM_WORKSPACE_FILENAME}" was found in this workspace or its ancestor directories`,
        };
      }

      if (!workspace.ok) {
        return {
          ok: false,
          kind: workspace.kind,
          catalogName,
          workspaceRelPath: workspace.workspaceRelPath,
          reason: workspace.reason,
        };
      }

      const rel = workspace.workspaceRelPath;
      const catalogLabel = formatCatalogLabel(catalogName);
      let catalogObj: Record<string, unknown> | null = null;

      if (catalogName === 'default') {
        if (workspace.defaultCatalog) {
          catalogObj = workspace.defaultCatalog;
        } else {
          return {
            ok: false,
            kind: 'missing-catalog',
            catalogName,
            workspaceRelPath: rel,
            reason: `default catalog is not defined in "${rel}"`,
          };
        }
      } else {
        if (
          !workspace.catalogs ||
          !Object.prototype.hasOwnProperty.call(workspace.catalogs, catalogName)
        ) {
          return {
            ok: false,
            kind: 'missing-catalog',
            catalogName,
            workspaceRelPath: rel,
            reason: `named catalog "${catalogName}" is not defined in "${rel}"`,
          };
        }
        catalogObj = workspace.catalogs[catalogName]!;
      }

      if (!Object.prototype.hasOwnProperty.call(catalogObj, packageName)) {
        return {
          ok: false,
          kind: 'missing-entry',
          catalogName,
          workspaceRelPath: rel,
          reason: `package "${packageName}" is not defined in ${catalogLabel} of "${rel}"`,
        };
      }

      const entry = catalogObj[packageName];
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        const received =
          entry === null ? 'null' : typeof entry === 'string' ? 'empty string' : typeof entry;
        return {
          ok: false,
          kind: 'invalid-entry',
          catalogName,
          workspaceRelPath: rel,
          reason: `invalid version entry for "${packageName}" in ${catalogLabel} of "${rel}": expected a non-empty string, received ${received}`,
        };
      }

      if (entry.startsWith('catalog:')) {
        return {
          ok: false,
          kind: 'invalid-entry',
          catalogName,
          workspaceRelPath: rel,
          reason: `catalog entry for "${packageName}" in ${catalogLabel} of "${rel}" cannot reference another catalog ("${entry}")`,
        };
      }

      return {
        ok: true,
        version: entry,
        catalogName,
        workspaceRelPath: rel,
      };
    },
  };
}
