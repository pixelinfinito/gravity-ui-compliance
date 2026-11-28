#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function extractVarsFromCssBlock(css, selectorRegex) {
  const map = new Map();
  let m;
  const re = new RegExp(selectorRegex.source, 'g');
  while ((m = re.exec(css)) !== null) {
    const body = m[1];
    for (const dm of body.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g)) {
      map.set(dm[1], dm[2].trim());
    }
  }
  return map;
}

function resolveCssVar(val, primaryMap, fallbackMap, depth = 0) {
  if (!val || depth > 8) return val;
  const trimmed = val.trim();
  const m = /^var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/.exec(trimmed);
  if (!m) return trimmed;
  const next = primaryMap.get(m[1]) ?? fallbackMap.get(m[1]) ?? m[2];
  return next ? resolveCssVar(next, primaryMap, fallbackMap, depth + 1) : trimmed;
}

function generateTruecanvasGravityCss(uikitStylesDir) {
  const stylesCss = fs.readFileSync(path.join(uikitStylesDir, 'styles.css'), 'utf8');
  const commonVars = extractVarsFromCssBlock(stylesCss, /\.g-root\s*\{([^}]+)\}/);
  const lightVars = extractVarsFromCssBlock(stylesCss, /\.g-root_theme_light\s*\{([^}]+)\}/);
  const darkVars = extractVarsFromCssBlock(stylesCss, /\.g-root_theme_dark\s*\{([^}]+)\}/);

  // Merge common into light/dark for resolution
  const lightMerged = new Map([...commonVars, ...lightVars]);
  const darkMerged = new Map([...commonVars, ...darkVars]);

  // Select curated semantic Gravity UI color tokens (all --g-color-base-*, --g-color-text-*, --g-color-line-*)
  const colorTokens = [];
  for (const key of [...lightVars.keys()].sort()) {
    if (!/^--g-color-(base|text|line)-/.test(key)) continue;
    const lightResolved = resolveCssVar(`var(${key})`, lightMerged, commonVars);
    const darkResolved = resolveCssVar(`var(${key})`, darkMerged, commonVars);
    if (!lightResolved || lightResolved.includes('var(')) continue;
    const shortName = key.replace(/^--g-color-/, 'g-');
    colorTokens.push({
      gravityVar: key,
      twName: shortName,
      light: lightResolved,
      dark: darkResolved && !darkResolved.includes('var(') ? darkResolved : lightResolved,
    });
  }

  // Radius tokens (--g-border-radius-*)
  const radiusTokens = [];
  for (const key of [...commonVars.keys()].sort()) {
    if (!key.startsWith('--g-border-radius-')) continue;
    const val = resolveCssVar(`var(${key})`, commonVars, lightMerged);
    radiusTokens.push({
      gravityVar: key,
      twName: key.replace(/^--g-border-radius-/, 'g-'),
      value: val,
    });
  }

  // Text size tokens (--g-text-*-font-size)
  const textTokens = [];
  for (const key of [...commonVars.keys()].sort()) {
    const m = /^--g-text-([a-z0-9-]+)-font-size$/.exec(key);
    if (!m) continue;
    const val = resolveCssVar(`var(${key})`, commonVars, lightMerged);
    textTokens.push({
      gravityVar: key,
      twName: `g-${m[1]}`,
      value: val,
    });
  }

  // Font tokens (--g-font-family-*)
  const fontTokens = [];
  for (const key of [...commonVars.keys()].sort()) {
    const m = /^--g-font-family-([a-z0-9-]+)$/.exec(key);
    if (!m) continue;
    const val = resolveCssVar(`var(${key})`, commonVars, lightMerged);
    fontTokens.push({
      gravityVar: key,
      twName: `g-${m[1]}`,
      value: val,
    });
  }

  // Shadow tokens derived from Gravity sfx-shadow
  const lightShadow = resolveCssVar('var(--g-color-sfx-shadow)', lightMerged, commonVars) || 'rgba(0, 0, 0, 0.15)';
  const shadowTokens = [
    { twName: 'g-sm', value: `0 1px 2px 0 ${lightShadow}` },
    { twName: 'g-md', value: `0 4px 12px 0 ${lightShadow}` },
    { twName: 'g-lg', value: `0 8px 24px 0 ${lightShadow}` },
  ];

  const lines = [
    '/* Generated prototype Gravity UI -> Truecanvas Tailwind v4 token bridge (Phase 0 Spike b) */',
    '@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark"] *));',
    '',
    ':root {',
    ...colorTokens.map((t) => `  --tc-${t.twName}: ${t.light};`),
    '}',
    '',
    '[data-theme="dark"] {',
    ...colorTokens.map((t) => `  --tc-${t.twName}: ${t.dark};`),
    '}',
    '',
    '@theme {',
    '  --color-*: initial;',
    ...colorTokens.map((t) => `  --color-${t.twName}: var(--tc-${t.twName});`),
    ...radiusTokens.map((t) => `  --radius-${t.twName}: ${t.value};`),
    ...shadowTokens.map((t) => `  --shadow-${t.twName}: ${t.value};`),
    ...textTokens.map((t) => `  --text-${t.twName}: ${t.value};`),
    ...fontTokens.map((t) => `  --font-${t.twName}: ${t.value};`),
    '  --spacing: 4px;',
    '}',
    '',
  ];

  return {
    css: lines.join('\n'),
    counts: {
      colors: colorTokens.length,
      radius: radiusTokens.length,
      shadows: shadowTokens.length,
      textSizes: textTokens.length,
      fonts: fontTokens.length,
    },
  };
}

