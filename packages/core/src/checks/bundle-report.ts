import fs from 'node:fs';
import path from 'node:path';
import type { ComplianceViolation } from '../eslint/context.js';
import { toPosixPath } from '../eslint/context.js';
import {
  isFileInEntryModule,
  type ManifestCache,
  resolveEntryPointModule,
  type ResolvedEntryModule,
} from '../eslint/rules/restricted-entry-points.js';
import type { NormalizedPolicy } from '../policy/types.js';

export const ROUTE_LOADING_BUNDLE_RULE_ID = 'gravity-compliance/route-loading-bundle';

export interface CheckBundleReportOptions {
  stagedManifests?: ReadonlyMap<string, string>;
  stagedFiles?: ReadonlySet<string>;
}

interface InitialChunkModules {
  chunkName: string;
  modules: string[];
}

type AnyRecord = Record<string, unknown>;

function isPlainObject(value: unknown): value is AnyRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function collectWebpackModuleStrings(rawModules: unknown, out: string[]): void {
  if (Array.isArray(rawModules)) {
    for (const item of rawModules) {
      if (typeof item === 'string') {
        out.push(item);
      } else if (isPlainObject(item)) {
        for (const field of ['nameForCondition', 'name', 'identifier', 'id']) {
          if (typeof item[field] === 'string' && item[field]) {
            out.push(item[field] as string);
          }
        }
        // Scope-hoisted ConcatenatedModule stores member modules recursively in `modules`.
        if (Array.isArray(item.modules)) {
          collectWebpackModuleStrings(item.modules, out);
        }
      }
    }
    return;
  }
  if (isPlainObject(rawModules)) {
    // Rollup / Vite OutputChunk stores modules as `{ [moduleId]: RenderedModule }`.
    for (const key of Object.keys(rawModules)) {
      out.push(key);
    }
  }
}

