import fs from 'node:fs';
import path from 'node:path';
import { OVERLAY_DOM_MARKER } from '../overlay/constants.js';

export const PRODUCTION_BUILD_AUDIT_RULE_ID =
  'gravity-compliance/truecanvas-in-production-build' as const;

export type AuditFramework = 'next' | 'vite';

export type AuditFindingCategory =
  | 'missing-build'
  | 'missing-manifest'
  | 'invalid-manifest'
  | 'missing-bundles'
  | 'missing-routedir'
  | 'route-manifest'
  | 'emitted-path'
  | 'emitted-bundle';

export interface ProductionBuildAuditFinding {
  category: AuditFindingCategory;
  file: string;
  pattern: string;
  message: string;
}

export interface ProductionBuildAuditOptions {
  cwd: string;
  framework?: 'auto' | AuditFramework;
  buildDir?: string;
  routeDir?: string;
  /**
   * When true, fails closed if `routeDir` is not present on disk (proving the production build
   * stays isolated even when a local Truecanvas session has generated `routeDir` on disk).
   */
  requireRouteDirOnDisk?: boolean;
  extraForbiddenPatterns?: string[];
}

export interface ProductionBuildAuditResult {
  schemaVersion: '1.0.0';
  ok: boolean;
  framework: AuditFramework;
  buildDir: string;
  routeDir: string;
  routeDirPresentOnDisk: boolean;
  inspectedManifests: string[];
  inspectedBundlesCount: number;
  totalInspectedFiles: number;
  findings: ProductionBuildAuditFinding[];
}

const NEXT_ROUTE_MANIFESTS = [
  'app-path-routes-manifest.json',
  'routes-manifest.json',
  'build-manifest.json',
  'app-build-manifest.json',
  'prerender-manifest.json',
  'server/app-paths-manifest.json',
  'server/pages-manifest.json',
  'server/middleware-manifest.json',
] as const;

// Scan all emitted client static assets and all emitted server entry points (pages, app, chunks,
// middleware.js, instrumentation.js, edge runtimes, etc.).
const NEXT_BUNDLE_SUBDIRS = ['static', 'server'] as const;

const TEXT_BUNDLE_EXT_RE = /\.(?:js|mjs|cjs|css|html|json|rsc|meta|map)$/i;
const EMITTED_CODE_EXT_RE = /\.(?:js|mjs|cjs|html)$/i;

interface ForbiddenMatcher {
  label: string;
  regex: RegExp;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deriveRouteSegment(canonicalRouteDir: string): string | null {
  const normalized = canonicalRouteDir
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+|\/+$/g, '');
  if (!normalized) return null;
  const stripped = normalized.replace(/^(?:src\/)?app\//, '');
  if (!stripped || stripped.startsWith('.')) return null;
  return `/${stripped}`;
}

/**
 * Builds separate matchers for:
 * - `pathAndManifest`: routes, manifest keys, and emitted file paths (matches `truecanvas` paths/routes)
 * - `bundleContent`: emitted JS/CSS/HTML content (matches static/minified/dynamic imports, require,
 *   runtime markers, and overlay markers without false-positiving on plain prose mentioning "Truecanvas")
 */
function buildForbiddenMatchers(
  canonicalRouteDir: string,
  extraPatterns: string[] = [],
): { pathAndManifest: ForbiddenMatcher[]; bundleContent: ForbiddenMatcher[] } {
  const normalizedRouteDir = canonicalRouteDir
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+|\/+$/g, '');
  const routeSegment = deriveRouteSegment(normalizedRouteDir);

  const shared: ForbiddenMatcher[] = [
    { label: 'data-tc-frame', regex: /\bdata-tc-frame\b/ },
    { label: 'TruecanvasHost', regex: /\bTruecanvasHost\b/ },
    {
      label: '@pixelinfinito/gravity-ui-compliance-truecanvas',
      regex: /@pixelinfinito\/gravity-ui-compliance-truecanvas/,
    },
    { label: '.canvas.tsx', regex: /\.canvas\.[jt]sx?\b/i },
    { label: OVERLAY_DOM_MARKER, regex: new RegExp(escapeRegExp(OVERLAY_DOM_MARKER)) },
    { label: 'ComplianceOverlay', regex: /\bComplianceOverlay\b/ },
  ];

