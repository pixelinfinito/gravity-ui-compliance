import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadPolicyFile, runComplianceCheck } from '@pixelinfinito/gravity-ui-compliance';
import { describe, expect, it } from 'vitest';
import {
  GravityCanvasProvider,
  readDocumentTheme,
  TRUECANVAS_DARK_MODE_CONFIG,
  type GravityThemeProviderProps,
} from '../src/provider/index.js';
import {
  assertValidDesignSystemPackage,
  createStarterBundle,
  createStarterBundleFromPolicy,
  writeStarterBundle,
} from '../src/starter/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CORE_PKG_DIR = path.join(REPO_ROOT, 'packages', 'core');
const TRUECANVAS_PKG_DIR = path.join(REPO_ROOT, 'packages', 'truecanvas');

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function createNeutralConsumerRepo(framework: 'vite' | 'next' = 'vite') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-tc-starter-'));

  const bundle = createStarterBundle({
    designSystemPackage: '@example/ui',
    framework,
    routeDir: framework === 'next' ? 'app/truecanvas' : '.truecanvas',
  });

  // Neutral package.json with the generated "canvas" script
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'neutral-starter-consumer',
        private: true,
        type: 'module',
        scripts: {
          ...bundle.packageScripts,
        },
        dependencies: {
          '@gravity-ui/uikit': '7.51.0',
        },
        devDependencies: {
          truecanvas: '0.7.2',
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'neutral-starter-consumer', lockfileVersion: 3 }, null, 2),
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
export interface CardProps { view?: 'outlined' | 'filled'; children?: unknown; }
export declare const Card: (props: CardProps) => unknown;
export interface TextProps { variant?: 'header-1' | 'body-1'; children?: unknown; }
export declare const Text: (props: TextProps) => unknown;
export interface ThemeProviderProps { theme: 'light' | 'dark'; scoped?: boolean; children?: unknown; }
export declare const ThemeProvider: (props: ThemeProviderProps) => unknown;
`,
  );
  fs.writeFileSync(
    path.join(uikitDir, 'styles', 'styles.css'),
    `:root { --g-color-base-background: #fff; --g-color-text-primary: #111; }\n.g-button { display: inline-flex; }\n`,
  );

  // truecanvas@0.7.2 stub with package.json bin entry pointing at JS CLI script
  const tcDir = path.join(root, 'node_modules', 'truecanvas');
  fs.mkdirSync(path.join(tcDir, 'bin'), { recursive: true });
  fs.writeFileSync(
    path.join(tcDir, 'package.json'),
    JSON.stringify({ name: 'truecanvas', version: '0.7.2', bin: { truecanvas: './bin/cli.mjs' } }),
  );
  fs.writeFileSync(
    path.join(tcDir, 'bin', 'cli.mjs'),
    `#!/usr/bin/env node
console.log('[truecanvas-stub] pid=' + process.pid + ' args=' + process.argv.slice(2).join(' '));
const timer = setInterval(() => {}, 10000);
process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
process.on('SIGINT', () => { clearInterval(timer); process.exit(0); });
`,
    { mode: 0o755 },
  );

  // @example/ui wrapper package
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
  fs.writeFileSync(
    path.join(uiSrc, 'index.ts'),
    `export { Button, Card, Text, ThemeProvider } from '@gravity-ui/uikit';\n`,
  );

  // Neutral wrapper-mode policy
  const policyPath = path.join(root, 'gravity-ui-compliance.policy.json');
  fs.writeFileSync(
    policyPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        designSystem: { package: '@example/ui', path: 'packages/ui' },
        gravityAllowlist: { '@gravity-ui/uikit': '7.51.0' },
        sources: {
          include: ['canvas/**/*.canvas.tsx', 'packages/ui/src/**/*.{ts,tsx}'],
        },
        forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
        forbiddenIntrinsicProps: ['on*', 'role', 'tabIndex'],
        forbiddenClassPrefixes: ['.g-'],
        allowedThemeRoots: ['.g-root_theme_dark', '.g-root_theme_light'],
        forbiddenColorLiterals: ['hex', 'rgb', 'rgba', 'hsl', 'hsla', 'named'],
        truecanvas: {
          enabled: true,
          canvasGlobs: ['canvas/**/*.canvas.tsx'],
          routeDir: bundle.truecanvasConfig.routeDir,
        },
      },
      null,
      2,
    ),
  );

  writeStarterBundle(root, bundle);

  return { root, policyPath, bundle };
}