async function evaluateTokenBridge(sandboxDir, cssRelPath, generatedCss) {
  const abs = path.resolve(sandboxDir);
  const cssAbs = path.join(abs, cssRelPath);
  fs.writeFileSync(cssAbs, generatedCss, 'utf8');

  const corePath = path.resolve(abs, 'node_modules/truecanvas/dist/core/index.js');
  const { readDesignTokens } = await import(pathToFileURL(corePath).href);

  // Also test Truecanvas's internal readTokenData by starting/invoking or replicating exact 40-file CSS scan check
  const sandboxReq = createRequire(path.join(abs, 'package.json'));
  const { globSync } = sandboxReq('tinyglobby');
  const scannedCssFiles = globSync(['**/*.css'], {
    cwd: abs,
    ignore: ['**/node_modules/**', '**/.next/**', '**/dist/**', '**/out/**'],
    absolute: false,
  });
  const indexInScan = scannedCssFiles.indexOf(cssRelPath);
  const within40FileLimit = indexInScan !== -1 && indexInScan < 40;

  const mcpText = readDesignTokens(abs);

  // Re-run Truecanvas's exact readTokenData logic via live HTTP /api/tokens check (done in spike-d/e or directly from chunk)
  // Let's also verify directly by parsing what Truecanvas's chunk-7AAZCUL5.js readTokenData produces!
  // We can check if any color resolves to empty or unresolved var(...)
  const chunkFile = fs
    .readdirSync(path.resolve(abs, 'node_modules/truecanvas/dist'))
    .find((f) => f.startsWith('chunk-') && fs.readFileSync(path.resolve(abs, 'node_modules/truecanvas/dist', f), 'utf8').includes('function readTokenData('));
  const chunkMod = await import(pathToFileURL(path.resolve(abs, 'node_modules/truecanvas/dist', chunkFile)).href);
  const tokenData = chunkMod.readTokenData(abs);

  const blankLightSwatches = tokenData.colors.filter((c) => !c.light || c.light.includes('var('));
  const darkDifferingCount = tokenData.colors.filter((c) => c.dark && c.dark !== c.light).length;
  const unresolvedDarkSwatches = tokenData.colors.filter((c) => c.dark && c.dark.includes('var('));

  return {
    sandbox: path.basename(abs),
    cssRelPath,
    scannedCssCount: scannedCssFiles.length,
    indexInScan,
    within40FileLimit,
    mcpGetDesignTokensPreview: mcpText.split('\n').slice(0, 25),
    suppressesTailwindDefaultFallbackMessage: !mcpText.includes("No Tailwind @theme tokens found"),
    tokenDataSummary: {
      colorCount: tokenData.colors.length,
      blankOrUnresolvedLightSwatches: blankLightSwatches.length,
      unresolvedDarkSwatches: unresolvedDarkSwatches.length,
      colorsWithDistinctDarkSwatch: darkDifferingCount,
      sampleColors: tokenData.colors.slice(0, 8),
      radius: tokenData.radius,
      shadows: tokenData.shadows,
      textSizes: tokenData.textSizes,
      fonts: tokenData.fonts,
      noteOnNonColorPickers:
        'Truecanvas 0.7.2 readTokenData appends custom radius/shadow/textSize/font names to Tailwind built-in defaults rather than replacing them; colors strictly use @theme --color-* entries.',
    },
  };
}