function extractWebpackOrGenericChunks(
  stats: AnyRecord,
  prefix = '',
): InitialChunkModules[] | null {
  const results: InitialChunkModules[] = [];
  let recognized = false;

  if (Array.isArray(stats.chunks)) {
    recognized = true;
    const chunkList = stats.chunks.filter(isPlainObject);
    const byKey = new Map<string, AnyRecord>();
    const chunkNameOf = (c: AnyRecord, idx: number): string => {
      const names = Array.isArray(c.names)
        ? c.names.filter((n): n is string => typeof n === 'string' && n.length > 0)
        : [];
      const files = Array.isArray(c.files)
        ? c.files.filter((f): f is string => typeof f === 'string' && f.length > 0)
        : [];
      const base =
        names[0] ||
        (typeof c.fileName === 'string' && c.fileName) ||
        (typeof c.file === 'string' && c.file) ||
        (typeof c.name === 'string' && c.name) ||
        files[0] ||
        (c.id !== undefined ? String(c.id) : `chunk-${idx}`);
      return prefix ? `${prefix}:${base}` : base;
    };

    for (let i = 0; i < chunkList.length; i++) {
      const c = chunkList[i]!;
      for (const candidate of [c.fileName, c.file, c.name]) {
        if (typeof candidate === 'string' && candidate) byKey.set(candidate, c);
      }
      if (c.id !== undefined && c.id !== null) byKey.set(String(c.id), c);
      if (Array.isArray(c.files)) {
        for (const f of c.files) {
          if (typeof f === 'string' && f) byKey.set(f, c);
        }
      }
    }

    const initialChunkObjs = new Set<AnyRecord>();
    const queue: AnyRecord[] = [];
    for (const c of chunkList) {
      if (c.initial === true || c.entry === true || c.isEntry === true) {
        if (!initialChunkObjs.has(c)) {
          initialChunkObjs.add(c);
          queue.push(c);
        }
      }
    }

    // Follow static chunk imports (e.g. Rollup/generic chunk reports) transitively.
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (Array.isArray(cur.imports)) {
        for (const imp of cur.imports) {
          const refKey =
            typeof imp === 'string'
              ? imp
              : isPlainObject(imp) && imp.kind !== 'dynamic-import' && typeof imp.path === 'string'
                ? imp.path
                : null;
          if (!refKey) continue;
          const target = byKey.get(refKey);
          if (target && !initialChunkObjs.has(target)) {
            initialChunkObjs.add(target);
            queue.push(target);
          }
        }
      }
    }

    const modulesByInitialChunk = new Map<AnyRecord, { chunkName: string; modules: string[] }>();
    const initialById = new Map<string, { chunkName: string; modules: string[] }>();
    for (let i = 0; i < chunkList.length; i++) {
      const c = chunkList[i]!;
      if (!initialChunkObjs.has(c)) continue;
      const entry = { chunkName: chunkNameOf(c, i), modules: [] as string[] };
      collectWebpackModuleStrings(c.modules, entry.modules);
      modulesByInitialChunk.set(c, entry);
      if (c.id !== undefined && c.id !== null) {
        initialById.set(String(c.id), entry);
      }
    }

    // Also handle webpack stats where modules are listed at top-level `stats.modules[]` with `chunks: [...]`.
    if (Array.isArray(stats.modules)) {
      const visitTopModule = (mod: unknown) => {
        if (!isPlainObject(mod)) return;
        const modChunks = Array.isArray(mod.chunks) ? mod.chunks : [];
        const modNames: string[] = [];
        collectWebpackModuleStrings([mod], modNames);
        if (modNames.length > 0) {
          for (const cid of modChunks) {
            if (cid === null || cid === undefined) continue;
            const target = initialById.get(String(cid));
            if (target) target.modules.push(...modNames);
          }
        }
      };
      for (const mod of stats.modules) {
        visitTopModule(mod);
      }
    }

    for (const entry of modulesByInitialChunk.values()) {
      results.push(entry);
    }
  }

  if (Array.isArray(stats.children)) {
    for (let i = 0; i < stats.children.length; i++) {
      const child = stats.children[i];
      if (!isPlainObject(child)) continue;
      const childLabel =
        typeof child.name === 'string' && child.name ? child.name : `child-${i}`;
      const childPrefix = prefix ? `${prefix}:${childLabel}` : childLabel;
      const childChunks = extractWebpackOrGenericChunks(child, childPrefix);
      if (childChunks !== null) {
        recognized = true;
        results.push(...childChunks);
      }
    }
  }

  return recognized ? results : null;
}

function extractEsbuildMetafileChunks(parsed: AnyRecord): InitialChunkModules[] | null {
  if (!isPlainObject(parsed.outputs)) return null;
  const outputs = parsed.outputs;
  const outputEntries = Object.entries(outputs).filter(([, v]) => isPlainObject(v)) as Array<
    [string, AnyRecord]
  >;
  if (outputEntries.length === 0) return [];

  // Confirm at least one output looks like an esbuild metafile output (has `inputs` or `bytes` or `entryPoint`).
  const looksLikeMetafile = outputEntries.some(
    ([, out]) =>
      isPlainObject(out.inputs) ||
      typeof out.bytes === 'number' ||
      typeof out.entryPoint === 'string',
  );
  if (!looksLikeMetafile) return null;

  const initialOutputs = new Set<string>();
  const queue: string[] = [];
  for (const [outKey, out] of outputEntries) {
    if (typeof out.entryPoint === 'string' && out.entryPoint.length > 0) {
      initialOutputs.add(outKey);
      queue.push(outKey);
    }
  }

  while (queue.length > 0) {
    const curKey = queue.shift()!;
    const cur = outputs[curKey];
    if (!isPlainObject(cur) || !Array.isArray(cur.imports)) continue;
    for (const imp of cur.imports) {
      if (!isPlainObject(imp) || typeof imp.path !== 'string') continue;
      if (imp.kind === 'dynamic-import') continue;
      const direct = imp.path in outputs ? imp.path : null;
      const relative =
        direct ??
        (() => {
          const joined = path.posix.normalize(
            path.posix.join(path.posix.dirname(toPosixPath(curKey)), toPosixPath(imp.path)),
          );
          return joined in outputs ? joined : null;
        })();
      if (relative && !initialOutputs.has(relative)) {
        initialOutputs.add(relative);
        queue.push(relative);
      }
    }
  }

  const results: InitialChunkModules[] = [];
  for (const outKey of initialOutputs) {
    const out = outputs[outKey];
    if (!isPlainObject(out)) continue;
    const modules: string[] = [];
    if (typeof out.entryPoint === 'string' && out.entryPoint) {
      modules.push(out.entryPoint);
    }
    if (isPlainObject(out.inputs)) {
      for (const inputKey of Object.keys(out.inputs)) {
        modules.push(inputKey);
      }
    }
    results.push({ chunkName: outKey, modules });
  }
  return results;
}

