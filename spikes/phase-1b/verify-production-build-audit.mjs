#!/usr/bin/env node
/**
 * Phase 1b Task 2.4 live production-build isolation verification:
 * Runs real `vite build` and `next build` with generated Truecanvas `routeDir` present on disk,
 * then executes `auditProductionBuild(..., { requireRouteDirOnDisk: true })` against both.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const { auditProductionBuild } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'packages/truecanvas/dist/audit/index.js')).href
);

async function verifyViteBuild() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-real-vite-audit-'));
  try {
    fs.writeFileSync(
      path.join(tmpRoot, 'package.json'),
      JSON.stringify(
        {
          name: 'real-vite-audit-fixture',
          private: true,
          type: 'module',
          scripts: { build: 'vite build' },
          dependencies: { react: '19.3.0', 'react-dom': '19.3.0' },
          devDependencies: {
            '@vitejs/plugin-react': '^4.4.0',
            truecanvas: '0.7.2',
            vite: '^6.3.0',
          },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'truecanvas.config.json'),
      JSON.stringify({ appUrl: 'http://localhost:5173', canvasDir: 'canvas', routeDir: '.truecanvas' }, null, 2),
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'vite.config.ts'),
      `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { truecanvas } from 'truecanvas/vite';

export default defineConfig(({ command }) => ({
  build: { manifest: true },
  plugins: [command === 'serve' ? truecanvas() : null, react()].filter(Boolean),
}));
`,
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'index.html'),
      `<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n`,
    );
    fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'src', 'main.tsx'),
      `import { createRoot } from 'react-dom/client';
createRoot(document.getElementById('root')!).render(<div>Production App</div>);
`,
    );
    fs.mkdirSync(path.join(tmpRoot, 'canvas'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'canvas', 'starter.canvas.tsx'),
      `import { Canvas, Frame } from 'truecanvas';
export default function Starter() { return <Canvas><Frame name="F" x={0} y={0} width={300}><div>Draft</div></Frame></Canvas>; }
`,
    );

    execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: tmpRoot, stdio: 'pipe' });

    // Generate Truecanvas routeDir (.truecanvas) on disk before production build
    const core = await import(pathToFileURL(path.join(tmpRoot, 'node_modules/truecanvas/dist/core/index.js')).href);
    core.syncRoute(core.loadConfig(tmpRoot));

    // Run real `vite build` with `.truecanvas/` present on disk
    execFileSync('npm', ['run', 'build'], { cwd: tmpRoot, stdio: 'pipe' });

    return auditProductionBuild({
      cwd: tmpRoot,
      framework: 'vite',
      routeDir: '.truecanvas',
      requireRouteDirOnDisk: true,
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function verifyNextBuild() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-real-next-audit-'));
  try {
    const auditModuleUrl = pathToFileURL(path.join(REPO_ROOT, 'packages/truecanvas/dist/audit/index.js')).href;
    fs.writeFileSync(
      path.join(tmpRoot, 'package.json'),
      JSON.stringify(
        {
          name: 'real-next-audit-fixture',
          private: true,
          type: 'module',
          scripts: { build: 'next build' },
          dependencies: { next: '^15.3.0', react: '19.3.0', 'react-dom': '19.3.0' },
          devDependencies: {
            '@types/node': '^22.0.0',
            '@types/react': '^19.1.2',
            truecanvas: '0.7.2',
            typescript: '^5.8.3',
          },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'truecanvas.config.json'),
      JSON.stringify({ appUrl: 'http://localhost:3000', canvasDir: 'canvas', routeDir: 'app/truecanvas' }, null, 2),
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'next.config.mjs'),
      `import { withTruecanvasIsolation } from ${JSON.stringify(auditModuleUrl)};
export default withTruecanvasIsolation({ reactStrictMode: true }, { cwd: process.cwd(), routeDir: 'app/truecanvas' });
`,
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'tsconfig.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            lib: ['dom', 'dom.iterable', 'esnext'],
            allowJs: true,
            skipLibCheck: true,
            strict: true,
            noEmit: true,
            esModuleInterop: true,
            module: 'esnext',
            moduleResolution: 'bundler',
            resolveJsonModule: true,
            isolatedModules: true,
            jsx: 'preserve',
            incremental: true,
            plugins: [{ name: 'next' }],
          },
          include: ['next-env.d.ts', 'app/**/*.ts', 'app/**/*.tsx', '.next/types/**/*.ts'],
          exclude: ['node_modules', 'canvas', 'app/truecanvas'],
        },
        null,
        2,
      ),
    );
    fs.mkdirSync(path.join(tmpRoot, 'app'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'app', 'layout.tsx'),
      `import type { ReactNode } from 'react';
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
`,
    );
    fs.writeFileSync(
      path.join(tmpRoot, 'app', 'page.tsx'),
      `export default function HomePage() { return <main>Production Next App</main>; }\n`,
    );
    fs.mkdirSync(path.join(tmpRoot, 'canvas'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'canvas', 'starter.canvas.tsx'),
      `'use client';
import { Canvas, Frame } from 'truecanvas';
export default function Starter() { return <Canvas><Frame name="F" x={0} y={0} width={300}><div>Draft</div></Frame></Canvas>; }
`,
    );

    execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: tmpRoot, stdio: 'pipe' });

    // Generate Truecanvas routeDir (app/truecanvas) on disk before production build
    const core = await import(pathToFileURL(path.join(tmpRoot, 'node_modules/truecanvas/dist/core/index.js')).href);
    core.syncRoute(core.loadConfig(tmpRoot));

    // Run real `next build` with `app/truecanvas` present on disk (isolated & restored by withTruecanvasIsolation)
    execFileSync('npm', ['run', 'build'], { cwd: tmpRoot, stdio: 'pipe' });

    return auditProductionBuild({
      cwd: tmpRoot,
      framework: 'next',
      routeDir: 'app/truecanvas',
      requireRouteDirOnDisk: true,
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function main() {
  console.log('Verifying real Vite production build isolation...');
  const vite = await verifyViteBuild();
  console.log('Vite audit:', JSON.stringify(vite, null, 2));

  console.log('Verifying real Next.js production build isolation...');
  const next = await verifyNextBuild();
  console.log('Next.js audit:', JSON.stringify(next, null, 2));

  const report = {
    schemaVersion: '1.0.0',
    task: 'phase-1b-task-2.4-production-build-isolation',
    verifiedAt: new Date().toISOString(),
    verdict: vite.ok && next.ok ? 'PASS' : 'FAIL',
    vite,
    next,
  };

  const outPath = path.resolve(REPO_ROOT, 'spikes/phase-1b/outputs/production-build-audit.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${outPath} (verdict: ${report.verdict})`);

  if (!vite.ok || !next.ok) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