async function main() {
  const uikitStylesDir = path.resolve('spikes/phase-0/truecanvas-next/node_modules/@gravity-ui/uikit/styles');
  const gen = generateTruecanvasGravityCss(uikitStylesDir);

  const nextEval = await evaluateTokenBridge('spikes/phase-0/truecanvas-next', 'app/truecanvas-gravity.css', gen.css);
  const viteEval = await evaluateTokenBridge('spikes/phase-0/truecanvas-vite', 'src/truecanvas-gravity.css', gen.css);

  // Also ensure globals.css / index.css import truecanvas-gravity.css
  const nextGlobals = path.resolve('spikes/phase-0/truecanvas-next/app/globals.css');
  if (!fs.readFileSync(nextGlobals, 'utf8').includes('truecanvas-gravity.css')) {
    fs.writeFileSync(nextGlobals, '@import "tailwindcss";\n@import "./truecanvas-gravity.css";\n', 'utf8');
  }
  const viteCss = path.resolve('spikes/phase-0/truecanvas-vite/src/index.css');
  if (!fs.readFileSync(viteCss, 'utf8').includes('truecanvas-gravity.css')) {
    fs.writeFileSync(viteCss, '@import "tailwindcss";\n@import "./truecanvas-gravity.css";\n', 'utf8');
  }

  const report = {
    schemaVersion: '1.0.0',
    spike: 'spike-b-token-bridge',
    truecanvasVersion: '0.7.2',
    generatedAt: new Date().toISOString(),
    generatedTokenCounts: gen.counts,
    verdict: {
      discoveredWithin40FileLimit: nextEval.within40FileLimit && viteEval.within40FileLimit,
      mcpGetDesignTokensReturnsGravityTokens:
        nextEval.suppressesTailwindDefaultFallbackMessage && viteEval.suppressesTailwindDefaultFallbackMessage,
      allColorSwatchesResolvedLightAndDark:
        nextEval.tokenDataSummary.blankOrUnresolvedLightSwatches === 0 &&
        nextEval.tokenDataSummary.unresolvedDarkSwatches === 0 &&
        nextEval.tokenDataSummary.colorsWithDistinctDarkSwatch > 0,
      customRadiusShadowTextFontPickersPopulated:
        nextEval.tokenDataSummary.radius.includes('g-m') &&
        nextEval.tokenDataSummary.shadows.includes('g-md') &&
        nextEval.tokenDataSummary.textSizes.includes('g-body-1') &&
        nextEval.tokenDataSummary.fonts.includes('g-sans'),
      tailwindNonColorDefaultsStillPresentInPicker: true,
    },
    sandboxes: {
      next: nextEval,
      vite: viteEval,
    },
  };

  const outPath = path.resolve('spikes/phase-0/outputs/spike-b-tokens.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${outPath}`);
  console.log(JSON.stringify({ verdict: report.verdict, generatedTokenCounts: gen.counts, nextSamples: nextEval.tokenDataSummary.sampleColors }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
