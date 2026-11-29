#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const EXTRACTOR_VERSION = '0.1.0';

const EXPLICIT_NON_UI_PACKAGES = new Set([
  '@gravity-ui/eslint-config',
  '@gravity-ui/stylelint-config',
  '@gravity-ui/uikit-themer',
  '@gravity-ui/i18n',
  '@gravity-ui/date-utils',
  '@gravity-ui/axios-wrapper',
  '@gravity-ui/nodekit',
  '@gravity-ui/expresskit',
  '@gravity-ui/postgreskit',
  '@gravity-ui/babel-preset',
  '@gravity-ui/tsconfig',
  '@gravity-ui/prettier-config',
  '@gravity-ui/app-builder',
  '@gravity-ui/gulp-utils',
  '@gravity-ui/data-source',
]);

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function resolveLockfile(sandboxDir) {
  for (const candidate of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'package.json']) {
    const p = path.join(sandboxDir, candidate);
    if (fs.existsSync(p)) {
      return { path: p, name: candidate, hash: sha256File(p) };
    }
  }
  throw new Error(`No lockfile or package.json found in ${sandboxDir}`);
}

function walkFiles(dir, predicate, maxFiles = 2000, results = []) {
  if (!fs.existsSync(dir) || results.length >= maxFiles) return results;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return results;
  }
  for (const ent of entries) {
    if (results.length >= maxFiles) break;
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, predicate, maxFiles, results);
    } else if (ent.isFile() && predicate(full, ent.name)) {
      results.push(full);
    }
  }
  return results;
}

function classifyPackage(pkgName, pkgJson, pkgDir) {
  if (EXPLICIT_NON_UI_PACKAGES.has(pkgName)) {
    return { isUiKit: false, reason: 'explicit-non-ui-tooling-or-utility' };
  }
  const peers = pkgJson.peerDependencies ?? {};
  const deps = pkgJson.dependencies ?? {};
  const exportsKeys =
    pkgJson.exports && typeof pkgJson.exports === 'object' ? Object.keys(pkgJson.exports) : [];

  if (pkgName === '@gravity-ui/uikit' || pkgName === '@gravity-ui/icons' || pkgName === '@gravity-ui/illustrations') {
    return { isUiKit: true, reason: 'core-visual-kit' };
  }
  if ('@gravity-ui/uikit' in peers || '@gravity-ui/uikit' in deps) {
    return { isUiKit: true, reason: 'depends-on-uikit' };
  }
  if ('react' in peers || 'react-dom' in peers || 'react' in deps) {
    return { isUiKit: true, reason: 'react-peer-or-dep' };
  }
  if (exportsKeys.some((k) => k === './react' || k.startsWith('./react/') || k === './uikit')) {
    return { isUiKit: true, reason: 'react-or-uikit-subpath-export' };
  }
  const cssFiles = walkFiles(pkgDir, (f) => f.endsWith('.css'), 5);
  if (cssFiles.length > 0 && (pkgJson.keywords ?? []).some((k) => /ui|react|component|chart/i.test(k))) {
    return { isUiKit: true, reason: 'css-plus-ui-keywords' };
  }
  return { isUiKit: false, reason: 'no-react-or-uikit-signals' };
}

function resolveExportTarget(entry) {
  if (!entry) return { types: null, js: null };
  if (typeof entry === 'string') {
    return {
      types: entry.endsWith('.d.ts') || entry.endsWith('.d.mts') ? entry : null,
      js: entry.endsWith('.js') || entry.endsWith('.mjs') || entry.endsWith('.cjs') ? entry : null,
    };
  }
  if (typeof entry === 'object') {
    const types =
      (typeof entry.types === 'string' && entry.types) ||
      (entry.import && typeof entry.import === 'object' && entry.import.types) ||
      (entry.require && typeof entry.require === 'object' && entry.require.types) ||
      (entry.default && typeof entry.default === 'object' && entry.default.types) ||
      null;
    const js =
      (typeof entry.import === 'string' && entry.import) ||
      (entry.import && typeof entry.import === 'object' && entry.import.default) ||
      (typeof entry.default === 'string' && entry.default) ||
      (typeof entry.require === 'string' && entry.require) ||
      (entry.require && typeof entry.require === 'object' && entry.require.default) ||
      null;
    return { types, js };
  }
  return { types: null, js: null };
}