  const pathAndManifest: ForbiddenMatcher[] = [
    { label: 'truecanvas', regex: /\btruecanvas\b/i },
    ...shared,
  ];

  const bundleContent: ForbiddenMatcher[] = [
    // Static/minified ESM imports & re-exports (`import'truecanvas'`, `from"truecanvas"`),
    // CommonJS require, dynamic import(), bundler subpath imports, and Truecanvas runtime routes
    {
      label: 'truecanvas',
      regex:
        /(?:\b(?:from|import)\s*["']truecanvas(?:\/[^"']*)?["']|\brequire\(\s*["']truecanvas(?:\/[^"']*)?["']\s*\)|\bimport\(\s*["']truecanvas(?:\/[^"']*)?["']\s*\)|["']truecanvas\/(?:vite|next|runtime|core)["']|node_modules\/truecanvas\/|\/truecanvas\/(?:__preview|main)\b)/i,
    },
    ...shared,
  ];

  if (normalizedRouteDir) {
    const routeDirMatcher: ForbiddenMatcher = {
      label: `routeDir:${normalizedRouteDir}`,
      regex: new RegExp(`(^|[^A-Za-z0-9_-])${escapeRegExp(normalizedRouteDir)}([^A-Za-z0-9_-]|$)`, 'i'),
    };
    pathAndManifest.push(routeDirMatcher);
    bundleContent.push(routeDirMatcher);
  }

  if (routeSegment) {
    const routeMatcher: ForbiddenMatcher = {
      label: `route:${routeSegment}`,
      regex: new RegExp(`(^|["'\`\\s(])${escapeRegExp(routeSegment)}([/?"'\`\\s)]|$)`, 'i'),
    };
    pathAndManifest.push(routeMatcher);
    if (routeSegment.toLowerCase() !== '/truecanvas') {
      bundleContent.push(routeMatcher);
    }
  }

  for (const extra of extraPatterns) {
    const trimmed = extra.trim();
    if (trimmed) {
      const m = { label: trimmed, regex: new RegExp(escapeRegExp(trimmed)) };
      pathAndManifest.push(m);
      bundleContent.push(m);
    }
  }

  return { pathAndManifest, bundleContent };
}

function detectFramework(absCwd: string, explicit?: 'auto' | AuditFramework): AuditFramework {
  if (explicit && explicit !== 'auto') return explicit;
  const hasNext = fs.existsSync(path.join(absCwd, '.next'));
  const hasDist = fs.existsSync(path.join(absCwd, 'dist'));
  if (hasNext && !hasDist) return 'next';
  if (hasDist && !hasNext) return 'vite';

  const pkgPath = path.join(absCwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
      if ('next' in allDeps && !('vite' in allDeps)) return 'next';
      if ('vite' in allDeps && !('next' in allDeps)) return 'vite';
    } catch {
      // Ignore parse error; handled below
    }
  }

  if (hasNext) return 'next';
  return 'vite';
}

function walkFilesSorted(dir: string): { files: string[]; symlinks: string[] } {
  if (!fs.existsSync(dir)) return { files: [], symlinks: [] };
  const files: string[] = [];
  const symlinks: string[] = [];
  const walk = (cur: string): void => {
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) {
        symlinks.push(full);
      } else if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  };
  walk(dir);
  return { files: files.sort(), symlinks: symlinks.sort() };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Distinguishes Vite's chunk-map manifest (`{ "index.html": { file: "assets/..." } }`)
 * from a PWA web app manifest (`{ name: "...", icons: [...] }`).
 */
function isViteChunkManifestShape(parsed: Record<string, unknown>): boolean {
  const entries = Object.values(parsed);
  if (entries.length === 0) return true;
  return entries.every(
    (entry) => isPlainObject(entry) && typeof entry.file === 'string' && entry.file.length > 0,
  );
}

function collectJsonStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, out);
  } else if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectJsonStrings(v, out);
    }
  }
}

