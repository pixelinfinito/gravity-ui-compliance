import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { runCli } from '@pixelinfinito/gravity-ui-compliance';
import { describe, expect, it } from 'vitest';
import {
  auditProductionBuild,
  PRODUCTION_BUILD_AUDIT_RULE_ID,
  withTruecanvasIsolation,
} from '../src/audit/index.js';
import { OVERLAY_DOM_MARKER } from '../src/overlay/constants.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function createBufferIo() {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on('data', (chunk) => stdoutChunks.push(chunk.toString('utf8')));
  stderr.on('data', (chunk) => stderrChunks.push(chunk.toString('utf8')));
  return {
    io: { stdout, stderr },
    getStdout: () => stdoutChunks.join(''),
    getStderr: () => stderrChunks.join(''),
  };
}

function createCleanNextFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-audit-next-'));
  // Active local Truecanvas routeDir present on disk
  fs.mkdirSync(path.join(root, 'app', 'truecanvas'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'app', 'truecanvas', 'page.tsx'),
    '/* eslint-disable */\nexport default function GeneratedRoute() { return null; }\n',
  );
  // Clean Next.js .next production output
  fs.mkdirSync(path.join(root, '.next', 'static', 'chunks'), { recursive: true });
  fs.mkdirSync(path.join(root, '.next', 'server', 'app'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.next', 'app-path-routes-manifest.json'),
    JSON.stringify({ '/page': '/', '/dashboard/page': '/dashboard' }, null, 2),
  );
  fs.writeFileSync(
    path.join(root, '.next', 'routes-manifest.json'),
    JSON.stringify({ staticRoutes: [{ page: '/' }, { page: '/dashboard' }] }, null, 2),
  );
  fs.writeFileSync(
    path.join(root, '.next', 'static', 'chunks', 'main-app.js'),
    'console.log("clean production next app mentioning Truecanvas in release notes");\n',
  );
  fs.writeFileSync(
    path.join(root, '.next', 'server', 'app', 'page.js'),
    'export default function HomePage() { return "Home"; }\n',
  );
  return root;
}

function createCleanViteFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-audit-vite-'));
  // Active local Truecanvas routeDir present on disk
  fs.mkdirSync(path.join(root, '.truecanvas'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.truecanvas', 'entry.tsx'),
    '/* eslint-disable */\nexport const generated = true;\n',
  );
  // Clean Vite dist production output
  fs.mkdirSync(path.join(root, 'dist', 'assets'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dist', '.vite'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'dist', 'index.html'),
    '<!doctype html><html><body><div id="root">Truecanvas release notes</div><script type="module" src="/assets/index-abc123.js"></script></body></html>\n',
  );
  fs.writeFileSync(
    path.join(root, 'dist', '.vite', 'manifest.json'),
    JSON.stringify({
      'index.html': {
        file: 'assets/index-abc123.js',
        src: 'index.html',
        isEntry: true,
      },
    }),
  );
  fs.writeFileSync(
    path.join(root, 'dist', 'assets', 'index-abc123.js'),
    'export const mount = () => console.log("clean production vite app");\n',
  );
  return root;
}

describe('Phase 1b Task 2.4: production-build isolation audit (Next.js and Vite)', () => {
  it('passes on clean Next.js and Vite fixtures with generated routeDir present on disk (without prose false positives)', async () => {
    const nextRoot = createCleanNextFixture();
    const viteRoot = createCleanViteFixture();
    try {
      const nextRes = auditProductionBuild({
        cwd: nextRoot,
        framework: 'next',
        routeDir: 'app/truecanvas',
        requireRouteDirOnDisk: true,
      });
      expect(nextRes.ok).toBe(true);
      expect(nextRes.routeDirPresentOnDisk).toBe(true);
      expect(nextRes.inspectedManifests).toContain('.next/app-path-routes-manifest.json');
      expect(nextRes.inspectedBundlesCount).toBeGreaterThanOrEqual(2);
      expect(nextRes.findings).toEqual([]);

      // PWA manifest.json mentioning Truecanvas in app name does NOT false-positive
      fs.writeFileSync(
        path.join(viteRoot, 'dist', 'manifest.json'),
        JSON.stringify({ name: 'Docs mentioning Truecanvas', short_name: 'Docs' }),
      );

      const viteRes = auditProductionBuild({
        cwd: viteRoot,
        framework: 'vite',
        routeDir: '.truecanvas',
        requireRouteDirOnDisk: true,
      });
      expect(viteRes.ok).toBe(true);
      expect(viteRes.routeDirPresentOnDisk).toBe(true);
      expect(viteRes.inspectedManifests).toContain('dist/index.html');
      expect(viteRes.inspectedManifests).toContain('dist/.vite/manifest.json');
      expect(viteRes.totalInspectedFiles).toBe(4);
      expect(viteRes.findings).toEqual([]);

      // Verify CLI `gravity-ui-lint audit-build --format json` and footer flags/count
      const io = createBufferIo();
      const exitCode = await runCli(
        [
          'audit-build',
          '--framework',
          'vite',
          '--route-dir',
          '.truecanvas',
          '--require-routedir',
          '--format',
          'json',
        ],
        { cwd: viteRoot, io: io.io },
      );
      expect(exitCode).toBe(0);
      expect(io.getStderr()).toContain('across 4 files');
      expect(io.getStderr()).toContain('--require-routedir');
      const parsed = JSON.parse(io.getStdout()) as { ok: boolean; command: string; errorCount: number };
      expect(parsed.ok).toBe(true);
      expect(parsed.command).toBe('audit-build');
      expect(parsed.errorCount).toBe(0);

      // Invalid CLI arg emits JSON error envelope in --format json mode
      const errIo = createBufferIo();
      const errCode = await runCli(['audit-build', '--format', 'json', '--framework', 'invalid'], {
        cwd: viteRoot,
        io: errIo.io,
      });
      expect(errCode).toBe(2);
      const errParsed = JSON.parse(errIo.getStdout()) as {
        ok: boolean;
        violations: Array<{ ruleId: string }>;
      };
      expect(errParsed.ok).toBe(false);
      expect(errParsed.violations[0]?.ruleId).toBe('gravity-compliance/invalid-cli-args');
    } finally {
      fs.rmSync(nextRoot, { recursive: true, force: true });
      fs.rmSync(viteRoot, { recursive: true, force: true });
    }
  });

  it('catches leaks in route manifests, middleware.js, custom ./routeDir, .canvas.tsx, and dev overlay', async () => {
    const nextRoot = createCleanNextFixture();
    const viteRoot = createCleanViteFixture();
    try {
      // 1. Next.js leaks /preview via non-canonical --route-dir ./app/preview
      fs.mkdirSync(path.join(nextRoot, 'app', 'preview'), { recursive: true });
      fs.writeFileSync(path.join(nextRoot, 'app', 'preview', 'page.tsx'), 'export default () => null;\n');
      fs.writeFileSync(
        path.join(nextRoot, '.next', 'app-path-routes-manifest.json'),
        JSON.stringify({ '/page': '/', '/preview/page': '/preview' }),
      );
      // 2. Next.js leaks dev overlay marker into .next/server/middleware.js
      fs.writeFileSync(
        path.join(nextRoot, '.next', 'server', 'middleware.js'),
        `export const marker = "${OVERLAY_DOM_MARKER}";\n`,
      );
      const nextRes = auditProductionBuild({
        cwd: nextRoot,
        framework: 'next',
        routeDir: './app/preview',
        requireRouteDirOnDisk: true,
      });
      expect(nextRes.ok).toBe(false);
      expect(nextRes.findings.some((f) => f.category === 'route-manifest' && f.pattern === 'route:/preview')).toBe(true);
      expect(
        nextRes.findings.some(
          (f) =>
            f.category === 'emitted-bundle' &&
            f.file === '.next/server/middleware.js' &&
            f.pattern === OVERLAY_DOM_MARKER,
        ),
      ).toBe(true);

      // 3. Vite leaks minified `from"truecanvas"`, bare `import'truecanvas'`, and whitespace `import ("truecanvas")`
      // in three SEPARATE chunks so each regex pattern is independently verified
      fs.writeFileSync(
        path.join(viteRoot, 'dist', 'assets', 'index-abc123.js'),
        'import{Canvas}from"truecanvas";const src="canvas/starter.canvas.tsx";\n',
      );
      fs.writeFileSync(
        path.join(viteRoot, 'dist', 'assets', 'bare-import.js'),
        "import'truecanvas';\n",
      );
      fs.writeFileSync(
        path.join(viteRoot, 'dist', 'assets', 'dynamic-import.js'),
        'export const load = () => import ("truecanvas");\n',
      );
      // Also verify symlinks inside dist/ fail closed
      fs.symlinkSync(
        path.join(viteRoot, 'dist', 'assets', 'index-abc123.js'),
        path.join(viteRoot, 'dist', 'assets', 'linked-chunk.js'),
      );
      const io = createBufferIo();
      const exitCode = await runCli(
        ['audit-build', '--framework', 'vite', '--route-dir', '.truecanvas', '--format', 'json'],
        { cwd: viteRoot, io: io.io },
      );
      expect(exitCode).toBe(1);
      const parsed = JSON.parse(io.getStdout()) as {
        ok: boolean;
        violations: Array<{ ruleId: string; file: string; message: string }>;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.violations[0]?.ruleId).toBe(PRODUCTION_BUILD_AUDIT_RULE_ID);
      expect(
        parsed.violations.some(
          (v) => v.file === 'dist/assets/index-abc123.js' && v.message.includes('truecanvas'),
        ),
      ).toBe(true);
      expect(
        parsed.violations.some(
          (v) => v.file === 'dist/assets/bare-import.js' && v.message.includes('truecanvas'),
        ),
      ).toBe(true);
      expect(
        parsed.violations.some(
          (v) => v.file === 'dist/assets/dynamic-import.js' && v.message.includes('truecanvas'),
        ),
      ).toBe(true);
      expect(parsed.violations.some((v) => v.message.includes('.canvas.tsx'))).toBe(true);
      expect(
        parsed.violations.some(
          (v) => v.file === 'dist/assets/linked-chunk.js' && /symbolic link/i.test(v.message),
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(nextRoot, { recursive: true, force: true });
      fs.rmSync(viteRoot, { recursive: true, force: true });
    }
  });

  it('catches empty Vite manifests, missing HTML script refs, symlinked walk roots, duplicate HTML findings, and respects buildDir framework detection', () => {
    const viteRoot = createCleanViteFixture();
    const nextRoot = createCleanNextFixture();
    try {
      // 1. Empty `{}` Vite .vite/manifest.json fails invalid-manifest
      fs.writeFileSync(path.join(viteRoot, 'dist', '.vite', 'manifest.json'), '{}');
      const emptyManifestRes = auditProductionBuild({
        cwd: viteRoot,
        framework: 'vite',
        routeDir: '.truecanvas',
      });
      expect(emptyManifestRes.ok).toBe(false);
      expect(
        emptyManifestRes.findings.some(
          (f) => f.category === 'invalid-manifest' && f.file === 'dist/.vite/manifest.json',
        ),
      ).toBe(true);

      // Restore valid manifest, then check missing local <script src> (including unquoted src & stray '/'),
      // while ignoring data-src, commented-out scripts, <textarea> bodies, and other tags' quoted attributes
      fs.writeFileSync(
        path.join(viteRoot, 'dist', '.vite', 'manifest.json'),
        JSON.stringify({ 'index.html': { file: 'assets/index-abc123.js', isEntry: true } }),
      );
      fs.writeFileSync(
        path.join(viteRoot, 'dist', 'index.html'),
        `<!doctype html><html><body><!-- <script src="/assets/commented-out.js"></script> --><textarea/><script src="/assets/textarea-example.js"></script></textarea><div title='<script src="/assets/attr-example.js"></script>' ${OVERLAY_DOM_MARKER}="true"></div><script / data-src="/assets/deferred-only.js" src=/assets/missing-unquoted.js></script></body></html>\n`,
      );
      const htmlRes = auditProductionBuild({
        cwd: viteRoot,
        framework: 'vite',
        routeDir: '.truecanvas',
      });
      expect(htmlRes.ok).toBe(false);
      expect(
        htmlRes.findings.some(
          (f) => f.category === 'missing-bundles' && f.pattern === '/assets/missing-unquoted.js',
        ),
      ).toBe(true);
      expect(htmlRes.findings.some((f) => f.pattern === '/assets/commented-out.js')).toBe(false);
      expect(htmlRes.findings.some((f) => f.pattern === '/assets/textarea-example.js')).toBe(false);
      expect(htmlRes.findings.some((f) => f.pattern === '/assets/attr-example.js')).toBe(false);
      expect(htmlRes.findings.some((f) => f.pattern === '/assets/deferred-only.js')).toBe(false);
      const overlayHtmlFindings = htmlRes.findings.filter(
        (f) => f.file === 'dist/index.html' && f.pattern === OVERLAY_DOM_MARKER,
      );
      expect(overlayHtmlFindings).toHaveLength(1);

      // Dot segments (/assets/./index-abc123.js) and URL-encoded spaces (/assets/my%20app.js) normalize cleanly
      fs.writeFileSync(
        path.join(viteRoot, 'dist', 'assets', 'my app.js'),
        'console.log("encoded");\n',
      );
      fs.writeFileSync(
        path.join(viteRoot, 'dist', 'index.html'),
        '<!doctype html><html><body><script type="module" src="/assets/./index-abc123.js"></script><script type="module" src="/assets/my%20app.js"></script></body></html>\n',
      );
      expect(
        auditProductionBuild({ cwd: viteRoot, framework: 'vite', routeDir: '.truecanvas' }).ok,
      ).toBe(true);

      // Non-root Vite base URL: fails by default (no false pass on stale prefix), passes with explicit base
      // including relative navigation ../docs/assets/index-abc123.js from /docs/index.html
      fs.writeFileSync(
        path.join(viteRoot, 'dist', 'index.html'),
        '<!doctype html><html><body><script type="module" src="/docs/assets/index-abc123.js"></script><script type="module" src="../docs/assets/my%20app.js"></script></body></html>\n',
      );
      const unconfiguredBaseRes = auditProductionBuild({
        cwd: viteRoot,
        framework: 'vite',
        routeDir: '.truecanvas',
      });
      expect(unconfiguredBaseRes.ok).toBe(false);
      expect(
        unconfiguredBaseRes.findings.some(
          (f) => f.category === 'missing-bundles' && f.pattern === '/docs/assets/index-abc123.js',
        ),
      ).toBe(true);
      const explicitBaseRes = auditProductionBuild({
        cwd: viteRoot,
        framework: 'vite',
        routeDir: '.truecanvas',
        base: '/docs/',
      });
      expect(explicitBaseRes.ok).toBe(true);

      // 2. Framework auto-detection honors explicit buildDir (including legacy root manifest.json)
      const dualRoot = createCleanNextFixture();
      try {
        fs.mkdirSync(path.join(dualRoot, 'custom-vite-out', 'assets'), { recursive: true });
        fs.writeFileSync(
          path.join(dualRoot, 'custom-vite-out', 'manifest.json'),
          JSON.stringify({ 'src/main.tsx': { file: 'assets/app.js', isEntry: true } }),
        );
        fs.writeFileSync(
          path.join(dualRoot, 'custom-vite-out', 'assets', 'app.js'),
          'console.log("ok");\n',
        );
        const autoViteRes = auditProductionBuild({
          cwd: dualRoot,
          buildDir: 'custom-vite-out',
          routeDir: '.truecanvas',
        });
        expect(autoViteRes.framework).toBe('vite');
        expect(autoViteRes.ok).toBe(true);
      } finally {
        fs.rmSync(dualRoot, { recursive: true, force: true });
      }

      // 3. Regular file in place of .next/static fails closed (non-directory-root)
      fs.rmSync(path.join(nextRoot, '.next', 'static'), { recursive: true, force: true });
      fs.writeFileSync(path.join(nextRoot, '.next', 'static'), 'not-a-dir');
      const nonDirRootRes = auditProductionBuild({
        cwd: nextRoot,
        framework: 'next',
        routeDir: 'app/truecanvas',
      });
      expect(nonDirRootRes.ok).toBe(false);
      expect(
        nonDirRootRes.findings.some(
          (f) => f.category === 'emitted-path' && f.pattern === 'non-directory-root' && f.file === '.next/static',
        ),
      ).toBe(true);
      fs.unlinkSync(path.join(nextRoot, '.next', 'static'));

      // 4. Symlinked .next/static walk root fails closed
      const externalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-audit-ext-static-'));
      try {
        fs.writeFileSync(path.join(externalDir, 'chunk.js'), 'console.log("ok");\n');
        fs.symlinkSync(externalDir, path.join(nextRoot, '.next', 'static'));
        const symlinkRootRes = auditProductionBuild({
          cwd: nextRoot,
          framework: 'next',
          routeDir: 'app/truecanvas',
        });
        expect(symlinkRootRes.ok).toBe(false);
        expect(
          symlinkRootRes.findings.some(
            (f) => f.category === 'emitted-path' && f.pattern === 'symlink' && f.file === '.next/static',
          ),
        ).toBe(true);
      } finally {
        fs.rmSync(externalDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(viteRoot, { recursive: true, force: true });
      fs.rmSync(nextRoot, { recursive: true, force: true });
    }
  });

  it('fails closed on missing builds/manifests/bundles, truncated JSON, plain-file routeDir, and favicon-only dist', () => {
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-audit-empty-'));
    try {
      // Plain file at routeDir does NOT satisfy requireRouteDirOnDisk
      fs.writeFileSync(path.join(emptyRoot, '.truecanvas'), 'not-a-directory');
      const plainFileRes = auditProductionBuild({
        cwd: emptyRoot,
        framework: 'vite',
        routeDir: '.truecanvas',
        requireRouteDirOnDisk: true,
      });
      expect(plainFileRes.ok).toBe(false);
      expect(plainFileRes.routeDirPresentOnDisk).toBe(false);
      expect(plainFileRes.findings.some((f) => f.category === 'missing-routedir')).toBe(true);

      // Vite dist containing only favicon.ico fails missing-manifest and missing-bundles
      fs.mkdirSync(path.join(emptyRoot, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(emptyRoot, 'dist', 'favicon.ico'), 'icon');
      const faviconRes = auditProductionBuild({
        cwd: emptyRoot,
        framework: 'vite',
        routeDir: '.truecanvas',
      });
      expect(faviconRes.ok).toBe(false);
      expect(faviconRes.findings.some((f) => f.category === 'missing-manifest')).toBe(true);
      expect(faviconRes.findings.some((f) => f.category === 'missing-bundles')).toBe(true);

      // Missing build dir with valid routeDir explicitly reports missing-build
      const missingBuildRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-audit-nobuild-'));
      try {
        fs.mkdirSync(path.join(missingBuildRoot, '.truecanvas'), { recursive: true });
        fs.writeFileSync(path.join(missingBuildRoot, '.truecanvas', 'entry.tsx'), 'export {};\n');
        const missingBuildRes = auditProductionBuild({
          cwd: missingBuildRoot,
          framework: 'vite',
          routeDir: '.truecanvas',
          requireRouteDirOnDisk: true,
        });
        expect(missingBuildRes.ok).toBe(false);
        expect(missingBuildRes.findings.some((f) => f.category === 'missing-build')).toBe(true);
      } finally {
        fs.rmSync(missingBuildRoot, { recursive: true, force: true });
      }

      // Next build with valid manifest + only a static font (no JS/HTML code) fails missing-bundles
      fs.mkdirSync(path.join(emptyRoot, '.next', 'static', 'media'), { recursive: true });
      fs.writeFileSync(path.join(emptyRoot, '.next', 'routes-manifest.json'), '{}');
      fs.writeFileSync(path.join(emptyRoot, '.next', 'static', 'media', 'font.woff2'), 'font');
      const noBundlesRes = auditProductionBuild({
        cwd: emptyRoot,
        framework: 'next',
        routeDir: 'app/truecanvas',
      });
      expect(noBundlesRes.ok).toBe(false);
      expect(noBundlesRes.findings.some((f) => f.category === 'missing-bundles')).toBe(true);

      // JSON null manifest fails invalid-manifest
      fs.writeFileSync(path.join(emptyRoot, '.next', 'routes-manifest.json'), 'null');
      const nullManifestRes = auditProductionBuild({
        cwd: emptyRoot,
        framework: 'next',
        routeDir: 'app/truecanvas',
      });
      expect(nullManifestRes.ok).toBe(false);
      expect(nullManifestRes.findings.some((f) => f.category === 'invalid-manifest')).toBe(true);

      // Truncated/corrupt Next JSON manifest fails invalid-manifest
      fs.writeFileSync(path.join(emptyRoot, '.next', 'routes-manifest.json'), '{truncated');
      const badJsonRes = auditProductionBuild({
        cwd: emptyRoot,
        framework: 'next',
        routeDir: 'app/truecanvas',
      });
      expect(badJsonRes.ok).toBe(false);
      expect(badJsonRes.findings.some((f) => f.category === 'invalid-manifest')).toBe(true);
    } finally {
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  it('withTruecanvasIsolation validates routeDir containment, stashes locally, and restores cleanly on exit', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-next-isolate-'));
    try {
      // Refuses empty, ".", parent-escaping, and protected paths (including via symlink)
      expect(() => withTruecanvasIsolation({}, { cwd: root, routeDir: '' })).toThrow();
      expect(() => withTruecanvasIsolation({}, { cwd: root, routeDir: '.' })).toThrow();
      expect(() => withTruecanvasIsolation({}, { cwd: root, routeDir: '../outside' })).toThrow();
      expect(() => withTruecanvasIsolation({}, { cwd: root, routeDir: '.git' })).toThrow();

      fs.mkdirSync(path.join(root, '.git'), { recursive: true });
      fs.mkdirSync(path.join(root, 'app'), { recursive: true });
      fs.symlinkSync(path.join(root, '.git'), path.join(root, 'app', 'git-alias'));
      expect(() =>
        withTruecanvasIsolation({}, { cwd: root, routeDir: 'app/git-alias' })('phase-production-build'),
      ).toThrow(/symlink|protected/i);
      fs.unlinkSync(path.join(root, 'app', 'git-alias'));

      const routeDir = path.join(root, 'app', 'truecanvas');
      fs.mkdirSync(routeDir, { recursive: true });
      fs.writeFileSync(
        path.join(routeDir, 'page.tsx'),
        'export default function P() { return null; }\n',
      );

      // Execute inside a child process so process.once('exit') restores before cleanup,
      // and verify a second concurrent build process is rejected while stashed
      const auditModuleUrl = pathToFileURL(
        path.join(REPO_ROOT, 'packages', 'truecanvas', 'dist', 'audit', 'index.js'),
      ).href;
      const out = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import fs from 'node:fs';
import { withTruecanvasIsolation } from ${JSON.stringify(auditModuleUrl)};
const fn = withTruecanvasIsolation({ reactStrictMode: true }, { cwd: ${JSON.stringify(root)}, routeDir: 'app/truecanvas' });
fn('phase-development-server');
const devPresent = fs.existsSync(${JSON.stringify(routeDir)});
fn('phase-production-build');
const prodStashed = !fs.existsSync(${JSON.stringify(routeDir)});
// Simulate a second concurrent build process (different active PID) while stashed
let concurrentBlocked = false;
try {
  // Create a second stash call from a child subprocess to test active-owner rejection
  const { execFileSync } = await import('node:child_process');
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', 'import { withTruecanvasIsolation } from ' + JSON.stringify(${JSON.stringify(auditModuleUrl)}) + '; withTruecanvasIsolation({}, { cwd: ' + JSON.stringify(${JSON.stringify(root)}) + ', routeDir: "app/truecanvas" })("phase-production-build");'], { stdio: 'pipe' });
  } catch (err) {
    concurrentBlocked = String(err.stderr || err.message).includes('active production build');
  }
} finally {}
console.log(JSON.stringify({ devPresent, prodStashed, concurrentBlocked }));`,
        ],
        { cwd: root, encoding: 'utf8' },
      );

      expect(JSON.parse(out.trim())).toEqual({
        devPresent: true,
        prodStashed: true,
        concurrentBlocked: true,
      });
      // After child process exits, routeDir is restored on disk and stash container cleaned up
      expect(fs.existsSync(path.join(routeDir, 'page.tsx'))).toBe(true);
      expect(fs.existsSync(path.join(root, '.truecanvas-build-stash'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