function resolveDtsPath(pkgDir, candidatePath) {
  if (!candidatePath) return null;
  const abs = path.resolve(pkgDir, candidatePath);
  const tries = [
    abs,
    abs.replace(/\.(m|c)?js$/, '.d.ts'),
    abs.replace(/\.(m|c)?js$/, '.d.mts'),
    path.join(abs, 'index.d.ts'),
    abs + '.d.ts',
  ];
  for (const t of tries) {
    if (fs.existsSync(t) && fs.statSync(t).isFile()) return t;
  }
  return null;
}

function extractExportsFromDts(dtsFile, visited = new Set(), depth = 0) {
  const symbols = new Set();
  const deprecatedSymbols = new Set();
  if (!dtsFile || visited.has(dtsFile) || depth > 5 || !fs.existsSync(dtsFile)) {
    return { symbols, deprecatedSymbols };
  }
  visited.add(dtsFile);
  let content;
  try {
    content = fs.readFileSync(dtsFile, 'utf8');
  } catch {
    return { symbols, deprecatedSymbols };
  }

  // Direct declarations: export declare const/function/class/type/interface/enum Name
  const declRe = /(?:(\/\*\*[\s\S]*?\*\/)\s*)?export\s+(?:declare\s+)?(?:const|let|var|function|class|abstract\s+class|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
  let m;
  while ((m = declRe.exec(content)) !== null) {
    const [, jsdoc, name] = m;
    symbols.add(name);
    if (jsdoc && /@deprecated\b/.test(jsdoc)) {
      deprecatedSymbols.add(name);
    }
  }

  // Named re-exports: export { a, b as c } from '...' or export { a, b }
  const namedRe = /export\s+(?!type\s*\{)\{([^}]+)\}(?:\s*from\s*['"]([^'"]+)['"])?/g;
  while ((m = namedRe.exec(content)) !== null) {
    const items = m[1].split(',');
    for (const raw of items) {
      const cleaned = raw.trim().replace(/^type\s+/, '');
      if (!cleaned || raw.trim().startsWith('type ')) continue;
      const parts = cleaned.split(/\s+as\s+/);
      const exportedName = (parts[1] ?? parts[0]).trim();
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exportedName) && exportedName !== 'default') {
        symbols.add(exportedName);
      }
    }
  }

  // Star re-exports: export * from './foo'
  const starRe = /export\s+\*\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = starRe.exec(content)) !== null) {
    const rel = m[1];
    if (!rel.startsWith('.')) continue;
    const base = path.resolve(path.dirname(dtsFile), rel);
    const nextFile = resolveDtsPath(path.dirname(dtsFile), base);
    if (nextFile) {
      const sub = extractExportsFromDts(nextFile, visited, depth + 1);
      for (const s of sub.symbols) symbols.add(s);
      for (const s of sub.deprecatedSymbols) deprecatedSymbols.add(s);
    }
  }

  return { symbols, deprecatedSymbols };
}

