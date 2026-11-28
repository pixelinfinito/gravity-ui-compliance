#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

function findChromiumExecutable() {
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(cacheDir)) {
    const dirs = fs.readdirSync(cacheDir).sort().reverse();
    for (const d of dirs) {
      for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-headless-shell-linux64/chrome-headless-shell']) {
        const candidate = path.join(cacheDir, d, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

async function waitHttp(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function inspectPage(browser, url, screenshotPath) {
  const page = await browser.newPage({ viewport: { width: 600, height: 320 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('button, [data-tc-frame]', { timeout: 25000 }).catch(() => {});
    // Wait for React + MutationObserver + Gravity CSS to settle
    await page.waitForTimeout(1000);
    const info = await page.evaluate(() => {
      const html = document.documentElement;
      const body = document.body;
      const gRoot = document.querySelector('.g-root');
      const btn = document.querySelector('button.g-button') || document.querySelector('button');
      const btnStyle = btn ? getComputedStyle(btn) : null;
      const btnBeforeStyle = btn ? getComputedStyle(btn, '::before') : null;
      const gRootStyle = gRoot ? getComputedStyle(gRoot) : null;
      const rootVarBg = gRootStyle
        ? gRootStyle.getPropertyValue('--g-color-base-background').trim()
        : getComputedStyle(body).getPropertyValue('--g-color-base-background').trim();
      const rootVarBrand = gRootStyle
        ? gRootStyle.getPropertyValue('--g-color-base-brand').trim()
        : getComputedStyle(body).getPropertyValue('--g-color-base-brand').trim();
      return {
        htmlDataTheme: html.getAttribute('data-theme'),
        htmlColorScheme: html.style.colorScheme,
        hasGRoot: Boolean(gRoot),
        gRootClasses: gRoot ? [...gRoot.classList] : [],
        bodyClasses: [...body.classList],
        buttonFound: Boolean(btn),
        buttonClasses: btn ? [...btn.classList] : [],
        buttonBgColor: btnStyle?.backgroundColor ?? null,
        buttonBeforeBgColor: btnBeforeStyle?.backgroundColor ?? null,
        buttonColor: btnStyle?.color ?? null,
        buttonFontFamily: btnStyle?.fontFamily ?? null,
        buttonBeforeBorderRadius: btnBeforeStyle?.borderRadius ?? null,
        cssVarBaseBackground: rootVarBg || null,
        cssVarBaseBrand: rootVarBrand || null,
        bodyText: body.innerText.trim().slice(0, 200),
      };
    });
    fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
    await page.screenshot({ path: screenshotPath });
    return { url, screenshot: path.relative(process.cwd(), screenshotPath), errors, ...info };
  } finally {
    await page.close();
  }
}

async function runFrameworkTest({ name, sandboxDir, appCmd, appArgs, appUrl, tcPort, frameUrls }) {
  const abs = path.resolve(sandboxDir);
  // Ensure route + component registry exist via truecanvas core
  const core = await import(pathToFileURL(path.join(abs, 'node_modules/truecanvas/dist/core/index.js')).href);
  const config = core.loadConfig(abs);
  core.syncRoute(config);

  const appProc = spawn(appCmd, appArgs, { cwd: abs, stdio: ['ignore', 'pipe', 'pipe'] });
  const tcProc = spawn(
    path.join(abs, 'node_modules/.bin/truecanvas'),
    ['dev', '--no-open', '--no-next', '--port', String(tcPort), '--app', appUrl],
    { cwd: abs, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let tcLogs = '';
  tcProc.stdout.on('data', (d) => (tcLogs += d.toString()));
  tcProc.stderr.on('data', (d) => (tcLogs += d.toString()));

  const sandboxReq = createRequire(path.join(abs, 'package.json'));
  const { chromium } = sandboxReq('playwright-core');
  const executablePath = findChromiumExecutable();

  let browser;
  const checks = {};
  try {
    await waitHttp(appUrl, 45000);
    await waitHttp(`http://localhost:${tcPort}/api/canvases`, 25000);
    // Trigger catalog load so components.tsx gets populated for __preview!
    await fetch(`http://localhost:${tcPort}/api/components`).then((r) => r.text());
    await new Promise((r) => setTimeout(r, 1200));

    browser = await chromium.launch({ headless: true, executablePath });
    for (const [label, relUrl] of Object.entries(frameUrls)) {
      const fullUrl = `${appUrl}${relUrl}`;
      const shot = path.resolve(`spikes/phase-0/outputs/screenshots/${name}-${label}.png`);
      checks[label] = await inspectPage(browser, fullUrl, shot);
    }
  } finally {
    if (browser) await browser.close();
    tcProc.kill('SIGTERM');
    appProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 800));
    try { tcProc.kill('SIGKILL'); } catch {}
    try { appProc.kill('SIGKILL'); } catch {}
  }

  return { framework: name, appUrl, tcPort, checks, tcLogTail: tcLogs.trim().split('\n').slice(-6) };
}

async function main() {
  const previewQs = encodeURIComponent(JSON.stringify({ view: 'action', size: 'm', children: 'Preview Button' }));

  const nextResult = await runFrameworkTest({
    name: 'next',
    sandboxDir: 'spikes/phase-0/truecanvas-next',
    appCmd: path.resolve('spikes/phase-0/truecanvas-next/node_modules/.bin/next'),
    appArgs: ['dev', '--turbopack', '-p', '3019'],
    appUrl: 'http://localhost:3019',
    tcPort: 4820,
    frameUrls: {
      'frame-light': '/truecanvas/main?frame=Light%20Frame&theme=light',
      'frame-dark': '/truecanvas/main?frame=Dark%20Frame&theme=dark',
      'assets-preview-light': `/truecanvas/__preview?component=Button&props=${previewQs}&theme=light`,
      'assets-preview-dark': `/truecanvas/__preview?component=Button&props=${previewQs}&theme=dark`,
    },
  });

  const viteResult = await runFrameworkTest({
    name: 'vite',
    sandboxDir: 'spikes/phase-0/truecanvas-vite',
    appCmd: path.resolve('spikes/phase-0/truecanvas-vite/node_modules/.bin/vite'),
    appArgs: ['--port', '5179', '--strictPort'],
    appUrl: 'http://localhost:5179',
    tcPort: 4819,
    frameUrls: {
      'frame-light': '/truecanvas/main?frame=Light%20Frame&theme=light',
      'frame-dark': '/truecanvas/main?frame=Dark%20Frame&theme=dark',
      'assets-preview-light': `/truecanvas/__preview?component=Button&props=${previewQs}&theme=light`,
      'assets-preview-dark': `/truecanvas/__preview?component=Button&props=${previewQs}&theme=dark`,
    },
  });

  const isStyled = (chk) =>
    Boolean(
      chk?.hasGRoot &&
        chk?.cssVarBaseBrand &&
        chk?.buttonBeforeBgColor &&
        chk.buttonBeforeBgColor !== 'rgba(0, 0, 0, 0)',
    );

  const report = {
    schemaVersion: '1.0.0',
    spike: 'spike-c-provider-and-assets-preview',
    truecanvasVersion: '0.7.2',
    generatedAt: new Date().toISOString(),
    verdict: {
      forkFreePathExists: isStyled(nextResult.checks['frame-light']) && isStyled(nextResult.checks['frame-dark']),
      nextRootLayout: {
        frameLightStyled: isStyled(nextResult.checks['frame-light']),
        frameDarkStyled: isStyled(nextResult.checks['frame-dark']) && nextResult.checks['frame-dark'].gRootClasses.includes('g-root_theme_dark'),
        assetsPreviewLightStyled: isStyled(nextResult.checks['assets-preview-light']),
        assetsPreviewDarkStyled: isStyled(nextResult.checks['assets-preview-dark']) && nextResult.checks['assets-preview-dark'].gRootClasses.includes('g-root_theme_dark'),
      },
      vitePerFrameWrapper: {
        frameLightStyled: isStyled(viteResult.checks['frame-light']),
        frameDarkStyled: isStyled(viteResult.checks['frame-dark']) && viteResult.checks['frame-dark'].gRootClasses.includes('g-root_theme_dark'),
        assetsPreviewLightStyled: isStyled(viteResult.checks['assets-preview-light']),
        assetsPreviewDarkStyled: isStyled(viteResult.checks['assets-preview-dark']),
      },
      upstreamWrapperFeasibility: {
        recommendedForViteAssetsPreview: true,
        hookPoint:
          'In truecanvas/dist/runtime/host.js (TruecanvasHost + Preview) and dist/chunk-7AAZCUL5.js (viteEntry), adding an optional wrapper component config (or wrapping <Preview> in a user-provided provider) is a small ~20-line upstream PR without requiring a fork.',
      },
      discoveredBundlerCaveats: [
        'Including @gravity-ui/aikit in truecanvas.config.json#libraries pulls @diplodoc/transform/lib/utilsFS.js (Node fs) into Next.js client component bundles via generated app/truecanvas/components.tsx; requires a browser fs fallback alias in next.config.ts.',
        'Including @gravity-ui/navigation@8.0.4 in libraries pulls @gravity-ui/uikit/legacy List -> optional peer dependencies react-virtualized-auto-sizer and react-window into generated app/truecanvas/components.tsx; requires installing those optional peers or aliasing them.',
        'Truecanvas generated components.tsx keys lazy imports by bare component name (Record<string, ComponentType>), so colliding names across kits (e.g. Alert in both @gravity-ui/uikit and @gravity-ui/aikit) overwrite each other depending on sort order.',
      ],
    },
    sandboxes: {
      next: nextResult,
      vite: viteResult,
    },
  };

  const outPath = path.resolve('spikes/phase-0/outputs/spike-c-provider.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${outPath}`);
  console.log(JSON.stringify(report.verdict, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