describe('Phase 1b Task 2.3: GravityCanvasProvider and neutral starter bundle', () => {
  it('reads attribute-driven data-theme cleanly and renders defaultTheme on SSR', () => {
    expect(TRUECANVAS_DARK_MODE_CONFIG).toEqual({
      strategy: 'attribute',
      attribute: 'data-theme',
      value: 'dark',
      lightValue: 'light',
    });

    const fakeLight = { getAttribute: (attr: string) => (attr === 'data-theme' ? 'light' : null) };
    const fakeDark = { getAttribute: (attr: string) => (attr === 'data-theme' ? 'dark' : null) };
    const fakeUnset = { getAttribute: () => null };

    expect(readDocumentTheme(fakeLight)).toBe('light');
    expect(readDocumentTheme(fakeDark)).toBe('dark');
    expect(readDocumentTheme(fakeUnset)).toBe('light');
    expect(readDocumentTheme(fakeUnset, { defaultTheme: 'dark' })).toBe('dark');

    const MockThemeProvider = ({ theme, scoped, children }: GravityThemeProviderProps) =>
      React.createElement(
        'div',
        { 'data-mock-theme': theme, 'data-mock-scoped': String(Boolean(scoped)) },
        children,
      );

    // SSR renders defaultTheme cleanly
    const lightHtml = renderToStaticMarkup(
      React.createElement(
        GravityCanvasProvider,
        { ThemeProvider: MockThemeProvider, scoped: true },
        React.createElement('span', null, 'Hello'),
      ),
    );
    expect(lightHtml).toContain('data-mock-theme="light"');
    expect(lightHtml).toContain('data-mock-scoped="true"');

    const darkDefaultHtml = renderToStaticMarkup(
      React.createElement(
        GravityCanvasProvider,
        { ThemeProvider: MockThemeProvider, defaultTheme: 'dark' },
        React.createElement('span', null, 'Dark Default'),
      ),
    );
    expect(darkDefaultHtml).toContain('data-mock-theme="dark"');
    expect(darkDefaultHtml).toContain('data-mock-scoped="false"');
  });

  it('enforces wrapper libraries, path containment, safe policyPath quoting, Next vs Vite layout, and Phase 1 pass', async () => {
    expect(() => assertValidDesignSystemPackage('@gravity-ui/uikit')).toThrow(
      /design-system wrapper package/i,
    );

    // Safe quoting of policyPath with spaces and leading-hyphen paths; reject shell metacharacters
    const spacedBundle = createStarterBundle({
      designSystemPackage: '@example/ui',
      policyPath: 'config files/policy.json',
    });
    expect(spacedBundle.packageScripts.canvas).toBe(
      'gravity-ui-lint watch --with-truecanvas --policy="config files/policy.json"',
    );
    const hyphenBundle = createStarterBundle({
      designSystemPackage: '@example/ui',
      policyPath: '-local.json',
    });
    expect(hyphenBundle.packageScripts.canvas).toBe(
      'gravity-ui-lint watch --with-truecanvas --policy=-local.json',
    );
    expect(() =>
      createStarterBundle({
        designSystemPackage: '@example/ui',
        policyPath: 'bad;rm -rf /',
      }),
    ).toThrow(/metacharacters/i);
    expect(() =>
      createStarterBundle({
        designSystemPackage: '@example/ui',
        policyPath: '%TEMP%/policy.json',
      }),
    ).toThrow(/metacharacters/i);
    expect(() =>
      createStarterBundle({ designSystemPackage: "@example/ui';alert(1)" }),
    ).toThrow(/invalid design-system package/i);
    expect(() =>
      createStarterBundle({ designSystemPackage: '@example/ui/../other' }),
    ).toThrow(/invalid design-system package/i);
    expect(() =>
      createStarterBundle({ designSystemPackage: '@example/ui', routeDir: '.truecanvas\n!secret' }),
    ).toThrow(/newlines/i);
    for (const badPort of [Number.NaN, 0, -1, 65536, 4817.5]) {
      expect(() =>
        createStarterBundle({ designSystemPackage: '@example/ui', port: badPort }),
      ).toThrow(/invalid port/i);
    }
    expect(() =>
      createStarterBundle({ designSystemPackage: '@example/ui', routeDir: 'canvas', canvasDir: 'canvas' }),
    ).toThrow(/must not equal or overlap/i);

    // Reject path traversal in createStarterBundle and writeStarterBundle (inside sandbox parent)
    expect(() =>
      createStarterBundle({ designSystemPackage: '@example/ui', canvasDir: '../outside' }),
    ).toThrow(/escape/i);
    const outerSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-tc-traversal-outer-'));
    const traversalRoot = path.join(outerSandbox, 'project');
    fs.mkdirSync(traversalRoot, { recursive: true });
    try {
      const tampered = {
        ...spacedBundle,
        starterCanvasPath: '../escaped.canvas.tsx',
      };
      expect(() => writeStarterBundle(traversalRoot, tampered)).toThrow(/escapes target directory/i);
      expect(fs.existsSync(path.join(traversalRoot, 'truecanvas.config.json'))).toBe(false);

      // New targetDir under a symlinked parent succeeds
      const realParent = path.join(outerSandbox, 'real-parent');
      const linkParent = path.join(outerSandbox, 'link-parent');
      fs.mkdirSync(realParent, { recursive: true });
      fs.symlinkSync(realParent, linkParent);
      const newProjectUnderLink = path.join(linkParent, 'new-project');
      const writtenNew = writeStarterBundle(newProjectUnderLink, spacedBundle);
      expect(writtenNew).toContain('truecanvas.config.json');
      expect(fs.existsSync(path.join(realParent, 'new-project', 'truecanvas.config.json'))).toBe(true);

      // Dangling symlink destination is rejected before writing any files
      const danglingRoot = path.join(outerSandbox, 'dangling-project');
      fs.mkdirSync(danglingRoot, { recursive: true });
      fs.symlinkSync(
        path.join(outerSandbox, 'nonexistent-outside.json'),
        path.join(danglingRoot, 'truecanvas.config.json'),
      );
      expect(() => writeStarterBundle(danglingRoot, spacedBundle)).toThrow(/dangling symlink/i);
      expect(fs.existsSync(path.join(danglingRoot, 'canvas', 'starter.canvas.tsx'))).toBe(false);

      // .gitignore as directory fails preflight before writing any other starter file
      const dirGitignoreRoot = path.join(outerSandbox, 'dir-gitignore');
      fs.mkdirSync(path.join(dirGitignoreRoot, '.gitignore'), { recursive: true });
      expect(() => writeStarterBundle(dirGitignoreRoot, spacedBundle)).toThrow(/not a regular file/i);
      expect(fs.existsSync(path.join(dirGitignoreRoot, 'truecanvas.config.json'))).toBe(false);
      expect(fs.existsSync(path.join(dirGitignoreRoot, 'canvas', 'starter.canvas.tsx'))).toBe(false);

      // Negated .gitignore rule (even without trailing slash, e.g. !/.truecanvas) causes /.truecanvas/ to be re-appended
      const negatedRoot = path.join(outerSandbox, 'negated-gitignore');
      fs.mkdirSync(negatedRoot, { recursive: true });
      fs.writeFileSync(path.join(negatedRoot, '.gitignore'), '/.truecanvas/\n!/.truecanvas\n');
      const writtenNegated = writeStarterBundle(negatedRoot, spacedBundle);
      expect(writtenNegated).toContain('.gitignore');
      const updatedGitignore = fs.readFileSync(path.join(negatedRoot, '.gitignore'), 'utf8');
      expect(updatedGitignore.trimEnd().endsWith('/.truecanvas/')).toBe(true);

      // Escaped wildcard (!/\*), child-only negation (!/.truecanvas/*), leading-space (! .truecanvas),
      // and literal leading-bang (!!notes) do NOT spuriously rewrite .gitignore
      const preservedRoot = path.join(outerSandbox, 'preserved-gitignore');
      fs.mkdirSync(preservedRoot, { recursive: true });
      const preservedContent = '/.truecanvas/\n!/\\*\n!/.truecanvas/*\n! .truecanvas\n!!notes\n';
      fs.writeFileSync(path.join(preservedRoot, '.gitignore'), preservedContent);
      const writtenPreserved = writeStarterBundle(preservedRoot, spacedBundle);
      expect(writtenPreserved).not.toContain('.gitignore');
      expect(fs.readFileSync(path.join(preservedRoot, '.gitignore'), 'utf8')).toBe(preservedContent);
    } finally {
      fs.rmSync(outerSandbox, { recursive: true, force: true });
    }

    // Next.js starter does NOT duplicate per-frame GravityCanvasProvider
    const nextBundle = createStarterBundle({
      designSystemPackage: '@example/ui',
      framework: 'next',
    });
    expect(nextBundle.starterCanvasContent).not.toContain('GravityCanvasProvider');

    const { root, policyPath, bundle } = createNeutralConsumerRepo('vite');
    try {
      // Policy adapter aligns canvasDir with custom policy.truecanvas.canvasGlobs
      const { policy } = loadPolicyFile(policyPath);
      const customPolicy = {
        ...policy,
        truecanvas: {
          enabled: true,
          canvasGlobs: ['prototypes/**/*.canvas.tsx'],
          routeDir: '.truecanvas',
        },
      };
      const inferred = createStarterBundleFromPolicy(customPolicy);
      expect(inferred.starterCanvasPath).toBe('prototypes/starter.canvas.tsx');
      expect(() =>
        createStarterBundleFromPolicy(customPolicy, { canvasDir: 'wrong-dir' }),
      ).toThrow(/does not match policy\.truecanvas\.canvasGlobs/i);

      expect(() =>
        createStarterBundleFromPolicy(customPolicy, { routeDir: 'other-route' }),
      ).toThrow(/conflicting routeDir/i);

      const cfg = JSON.parse(
        fs.readFileSync(path.join(root, 'truecanvas.config.json'), 'utf8'),
      ) as { libraries: string[]; darkMode: Record<string, string>; routeDir: string };
      expect(cfg.libraries).toEqual(['@example/ui']);
      expect(cfg.darkMode).toEqual(TRUECANVAS_DARK_MODE_CONFIG);
      expect(cfg.routeDir).toBe('.truecanvas');

      const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
      expect(gitignore).toContain('/.truecanvas/');

      const starterCode = fs.readFileSync(path.join(root, bundle.starterCanvasPath), 'utf8');
      expect(starterCode).toContain("from '@example/ui'");
      expect(starterCode).not.toContain('@gravity-ui/');

      const result = await runComplianceCheck({
        cwd: root,
        policyPath,
        mode: 'all',
        typecheck: false,
      });
      expect(result.violations).toEqual([]);
      expect(result.errorCount).toBe(0);
      expect(result.ok).toBe(true);
      // Both packages/ui/src/index.ts and canvas/starter.canvas.tsx were checked
      expect(result.checkedFileCount).toBe(2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('npm run canvas starts both Truecanvas and gravity-ui-lint watch and cleanly terminates descendants on SIGTERM', async () => {
    const { root } = createNeutralConsumerRepo('vite');
    let proc: ReturnType<typeof spawn> | null = null;
    let stubPid: number | null = null;
    try {
      const scopeDir = path.join(root, 'node_modules', '@pixelinfinito');
      const binDir = path.join(root, 'node_modules', '.bin');
      fs.mkdirSync(scopeDir, { recursive: true });
      fs.mkdirSync(binDir, { recursive: true });

      const installedCore = path.join(scopeDir, 'gravity-ui-compliance');
      const installedCompanion = path.join(scopeDir, 'gravity-ui-compliance-truecanvas');
      fs.cpSync(path.join(CORE_PKG_DIR, 'dist'), path.join(installedCore, 'dist'), {
        recursive: true,
      });
      fs.copyFileSync(
        path.join(CORE_PKG_DIR, 'package.json'),
        path.join(installedCore, 'package.json'),
      );
      fs.cpSync(path.join(TRUECANVAS_PKG_DIR, 'dist'), path.join(installedCompanion, 'dist'), {
        recursive: true,
      });
      fs.copyFileSync(
        path.join(TRUECANVAS_PKG_DIR, 'package.json'),
        path.join(installedCompanion, 'package.json'),
      );

      // Symlink runtime dependencies from workspace root (keeping stubbed @gravity-ui/uikit)
      const rootNodeModules = path.join(REPO_ROOT, 'node_modules');
      for (const entry of fs.readdirSync(rootNodeModules)) {
        if (entry === '@pixelinfinito' || entry === '.bin' || entry === '@gravity-ui') continue;
        const dest = path.join(root, 'node_modules', entry);
        if (!fs.existsSync(dest)) {
          fs.symlinkSync(path.join(rootNodeModules, entry), dest);
        }
      }
      const rootGravityDir = path.join(rootNodeModules, '@gravity-ui');
      if (fs.existsSync(rootGravityDir)) {
        for (const sub of fs.readdirSync(rootGravityDir)) {
          if (sub === 'uikit') continue;
          const dest = path.join(root, 'node_modules', '@gravity-ui', sub);
          if (!fs.existsSync(dest)) {
            fs.symlinkSync(path.join(rootGravityDir, sub), dest);
          }
        }
      }

      // Ensure copied CLI binary has executable permissions (like npm install sets)
      const binTarget = path.join(installedCore, 'dist', 'cli', 'bin.js');
      fs.chmodSync(binTarget, 0o755);
      fs.symlinkSync(binTarget, path.join(binDir, 'gravity-ui-lint'));

      proc = spawn('npm', ['run', 'canvas'], {
        cwd: root,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      proc.stdout?.on('data', (d) => (stdout += d.toString()));
      proc.stderr?.on('data', (d) => (stderr += d.toString()));

      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (
          stdout.includes('[truecanvas-stub] pid=') &&
          stdout.includes('[watch] Gravity UI compliance watcher active')
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      expect(stdout, `stderr:\n${stderr}`).toContain('[truecanvas-stub] pid=');
      expect(stdout, `stderr:\n${stderr}`).toContain('args=dev');
      expect(stdout, `stderr:\n${stderr}`).toContain('[watch] Gravity UI compliance watcher active');

      const pidMatch = /\[truecanvas-stub\] pid=(\d+)/.exec(stdout);
      expect(pidMatch).not.toBeNull();
      stubPid = Number(pidMatch![1]);
      expect(isPidAlive(stubPid)).toBe(true);

      // Signal the process group cleanly with SIGTERM and assert BOTH npm and stub exit without SIGKILL
      let exitedCleanly = false;
      const exitPromise = new Promise<void>((resolve) => {
        proc!.once('exit', () => {
          exitedCleanly = true;
          resolve();
        });
      });

      process.kill(-proc.pid!, 'SIGTERM');
      await Promise.race([
        exitPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 4000)),
      ]);

      expect(exitedCleanly).toBe(true);
      const stubDeadline = Date.now() + 2000;
      while (Date.now() < stubDeadline && isPidAlive(stubPid)) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(isPidAlive(stubPid)).toBe(false);
    } finally {
      if (proc && proc.pid && proc.exitCode === null && proc.signalCode === null) {
        try {
          process.kill(-proc.pid, 'SIGKILL');
        } catch {
          try {
            proc.kill('SIGKILL');
          } catch {}
        }
      }
      if (stubPid && isPidAlive(stubPid)) {
        try {
          process.kill(stubPid, 'SIGKILL');
        } catch {}
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
