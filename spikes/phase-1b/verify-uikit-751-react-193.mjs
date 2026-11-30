#!/usr/bin/env node
/**
 * Phase 1b Task 1.1 live stack verification:
 * Verifies a design-system-wrapped component (@example/ui -> @gravity-ui/uikit@7.51.0)
 * renders in a Truecanvas 0.7.2 canvas on React 19.3 without restoring a uikit v8 requirement.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const OUT_PATH = path.resolve(import.meta.dirname, 'outputs', 'uikit-7.51.0-react-19.3.json');

async function reserveEphemeralPort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function resolveChromiumExecutable(chromium) {
  // Prefer Playwright's own resolved executable path for this playwright-core version
  try {
    const pwPath = chromium.executablePath();
    if (pwPath && fs.existsSync(pwPath)) return pwPath;
  } catch {
    // Fall back to ms-playwright cache scan below
  }
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(cacheDir)) {
    const dirs = fs.readdirSync(cacheDir).sort().reverse();
    for (const d of dirs) {
      for (const rel of [
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
        'chrome-headless-shell-linux64/chrome-headless-shell',
      ]) {
        const candidate = path.join(cacheDir, d, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

async function waitHttpWithTrackers(url, trackers, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const tracker of trackers) {
      if (tracker.failure) throw tracker.failure;
    }
    const remaining = Math.max(100, deadline - Date.now());
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(Math.min(remaining, 3000)) });
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function trackProcessLifecycle(proc, label) {
  const tracker = { failure: null };
  proc.once('exit', (code, signal) => {
    tracker.failure = new Error(`${label} exited early (code=${code}, signal=${signal})`);
  });
  proc.once('error', (err) => {
    tracker.failure = new Error(`${label} failed to start: ${err.message}`);
  });
  return tracker;
}

async function inspectFrame(browser, url) {
  const page = await browser.newPage({ viewport: { width: 600, height: 320 } });
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('button.g-button', { timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(800);
    const info = await page.evaluate(() => {
      const html = document.documentElement;
      const gRoot = document.querySelector('.g-root');
      const btn = document.querySelector('button.g-button') || document.querySelector('button');
      const btnStyle = btn ? getComputedStyle(btn) : null;
      const btnBeforeStyle = btn ? getComputedStyle(btn, '::before') : null;
      const gRootStyle = gRoot ? getComputedStyle(gRoot) : null;
      const rootVarBrand = gRootStyle
        ? gRootStyle.getPropertyValue('--g-color-base-brand').trim()
        : getComputedStyle(document.body).getPropertyValue('--g-color-base-brand').trim();
      const rootVarBg = gRootStyle
        ? gRootStyle.getPropertyValue('--g-color-base-background').trim()
        : getComputedStyle(document.body).getPropertyValue('--g-color-base-background').trim();
      return {
        htmlDataTheme: html.getAttribute('data-theme'),
        hasGRoot: Boolean(gRoot),
        gRootClasses: gRoot ? [...gRoot.classList] : [],
        buttonFound: Boolean(btn),
        buttonText: btn?.textContent?.trim() ?? null,
        buttonClasses: btn ? [...btn.classList] : [],
        buttonBeforeBgColor: btnBeforeStyle?.backgroundColor ?? null,
        buttonColor: btnStyle?.color ?? null,
        cssVarBaseBrand: rootVarBrand || null,
        cssVarBaseBackground: rootVarBg || null,
      };
    });
    return { url, pageErrors, consoleErrors, ...info };
  } finally {
    await page.close();
  }
}

function writeReport(report) {
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote verification report to ${OUT_PATH}`);
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-phase1b-uikit751-react193-'));
  console.log(`Created verification sandbox at ${tmpRoot}`);

  let stage = 'setup';
  let installedVersions = null;
  let viteLogs = '';
  let tcLogs = '';

  try {
    const vitePort = await reserveEphemeralPort();
    let tcPort = await reserveEphemeralPort();
    while (tcPort === vitePort) {
      tcPort = await reserveEphemeralPort();
    }
    const appUrl = `http://127.0.0.1:${vitePort}`;

    // 1. Neutral design-system wrapper package (@example/ui) wrapping @gravity-ui/uikit@7.51.0
    const dsDir = path.join(tmpRoot, 'packages', 'ui');
    fs.mkdirSync(path.join(dsDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dsDir, 'package.json'),
      JSON.stringify(
        {
          name: '@example/ui',
          version: '0.1.0',
          type: 'module',
          main: './src/index.ts',
          types: './src/index.ts',
          exports: {
            '.': './src/index.ts',
            './styles.css': './src/styles.css',
          },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(dsDir, 'src', 'styles.css'),
      `@import '@gravity-ui/uikit/styles/fonts.css';\n@import '@gravity-ui/uikit/styles/styles.css';\n`,
    );
    fs.writeFileSync(
      path.join(dsDir, 'src', 'index.ts'),
      `export { Button, Card, Text, ThemeProvider } from '@gravity-ui/uikit';\nexport type { ButtonProps, CardProps, TextProps, ThemeProviderProps } from '@gravity-ui/uikit';\n`,
    );

    // 2. Sandbox root package.json pinned to @gravity-ui/uikit@7.51.0 + react@19.3.0 + truecanvas@0.7.2
    fs.writeFileSync(
      path.join(tmpRoot, 'package.json'),
      JSON.stringify(
        {
          name: 'phase-1b-uikit-751-react-193-verify',
          version: '0.0.0',
          private: true,
          type: 'module',
          workspaces: ['packages/*'],
          scripts: {
            dev: 'vite',
            build: 'vite build',
          },
          dependencies: {
            '@example/ui': '*',
            '@gravity-ui/uikit': '7.51.0',
            react: '19.3.0',
            'react-dom': '19.3.0',
          },
          devDependencies: {
            '@types/node': '^22.0.0',
            '@types/react': '^19.1.2',
            '@types/react-dom': '^19.1.2',
            '@vitejs/plugin-react': '^4.4.0',
            truecanvas: '0.7.2',
            typescript: '^5.8.3',
            vite: '^6.3.0',
          },
        },
        null,
        2,
      ),
    );

    fs.writeFileSync(
      path.join(tmpRoot, 'truecanvas.config.json'),
      JSON.stringify(
        {
          appUrl,
          port: tcPort,
          canvasDir: 'canvas',
          components: ['src/**/*.tsx'],
          libraries: ['@example/ui'],
          darkMode: {
            strategy: 'attribute',
            attribute: 'data-theme',
            value: 'dark',
            lightValue: 'light',
          },
        },
        null,
        2,
      ),
    );

    fs.writeFileSync(
      path.join(tmpRoot, 'vite.config.ts'),
      `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { truecanvas } from 'truecanvas/vite';

export default defineConfig(({ command }) => ({
  plugins: [command === 'serve' ? truecanvas() : null, react()].filter(Boolean),
}));
`,
    );

    fs.writeFileSync(
      path.join(tmpRoot, 'tsconfig.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            jsx: 'react-jsx',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ['src', 'canvas', 'packages'],
        },
        null,
        2,
      ),
    );

    fs.writeFileSync(
      path.join(tmpRoot, 'index.html'),
      `<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Verify uikit 7.51.0 + React 19.3</title></head>
  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>
</html>
`,
    );

    fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'src', 'App.tsx'),
      `import { Button } from '@example/ui';
export function App() {
  return <Button view="action" size="m">App Button</Button>;
}
`,
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'src', 'main.tsx'),
      `import '@example/ui/styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@example/ui';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider theme="light">
      <App />
    </ThemeProvider>
  </StrictMode>,
);
`,
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'src', 'GravityCanvasProvider.tsx'),
      `import '@example/ui/styles.css';
import { useEffect, useState, type ReactNode } from 'react';
import { ThemeProvider } from '@example/ui';

export function GravityCanvasProvider({ children, scoped = true }: { children?: ReactNode; scoped?: boolean }) {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  useEffect(() => {
    const sync = () => {
      setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
    };
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);
  return <ThemeProvider theme={theme} scoped={scoped}>{children}</ThemeProvider>;
}
`,
    );

    fs.mkdirSync(path.join(tmpRoot, 'canvas'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'canvas', 'main.canvas.tsx'),
      `import { Canvas, Frame } from 'truecanvas';
import { Button, Card, Text } from '@example/ui';
import { GravityCanvasProvider } from '../src/GravityCanvasProvider';

export default function MainCanvas() {
  return (
    <Canvas>
      <Frame name="Light Frame" x={0} y={0} width={480} theme="light">
        <GravityCanvasProvider scoped>
          <Card view="outlined">
            <Text variant="header-1">Wrapped Gravity UI Light</Text>
            <Button view="action" size="m">Wrapped Action</Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
      <Frame name="Dark Frame" x={520} y={0} width={480} theme="dark">
        <GravityCanvasProvider scoped>
          <Card view="outlined">
            <Text variant="header-1">Wrapped Gravity UI Dark</Text>
            <Button view="action" size="m">Wrapped Action</Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
    </Canvas>
  );
}
`,
    );

    stage = 'npm-install';
    console.log('Installing dependencies (@gravity-ui/uikit@7.51.0, react@19.3.0, truecanvas@0.7.2)...');
    execFileSync('npm', ['install', '--no-audit', '--no-fund'], {
      cwd: tmpRoot,
      stdio: 'inherit',
    });

    installedVersions = {
      react: JSON.parse(fs.readFileSync(path.join(tmpRoot, 'node_modules/react/package.json'), 'utf8')).version,
      reactDom: JSON.parse(fs.readFileSync(path.join(tmpRoot, 'node_modules/react-dom/package.json'), 'utf8')).version,
      uikit: JSON.parse(fs.readFileSync(path.join(tmpRoot, 'node_modules/@gravity-ui/uikit/package.json'), 'utf8')).version,
      truecanvas: JSON.parse(fs.readFileSync(path.join(tmpRoot, 'node_modules/truecanvas/package.json'), 'utf8')).version,
      vite: JSON.parse(fs.readFileSync(path.join(tmpRoot, 'node_modules/vite/package.json'), 'utf8')).version,
    };
    console.log('Installed versions:', installedVersions);

    stage = 'sync-route';
    const core = await import(pathToFileURL(path.join(tmpRoot, 'node_modules/truecanvas/dist/core/index.js')).href);
    const tcConfig = core.loadConfig(tmpRoot);
    core.syncRoute(tcConfig);

    // Resolve browser prerequisites BEFORE spawning servers so failures never leak child processes
    stage = 'browser-prerequisite';
    const sandboxReq = createRequire(path.join(tmpRoot, 'package.json'));
    const { chromium } = sandboxReq('playwright-core');
    const executablePath = resolveChromiumExecutable(chromium);
    if (!executablePath) {
      throw new Error('Could not locate a compatible Chromium executable for playwright-core.');
    }

    stage = 'render-verification';
    let viteProc = null;
    let tcProc = null;
    let browser = null;
    let catalog = null;
    let lightFrame = null;
    let darkFrame = null;
    let error = null;

    try {
      viteProc = spawn(
        path.join(tmpRoot, 'node_modules/.bin/vite'),
        ['--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'],
        { cwd: tmpRoot, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const viteTracker = trackProcessLifecycle(viteProc, 'vite');
      viteProc.stdout.on('data', (d) => (viteLogs += d.toString()));
      viteProc.stderr.on('data', (d) => (viteLogs += d.toString()));

      tcProc = spawn(
        path.join(tmpRoot, 'node_modules/.bin/truecanvas'),
        ['dev', '--no-open', '--no-next', '--port', String(tcPort), '--app', appUrl],
        { cwd: tmpRoot, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const tcTracker = trackProcessLifecycle(tcProc, 'truecanvas');
      tcProc.stdout.on('data', (d) => (tcLogs += d.toString()));
      tcProc.stderr.on('data', (d) => (tcLogs += d.toString()));

      const trackers = [viteTracker, tcTracker];
      await Promise.all([
        waitHttpWithTrackers(appUrl, trackers, 45000),
        waitHttpWithTrackers(`http://127.0.0.1:${tcPort}/api/canvases`, trackers, 45000),
      ]);

      const catalogRes = await fetch(`http://127.0.0.1:${tcPort}/api/components`);
      catalog = await catalogRes.json();
      await new Promise((r) => setTimeout(r, 800));

      browser = await chromium.launch({ headless: true, executablePath });
      lightFrame = await inspectFrame(browser, `${appUrl}/truecanvas/main?frame=Light%20Frame&theme=light`);
      darkFrame = await inspectFrame(browser, `${appUrl}/truecanvas/main?frame=Dark%20Frame&theme=dark`);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      try {
        if (browser) await browser.close();
      } finally {
        if (tcProc) tcProc.kill('SIGTERM');
        if (viteProc) viteProc.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 600));
        try { tcProc?.kill('SIGKILL'); } catch {}
        try { viteProc?.kill('SIGKILL'); } catch {}
      }
    }

    const catalogComponents = Array.isArray(catalog)
      ? catalog
      : Array.isArray(catalog?.components)
        ? catalog.components
        : [];
    const dsLibraryComponents = catalogComponents
      .filter((c) => c.importPath === '@example/ui' || c.source === '@example/ui' || String(c.library ?? '').includes('@example/ui'))
      .map((c) => c.name);

    const frameStyled = (f, expectedTheme) =>
      Boolean(
        f &&
          f.pageErrors.length === 0 &&
          f.hasGRoot &&
          f.gRootClasses.includes(`g-root_theme_${expectedTheme}`) &&
          f.buttonFound &&
          f.buttonClasses.includes('g-button') &&
          f.cssVarBaseBrand &&
          f.buttonBeforeBgColor &&
          f.buttonBeforeBgColor !== 'rgba(0, 0, 0, 0)',
      );

    const passed = !error && frameStyled(lightFrame, 'light') && frameStyled(darkFrame, 'dark');

    const report = {
      schemaVersion: '1.0.0',
      task: 'phase-1b-task-1.1-uikit-7.51.0-react-19.3-truecanvas-0.7.2',
      verifiedAt: new Date().toISOString(),
      nodeVersion: process.version,
      stage,
      installedVersions,
      designSystemPackage: '@example/ui',
      verdict: passed ? 'PASS' : 'FAIL',
      error,
      catalogCount: catalogComponents.length,
      catalogSampleNames: catalogComponents.slice(0, 12).map((c) => c.name),
      dsLibraryComponents,
      frames: {
        light: lightFrame,
        dark: darkFrame,
      },
      logTails: {
        vite: viteLogs.trim().split('\n').slice(-6),
        truecanvas: tcLogs.trim().split('\n').slice(-6),
      },
    };

    writeReport(report);
    console.log('Verdict:', report.verdict);
    if (!passed) {
      process.exitCode = 1;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    writeReport({
      schemaVersion: '1.0.0',
      task: 'phase-1b-task-1.1-uikit-7.51.0-react-19.3-truecanvas-0.7.2',
      verifiedAt: new Date().toISOString(),
      nodeVersion: process.version,
      stage,
      installedVersions,
      designSystemPackage: '@example/ui',
      verdict: 'FAIL',
      error: message,
      catalogCount: 0,
      catalogSampleNames: [],
      dsLibraryComponents: [],
      frames: { light: null, dark: null },
      logTails: {
        vite: viteLogs.trim().split('\n').slice(-6),
        truecanvas: tcLogs.trim().split('\n').slice(-6),
      },
    });
    console.error(`Verification failed at stage "${stage}": ${message}`);
    process.exitCode = 1;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main();
