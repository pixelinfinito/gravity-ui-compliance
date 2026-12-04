import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

export const PNPM_WORKSPACE_FILENAME = 'pnpm-workspace.yaml';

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
  defaultCatalogError: string | null;
  catalogs: Record<string, unknown> | null;
  catalogsError: string | null;
}

interface ParsedWorkspaceFileError {
  ok: false;
  kind: 'read-error' | 'parse-error';
  workspaceRelPath: string;
  reason: string;
}

type ParsedWorkspaceFile = ParsedWorkspaceFileOk | ParsedWorkspaceFileError;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
      defaultCatalogError: null,
      catalogs: null,
      catalogsError: null,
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

  let catalogs: Record<string, unknown> | null = null;
  let catalogsError: string | null = null;
  const hasCatalogsField =
    Object.prototype.hasOwnProperty.call(doc, 'catalogs') &&
    doc.catalogs !== undefined &&
    doc.catalogs !== null;
  if (hasCatalogsField) {
    if (isPlainObject(doc.catalogs)) {
      catalogs = doc.catalogs;
    } else {
      catalogsError = `invalid "catalogs" field in "${workspaceRelPath}": expected a YAML mapping`;
    }
  }

  const hasTopCatalog =
    Object.prototype.hasOwnProperty.call(doc, 'catalog') &&
    doc.catalog !== undefined &&
    doc.catalog !== null;
  const hasNamedDefaultCatalog =
    catalogs !== null &&
    Object.prototype.hasOwnProperty.call(catalogs, 'default') &&
    catalogs.default !== undefined &&
    catalogs.default !== null;

  let defaultCatalog: Record<string, unknown> | null = null;
  let defaultCatalogError: string | null = null;

  if (hasTopCatalog && hasNamedDefaultCatalog) {
    defaultCatalogError = `"${workspaceRelPath}" defines both "catalog" and "catalogs.default"; use only one to define the default catalog`;
  } else if (hasTopCatalog) {
    if (isPlainObject(doc.catalog)) {
      defaultCatalog = doc.catalog;
    } else {
      defaultCatalogError = `invalid "catalog" field in "${workspaceRelPath}": expected a YAML mapping`;
    }
  } else if (hasNamedDefaultCatalog && catalogs) {
    if (isPlainObject(catalogs.default)) {
      defaultCatalog = catalogs.default;
    } else {
      defaultCatalogError = `invalid "catalogs.default" field in "${workspaceRelPath}": expected a YAML mapping`;
    }
  }

  return {
    ok: true,
    workspaceRelPath,
    defaultCatalog,
    defaultCatalogError,
    catalogs,
    catalogsError,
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
  stagedWorkspaceManifests?: ReadonlyMap<string, string>,
): PnpmCatalogResolver {
  const parsedCache = new Map<string, ParsedWorkspaceFile>();

  let stagedByAbs: Map<string, { rel: string; content: string }> | null = null;
  if (stagedWorkspaceManifests !== undefined) {
    stagedByAbs = new Map();
    for (const [relKey, content] of stagedWorkspaceManifests.entries()) {
      const normalizedRel = relKey.replace(/\\/g, '/');
      const absPath = path.resolve(absRoot, normalizedRel);
      stagedByAbs.set(absPath, { rel: normalizedRel, content });
    }
  }

  function loadWorkspaceForManifest(absManifestPath: string): ParsedWorkspaceFile | null {
    let cur = path.dirname(path.resolve(absManifestPath));
    for (;;) {
      const candidate = path.join(cur, PNPM_WORKSPACE_FILENAME);
      const cached = parsedCache.get(candidate);
      if (cached) return cached;

      if (stagedByAbs !== null) {
        const hit = stagedByAbs.get(candidate);
        if (hit) {
          const parsed = parseWorkspaceYamlText(hit.content, hit.rel);
          parsedCache.set(candidate, parsed);
          return parsed;
        }
      } else {
        let stat: fs.Stats | null = null;
        try {
          stat = fs.statSync(candidate);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code !== 'ENOENT' && code !== 'ENOTDIR') {
            const rel = path.relative(absRoot, candidate).replace(/\\/g, '/') || PNPM_WORKSPACE_FILENAME;
            const parsed: ParsedWorkspaceFile = {
              ok: false,
              kind: 'read-error',
              workspaceRelPath: rel,
              reason: `failed to read "${rel}": ${(err as Error).message}`,
            };
            parsedCache.set(candidate, parsed);
            return parsed;
          }
        }
        if (stat?.isFile()) {
          const rel = path.relative(absRoot, candidate).replace(/\\/g, '/') || PNPM_WORKSPACE_FILENAME;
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
            return parsed;
          }
          const parsed = parseWorkspaceYamlText(rawText, rel);
          parsedCache.set(candidate, parsed);
          return parsed;
        }
      }

      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return null;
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
            stagedByAbs !== null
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
        if (workspace.defaultCatalogError) {
          return {
            ok: false,
            kind: 'invalid-catalog',
            catalogName,
            workspaceRelPath: rel,
            reason: workspace.defaultCatalogError,
          };
        }
        if (workspace.defaultCatalog) {
          catalogObj = workspace.defaultCatalog;
        } else if (workspace.catalogsError) {
          return {
            ok: false,
            kind: 'invalid-catalog',
            catalogName,
            workspaceRelPath: rel,
            reason: workspace.catalogsError,
          };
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
        if (workspace.catalogsError) {
          return {
            ok: false,
            kind: 'invalid-catalog',
            catalogName,
            workspaceRelPath: rel,
            reason: workspace.catalogsError,
          };
        }
        if (
          !workspace.catalogs ||
          !Object.prototype.hasOwnProperty.call(workspace.catalogs, catalogName) ||
          workspace.catalogs[catalogName] === undefined ||
          workspace.catalogs[catalogName] === null
        ) {
          return {
            ok: false,
            kind: 'missing-catalog',
            catalogName,
            workspaceRelPath: rel,
            reason: `named catalog "${catalogName}" is not defined in "${rel}"`,
          };
        }
        const named = workspace.catalogs[catalogName];
        if (!isPlainObject(named)) {
          return {
            ok: false,
            kind: 'invalid-catalog',
            catalogName,
            workspaceRelPath: rel,
            reason: `invalid catalog "${catalogName}" in "${rel}": expected a YAML mapping`,
          };
        }
        catalogObj = named;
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