function extractViteManifestChunks(parsed: AnyRecord): InitialChunkModules[] | null {
  const entries = Object.entries(parsed);
  if (entries.length === 0) return null;
  if (!entries.every(([, val]) => isPlainObject(val) && typeof val.file === 'string')) {
    return null;
  }

  const initialKeys = new Set<string>();
  const queue: string[] = [];
  for (const [key, val] of entries) {
    if ((val as AnyRecord).isEntry === true) {
      initialKeys.add(key);
      queue.push(key);
    }
  }

  while (queue.length > 0) {
    const curKey = queue.shift()!;
    const cur = parsed[curKey];
    if (!isPlainObject(cur) || !Array.isArray(cur.imports)) continue;
    for (const imp of cur.imports) {
      if (typeof imp === 'string' && imp in parsed && !initialKeys.has(imp)) {
        initialKeys.add(imp);
        queue.push(imp);
      }
    }
  }

  const results: InitialChunkModules[] = [];
  for (const key of initialKeys) {
    const entry = parsed[key] as AnyRecord;
    const modules = [key];
    if (typeof entry.src === 'string' && entry.src) modules.push(entry.src);
    if (typeof entry.file === 'string' && entry.file) modules.push(entry.file);
    results.push({ chunkName: String(entry.file ?? key), modules });
  }
  return results;
}

function extractInitialChunksFromReport(parsed: unknown): InitialChunkModules[] | null {
  if (!isPlainObject(parsed)) return null;
  const webpackOrGeneric = extractWebpackOrGenericChunks(parsed);
  if (webpackOrGeneric !== null) return webpackOrGeneric;
  const esbuildMeta = extractEsbuildMetafileChunks(parsed);
  if (esbuildMeta !== null) return esbuildMeta;
  const viteManifest = extractViteManifestChunks(parsed);
  if (viteManifest !== null) return viteManifest;
  return null;
}