function sortAndDedupeFindings(
  findings: ProductionBuildAuditFinding[],
): ProductionBuildAuditFinding[] {
  const sorted = [...findings].sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.category.localeCompare(b.category) ||
      a.pattern.localeCompare(b.pattern) ||
      a.message.localeCompare(b.message),
  );
  const seen = new Set<string>();
  const deduped: ProductionBuildAuditFinding[] = [];
  for (const f of sorted) {
    const key = `${f.category}|${f.file}|${f.pattern}|${f.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(f);
    }
  }
  return deduped;
}

/**
 * Audits production build route manifests and emitted bundles to confirm zero Truecanvas runtime
 * modules, generated `routeDir` routes/files, `.canvas.tsx` files, or dev-only overlay code leak
 * into production builds.
 */
export function auditProductionBuild(
  options: ProductionBuildAuditOptions,
): ProductionBuildAuditResult {
  const absCwd = path.resolve(options.cwd);
  const framework = detectFramework(absCwd, options.framework);
  const rawBuildDir = options.buildDir ?? (framework === 'next' ? '.next' : 'dist');
  const rawRouteDir = options.routeDir ?? (framework === 'next' ? 'app/truecanvas' : '.truecanvas');

  const absBuildDir = path.resolve(absCwd, rawBuildDir);
  const absRouteDir = path.resolve(absCwd, rawRouteDir);

  const buildDirRel = path.relative(absCwd, absBuildDir).replace(/\\/g, '/') || rawBuildDir;
  const canonicalRouteDir =
    path.relative(absCwd, absRouteDir).replace(/\\/g, '/').replace(/\/+$/, '') ||
    rawRouteDir.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');

  // Strictly require an existing non-empty directory (not an ordinary file) for routeDir presence
  const routeDirPresentOnDisk =
    fs.existsSync(absRouteDir) &&
    fs.statSync(absRouteDir).isDirectory() &&
    fs.readdirSync(absRouteDir).length > 0;

  const findings: ProductionBuildAuditFinding[] = [];
  const inspectedManifests: string[] = [];
  const { pathAndManifest, bundleContent } = buildForbiddenMatchers(
    canonicalRouteDir,
    options.extraForbiddenPatterns,
  );

  if (options.requireRouteDirOnDisk && !routeDirPresentOnDisk) {
    findings.push({
      category: 'missing-routedir',
      file: canonicalRouteDir,
      pattern: 'routeDir',
      message: `Expected generated Truecanvas routeDir "${canonicalRouteDir}" to be a non-empty directory on disk during isolation audit so the check proves production isolation with an active Truecanvas routeDir.`,
    });
  }

  if (!fs.existsSync(absBuildDir) || !fs.statSync(absBuildDir).isDirectory()) {
    findings.push({
      category: 'missing-build',
      file: buildDirRel,
      pattern: buildDirRel,
      message: `Production build directory "${buildDirRel}" does not exist. Run the production build before auditing.`,
    });
    return {
      schemaVersion: '1.0.0',
      ok: false,
      framework,
      buildDir: buildDirRel,
      routeDir: canonicalRouteDir,
      routeDirPresentOnDisk,
      inspectedManifests,
      inspectedBundlesCount: 0,
      totalInspectedFiles: 0,
      findings: sortAndDedupeFindings(findings),
    };
  }

  const checkStringsAgainstMatchers = (
    category: AuditFindingCategory,
    relFile: string,
    strings: string[],
    matchers: ForbiddenMatcher[],
  ): void => {
    for (const matcher of matchers) {
      const hit = strings.find((s) => matcher.regex.test(s));
      if (hit !== undefined) {
        const snippet = hit.length > 120 ? `${hit.slice(0, 120)}...` : hit;
        findings.push({
          category,
          file: relFile,
          pattern: matcher.label,
          message: `Forbidden Truecanvas/prototyping artifact "${matcher.label}" leaked into production ${category === 'route-manifest' ? 'route manifest' : 'bundle'} "${relFile}" (matched "${snippet}").`,
        });
      }
    }
  };

  let bundleFiles: string[] = [];
  const symlinks: string[] = [];
  const inspectedManifestSet = new Set<string>();

  if (framework === 'next') {
    for (const manifestRel of NEXT_ROUTE_MANIFESTS) {
      const absManifest = path.join(absBuildDir, manifestRel);
      if (!fs.existsSync(absManifest)) continue;
      const relFromCwd = path.relative(absCwd, absManifest).replace(/\\/g, '/');
      inspectedManifests.push(relFromCwd);
      inspectedManifestSet.add(path.resolve(absManifest));
      const raw = fs.readFileSync(absManifest, 'utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        findings.push({
          category: 'invalid-manifest',
          file: relFromCwd,
          pattern: 'json-parse',
          message: `Failed to parse Next.js production manifest "${relFromCwd}" as valid JSON (${err instanceof Error ? err.message : String(err)}).`,
        });
        continue;
      }
      if (!isPlainObject(parsed)) {
        findings.push({
          category: 'invalid-manifest',
          file: relFromCwd,
          pattern: 'manifest-shape',
          message: `Next.js production manifest "${relFromCwd}" must be a JSON object.`,
        });
        continue;
      }
      const strings: string[] = [];
      collectJsonStrings(parsed, strings);
      checkStringsAgainstMatchers('route-manifest', relFromCwd, strings, pathAndManifest);
    }

    if (inspectedManifests.length === 0) {
      findings.push({
        category: 'missing-manifest',
        file: buildDirRel,
        pattern: 'next-route-manifest',
        message: `No Next.js production route manifest found under "${buildDirRel}". Expected at least one of: ${NEXT_ROUTE_MANIFESTS.join(', ')}.`,
      });
    }

    for (const subdir of NEXT_BUNDLE_SUBDIRS) {
      const walked = walkFilesSorted(path.join(absBuildDir, subdir));
      bundleFiles.push(...walked.files);
      symlinks.push(...walked.symlinks);
    }
    bundleFiles = bundleFiles.filter((f) => !inspectedManifestSet.has(path.resolve(f)));

    const hasNextCodeBundles = bundleFiles.some((f) => EMITTED_CODE_EXT_RE.test(f));
    if (!hasNextCodeBundles) {
      findings.push({
        category: 'missing-bundles',
        file: buildDirRel,
        pattern: 'next-bundles',
        message: `No emitted Next.js JavaScript or HTML bundles found under "${buildDirRel}/static" or "${buildDirRel}/server".`,
      });
    }
  } else {
    // Vite production build
    const absIndexHtml = path.join(absBuildDir, 'index.html');
    if (fs.existsSync(absIndexHtml)) {
      const relFromCwd = path.relative(absCwd, absIndexHtml).replace(/\\/g, '/');
      inspectedManifests.push(relFromCwd);
      inspectedManifestSet.add(path.resolve(absIndexHtml));
      const raw = fs.readFileSync(absIndexHtml, 'utf8');
      checkStringsAgainstMatchers('route-manifest', relFromCwd, [raw], bundleContent);
    }

    const absDotViteManifest = path.join(absBuildDir, '.vite/manifest.json');
    const absRootManifest = path.join(absBuildDir, 'manifest.json');

    if (fs.existsSync(absDotViteManifest)) {
      const relFromCwd = path.relative(absCwd, absDotViteManifest).replace(/\\/g, '/');
      inspectedManifests.push(relFromCwd);
      inspectedManifestSet.add(path.resolve(absDotViteManifest));
      const raw = fs.readFileSync(absDotViteManifest, 'utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        findings.push({
          category: 'invalid-manifest',
          file: relFromCwd,
          pattern: 'json-parse',
          message: `Failed to parse Vite production manifest "${relFromCwd}" as valid JSON (${err instanceof Error ? err.message : String(err)}).`,
        });
      }
      if (parsed !== undefined) {
        if (!isPlainObject(parsed) || !isViteChunkManifestShape(parsed)) {
          findings.push({
            category: 'invalid-manifest',
            file: relFromCwd,
            pattern: 'manifest-shape',
            message: `Vite production manifest "${relFromCwd}" does not have a valid chunk-map object shape.`,
          });
        } else {
          const strings: string[] = [];
          collectJsonStrings(parsed, strings);
          checkStringsAgainstMatchers('route-manifest', relFromCwd, strings, pathAndManifest);
        }
      }
    } else if (fs.existsSync(absRootManifest)) {
      // Distinguish legacy Vite root manifest.json from a PWA web app manifest copied from public/
      const relFromCwd = path.relative(absCwd, absRootManifest).replace(/\\/g, '/');
      const raw = fs.readFileSync(absRootManifest, 'utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = undefined;
      }
      if (isPlainObject(parsed) && isViteChunkManifestShape(parsed)) {
        inspectedManifests.push(relFromCwd);
        inspectedManifestSet.add(path.resolve(absRootManifest));
        const strings: string[] = [];
        collectJsonStrings(parsed, strings);
        checkStringsAgainstMatchers('route-manifest', relFromCwd, strings, pathAndManifest);
      }
    }

    if (inspectedManifests.length === 0) {
      findings.push({
        category: 'missing-manifest',
        file: buildDirRel,
        pattern: 'vite-manifest',
        message: `No Vite production entry or build manifest found under "${buildDirRel}". Expected at least one of: index.html, .vite/manifest.json, or a legacy Vite chunk manifest.json.`,
      });
    }

    const walked = walkFilesSorted(absBuildDir);
    bundleFiles = walked.files;
    symlinks.push(...walked.symlinks);

    const hasEmittedCode = bundleFiles.some((f) => EMITTED_CODE_EXT_RE.test(f));
    if (!hasEmittedCode) {
      findings.push({
        category: 'missing-bundles',
        file: buildDirRel,
        pattern: 'vite-bundles',
        message: `No emitted Vite HTML or JavaScript bundles found under "${buildDirRel}".`,
      });
    }
  }

  // Fail closed on any symbolic links emitted inside build output
  for (const absLink of [...new Set(symlinks)].sort()) {
    const relFromCwd = path.relative(absCwd, absLink).replace(/\\/g, '/');
    findings.push({
      category: 'emitted-path',
      file: relFromCwd,
      pattern: 'symlink',
      message: `Unsupported symbolic link "${relFromCwd}" found in production build output; audit cannot verify symlinked artifacts safely.`,
    });
  }

  const uniqueBundles = [...new Set(bundleFiles)].sort();
  const distinctInspected = new Set<string>([
    ...inspectedManifestSet,
    ...uniqueBundles.map((f) => path.resolve(f)),
  ]);

  for (const absFile of uniqueBundles) {
    const relFromCwd = path.relative(absCwd, absFile).replace(/\\/g, '/');
    const relFromBuild = path.relative(absBuildDir, absFile).replace(/\\/g, '/');

    for (const matcher of pathAndManifest) {
      if (matcher.regex.test(relFromBuild)) {
        findings.push({
          category: 'emitted-path',
          file: relFromCwd,
          pattern: matcher.label,
          message: `Forbidden Truecanvas/prototyping file path "${relFromCwd}" was emitted into the production build (matched "${matcher.label}").`,
        });
      }
    }

    if (TEXT_BUNDLE_EXT_RE.test(absFile)) {
      const content = fs.readFileSync(absFile, 'utf8');
      for (const matcher of bundleContent) {
        if (matcher.regex.test(content)) {
          findings.push({
            category: 'emitted-bundle',
            file: relFromCwd,
            pattern: matcher.label,
            message: `Forbidden Truecanvas/prototyping code "${matcher.label}" found inside emitted production bundle "${relFromCwd}".`,
          });
        }
      }
    }
  }

  const finalFindings = sortAndDedupeFindings(findings);

  return {
    schemaVersion: '1.0.0',
    ok: finalFindings.length === 0,
    framework,
    buildDir: buildDirRel,
    routeDir: canonicalRouteDir,
    routeDirPresentOnDisk,
    inspectedManifests: inspectedManifests.sort(),
    inspectedBundlesCount: uniqueBundles.length,
    totalInspectedFiles: distinctInspected.size,
    findings: finalFindings,
  };
}

const STASH_CONTAINER_DIR = '.truecanvas-build-stash';

function realpathOfDeepestExisting(targetPath: string): string {
  let current = path.resolve(targetPath);
  const remainder: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(targetPath);
    remainder.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...remainder);
}

function isStrictlyInside(parentReal: string, childReal: string): boolean {
  const rel = path.relative(parentReal, childReal).replace(/\\/g, '/');
  return Boolean(rel && rel !== '.' && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel));
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function assertContainedRouteDir(cwd: string, routeDir: string): {
  absCwd: string;
  realCwd: string;
  absRouteDir: string;
  canonicalRel: string;
} {
  const absCwd = path.resolve(cwd);
  const realCwd = fs.existsSync(absCwd) ? fs.realpathSync(absCwd) : absCwd;
  const trimmed = routeDir.trim();
  if (!trimmed) {
    throw new Error('withTruecanvasIsolation requires a non-empty "routeDir" subdirectory.');
  }
  const absRouteDir = path.resolve(absCwd, trimmed);
  const rel = path.relative(absCwd, absRouteDir).replace(/\\/g, '/');
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
    throw new Error(
      `withTruecanvasIsolation refused routeDir "${routeDir}": must resolve to a subdirectory strictly inside "${absCwd}".`,
    );
  }
  const topSegment = rel.split('/')[0]!;
  if (
    topSegment === '.git' ||
    topSegment === 'node_modules' ||
    topSegment === '.next' ||
    topSegment === STASH_CONTAINER_DIR
  ) {
    throw new Error(
      `withTruecanvasIsolation refused protected directory "${rel}" as routeDir.`,
    );
  }

  // Enforce realpath containment against symlinked ancestors or symlinked routeDir
  const realRouteParent = realpathOfDeepestExisting(path.dirname(absRouteDir));
  const realRouteResolved = realpathOfDeepestExisting(absRouteDir);
  if (
    (realRouteParent !== realCwd && !isStrictlyInside(realCwd, realRouteParent)) ||
    !isStrictlyInside(realCwd, realRouteResolved)
  ) {
    throw new Error(
      `withTruecanvasIsolation refused routeDir "${routeDir}": symlinked path resolves outside project root "${realCwd}".`,
    );
  }
  if (fs.existsSync(absRouteDir) && fs.lstatSync(absRouteDir).isSymbolicLink()) {
    throw new Error(
      `withTruecanvasIsolation refused symlinked routeDir "${routeDir}".`,
    );
  }

  return { absCwd, realCwd, absRouteDir, canonicalRel: rel };
}

function getStashEntryPaths(absCwd: string, canonicalRel: string): {
  stashRoot: string;
  entryDir: string;
  dataDir: string;
  metaFile: string;
} {
  const stashRoot = path.join(absCwd, STASH_CONTAINER_DIR);
  // Reversible collision-free encoding of canonicalRel
  const key = Buffer.from(canonicalRel, 'utf8').toString('base64url');
  const entryDir = path.join(stashRoot, key);
  return {
    stashRoot,
    entryDir,
    dataDir: path.join(entryDir, 'route'),
    metaFile: path.join(entryDir, 'meta.json'),
  };
}

function tryCleanupEmptyDir(dir: string): void {
  try {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
    }
  } catch {
    // Ignore cleanup race
  }
}

interface StashMeta {
  pid: number;
  canonicalRel: string;
  createdAt: string;
}

function readStashMeta(metaFile: string): StashMeta | null {
  if (!fs.existsSync(metaFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as Partial<StashMeta>;
    if (
      parsed &&
      typeof parsed.pid === 'number' &&
      typeof parsed.canonicalRel === 'string' &&
      typeof parsed.createdAt === 'string'
    ) {
      return parsed as StashMeta;
    }
  } catch {
    // Unreadable metadata -> treat as unknown owner (do not recover blindly)
  }
  return null;
}

/**
 * Next.js config wrapper that keeps a locally generated Truecanvas `routeDir` (e.g. `app/truecanvas`)
 * completely excluded from `next build` (`phase-production-build`) by moving it to a recoverable
 * project-local stash on the same filesystem for the duration of the production build and restoring
 * it on process exit.
 */
export function withTruecanvasIsolation<T extends Record<string, unknown>>(
  nextConfig: T,
  options: { cwd?: string; routeDir?: string } = {},
): (phase: string) => T {
  const { absCwd, realCwd, absRouteDir, canonicalRel } = assertContainedRouteDir(
    options.cwd ?? process.cwd(),
    options.routeDir ?? 'app/truecanvas',
  );
  const { stashRoot, entryDir, dataDir, metaFile } = getStashEntryPaths(absCwd, canonicalRel);

  return (phase: string): T => {
    // Re-validate realpath containment at phase invocation time before any filesystem move
    const realStashRoot = realpathOfDeepestExisting(stashRoot);
    if (!isStrictlyInside(realCwd, realStashRoot)) {
      throw new Error(
        `withTruecanvasIsolation refused stash directory "${stashRoot}": resolves outside "${realCwd}".`,
      );
    }

    // Recover orphaned stash ONLY when verified to belong to this canonicalRel and owning PID is dead
    if (phase !== 'phase-production-build' && fs.existsSync(dataDir) && !fs.existsSync(absRouteDir)) {
      const meta = readStashMeta(metaFile);
      if (meta && meta.canonicalRel === canonicalRel && !isProcessAlive(meta.pid)) {
        fs.mkdirSync(path.dirname(absRouteDir), { recursive: true });
        fs.renameSync(dataDir, absRouteDir);
        try {
          fs.rmSync(metaFile, { force: true });
        } catch {}
        tryCleanupEmptyDir(entryDir);
        tryCleanupEmptyDir(stashRoot);
      }
    }

    if (phase === 'phase-production-build') {
      // Re-verify routeDir containment right before rename
      assertContainedRouteDir(absCwd, canonicalRel);
      if (fs.existsSync(absRouteDir)) {
        if (!fs.statSync(absRouteDir).isDirectory()) {
          throw new Error(
            `withTruecanvasIsolation expected routeDir "${canonicalRel}" to be a directory.`,
          );
        }
        if (fs.existsSync(dataDir)) {
          throw new Error(
            `withTruecanvasIsolation found an existing stash at "${dataDir}" alongside "${canonicalRel}". Resolve or remove the stale stash before running next build.`,
          );
        }
        fs.mkdirSync(entryDir, { recursive: true });
        const meta: StashMeta = {
          pid: process.pid,
          canonicalRel,
          createdAt: new Date().toISOString(),
        };
        fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n', 'utf8');
        fs.renameSync(absRouteDir, dataDir);

        const restore = () => {
          if (!fs.existsSync(dataDir)) return;
          if (fs.existsSync(absRouteDir)) {
            process.stderr.write(
              `[withTruecanvasIsolation] Skipping restore because "${absRouteDir}" already exists; preserved pre-build files at "${dataDir}".\n`,
            );
            return;
          }
          try {
            fs.mkdirSync(path.dirname(absRouteDir), { recursive: true });
            fs.renameSync(dataDir, absRouteDir);
            try {
              fs.rmSync(metaFile, { force: true });
            } catch {}
            tryCleanupEmptyDir(entryDir);
            tryCleanupEmptyDir(stashRoot);
          } catch (err) {
            process.stderr.write(
              `[withTruecanvasIsolation] Failed to restore "${absRouteDir}" (${err instanceof Error ? err.message : String(err)}); preserved files at "${dataDir}".\n`,
            );
          }
        };
        process.once('exit', restore);
      }
    }
    return nextConfig;
  };
}
