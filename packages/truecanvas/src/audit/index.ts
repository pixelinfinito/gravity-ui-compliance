import crypto from 'node:crypto';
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
  /** Optional Vite deployment base URL prefix (e.g. "/docs/"). Defaults to "/" (root); supply your Vite base for subpath builds. */
  base?: string;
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

const NEXT_BUNDLE_SUBDIRS = ['static', 'server'] as const;

const TEXT_BUNDLE_EXT_RE = /\.(?:js|mjs|cjs|css|html|json|rsc|meta|map)$/i;
const EMITTED_CODE_EXT_RE = /\.(?:js|mjs|cjs|html)$/i;
const PROTECTED_TOP_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.truecanvas-build-stash',
]);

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
 * - `bundleContent`: emitted JS/CSS/HTML content (matches static/minified/dynamic imports with
 *   optional whitespace before `(`, CommonJS require, runtime markers, and overlay markers without
 *   false-positiving on plain prose mentioning "Truecanvas")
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
    // Static/minified ESM imports & re-exports, spaced or unspaced dynamic `import (...)` and
    // CommonJS `require (...)`, bundler subpath imports, and Truecanvas runtime routes
    {
      label: 'truecanvas',
      regex:
        /(?:\b(?:from|import)\s*["']truecanvas(?:\/[^"']*)?["']|\b(?:require|import)\s*\(\s*["']truecanvas(?:\/[^"']*)?["']\s*\)|["']truecanvas\/(?:vite|next|runtime|core)["']|node_modules\/truecanvas\/|\/truecanvas\/(?:__preview|main)\b)/i,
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

function hasLegacyViteRootManifest(absDir: string): boolean {
  const absRootManifest = path.join(absDir, 'manifest.json');
  try {
    const stat = fs.lstatSync(absRootManifest);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    const parsed: unknown = JSON.parse(fs.readFileSync(absRootManifest, 'utf8'));
    return isPlainObject(parsed) && isViteChunkManifestShape(parsed);
  } catch {
    return false;
  }
}

function detectFramework(
  absCwd: string,
  explicit?: 'auto' | AuditFramework,
  buildDir?: string,
): AuditFramework {
  if (explicit && explicit !== 'auto') return explicit;

  // When a custom buildDir is provided, inspect framework-specific markers inside it first
  if (buildDir) {
    const absSelected = path.resolve(absCwd, buildDir);
    if (fs.existsSync(absSelected) && fs.statSync(absSelected).isDirectory()) {
      const hasNextMarker = NEXT_ROUTE_MANIFESTS.some((m) =>
        fs.existsSync(path.join(absSelected, m)),
      );
      const hasViteMarker =
        fs.existsSync(path.join(absSelected, '.vite/manifest.json')) ||
        fs.existsSync(path.join(absSelected, 'index.html')) ||
        hasLegacyViteRootManifest(absSelected);
      if (hasNextMarker && !hasViteMarker) return 'next';
      if (hasViteMarker && !hasNextMarker) return 'vite';
    }
  }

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

function walkFilesSorted(dir: string): {
  files: string[];
  symlinks: string[];
  nonDirectoryRoots: string[];
  unreadableRoots: Array<{ path: string; reason: string }>;
} {
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { files: [], symlinks: [], nonDirectoryRoots: [], unreadableRoots: [] };
    }
    return {
      files: [],
      symlinks: [],
      nonDirectoryRoots: [],
      unreadableRoots: [{ path: dir, reason: err instanceof Error ? err.message : String(err) }],
    };
  }
  if (rootStat.isSymbolicLink()) {
    return { files: [], symlinks: [dir], nonDirectoryRoots: [], unreadableRoots: [] };
  }
  if (!rootStat.isDirectory()) {
    return { files: [], symlinks: [], nonDirectoryRoots: [dir], unreadableRoots: [] };
  }

  const files: string[] = [];
  const symlinks: string[] = [];
  const unreadableRoots: Array<{ path: string; reason: string }> = [];
  const walk = (cur: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch (err) {
      unreadableRoots.push({
        path: cur,
        reason: err instanceof Error ? err.message : String(err),
      });
      return;
    }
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
  return {
    files: files.sort(),
    symlinks: symlinks.sort(),
    nonDirectoryRoots: [],
    unreadableRoots,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Distinguishes a non-empty Vite chunk-map manifest (`{ "index.html": { file: "assets/..." } }`)
 * from an empty `{}` object or a PWA web app manifest (`{ name: "...", icons: [...] }`).
 */
function isViteChunkManifestShape(parsed: Record<string, unknown>): boolean {
  const entries = Object.values(parsed);
  if (entries.length === 0) return false;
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

const HTML_RAW_TEXT_TAGS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'plaintext',
]);

/**
 * Strictly-advancing HTML tokenizer that extracts exact `src` attributes (double-quoted, single-quoted,
 * or unquoted) from actual `<script>` elements while properly consuming other elements' quoted attributes,
 * HTML comments, and raw-text/RCDATA element bodies (`<textarea>`, `<title>`, `<style>`, `<script>`, etc.).
 */
function extractLocalScriptSourcesFromHtml(html: string): string[] {
  const refs: string[] = [];
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    // 1. HTML comments: <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // 2. Declarations / DOCTYPE / CDATA / processing instructions (<!...> or <?...>)
    const nextChar = html[lt + 1];
    if (nextChar === '!' || nextChar === '?') {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // 3. Closing tags: </...>
    if (nextChar === '/') {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // 4. Opening tags: <tagName ...>
    const openMatch = /^<([a-zA-Z][^\s/>]*)/.exec(html.slice(lt));
    if (!openMatch) {
      i = lt + 1;
      continue;
    }

    const tagName = openMatch[1]!.toLowerCase();
    let pos = lt + openMatch[0].length;
    let scriptSrc: string | null = null;

    // Parse every attribute on this element so quoted '>' or '<script>' inside other tags are consumed
    while (pos < len) {
      while (pos < len && /\s/.test(html[pos]!)) pos += 1;
      if (pos >= len) break;
      const ch = html[pos]!;
      if (ch === '>') {
        pos += 1;
        break;
      }
      if (ch === '/') {
        if (html[pos + 1] === '>') {
          pos += 2;
          break;
        }
        // Stray '/' inside tag: consume and continue (guarantees forward progress)
        pos += 1;
        continue;
      }
      if (ch === '=') {
        // Stray '=' without attribute name: consume and continue
        pos += 1;
        continue;
      }

      // Read attribute name (guaranteed >= 1 char)
      const nameStart = pos;
      while (pos < len && !/[\s=/>]/.test(html[pos]!)) pos += 1;
      const attrName = html.slice(nameStart, pos).toLowerCase();

      while (pos < len && /\s/.test(html[pos]!)) pos += 1;
      let attrValue: string | null = null;
      if (html[pos] === '=') {
        pos += 1;
        while (pos < len && /\s/.test(html[pos]!)) pos += 1;
        if (pos < len && (html[pos] === '"' || html[pos] === "'")) {
          const quote = html[pos]!;
          pos += 1;
          const valStart = pos;
          const valEnd = html.indexOf(quote, pos);
          if (valEnd === -1) {
            attrValue = html.slice(valStart);
            pos = len;
          } else {
            attrValue = html.slice(valStart, valEnd);
            pos = valEnd + 1;
          }
        } else {
          const valStart = pos;
          while (pos < len && !/[\s>]/.test(html[pos]!)) pos += 1;
          attrValue = html.slice(valStart, pos);
        }
      }

      if (tagName === 'script' && attrName === 'src' && attrValue !== null && scriptSrc === null) {
        scriptSrc = attrValue;
      }
    }

    if (tagName === 'script' && scriptSrc !== null) {
      const trimmed = scriptSrc.trim();
      if (trimmed && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(trimmed)) {
        const withoutQuery = trimmed.split(/[?#]/)[0] ?? '';
        if (withoutQuery) refs.push(withoutQuery);
      }
    }

    i = pos;

    // Skip body of raw-text / RCDATA elements so literal markup inside <textarea>, <script>, <style>, etc. is ignored.
    // Per HTML parsing rules, non-void elements ignore trailing '/>' self-closing slashes.
    if (HTML_RAW_TEXT_TAGS.has(tagName)) {
      if (tagName === 'plaintext') {
        i = len;
      } else {
        const closeRe = new RegExp(`</${tagName}(?=[\\s>/])[^>]*>`, 'i');
        const closeMatch = closeRe.exec(html.slice(i));
        i = closeMatch ? i + closeMatch.index + closeMatch[0].length : len;
      }
    }
  }

  return refs;
}

function normalizeBasePrefix(base?: string): string {
  if (!base) return '';
  const normalized = path.posix.normalize(`/${base.trim()}`).replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return '';
  }
  return `${normalized}/`;
}

function resolveViteScriptRef(
  localRef: string,
  basePrefix: string,
  emittedRelFiles: Set<string>,
): boolean {
  const basePath = basePrefix ? `/${basePrefix}` : '/';
  const entryUrl = new URL(`https://vite.local${basePath}index.html`);

  let resolved: URL;
  try {
    resolved = new URL(localRef, entryUrl);
  } catch {
    return false;
  }
  if (resolved.origin !== entryUrl.origin) {
    return false;
  }
  if (!resolved.pathname.startsWith(basePath)) {
    return false;
  }

  const encodedRel = resolved.pathname.slice(basePath.length);
  if (!encodedRel) return false;

  const decodedSegments: string[] = [];
  for (const seg of encodedRel.split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return false;
    }
    if (
      !decoded ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\')
    ) {
      return false;
    }
    decodedSegments.push(decoded);
  }

  return emittedRelFiles.has(decodedSegments.join('/'));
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
  const framework = detectFramework(absCwd, options.framework, options.buildDir);
  const rawBuildDir = options.buildDir ?? (framework === 'next' ? '.next' : 'dist');
  const rawRouteDir = options.routeDir ?? (framework === 'next' ? 'app/truecanvas' : '.truecanvas');

  const absBuildDir = path.resolve(absCwd, rawBuildDir);
  const absRouteDir = path.resolve(absCwd, rawRouteDir);

  const buildDirRel = path.relative(absCwd, absBuildDir).replace(/\\/g, '/') || rawBuildDir;
  const canonicalRouteDir =
    path.relative(absCwd, absRouteDir).replace(/\\/g, '/').replace(/\/+$/, '') ||
    rawRouteDir.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');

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

  let buildDirStat: fs.Stats | null = null;
  try {
    buildDirStat = fs.lstatSync(absBuildDir);
  } catch {
    buildDirStat = null;
  }

  if (!buildDirStat || buildDirStat.isSymbolicLink() || !buildDirStat.isDirectory()) {
    findings.push({
      category: buildDirStat?.isSymbolicLink() ? 'emitted-path' : 'missing-build',
      file: buildDirRel,
      pattern: buildDirStat?.isSymbolicLink() ? 'symlink' : buildDirRel,
      message: buildDirStat?.isSymbolicLink()
        ? `Unsupported symbolic link "${buildDirRel}" used as production build directory.`
        : `Production build directory "${buildDirRel}" does not exist. Run the production build before auditing.`,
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
  const nonDirectoryRoots: string[] = [];
  const unreadableRoots: Array<{ path: string; reason: string }> = [];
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
      nonDirectoryRoots.push(...walked.nonDirectoryRoots);
      unreadableRoots.push(...walked.unreadableRoots);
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
    const walked = walkFilesSorted(absBuildDir);
    bundleFiles = walked.files;
    symlinks.push(...walked.symlinks);
    nonDirectoryRoots.push(...walked.nonDirectoryRoots);
    unreadableRoots.push(...walked.unreadableRoots);
    const emittedFileSet = new Set(bundleFiles.map((f) => path.resolve(f)));
    const emittedRelFiles = new Set(
      bundleFiles.map((f) => path.relative(absBuildDir, f).replace(/\\/g, '/')),
    );

    const absIndexHtml = path.join(absBuildDir, 'index.html');
    if (emittedFileSet.has(path.resolve(absIndexHtml))) {
      const relFromCwd = path.relative(absCwd, absIndexHtml).replace(/\\/g, '/');
      inspectedManifests.push(relFromCwd);
      inspectedManifestSet.add(path.resolve(absIndexHtml));
      // Verify local <script src="..."> references in index.html resolve to inspected files in dist/
      // (Content itself is scanned once in the bundle loop below to avoid duplicate findings.)
      const htmlContent = fs.readFileSync(absIndexHtml, 'utf8');
      const localRefs = extractLocalScriptSourcesFromHtml(htmlContent);
      const basePrefix = normalizeBasePrefix(options.base);
      for (const localRef of localRefs) {
        if (!resolveViteScriptRef(localRef, basePrefix, emittedRelFiles)) {
          findings.push({
            category: 'missing-bundles',
            file: relFromCwd,
            pattern: localRef,
            message: `Vite entry "${relFromCwd}" references local script "${localRef}", which was not found in "${buildDirRel}"${basePrefix ? ` under base "/${basePrefix}"` : ''}.`,
          });
        }
      }
    }

    const absDotViteManifest = path.join(absBuildDir, '.vite/manifest.json');
    const absRootManifest = path.join(absBuildDir, 'manifest.json');

    if (emittedFileSet.has(path.resolve(absDotViteManifest))) {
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
            message: `Vite production manifest "${relFromCwd}" must be a non-empty chunk-map object.`,
          });
        } else {
          const strings: string[] = [];
          collectJsonStrings(parsed, strings);
          checkStringsAgainstMatchers('route-manifest', relFromCwd, strings, pathAndManifest);
        }
      }
    } else if (emittedFileSet.has(path.resolve(absRootManifest))) {
      // Distinguish legacy non-empty Vite root manifest.json from a PWA web app manifest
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
        message: `No Vite production entry or non-empty build manifest found under "${buildDirRel}". Expected at least one of: index.html, .vite/manifest.json, or a legacy Vite chunk manifest.json.`,
      });
    }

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

  for (const absLink of [...new Set(symlinks)].sort()) {
    const relFromCwd = path.relative(absCwd, absLink).replace(/\\/g, '/');
    findings.push({
      category: 'emitted-path',
      file: relFromCwd,
      pattern: 'symlink',
      message: `Unsupported symbolic link "${relFromCwd}" found in production build output; audit cannot verify symlinked artifacts safely.`,
    });
  }

  for (const absBadRoot of [...new Set(nonDirectoryRoots)].sort()) {
    const relFromCwd = path.relative(absCwd, absBadRoot).replace(/\\/g, '/');
    findings.push({
      category: 'emitted-path',
      file: relFromCwd,
      pattern: 'non-directory-root',
      message: `Expected directory at "${relFromCwd}" in production build output, but found a non-directory entry.`,
    });
  }

  for (const unreadable of unreadableRoots) {
    const relFromCwd = path.relative(absCwd, unreadable.path).replace(/\\/g, '/');
    findings.push({
      category: 'emitted-path',
      file: relFromCwd,
      pattern: 'unreadable-root',
      message: `Failed to inspect production build directory "${relFromCwd}": ${unreadable.reason}.`,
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
  while (true) {
    try {
      fs.lstatSync(current);
      break;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(targetPath);
      remainder.unshift(path.basename(current));
      current = parent;
    }
  }
  return path.join(fs.realpathSync(current), ...remainder);
}

function isStrictlyInside(parentReal: string, childReal: string): boolean {
  const rel = path.relative(parentReal, childReal).replace(/\\/g, '/');
  return Boolean(
    rel && rel !== '.' && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel),
  );
}

function assertNoSymlinkPathComponents(baseDir: string, targetPath: string, label: string): void {
  const rel = path.relative(baseDir, targetPath).replace(/\\/g, '/');
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
    throw new Error(`Refused ${label} "${targetPath}": outside "${baseDir}".`);
  }
  let cur = baseDir;
  for (const seg of rel.split('/')) {
    cur = path.join(cur, seg);
    let stat: fs.Stats | null = null;
    try {
      stat = fs.lstatSync(cur);
    } catch {
      stat = null;
    }
    if (stat && stat.isSymbolicLink()) {
      throw new Error(`Refused symlinked path component "${cur}" for ${label}.`);
    }
  }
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
  const realCwd = realpathOfDeepestExisting(absCwd);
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
  if (PROTECTED_TOP_SEGMENTS.has(topSegment)) {
    throw new Error(`withTruecanvasIsolation refused protected directory "${rel}" as routeDir.`);
  }

  // Reject symlinked components along routeDir and verify resolved path is strictly inside realCwd
  // AND not inside a protected directory (even via symlinked ancestors)
  assertNoSymlinkPathComponents(absCwd, absRouteDir, 'routeDir');
  const realRouteParent = realpathOfDeepestExisting(path.dirname(absRouteDir));
  const realRouteResolved = realpathOfDeepestExisting(absRouteDir);
  if (
    (realRouteParent !== realCwd && !isStrictlyInside(realCwd, realRouteParent)) ||
    !isStrictlyInside(realCwd, realRouteResolved)
  ) {
    throw new Error(
      `withTruecanvasIsolation refused routeDir "${routeDir}": resolved path escapes project root "${realCwd}".`,
    );
  }
  const resolvedRel = path.relative(realCwd, realRouteResolved).replace(/\\/g, '/');
  const resolvedTop = resolvedRel.split('/')[0]!;
  if (PROTECTED_TOP_SEGMENTS.has(resolvedTop)) {
    throw new Error(
      `withTruecanvasIsolation refused routeDir "${routeDir}": resolves into protected directory "${resolvedRel}".`,
    );
  }

  return { absCwd, realCwd, absRouteDir, canonicalRel: rel };
}

interface StashEntryPaths {
  stashRoot: string;
  entryDir: string;
  dataDir: string;
  metaFile: string;
}

function getStashEntryPaths(absCwd: string, canonicalRel: string): StashEntryPaths {
  const stashRoot = path.join(absCwd, STASH_CONTAINER_DIR);
  // Bounded fixed-length digest prevents ENAMETOOLONG on deep nested routeDirs;
  // full canonicalRel is persisted and verified inside meta.json.
  const digest = crypto.createHash('sha256').update(canonicalRel, 'utf8').digest('hex').slice(0, 32);
  const entryDir = path.join(stashRoot, digest);
  return {
    stashRoot,
    entryDir,
    dataDir: path.join(entryDir, 'route'),
    metaFile: path.join(entryDir, 'meta.json'),
  };
}

function getLegacyStashEntryPaths(absCwd: string, canonicalRel: string): StashEntryPaths | null {
  const encoded = Buffer.from(canonicalRel, 'utf8').toString('base64url');
  if (!encoded) return null;
  const stashRoot = path.join(absCwd, STASH_CONTAINER_DIR);
  const entryDir = path.join(stashRoot, encoded);
  return {
    stashRoot,
    entryDir,
    dataDir: path.join(entryDir, 'route'),
    metaFile: path.join(entryDir, 'meta.json'),
  };
}

function safePathExists(targetPath: string): boolean {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENAMETOOLONG' || code === 'ENOTDIR') {
      return false;
    }
    throw err;
  }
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
  try {
    const stat = fs.lstatSync(metaFile);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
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
    // Missing or unreadable metadata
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
  const primaryPaths = getStashEntryPaths(absCwd, canonicalRel);
  const legacyPaths = getLegacyStashEntryPaths(absCwd, canonicalRel);
  const { stashRoot, entryDir, dataDir, metaFile } = primaryPaths;

  const assertStashPathsSafe = (paths: StashEntryPaths = primaryPaths) => {
    assertNoSymlinkPathComponents(absCwd, paths.stashRoot, 'stashRoot');
    assertNoSymlinkPathComponents(absCwd, paths.entryDir, 'stash entryDir');
    assertNoSymlinkPathComponents(absCwd, paths.dataDir, 'stash dataDir');
    assertNoSymlinkPathComponents(absCwd, paths.metaFile, 'stash metaFile');
    for (const p of [paths.stashRoot, paths.entryDir, paths.dataDir, paths.metaFile]) {
      const resolved = realpathOfDeepestExisting(p);
      if (!isStrictlyInside(realCwd, resolved)) {
        throw new Error(`withTruecanvasIsolation refused stash path "${p}": escapes "${realCwd}".`);
      }
    }
  };

  const recoverOrphanedStash = (paths: StashEntryPaths): boolean => {
    if (!safePathExists(paths.dataDir) || fs.existsSync(absRouteDir)) return false;
    assertStashPathsSafe(paths);
    const meta = readStashMeta(paths.metaFile);
    if (!meta || meta.canonicalRel !== canonicalRel || isProcessAlive(meta.pid)) {
      return false;
    }
    assertContainedRouteDir(absCwd, canonicalRel);
    fs.mkdirSync(path.dirname(absRouteDir), { recursive: true });
    fs.renameSync(paths.dataDir, absRouteDir);
    try {
      fs.rmSync(paths.metaFile, { force: true });
    } catch {}
    tryCleanupEmptyDir(paths.entryDir);
    tryCleanupEmptyDir(paths.stashRoot);
    return true;
  };

  return (phase: string): T => {
    assertStashPathsSafe(primaryPaths);
    const legacyEntryExists = legacyPaths ? safePathExists(legacyPaths.entryDir) : false;
    if (legacyPaths && legacyEntryExists) {
      assertStashPathsSafe(legacyPaths);
    }

    // Recover orphaned stash (including legacy base64url stash entries) when verified to belong
    // to this canonicalRel and owning PID is dead
    if (phase !== 'phase-production-build' && !fs.existsSync(absRouteDir)) {
      if (!recoverOrphanedStash(primaryPaths) && legacyPaths && legacyEntryExists) {
        recoverOrphanedStash(legacyPaths);
      }
    }

    if (phase === 'phase-production-build') {
      assertContainedRouteDir(absCwd, canonicalRel);

      // Reject overlapping production builds (across primary or legacy stash entries) before shortcutting
      const candidateEntries =
        legacyPaths && legacyEntryExists ? [primaryPaths, legacyPaths] : [primaryPaths];
      for (const candidate of candidateEntries) {
        const existingMeta = readStashMeta(candidate.metaFile);
        if (
          existingMeta &&
          existingMeta.canonicalRel === canonicalRel &&
          existingMeta.pid !== process.pid &&
          isProcessAlive(existingMeta.pid)
        ) {
          throw new Error(
            `withTruecanvasIsolation detected an active production build (pid ${existingMeta.pid}) already stashing "${canonicalRel}". Wait for it to finish before starting another build.`,
          );
        }
      }

      // Report stranded legacy stash if it still holds the route directory
      if (legacyPaths && legacyEntryExists && safePathExists(legacyPaths.dataDir)) {
        throw new Error(
          `withTruecanvasIsolation found an unrecovered legacy stash at "${legacyPaths.entryDir}" for "${canonicalRel}". Start the dev server once or move "${legacyPaths.dataDir}" back to "${canonicalRel}" before building.`,
        );
      }

      if (fs.existsSync(absRouteDir)) {
        if (!fs.statSync(absRouteDir).isDirectory()) {
          throw new Error(
            `withTruecanvasIsolation expected routeDir "${canonicalRel}" to be a directory.`,
          );
        }
        if (fs.existsSync(dataDir) || fs.existsSync(metaFile)) {
          throw new Error(
            `withTruecanvasIsolation found an existing stash at "${entryDir}" alongside "${canonicalRel}". Resolve or remove the stale stash before running next build.`,
          );
        }
        fs.mkdirSync(entryDir, { recursive: true });
        assertStashPathsSafe(primaryPaths);
        const meta: StashMeta = {
          pid: process.pid,
          canonicalRel,
          createdAt: new Date().toISOString(),
        };
        // Exclusive open tracks creation before writing so partial write failures roll back cleanly
        let fd: number | null = null;
        let metaCreated = false;
        try {
          fd = fs.openSync(metaFile, 'wx');
          metaCreated = true;
          fs.writeFileSync(fd, JSON.stringify(meta, null, 2) + '\n', 'utf8');
          fs.closeSync(fd);
          fd = null;
          fs.renameSync(absRouteDir, dataDir);
        } catch (err) {
          if (fd !== null) {
            try {
              fs.closeSync(fd);
            } catch {}
          }
          if (metaCreated) {
            try {
              fs.rmSync(metaFile, { force: true });
            } catch {}
            tryCleanupEmptyDir(entryDir);
            tryCleanupEmptyDir(stashRoot);
          }
          throw err;
        }

        const restore = () => {
          if (!fs.existsSync(dataDir)) return;
          if (fs.existsSync(absRouteDir)) {
            process.stderr.write(
              `[withTruecanvasIsolation] Skipping restore because "${absRouteDir}" already exists; preserved pre-build files at "${dataDir}".\n`,
            );
            return;
          }
          try {
            // Revalidate both stash and destination containment right before restoring
            assertStashPathsSafe(primaryPaths);
            assertContainedRouteDir(absCwd, canonicalRel);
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