function normalizeBundlerModuleId(rawMod: string): string {
  let cleaned = rawMod.trim();
  // Strip webpack loader chain prefixes (`loader-a!loader-b!./path/to/file.ts`)
  const lastBang = cleaned.lastIndexOf('!');
  if (lastBang !== -1) {
    cleaned = cleaned.slice(lastBang + 1);
  }
  // Strip Rollup virtual prefix and webpack concatenation summary suffix
  cleaned = cleaned.replace(/^\0+/, '').replace(/\s+\+\s+\d+\s+modules$/, '');
  // Strip query string / hash fragment
  cleaned = cleaned.replace(/[?#].*$/, '');
  return toPosixPath(cleaned);
}

function moduleMatchesRouteEntry(
  rawMod: string,
  cwd: string,
  entryPoint: string,
  ownedPackage: string | undefined,
  resolvedEntry: ResolvedEntryModule,
): boolean {
  const cleaned = normalizeBundlerModuleId(rawMod);
  if (!cleaned) return false;

  // 1. Direct bare entry-point or owned-package specifier (e.g. externalized modules)
  if (cleaned === entryPoint || cleaned.startsWith(`${entryPoint}/`)) {
    return true;
  }
  if (ownedPackage) {
    if (
      cleaned === ownedPackage ||
      cleaned.startsWith(`${ownedPackage}/`) ||
      cleaned.includes(`/node_modules/${ownedPackage}/`) ||
      cleaned.startsWith(`node_modules/${ownedPackage}/`) ||
      cleaned.endsWith(`/node_modules/${ownedPackage}`) ||
      cleaned === `node_modules/${ownedPackage}`
    ) {
      return true;
    }
  }

  // 2. Resolved entry module file or directory path
  let rel: string;
  if (path.isAbsolute(cleaned)) {
    rel = toPosixPath(path.relative(cwd, cleaned));
  } else {
    rel = path.posix.normalize(cleaned.replace(/^\.\//, ''));
  }
  if (rel && rel !== '..' && !rel.startsWith('../')) {
    if (isFileInEntryModule(rel, resolvedEntry)) {
      return true;
    }
  }

  return false;
}

/**
 * Checks a bundler module-to-chunk JSON report (Webpack/Rspack stats, esbuild metafile,
 * Rollup chunk report, or Vite manifest.json) to ensure no `restrictedEntryPoints[n]` with
 * `loading: "route"` (nor its owned `package`) leaked into an initial chunk.
 */
export function checkRouteLoadingBundleReport(
  cwd: string,
  policy: NormalizedPolicy,
  reportPath: string,
  options: CheckBundleReportOptions = {},
): ComplianceViolation[] {
  const absCwd = path.resolve(cwd);
  const absReportPath = path.resolve(absCwd, reportPath);
  const relReportPath = toPosixPath(path.relative(absCwd, absReportPath)) || reportPath;

  if (!fs.existsSync(absReportPath)) {
    return [
      {
        ruleId: ROUTE_LOADING_BUNDLE_RULE_ID,
        file: relReportPath,
        line: 1,
        column: 1,
        message: `Bundle report file not found: "${reportPath}". Generate the bundler module-to-chunk JSON report before running with --bundle-report.`,
        severity: 'error',
        replacement: null,
      },
    ];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(absReportPath, 'utf8')) as unknown;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return [
      {
        ruleId: ROUTE_LOADING_BUNDLE_RULE_ID,
        file: relReportPath,
        line: 1,
        column: 1,
        message: `Failed to parse bundle report JSON "${relReportPath}": ${detail}`,
        severity: 'error',
        replacement: null,
      },
    ];
  }

  const initialChunks = extractInitialChunksFromReport(parsed);
  if (initialChunks === null) {
    return [
      {
        ruleId: ROUTE_LOADING_BUNDLE_RULE_ID,
        file: relReportPath,
        line: 1,
        column: 1,
        message: `Unrecognized bundle report format in "${relReportPath}". Expected Webpack/Rspack stats JSON, esbuild metafile JSON, Rollup chunk report JSON, or Vite manifest.json.`,
        severity: 'error',
        replacement: null,
      },
    ];
  }

  const routeRestrictions = policy.restrictedEntryPoints.filter((r) => r.loading === 'route');
  if (routeRestrictions.length === 0) {
    return [];
  }

  const manifestCache: ManifestCache = { loaded: false, manifest: null };
  const resolvedEntries = routeRestrictions.map((restriction) => ({
    restriction,
    resolved: resolveEntryPointModule(
      absCwd,
      policy,
      restriction.entryPoint,
      options.stagedManifests,
      options.stagedFiles,
      manifestCache,
    ),
  }));

  const violations: ComplianceViolation[] = [];
  const seen = new Set<string>();

  for (const chunk of initialChunks) {
    for (const rawMod of chunk.modules) {
      const displayMod = normalizeBundlerModuleId(rawMod);
      for (const { restriction, resolved } of resolvedEntries) {
        if (
          moduleMatchesRouteEntry(
            rawMod,
            absCwd,
            restriction.entryPoint,
            restriction.package,
            resolved,
          )
        ) {
          const dedupeKey = `${restriction.entryPoint}::${chunk.chunkName}::${displayMod}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          const reasonSuffix = restriction.reason ? ` (${restriction.reason})` : '';
          violations.push({
            ruleId: ROUTE_LOADING_BUNDLE_RULE_ID,
            file: relReportPath,
            line: 1,
            column: 1,
            message: `Route-loaded entry point "${restriction.entryPoint}" ("loading": "route") was bundled into initial chunk "${chunk.chunkName}" via module "${displayMod}"${reasonSuffix}.`,
            severity: 'error',
            replacement: null,
          });
        }
      }
    }
  }

  return violations;
}
