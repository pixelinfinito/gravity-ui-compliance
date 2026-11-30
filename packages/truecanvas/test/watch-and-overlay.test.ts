import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadPolicyFile, runCli } from '@pixelinfinito/gravity-ui-compliance';
import { describe, expect, it } from 'vitest';
import {
  ComplianceOverlay,
  OVERLAY_DOM_MARKER,
  type OverlayViolation,
} from '../src/overlay/index.js';
import {
  createFastAstLinter,
  startComplianceWatcher,
  type WatchFileResult,
} from '../src/watch/index.js';

function createWatchFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-tc-watch-'));

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'neutral-watch-fixture',
        private: true,
        type: 'module',
        dependencies: { '@gravity-ui/uikit': '7.51.0' },
        devDependencies: { truecanvas: '0.7.2' },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'neutral-watch-fixture', lockfileVersion: 3 }, null, 2),
  );

  // truecanvas@0.7.2 stub
  const tcDir = path.join(root, 'node_modules', 'truecanvas');
  fs.mkdirSync(tcDir, { recursive: true });
  fs.writeFileSync(
    path.join(tcDir, 'package.json'),
    JSON.stringify({ name: 'truecanvas', version: '0.7.2' }),
  );

  // @gravity-ui/uikit stub
  const uikitDir = path.join(root, 'node_modules', '@gravity-ui', 'uikit');
  fs.mkdirSync(path.join(uikitDir, 'build', 'esm'), { recursive: true });
  fs.mkdirSync(path.join(uikitDir, 'styles'), { recursive: true });
  fs.writeFileSync(
    path.join(uikitDir, 'package.json'),
    JSON.stringify({
      name: '@gravity-ui/uikit',
      version: '7.51.0',
      exports: { '.': { types: './build/esm/index.d.ts', import: './build/esm/index.js' } },
    }),
  );
  fs.writeFileSync(
    path.join(uikitDir, 'build', 'esm', 'index.d.ts'),
    `export interface ButtonProps { view?: 'action' | 'normal'; size?: 's' | 'm' | 'l'; children?: unknown; }
export declare const Button: (props: ButtonProps) => unknown;
`,
  );
  fs.writeFileSync(
    path.join(uikitDir, 'styles', 'styles.css'),
    `:root { --g-color-base-background: #fff; }\n.g-button { display: inline-flex; }\n`,
  );

  // @example/ui wrapper
  const uiSrc = path.join(root, 'packages', 'ui', 'src');
  fs.mkdirSync(uiSrc, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'packages', 'ui', 'package.json'),
    JSON.stringify({
      name: '@example/ui',
      version: '0.1.0',
      main: 'src/index.ts',
      dependencies: { '@gravity-ui/uikit': '7.51.0' },
    }),
  );
  fs.writeFileSync(path.join(uiSrc, 'index.ts'), `export { Button } from '@gravity-ui/uikit';\n`);

  // Neutral policy
  const policyPath = path.join(root, 'gravity-ui-compliance.policy.json');
  fs.writeFileSync(
    policyPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        designSystem: { package: '@example/ui', path: 'packages/ui' },
        gravityAllowlist: { '@gravity-ui/uikit': '7.51.0' },
        sources: {
          include: ['apps/**/*.{ts,tsx}', 'canvas/**/*.canvas.tsx'],
        },
        forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
        forbiddenIntrinsicProps: ['on*', 'role', 'tabIndex'],
        forbiddenClassPrefixes: ['.g-'],
        allowedThemeRoots: ['.g-root_theme_dark'],
        forbiddenColorLiterals: ['hex'],
        truecanvas: {
          enabled: true,
          canvasGlobs: ['canvas/**/*.canvas.tsx'],
          routeDir: '.truecanvas',
        },
      },
      null,
      2,
    ),
  );

  // Clean initial canvas and linked app page
  fs.mkdirSync(path.join(root, 'canvas'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'canvas', 'main.canvas.tsx'),
    `import { Button } from '@example/ui';\nexport default function MainCanvas() {\n  return <Button view="action" size="m">OK</Button>;\n}\n`,
  );
  fs.mkdirSync(path.join(root, 'apps', 'web', 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'apps', 'web', 'src', 'Page.tsx'),
    `import { Button } from '@example/ui';\nexport function Page() {\n  return <Button view="normal">Page</Button>;\n}\n`,
  );

  return { root, policyPath };
}