function extractCssMetadata(pkgDir) {
  let cssFiles = walkFiles(pkgDir, (f) => f.endsWith('.css'), 500);
  let styleSource = 'css';
  if (cssFiles.length === 0) {
    cssFiles = walkFiles(pkgDir, (f) => f.endsWith('.scss'), 500);
    styleSource = cssFiles.length > 0 ? 'scss-fallback' : 'none';
  }
  const declaredVars = new Set();
  const referencedVars = new Set();
  const classNames = new Set();

  for (const file of cssFiles) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    // Remove comments
    text = text.replace(/\/\*[\s\S]*?\*\//g, '');

    let m;
    const declRe = /(--[a-zA-Z0-9_-]+)\s*:/g;
    while ((m = declRe.exec(text)) !== null) {
      declaredVars.add(m[1]);
    }
    const refRe = /var\(\s*(--[a-zA-Z0-9_-]+)/g;
    while ((m = refRe.exec(text)) !== null) {
      referencedVars.add(m[1]);
    }
    // Extract selector blocks before '{'
    const selRe = /([^{};@]+)\{/g;
    while ((m = selRe.exec(text)) !== null) {
      const sel = m[1];
      let cm;
      const clsRe = /\.([a-zA-Z_][a-zA-Z0-9_-]*)/g;
      while ((cm = clsRe.exec(sel)) !== null) {
        let cls = cm[1];
        // Unwrap CSS Module hashed names like Settings-module__gn-settings___RP-Ow -> gn-settings
        const modMatch = cls.match(/^[A-Za-z0-9_-]+-module__([a-zA-Z][a-zA-Z0-9_-]*?)___[A-Za-z0-9_-]+$/);
        if (modMatch) {
          cls = modMatch[1];
        }
        if (!/^\d/.test(cls)) classNames.add(cls);
      }
    }
  }

  const varPrefixCounts = new Map();
  for (const v of declaredVars) {
    let prefix;
    if (v.startsWith('--_')) prefix = '--_*';
    else if (v.startsWith('--g-color-private-')) prefix = '--g-color-private-*';
    else {
      const m = v.match(/^(--[a-zA-Z0-9]+-(?:[a-zA-Z0-9]+-)?)/);
      prefix = m ? m[1] + '*' : v;
    }
    varPrefixCounts.set(prefix, (varPrefixCounts.get(prefix) ?? 0) + 1);
  }

  const classPrefixCounts = new Map();
  for (const c of classNames) {
    // Capture kit prefix like g-, gn-, yc-, pc-, g-aikit-, g-md-, g-table-, g-date-, dc-, df-
    const m = c.match(/^([a-zA-Z]+(?:-[a-zA-Z]+)?)-/);
    if (!m) continue;
    const shortPrefix = c.match(/^([a-zA-Z]+-)/)?.[1];
    // Keep specific two-segment prefixes for g-* subkits like g-aikit-, g-md-, g-table-, g-date-, g-dc-
    const seg2 = m[1] + '-';
    const key =
      shortPrefix === 'g-' && /^g-(aikit|md|table|date|dc|df|charts|nl|pc|nav|icon)-/.test(seg2)
        ? '.' + seg2 + '*'
        : '.' + shortPrefix + '*';
    classPrefixCounts.set(key, (classPrefixCounts.get(key) ?? 0) + 1);
  }

  const sortedVarPrefixes = [...varPrefixCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15)
    .map(([prefix, count]) => ({ prefix, count }));

  const sortedClassPrefixes = [...classPrefixCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15)
    .map(([prefix, count]) => ({ prefix, count }));

  return {
    styleSource,
    cssFileCount: cssFiles.length,
    cssFilesSample: cssFiles.slice(0, 10).map((f) => path.relative(pkgDir, f)),
    declaredCssVariablesCount: declaredVars.size,
    declaredCssVariables: [...declaredVars].sort(),
    referencedCssVariablesCount: referencedVars.size,
    variablePrefixes: sortedVarPrefixes,
    classCount: classNames.size,
    internalClassPrefixes: sortedClassPrefixes,
  };
}

function extractKitEntry(pkgName, pkgJson, pkgDir, directDeps) {
  const strategy = pkgJson.exports ? 'exports-map' : 'main-types-fallback';
  const subpaths = {};
  const deprecatedSubpaths = [];
  const internalSubpaths = [];
  const styleSubpaths = [];

  // Special case: @gravity-ui/icons/metadata.json
  let iconsMetadata = null;
  if (pkgName === '@gravity-ui/icons') {
    const metaPath = path.join(pkgDir, 'metadata.json');
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const icons = Array.isArray(meta.icons) ? meta.icons : [];
      const categories = new Set();
      const styles = new Set();
      const componentNames = [];
      for (const ic of icons) {
        if (ic.componentName) componentNames.push(ic.componentName);
        if (ic.style) styles.add(ic.style);
        for (const cat of ic.categories ?? []) categories.add(cat);
      }
      iconsMetadata = {
        source: 'metadata.json',
        iconCount: icons.length,
        styles: [...styles].sort(),
        categories: [...categories].sort(),
        sampleComponents: componentNames.sort().slice(0, 20),
      };
    }
  }

  if (pkgJson.exports && typeof pkgJson.exports === 'object') {
    for (const key of Object.keys(pkgJson.exports).sort()) {
      if (key === './package.json' || key.endsWith('.json')) continue;
      if (key.includes('/_/') || key === './_' || key.startsWith('./_/')) {
        internalSubpaths.push(key);
        continue;
      }
      if (key.endsWith('.css') || key.endsWith('.scss') || key.startsWith('./styles')) {
        styleSubpaths.push(key);
        continue;
      }
      if (key.includes('*')) {
        // Record wildcard subpaths without expanding every leaf
        subpaths[key] = { kind: 'wildcard', components: [], symbolCount: 0, deprecatedSymbols: [] };
        continue;
      }
      const isDeprecated =
        key === './legacy' ||
        key.includes('/legacy') ||
        key === './deprecated' ||
        key.includes('/deprecated') ||
        key.includes('/migration');
      if (isDeprecated) {
        deprecatedSubpaths.push(key);
      }
      if (pkgName === '@gravity-ui/icons' && key === '.') {
        subpaths['.'] = {
          kind: 'icons-metadata',
          symbolCount: iconsMetadata?.iconCount ?? 0,
          components: iconsMetadata?.sampleComponents ?? [],
          deprecatedSymbols: [],
        };
        continue;
      }
      const target = resolveExportTarget(pkgJson.exports[key]);
      const dts =
        resolveDtsPath(pkgDir, target.types) ??
        resolveDtsPath(pkgDir, target.js) ??
        (key === '.' ? resolveDtsPath(pkgDir, pkgJson.types ?? pkgJson.typings ?? pkgJson.main) : null);
      const { symbols, deprecatedSymbols } = extractExportsFromDts(dts);
      const sortedSymbols = [...symbols].sort();
      const components = sortedSymbols.filter((s) => /^[A-Z][A-Za-z0-9]*$/.test(s));
      subpaths[key] = {
        kind: isDeprecated ? 'deprecated' : 'public',
        dtsPath: dts ? path.relative(pkgDir, dts) : null,
        symbolCount: sortedSymbols.length,
        componentCount: components.length,
        components,
        deprecatedSymbols: [...deprecatedSymbols].sort(),
      };
    }
  } else {
    // Fallback: no package.json#exports (e.g. navigation, illustrations, onboarding, react-data-table)
    const dts =
      resolveDtsPath(pkgDir, pkgJson.types ?? pkgJson.typings) ??
      resolveDtsPath(pkgDir, pkgJson.module) ??
      resolveDtsPath(pkgDir, pkgJson.main) ??
      resolveDtsPath(pkgDir, 'index.d.ts');
    const { symbols, deprecatedSymbols } = extractExportsFromDts(dts);
    const sortedSymbols = [...symbols].sort();
    const components = sortedSymbols.filter((s) => /^[A-Z][A-Za-z0-9]*$/.test(s));
    subpaths['.'] = {
      kind: 'public-fallback',
      dtsPath: dts ? path.relative(pkgDir, dts) : null,
      symbolCount: sortedSymbols.length,
      componentCount: components.length,
      components,
      deprecatedSymbols: [...deprecatedSymbols].sort(),
    };
  }

  const css = extractCssMetadata(pkgDir);

  return {
    name: pkgName,
    version: pkgJson.version,
    directDependency: directDeps.has(pkgName),
    extractionStrategy: strategy,
    hasExportsField: Boolean(pkgJson.exports),
    subpaths,
    deprecatedSubpaths: deprecatedSubpaths.sort(),
    internalSubpaths: internalSubpaths.sort(),
    styleSubpaths: styleSubpaths.sort(),
    iconsMetadata,
    css,
  };
}

export function extractRegistry(sandboxDir, { bypassCache = false } = {}) {
  const absSandbox = path.resolve(sandboxDir);
  const lock = resolveLockfile(absSandbox);
  const cacheKey = crypto
    .createHash('sha256')
    .update(`${EXTRACTOR_VERSION}:${lock.name}:${lock.hash}`)
    .digest('hex')
    .slice(0, 16);

  const cacheDir = path.join(absSandbox, 'node_modules', '.cache', 'gravity-ui-compliance');
  const cachePath = path.join(cacheDir, `registry-${cacheKey}.json`);

  if (!bypassCache && fs.existsSync(cachePath)) {
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    return { cacheHit: true, cachePath, lockfileHash: lock.hash, cacheKey, registry: cached };
  }

  const rootPkg = JSON.parse(fs.readFileSync(path.join(absSandbox, 'package.json'), 'utf8'));
  const directDeps = new Set([
    ...Object.keys(rootPkg.dependencies ?? {}),
    ...Object.keys(rootPkg.devDependencies ?? {}),
  ]);

  const scopeDir = path.join(absSandbox, 'node_modules', '@gravity-ui');
  if (!fs.existsSync(scopeDir)) {
    throw new Error(`No @gravity-ui packages installed under ${scopeDir}`);
  }

  const uiKits = {};
  const excludedPackages = [];

  for (const dirName of fs.readdirSync(scopeDir).sort()) {
    const pkgDir = path.join(scopeDir, dirName);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) continue;
    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    const pkgName = pkgJson.name ?? `@gravity-ui/${dirName}`;
    const cls = classifyPackage(pkgName, pkgJson, pkgDir);

    if (!cls.isUiKit) {
      excludedPackages.push({
        name: pkgName,
        version: pkgJson.version,
        directDependency: directDeps.has(pkgName),
        reason: cls.reason,
      });
      continue;
    }

    uiKits[pkgName] = {
      classificationReason: cls.reason,
      ...extractKitEntry(pkgName, pkgJson, pkgDir, directDeps),
    };
  }

  const registry = {
    schemaVersion: '1.0.0',
    extractorVersion: EXTRACTOR_VERSION,
    sandbox: path.basename(absSandbox),
    lockfile: lock.name,
    lockfileHash: lock.hash,
    cacheKey,
    summary: {
      uiKitCount: Object.keys(uiKits).length,
      excludedPackageCount: excludedPackages.length,
      uikitVersion: uiKits['@gravity-ui/uikit']?.version ?? null,
      fallbackKits: Object.values(uiKits)
        .filter((k) => !k.hasExportsField)
        .map((k) => k.name)
        .sort(),
      totalCssVariables: new Set(
        Object.values(uiKits).flatMap((k) => k.css.declaredCssVariables),
      ).size,
    },
    uiKits,
    excludedPackages: excludedPackages.sort((a, b) => a.name.localeCompare(b.name)),
  };

  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(registry, null, 2) + '\n', 'utf8');

  return { cacheHit: false, cachePath, lockfileHash: lock.hash, cacheKey, registry };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const sandboxIdx = args.indexOf('--sandbox');
  const outIdx = args.indexOf('--out');
  const testCache = args.includes('--test-cache');

  if (sandboxIdx === -1 || !args[sandboxIdx + 1]) {
    console.error('Usage: node probe-registry.mjs --sandbox <dir> [--out <file>] [--test-cache]');
    process.exit(1);
  }
  const sandboxDir = args[sandboxIdx + 1];

  const run1 = extractRegistry(sandboxDir, { bypassCache: testCache });
  let cacheVerification = null;

  if (testCache) {
    const run2 = extractRegistry(sandboxDir, { bypassCache: false });
    const deterministic = JSON.stringify(run1.registry) === JSON.stringify(run2.registry);

    // Test cache invalidation by temporarily appending a harmless trailing newline to package-lock.json and restoring it
    const lockPath = path.join(path.resolve(sandboxDir), run1.registry.lockfile);
    const originalLock = fs.readFileSync(lockPath, 'utf8');
    let run3;
    try {
      fs.writeFileSync(lockPath, originalLock + '\n', 'utf8');
      run3 = extractRegistry(sandboxDir, { bypassCache: false });
    } finally {
      fs.writeFileSync(lockPath, originalLock, 'utf8');
      if (run3?.cachePath && run3.cachePath !== run1.cachePath && fs.existsSync(run3.cachePath)) {
        fs.unlinkSync(run3.cachePath);
      }
    }

    cacheVerification = {
      run1CacheHit: run1.cacheHit,
      run2CacheHit: run2.cacheHit,
      run3CacheHitAfterLockfileChange: run3.cacheHit,
      cacheKeyChangedOnLockfileChange: run1.cacheKey !== run3.cacheKey,
      deterministicAcrossRuns: deterministic,
      cachePath: path.relative(process.cwd(), run1.cachePath),
    };
  }

  const output = {
    ...run1.registry,
    cacheVerification,
  };

  if (outIdx !== -1 && args[outIdx + 1]) {
    const outPath = path.resolve(args[outIdx + 1]);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
    console.log(`Wrote ${outPath}`);
  }
  console.log(JSON.stringify({ summary: output.summary, excluded: output.excludedPackages, cacheVerification }, null, 2));
}