describe('Phase 1b Task 3.1: live watch (<200ms pure-AST fast path) and dev-only overlay', () => {
  it('watches live canvas and linked page edits with <200ms lint latency, loopback CORS, and verified diagnostics file', async () => {
    const { root, policyPath } = createWatchFixture();
    let handle: Awaited<ReturnType<typeof startComplianceWatcher>> | null = null;
    try {
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      stdout.on('data', (c) => stdoutChunks.push(c.toString('utf8')));
      stderr.on('data', (c) => stderrChunks.push(c.toString('utf8')));

      // Reject self-triggering diagnosticsFile inside watched globs
      await expect(
        startComplianceWatcher({
          cwd: root,
          policyPath,
          diagnosticsFile: 'apps/web/src/diagnostics.ts',
        }),
      ).rejects.toThrow(/self-trigger/i);

      // Seed stale diagnostics file before startup to verify it is overwritten immediately when !initialScan
      fs.mkdirSync(path.join(root, '.truecanvas'), { recursive: true });
      fs.writeFileSync(
        path.join(root, '.truecanvas', 'diagnostics.json'),
        JSON.stringify({ stale: true }),
      );

      const results: WatchFileResult[] = [];
      handle = await startComplianceWatcher({
        cwd: root,
        policyPath,
        stdout,
        stderr,
        debounceMs: 15,
        overlayPort: 0,
        diagnosticsFile: '.truecanvas/diagnostics.json',
        onResult: (r) => results.push(r),
      });

      // Stale diagnostics file is initialized cleanly on startup even without initialScan
      const initialDiskDiag = JSON.parse(
        fs.readFileSync(path.join(root, '.truecanvas', 'diagnostics.json'), 'utf8'),
      ) as { schemaVersion?: string; violations?: unknown[] };
      expect(initialDiskDiag.schemaVersion).toBe('1.0.0');
      expect(initialDiskDiag.violations).toEqual([]);

      // Public handle.checkFile rejects paths outside watched scope
      await expect(handle.checkFile(path.join(root, 'package.json'))).rejects.toThrow(
        /outside the watcher's policy scope/i,
      );
      expect(handle.overlayUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      // Untrusted cross-origin request is rejected with 403; loopback origin is allowed
      const evilRes = await fetch(`${handle.overlayUrl}/diagnostics`, {
        headers: { Origin: 'https://evil.example' },
      });
      expect(evilRes.status).toBe(403);
      const localRes = await fetch(`${handle.overlayUrl}/diagnostics`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      expect(localRes.status).toBe(200);
      expect(localRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');

      // 1. Live edit: insert forbidden raw <button> and forbidden onClick prop in .canvas.tsx
      const canvasFile = path.join(root, 'canvas', 'main.canvas.tsx');
      const saveStarted = Date.now();
      fs.writeFileSync(
        canvasFile,
        `export default function MainCanvas() {\n  return <div onClick={() => {}}><button type="button">Raw</button></div>;\n}\n`,
      );

      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !results.some((r) => r.file === 'canvas/main.canvas.tsx')) {
        await new Promise((r) => setTimeout(r, 10));
      }
      const saveToReportMs = Date.now() - saveStarted;

      const canvasRes = results.find((r) => r.file === 'canvas/main.canvas.tsx');
      expect(canvasRes, `stderr: ${stderrChunks.join('')}`).toBeDefined();
      expect(canvasRes!.ok).toBe(false);
      // Pure-AST lint execution budget < 200ms (and end-to-end save-to-report well under 1s)
      expect(canvasRes!.durationMs).toBeLessThan(200);
      expect(saveToReportMs).toBeLessThan(1000);
      expect(
        canvasRes!.violations.some(
          (v) =>
            v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements' &&
            v.replacement?.package === '@example/ui' &&
            v.replacement?.export === 'Button',
        ),
      ).toBe(true);
      expect(
        canvasRes!.violations.some(
          (v) => v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-props',
        ),
      ).toBe(true);

      const terminalOut = stdoutChunks.join('');
      expect(terminalOut).toContain('canvas/main.canvas.tsx');
      expect(terminalOut).toContain('Use "Button" from "@example/ui" instead.');

      // 2. Verify BOTH HTTP snapshot AND on-disk JSON snapshot contain the exact violation
      const httpRes = await fetch(`${handle.overlayUrl}/diagnostics`);
      expect(httpRes.status).toBe(200);
      const snapshot = (await httpRes.json()) as {
        violations: Array<{ ruleId: string; file: string }>;
      };
      expect(
        snapshot.violations.some(
          (v) =>
            v.file === 'canvas/main.canvas.tsx' &&
            v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
        ),
      ).toBe(true);

      const diskSnapshot = JSON.parse(
        fs.readFileSync(path.join(root, '.truecanvas', 'diagnostics.json'), 'utf8'),
      ) as { violations: Array<{ ruleId: string; file: string }> };
      expect(
        diskSnapshot.violations.some(
          (v) =>
            v.file === 'canvas/main.canvas.tsx' &&
            v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
        ),
      ).toBe(true);

      // 3. Live filesystem edit on linked app page (apps/web/src/Page.tsx) delivered through fs.watch
      const pageFile = path.join(root, 'apps', 'web', 'src', 'Page.tsx');
      fs.writeFileSync(
        pageFile,
        `import { Button } from '@gravity-ui/uikit';\nexport function Page() { return <Button>Direct</Button>; }\n`,
      );
      const pageDeadline = Date.now() + 5000;
      while (
        Date.now() < pageDeadline &&
        !results.some((r) => r.file === 'apps/web/src/Page.tsx')
      ) {
        await new Promise((r) => setTimeout(r, 10));
      }
      const pageRes = results.find((r) => r.file === 'apps/web/src/Page.tsx');
      expect(pageRes, `stderr: ${stderrChunks.join('')}`).toBeDefined();
      expect(pageRes!.ok).toBe(false);
      expect(pageRes!.durationMs).toBeLessThan(200);
      expect(
        pageRes!.violations.some(
          (v) =>
            v.ruleId === 'gravity-compliance/no-direct-gravity-import' &&
            v.replacement?.package === '@example/ui' &&
            v.replacement?.export === 'Button',
        ),
      ).toBe(true);
      // Verify getLatestDiagnostics returns detached objects that cannot mutate internal state
      const snapA = handle.getLatestDiagnostics();
      const firstViolation = snapA.violations[0];
      expect(firstViolation).toBeDefined();
      firstViolation!.message = 'MUTATED';
      snapA.files['canvas/main.canvas.tsx']?.violations.splice(0);
      const snapB = handle.getLatestDiagnostics();
      expect(snapB.violations[0]?.message).not.toBe('MUTATED');
      expect(snapB.files['canvas/main.canvas.tsx']?.violations.length).toBeGreaterThan(0);

      // Verify disabled truecanvas policy does not inject canvas/**/*.canvas.tsx into watched scope
      const { policy } = loadPolicyFile(policyPath);
      const disabledLinter = createFastAstLinter({
        cwd: root,
        policy: {
          ...policy,
          sources: { ...policy.sources, include: ['apps/**/*.{ts,tsx}'] },
          truecanvas: { enabled: false, canvasGlobs: ['canvas/**/*.canvas.tsx'], routeDir: '.truecanvas' },
        },
      });
      expect(disabledLinter.isWatchedPath(path.join(root, 'canvas', 'main.canvas.tsx'))).toBe(false);
      expect(disabledLinter.isWatchedPath(path.join(root, 'apps', 'web', 'src', 'Page.tsx'))).toBe(true);
    } finally {
      if (handle) await handle.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects out-of-range --overlay-port and orphaned -- passthrough args in JSON mode', async () => {
    const { root } = createWatchFixture();
    try {
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      stdout.on('data', (c) => stdoutChunks.push(c.toString('utf8')));
      stderr.on('data', (c) => stderrChunks.push(c.toString('utf8')));

      const code = await runCli(['watch', '--format', 'json', '--overlay-port=65536'], {
        cwd: root,
        io: { stdout, stderr },
      });
      expect(code).toBe(2);
      const parsed = JSON.parse(stdoutChunks.join('')) as {
        ok: boolean;
        violations: Array<{ ruleId: string; message: string }>;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.violations[0]?.ruleId).toBe('gravity-compliance/invalid-cli-args');
      expect(parsed.violations[0]?.message).toContain('0-65535');

      // Passthrough args without --with-truecanvas are rejected
      const out2: string[] = [];
      const stdout2 = new PassThrough();
      const stderr2 = new PassThrough();
      stdout2.on('data', (c) => out2.push(c.toString('utf8')));
      const code2 = await runCli(['watch', '--format', 'json', '--', 'dev', '--no-open'], {
        cwd: root,
        io: { stdout: stdout2, stderr: stderr2 },
      });
      expect(code2).toBe(2);
      const parsed2 = JSON.parse(out2.join('')) as {
        ok: boolean;
        violations: Array<{ ruleId: string; message: string }>;
      };
      expect(parsed2.ok).toBe(false);
      expect(parsed2.violations[0]?.message).toContain('--with-truecanvas');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('renders dev-only ComplianceOverlay with exact file filter and malformed-entry guard, and omits it in production', () => {
    const sampleViolations: OverlayViolation[] = [
      {
        ruleId: 'gravity-compliance/no-forbidden-intrinsic-elements',
        file: 'canvas/main.canvas.tsx',
        line: 4,
        column: 10,
        message: 'Forbidden intrinsic element "<button>". Use "Button" from "@example/ui" instead.',
        severity: 'error',
        replacement: { package: '@example/ui', export: 'Button' },
      },
      {
        ruleId: 'gravity-compliance/no-forbidden-intrinsic-props',
        file: 'examples/canvas/main.canvas.tsx',
        line: 4,
        column: 15,
        message: 'Forbidden intrinsic prop "onClick".',
        severity: 'error',
        replacement: null,
      },
    ];

    const hadNodeEnv = Object.prototype.hasOwnProperty.call(process.env, 'NODE_ENV');
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      // Development mode with exact file filter -> excludes examples/canvas/main.canvas.tsx
      process.env.NODE_ENV = 'development';
      const devHtml = renderToStaticMarkup(
        React.createElement(ComplianceOverlay, {
          violations: sampleViolations,
          file: 'canvas/main.canvas.tsx',
        }),
      );
      expect(devHtml).toContain(`${OVERLAY_DOM_MARKER}="true"`);
      expect(devHtml).toContain('1 compliance violation');
      expect(devHtml).toContain('gravity-compliance/no-forbidden-intrinsic-elements');
      expect(devHtml).not.toContain('examples/canvas/main.canvas.tsx');
      expect(devHtml).toContain('use Button from @example/ui');

      // Malformed entries passed at runtime do not crash render
      const malformedHtml = renderToStaticMarkup(
        React.createElement(ComplianceOverlay, {
          violations: [null as unknown as OverlayViolation],
        }),
      );
      expect(malformedHtml).toBe('');

      // Zero violations -> renders nothing
      const emptyHtml = renderToStaticMarkup(
        React.createElement(ComplianceOverlay, { violations: [] }),
      );
      expect(emptyHtml).toBe('');

      // Production mode -> strictly returns null (empty markup) even with violations passed
      process.env.NODE_ENV = 'production';
      const prodHtml = renderToStaticMarkup(
        React.createElement(ComplianceOverlay, { violations: sampleViolations }),
      );
      expect(prodHtml).toBe('');

      // Unset NODE_ENV -> fails closed (returns null) so non-dev environments never render overlay
      delete process.env.NODE_ENV;
      const unsetEnvHtml = renderToStaticMarkup(
        React.createElement(ComplianceOverlay, { violations: sampleViolations }),
      );
      expect(unsetEnvHtml).toBe('');
    } finally {
      if (hadNodeEnv) {
        process.env.NODE_ENV = prevNodeEnv;
      } else {
        delete process.env.NODE_ENV;
      }
    }
  });
});
