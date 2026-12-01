import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { ESLint } from 'eslint';
import semver from 'semver';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { detectForbiddenColorLiterals } from '../src/checks/colors.js';
import { runCli } from '../src/cli/index.js';
import createEslintConfig from '../src/eslint/index.js';
import {
  COLOR_LITERAL_KINDS,
  PolicyValidationError,
  validatePolicy,
} from '../src/policy/index.js';
import { loadRegistry } from '../src/registry/index.js';
import createStylelintConfig from '../src/stylelint/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function makePolicy(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    designSystem: {
      package: '@example/ui',
      path: 'packages/ui',
    },
    gravityAllowlist: {
      '@gravity-ui/uikit': '7.51.1',
    },
    sources: {
      include: ['apps/**/*.{ts,tsx,css,scss}', 'packages/ui/src/**/*.{ts,tsx,css,scss}'],
      exclude: ['**/*.test.ts', '**/*.test.tsx'],
    },
    forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
    forbiddenIntrinsicProps: ['role', 'tabIndex', 'on*'],
    forbiddenClassPrefixes: ['.g-'],
    allowedThemeRoots: ['.g-root_theme_dark'],
    forbiddenColorLiterals: ['hex', 'color'],
    ...overrides,
  };
}

function createBufferIo() {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on('data', (c) => stdoutChunks.push(c.toString('utf8')));
  stderr.on('data', (c) => stderrChunks.push(c.toString('utf8')));
  return {
    io: { stdout, stderr },
    getStdout: () => stdoutChunks.join(''),
    getStderr: () => stderrChunks.join(''),
  };
}

function createFixtureProject(
  policyObj: Record<string, unknown>,
  extraFiles: Record<string, string> = {},
  { initGit = false }: { initGit?: boolean } = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue11-'));

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'issue11-fixture',
        private: true,
        dependencies: {
          '@gravity-ui/uikit': '7.51.1',
          ...(policyObj.gravityAllowlist as Record<string, string>),
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'issue11-fixture', lockfileVersion: 3 }, null, 2),
  );

  // Stub all allowlisted @gravity-ui/* packages
  for (const [pkg, ver] of Object.entries(policyObj.gravityAllowlist as Record<string, string>)) {
    const pkgDir = path.join(root, 'node_modules', ...pkg.split('/'));
    fs.mkdirSync(path.join(pkgDir, 'build', 'esm'), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, 'styles'), { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({
        name: pkg,
        version: ver,
        exports: { '.': { types: './build/esm/index.d.ts', import: './build/esm/index.js' } },
      }),
    );
    fs.writeFileSync(
      path.join(pkgDir, 'build', 'esm', 'index.d.ts'),
      `export declare const Button: any;\n`,
    );
    fs.writeFileSync(
      path.join(pkgDir, 'styles', 'styles.css'),
      `:root { --g-color-text-primary: #111; }\n.g-button { display: inline-flex; }\n`,
    );
  }

  // Wrapper package
  fs.mkdirSync(path.join(root, 'packages/ui/src'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'packages/ui/package.json'),
    JSON.stringify({
      name: '@example/ui',
      version: '0.1.0',
      exports: {
        '.': './src/index.ts',
        './editor': './src/editor/index.ts',
      },
    }),
  );
  fs.writeFileSync(
    path.join(root, 'packages/ui/src/index.ts'),
    `export { Button } from '@gravity-ui/uikit';\n`,
  );

  const policyPath = path.join(root, 'gravity-ui-compliance.policy.json');
  fs.writeFileSync(policyPath, JSON.stringify(policyObj, null, 2));

  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }

  if (initGit) {
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });
  }

  return { root, policyPath };
}

describe('Issue #11: eight adoption gaps', () => {
  it('1. denies import specifiers across sources.include (including design system and excluded tests) and rejects non-bare deniedLibraries', async () => {
    // Reject subpath in deniedLibraries (both string and object forms)
    for (const bad of [
      ['@gravity-ui/uikit/legacy'],
      [{ package: '@gravity-ui/uikit/legacy', reason: 'legacy' }],
      ['lodash/fp'],
      ['./local'],
    ]) {
      let caught: PolicyValidationError | null = null;
      try {
        validatePolicy(makePolicy({ deniedLibraries: bad }));
      } catch (err) {
        caught = err as PolicyValidationError;
      }
      expect(caught).toBeInstanceOf(PolicyValidationError);
      expect(caught?.issues.some((i) => i.code === 'INVALID_PACKAGE_NAME')).toBe(true);
    }

    // Valid bare package names still accepted
    expect(
      validatePolicy(makePolicy({ deniedLibraries: ['antd', { package: '@mui/material' }] }))
        .deniedLibraries,
    ).toEqual([{ package: 'antd' }, { package: '@mui/material', reason: undefined }]);

    const policyObj = makePolicy({
      deniedImportSpecifiers: [
        '@gravity-ui/uikit/legacy',
        { specifier: 'lodash/fp', reason: 'Use standard helpers.' },
      ],
    });

    const { root, policyPath } = createFixtureProject(
      policyObj,
      {
        // Excluded test file importing denied specifier AND containing raw <button> + no-useless-concat
        'apps/web/src/App.test.tsx': [
          `import { Old } from '@gravity-ui/uikit/legacy';`,
          `export const s = 'a' + 'b';`,
          `export const TestView = () => <button>{String(Old)}</button>;`,
          ``,
        ].join('\n'),
        // Design-system file importing subpath below denied specifier + dynamic import(p) + require(p)
        'packages/ui/src/LegacyWrap.ts': [
          `export * from '@gravity-ui/uikit/legacy/Button';`,
          `export function loadDyn(p: string) { return import(p); }`,
          `export function reqDyn(p: string) { return require(p); }`,
          ``,
        ].join('\n'),
        // Clean app file using literal dynamic import of non-denied module
        'apps/web/src/Clean.ts': [
          `export async function loadOk() { return import('./other'); }`,
          ``,
        ].join('\n'),
        // Denied specifier inside node_modules must NOT be scanned
        'apps/web/node_modules/fake/index.ts': `export * from '@gravity-ui/uikit/legacy';\n`,
      },
      { initGit: true },
    );

    try {
      // Full check
      const ioAll = createBufferIo();
      const codeAll = await runCli(
        ['check', '--policy', policyPath, '--format', 'json', '--no-typecheck', '--boundary-only'],
        { cwd: root, io: ioAll.io, skipCompanionDiscovery: true },
      );
      expect(codeAll).toBe(1);
      const reportAll = JSON.parse(ioAll.getStdout()) as {
        violations: Array<{ ruleId: string; file: string; message: string }>;
      };

      const testViolations = reportAll.violations.filter((v) => v.file === 'apps/web/src/App.test.tsx');
      // Only no-denied-import-specifiers runs on excluded test file (not raw <button> or style rules)
      expect(testViolations).toHaveLength(1);
      expect(testViolations[0]?.ruleId).toBe('gravity-compliance/no-denied-import-specifiers');

      const dsViolations = reportAll.violations.filter((v) => v.file === 'packages/ui/src/LegacyWrap.ts');
      expect(dsViolations.filter((v) => v.ruleId === 'gravity-compliance/no-denied-import-specifiers')).toHaveLength(3);
      expect(dsViolations.some((v) => v.message.includes('Unanalysable dynamic import()'))).toBe(true);
      expect(dsViolations.some((v) => v.message.includes('Unanalysable dynamic require()'))).toBe(true);

      expect(reportAll.violations.filter((v) => v.file === 'apps/web/src/Clean.ts')).toHaveLength(0);
      expect(reportAll.violations.some((v) => v.file.includes('node_modules'))).toBe(false);

      // Verify full (non-boundary-only) mode ALSO does NOT run Gravity style/a11y rules on excluded test files
      const policy = validatePolicy(policyObj);
      const { registry } = loadRegistry(root, policy);
      const eslintFull = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: true }),
      });
      const [testRes] = await eslintFull.lintText(
        `import { Old } from '@gravity-ui/uikit/legacy';\nexport const s = 'a' + 'b';\nexport const V = () => <button>{String(Old)}</button>;\n`,
        { filePath: path.join(root, 'apps/web/src/App.test.tsx') },
      );
      expect((testRes?.messages ?? []).map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-denied-import-specifiers',
      ]);

      // Verify --staged catches a newly staged excluded test file importing a denied specifier
      fs.writeFileSync(
        path.join(root, 'apps/web/src/New.test.ts'),
        `import fp from 'lodash/fp';\nexport const x = fp;\n`,
      );
      execFileSync('git', ['add', 'apps/web/src/New.test.ts'], { cwd: root, stdio: 'ignore' });

      const ioStaged = createBufferIo();
      const codeStaged = await runCli(
        ['check', '--staged', '--policy', policyPath, '--format', 'json', '--no-typecheck'],
        { cwd: root, io: ioStaged.io, skipCompanionDiscovery: true },
      );
      expect(codeStaged).toBe(1);
      const reportStaged = JSON.parse(ioStaged.getStdout()) as {
        violations: Array<{ ruleId: string; file: string }>;
      };
      expect(reportStaged.violations).toEqual([
        expect.objectContaining({
          ruleId: 'gravity-compliance/no-denied-import-specifiers',
          file: 'apps/web/src/New.test.ts',
        }),
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('2. enforces loading: "route" on restrictedEntryPoints (dynamic import() and type-only allowed; static/require/barrel blocked)', async () => {
    // Reject invalid loading mode
    expect(() =>
      validatePolicy(
        makePolicy({
          restrictedEntryPoints: [{ entryPoint: '@example/ui/editor', loading: 'eager' }],
        }),
      ),
    ).toThrowError(/must be "route"/);

    // Accept loading: "route" without allowedApps / deniedApps
    const policy = validatePolicy(
      makePolicy({
        restrictedEntryPoints: [
          {
            entryPoint: '@example/ui/editor',
            loading: 'route',
            deniedApps: ['apps/admin/**'],
            reason: 'Keep heavy editor out of initial chunks.',
          },
        ],
      }),
    );

    const { root } = createFixtureProject(makePolicy());
    try {
      const { registry } = loadRegistry(root, policy);
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
      });

      // Static import fails
      const [staticRes] = await eslint.lintText(
        `import { Editor } from '@example/ui/editor';\nexport const Page = () => <Editor />;\n`,
        { filePath: path.join(root, 'apps/web/src/Page.tsx') },
      );
      expect(staticRes?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);
      expect(staticRes?.messages[0]?.message).toContain('"loading": "route"');

      // require() fails
      const [reqRes] = await eslint.lintText(
        `const ed = require('@example/ui/editor');\nexport { ed };\n`,
        { filePath: path.join(root, 'apps/web/src/Req.ts') },
      );
      expect(reqRes?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Dynamic import() in allowed app passes
      const [dynRes] = await eslint.lintText(
        `export const loadEditor = () => import('@example/ui/editor');\n`,
        { filePath: path.join(root, 'apps/web/src/Route.tsx') },
      );
      expect(dynRes?.messages).toHaveLength(0);

      // Type-only import passes
      const [typeRes] = await eslint.lintText(
        `import type { EditorProps } from '@example/ui/editor';\nexport type P = EditorProps;\n`,
        { filePath: path.join(root, 'apps/web/src/Types.ts') },
      );
      expect(typeRes?.messages).toHaveLength(0);

      // Dynamic import() in denied app STILL fails deniedApps
      const [deniedRes] = await eslint.lintText(
        `export const loadEditor = () => import('@example/ui/editor');\n`,
        { filePath: path.join(root, 'apps/admin/src/Route.tsx') },
      );
      expect(deniedRes?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);
      expect(deniedRes?.messages[0]?.message).toContain('not permitted');

      // Static relative barrel re-export inside designSystem.path fails, while export type passes
      const [barrelRes] = await eslint.lintText(
        `export { Editor } from './editor';\n`,
        { filePath: path.join(root, 'packages/ui/src/index.ts') },
      );
      expect(barrelRes?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      const [barrelTypeRes] = await eslint.lintText(
        `export type { EditorProps } from './editor';\n`,
        { filePath: path.join(root, 'packages/ui/src/index.ts') },
      );
      expect(barrelTypeRes?.messages).toHaveLength(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('3. supports "color" in COLOR_LITERAL_KINDS for CSS color() in both Stylelint and ESLint', async () => {
    expect(COLOR_LITERAL_KINDS).toContain('color');
    expect(detectForbiddenColorLiterals('color(display-p3 1 0 0)', ['color'], 'color')).toEqual([
      { kind: 'color', value: 'color(display-p3 1 0 0)' },
    ]);
    expect(detectForbiddenColorLiterals('color(display-p3 1 0 0)', ['hex', 'rgb'], 'color')).toEqual([]);

    const policyObj = makePolicy({ forbiddenColorLiterals: ['color'] });
    const policy = validatePolicy(policyObj);
    const { root } = createFixtureProject(policyObj);
    try {
      const { registry } = loadRegistry(root, policy);

      // Stylelint
      const sl = await stylelint.lint({
        code: `.card { color: color(display-p3 1 0 0); background: #fff; }\n`,
        codeFilename: path.join(root, 'apps/web/src/card.css'),
        config: createStylelintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
        ignoreDisables: true,
      });
      const warnings = sl.results[0]?.warnings ?? [];
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.rule).toBe('gravity-compliance/no-hardcoded-colors');
      expect(warnings[0]?.text).toContain('color(display-p3 1 0 0)');

      // ESLint inline style
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
      });
      const [res] = await eslint.lintText(
        `export const Box = () => <div style={{ color: 'color(display-p3 1 0 0)' }} />;\n`,
        { filePath: path.join(root, 'apps/web/src/Box.tsx') },
      );
      expect(res?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-hardcoded-colors',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('4. enforces forbiddenClassPrefixes on static JSX/createElement className values while respecting allowedThemeRoots and designSystem.path', async () => {
    const policyObj = makePolicy({
      forbiddenClassPrefixes: ['g-'],
      allowedThemeRoots: ['.g-root_theme_dark'],
    });
    const policy = validatePolicy(policyObj);
    const { root } = createFixtureProject(policyObj);
    try {
      const { registry } = loadRegistry(root, policy);
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
      });

      const [badRes] = await eslint.lintText(
        [
          `import React from 'react';`,
          `const cls = 'g-text';`,
          `export const Bad = ({ ok, size }: { ok: boolean; size: string }) => (`,
          `  <div className="g-root_theme_dark">`,
          `    <span className="g-button" />`,
          `    <span className={cls} />`,
          `    <span className={ok ? 'g-icon' : 'app-icon'} />`,
          `    <span className={\`app-box g-card_\${size}\`} />`,
          `    <span className="app-button my-g-button" />`,
          `    {React.createElement('span', { className: 'g-modal' })}`,
          `  </div>`,
          `);`,
        ].join('\n'),
        { filePath: path.join(root, 'apps/web/src/View.tsx') },
      );
      const unsafeMsgs = (badRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/no-unsafe-overrides',
      );
      expect(unsafeMsgs).toHaveLength(5);
      expect(unsafeMsgs.map((m) => m.message).join('\n')).not.toContain('g-root_theme_dark');
      expect(unsafeMsgs.map((m) => m.message).join('\n')).not.toContain('my-g-button');

      // Design system itself is exempt
      const [dsRes] = await eslint.lintText(
        `export const Wrapper = () => <span className="g-button" />;\n`,
        { filePath: path.join(root, 'packages/ui/src/Wrapper.tsx') },
      );
      expect(dsRes?.messages).toHaveLength(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('5. enforces restrictedEntryPoints[n].package so the package can only be imported inside that entry module', async () => {
    const policyObj = makePolicy({
      gravityAllowlist: {
        '@gravity-ui/uikit': '7.51.1',
        '@gravity-ui/markdown-editor': '14.0.0',
      },
      restrictedEntryPoints: [
        {
          entryPoint: '@example/ui/editor',
          package: '@gravity-ui/markdown-editor',
          reason: 'Isolate heavy markdown editor inside the @example/ui/editor entry point.',
        },
        {
          entryPoint: '@example/ui/charts',
          package: 'echarts',
        },
      ],
    });
    const policy = validatePolicy(policyObj);
    const { root } = createFixtureProject(policyObj);
    try {
      const { registry } = loadRegistry(root, policy);
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
      });

      // Allowed inside the entry module directory (packages/ui/src/editor/index.ts & helper)
      const [okEntry] = await eslint.lintText(
        `export { Editor } from '@gravity-ui/markdown-editor';\n`,
        { filePath: path.join(root, 'packages/ui/src/editor/index.ts') },
      );
      expect(okEntry?.messages).toHaveLength(0);

      const [okHelper] = await eslint.lintText(
        `import { useEditor } from '@gravity-ui/markdown-editor/hooks';\nexport { useEditor };\n`,
        { filePath: path.join(root, 'packages/ui/src/editor/Toolbar.tsx') },
      );
      expect(okHelper?.messages).toHaveLength(0);

      // Forbidden in another file inside designSystem.path
      const [badDs] = await eslint.lintText(
        `import { Editor } from '@gravity-ui/markdown-editor';\nexport { Editor };\n`,
        { filePath: path.join(root, 'packages/ui/src/index.ts') },
      );
      expect(badDs?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);
      expect(badDs?.messages[0]?.message).toContain('@gravity-ui/markdown-editor');

      // Non-Gravity heavy package allowed in its mapped entry file, blocked elsewhere
      const noExportsRoot = createFixtureProject(policyObj, {
        'packages/ui/package.json': JSON.stringify({ name: '@example/ui', version: '0.1.0' }),
      }).root;
      try {
        const { registry: regNoExports } = loadRegistry(noExportsRoot, policy);
        const eslintNoExports = new ESLint({
          cwd: noExportsRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy,
            registry: regNoExports,
            cwd: noExportsRoot,
            extendGravityConfig: false,
          }),
        });
        const [okChart] = await eslintNoExports.lintText(
          `import * as echarts from 'echarts';\nexport { echarts };\n`,
          { filePath: path.join(noExportsRoot, 'packages/ui/src/charts.ts') },
        );
        expect(okChart?.messages).toHaveLength(0);

        const [badChartApp] = await eslintNoExports.lintText(
          `import * as echarts from 'echarts';\nexport { echarts };\n`,
          { filePath: path.join(noExportsRoot, 'apps/web/src/Chart.tsx') },
        );
        expect(badChartApp?.messages.map((m) => m.ruleId)).toEqual([
          'gravity-compliance/restricted-entry-points',
        ]);
      } finally {
        fs.rmSync(noExportsRoot, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('6. supports directory accessibilityException.path and designSystem.enforceIntrinsicProps', async () => {
    const policyObj = makePolicy({
      designSystem: {
        package: '@example/ui',
        path: 'packages/ui',
        enforceIntrinsicProps: true,
      },
      accessibilityException: {
        path: 'packages/ui/src/a11y/',
        allowedIntrinsicProps: ['tabIndex', 'onKeyDown'],
      },
    });
    const policy = validatePolicy(policyObj);
    expect(policy.designSystem.enforceIntrinsicProps).toBe(true);
    expect(policy.accessibilityException?.path).toBe('packages/ui/src/a11y');

    const { root } = createFixtureProject(policyObj);
    try {
      const { registry } = loadRegistry(root, policy);
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
      });

      // Inside designSystem.path OUTSIDE a11y directory -> forbidden intrinsic props fail
      const [dsOutside] = await eslint.lintText(
        `export const Bad = () => <div onClick={() => {}} />;\n`,
        { filePath: path.join(root, 'packages/ui/src/Card.tsx') },
      );
      expect(dsOutside?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-forbidden-intrinsic-props',
      ]);

      // Inside a11y directory (including nested file) with allowed props -> passes
      const [a11yAllowed] = await eslint.lintText(
        `export const FocusTrap = () => <div tabIndex={0} onKeyDown={() => {}} />;\n`,
        { filePath: path.join(root, 'packages/ui/src/a11y/nested/FocusTrap.tsx') },
      );
      expect(a11yAllowed?.messages).toHaveLength(0);

      // Inside a11y directory with non-allowed prop -> fails
      const [a11yDisallowed] = await eslint.lintText(
        `export const BadA11y = () => <div role="button" />;\n`,
        { filePath: path.join(root, 'packages/ui/src/a11y/BadA11y.tsx') },
      );
      expect(a11yDisallowed?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-forbidden-intrinsic-props',
      ]);

      // Sibling directory with same prefix (`a11y-extra`) is NOT exempted
      const [siblingDir] = await eslint.lintText(
        `export const Sibling = () => <div tabIndex={0} />;\n`,
        { filePath: path.join(root, 'packages/ui/src/a11y-extra/Sibling.tsx') },
      );
      expect(siblingDir?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-forbidden-intrinsic-props',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('7. supports --boundary-only in CLI and boundary-only in GitHub Action without Gravity stylistic errors', async () => {
    const policyObj = makePolicy();
    const { root, policyPath } = createFixtureProject(policyObj, {
      // Stylistically non-Gravity code (triggers no-useless-concat, rule-empty-line-before,
      // declaration-block-single-line-max-declarations) with ZERO boundary violations
      'apps/web/src/Styled.tsx': [
        `import { Button } from '@example/ui';`,
        `export const label = 'a' + 'b';`,
        `export const View = () => <Button>{label}</Button>;`,
        ``,
      ].join('\n'),
      'apps/web/src/styles.scss': [
        `.a { padding: 4px; margin: 4px; }`,
        `.b { display: block; }`,
        ``,
      ].join('\n'),
    });

    try {
      // Default mode fails on Gravity ESLint & Stylelint stylistic rules
      const ioDefault = createBufferIo();
      const codeDefault = await runCli(
        ['check', '--policy', policyPath, '--format', 'json', '--no-typecheck'],
        { cwd: root, io: ioDefault.io, skipCompanionDiscovery: true },
      );
      expect(codeDefault).toBe(1);
      const defaultReport = JSON.parse(ioDefault.getStdout()) as {
        violations: Array<{ ruleId: string }>;
      };
      const defaultRules = defaultReport.violations.map((v) => v.ruleId);
      expect(defaultRules).toContain('no-useless-concat');
      expect(defaultRules).toContain('declaration-block-single-line-max-declarations');
      expect(defaultRules).toContain('rule-empty-line-before');

      // Boundary-only mode passes cleanly on the exact same files (including .tsx and .scss)
      const ioBoundary = createBufferIo();
      const codeBoundary = await runCli(
        ['check', '--boundary-only', '--policy', policyPath, '--format', 'json', '--no-typecheck'],
        { cwd: root, io: ioBoundary.io, skipCompanionDiscovery: true },
      );
      expect(codeBoundary).toBe(0);
      const boundaryReport = JSON.parse(ioBoundary.getStdout()) as {
        ok: boolean;
        violations: unknown[];
      };
      expect(boundaryReport.ok).toBe(true);
      expect(boundaryReport.violations).toHaveLength(0);

      // Adding real boundary violations IS still caught under --boundary-only
      fs.writeFileSync(
        path.join(root, 'apps/web/src/Broken.tsx'),
        `export const Broken = () => <button type="button" className="g-button">X</button>;\n`,
      );
      const ioBroken = createBufferIo();
      const codeBroken = await runCli(
        ['check', '--boundary-only', '--policy', policyPath, '--format', 'json', '--no-typecheck'],
        { cwd: root, io: ioBroken.io, skipCompanionDiscovery: true },
      );
      expect(codeBroken).toBe(1);
      const brokenReport = JSON.parse(ioBroken.getStdout()) as {
        violations: Array<{ ruleId: string }>;
      };
      const brokenRules = brokenReport.violations.map((v) => v.ruleId);
      expect(brokenRules).toContain('gravity-compliance/no-forbidden-intrinsic-elements');
      expect(brokenRules).toContain('gravity-compliance/no-unsafe-overrides');
      expect(ioBroken.getStderr()).toContain('--boundary-only');

      // Verify --help documents --boundary-only
      const ioHelp = createBufferIo();
      expect(await runCli(['--help'], { cwd: root, io: ioHelp.io, skipCompanionDiscovery: true })).toBe(0);
      expect(ioHelp.getStdout()).toContain('--boundary-only');

      // Verify action.yml and run-gate.sh expose boundary-only
      const actionYml = fs.readFileSync(path.join(REPO_ROOT, 'action.yml'), 'utf8');
      const runGateSh = fs.readFileSync(path.join(REPO_ROOT, '.github/scripts/run-gate.sh'), 'utf8');
      expect(actionYml).toContain('boundary-only:');
      expect(actionYml).toContain('BOUNDARY_ONLY:');
      expect(runGateSh).toContain('--boundary-only');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('8. admits ESLint 10, Stylelint 17+, and TypeScript 5/6 in peerDependencies (aligned with parser)', () => {
    const corePkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'packages/core/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string> };
    const tcPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'packages/truecanvas/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string> };

    expect(semver.satisfies('9.39.5', corePkg.peerDependencies.eslint!)).toBe(true);
    expect(semver.satisfies('10.16.0', corePkg.peerDependencies.eslint!)).toBe(true);

    expect(semver.satisfies('16.18.0', corePkg.peerDependencies.stylelint!)).toBe(true);
    expect(semver.satisfies('17.0.0', corePkg.peerDependencies.stylelint!)).toBe(true);
    expect(semver.satisfies('18.1.0', corePkg.peerDependencies.stylelint!)).toBe(true);

    expect(semver.satisfies('5.9.3', corePkg.peerDependencies.typescript!)).toBe(true);
    expect(semver.satisfies('6.0.3', corePkg.peerDependencies.typescript!)).toBe(true);

    expect(semver.satisfies('10.16.0', tcPkg.peerDependencies.eslint!)).toBe(true);
    expect(semver.satisfies('18.1.0', tcPkg.peerDependencies.stylelint!)).toBe(true);
  });

  it('Rio round-1 & round-2 regressions: TSImportType, ASCII class whitespace, spreads/precedence/inner TS casts, --boundary-only command scoping, scoped pkg names', async () => {
    // Scoped packages starting with `_` or `.` in scope are valid; leading `.` in package portion or path traversal `.`/`..` is rejected
    expect(
      validatePolicy(
        makePolicy({
          deniedLibraries: ['@scope/_internal', '@_org/foo', '@.org/foo'],
          restrictedEntryPoints: [{ entryPoint: '@example/ui/mod', package: '@scope/_pkg' }],
        }),
      ).deniedLibraries,
    ).toEqual([{ package: '@scope/_internal' }, { package: '@_org/foo' }, { package: '@.org/foo' }]);

    for (const invalidPkg of ['@scope/.foo', '@./foo', '@../foo', '.foo', '_foo']) {
      expect(() => validatePolicy(makePolicy({ deniedLibraries: [invalidPkg] }))).toThrowError(
        PolicyValidationError,
      );
    }

    const policyObj = makePolicy({
      deniedImportSpecifiers: ['@gravity-ui/uikit/legacy'],
      forbiddenClassPrefixes: ['g-'],
    });
    const policy = validatePolicy(policyObj);
    const { root, policyPath } = createFixtureProject(policyObj);

    try {
      const { registry } = loadRegistry(root, policy);
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
      });

      // TSImportType inline import() type reference
      const [tsImportTypeRes] = await eslint.lintText(
        `export type P = import('@gravity-ui/uikit/legacy').Props;\nexport type Ok = import('./other').Ok;\n`,
        { filePath: path.join(root, 'apps/web/src/Types.ts') },
      );
      expect(tsImportTypeRes?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-denied-import-specifiers',
      ]);

      // NBSP is not HTML whitespace; inline spreads, inner TS casts (`const` & concat), and last-write-wins precedence
      const [clsRes] = await eslint.lintText(
        [
          `import React from 'react';`,
          `const boundCast = 'g-bound' as const;`,
          `export const V = ({ rest }: { rest: Record<string, unknown> }) => (`,
          `  <div>`,
          `    <span className={'app\\u00a0g-button'} />`,
          `    <span className={'g-cast' as const} />`,
          `    <span className={boundCast} />`,
          `    <span className={('g-' as const) + 'concat'} />`,
          `    <div {...{ className: 'g-spread' }} />`,
          `    <div {...({ ...{ className: 'g-nested' } } as const)} />`,
          `    <div {...{ ...{ className: 'g-overwritten' }, className: 'app' }} />`,
          `    <div {...{ className: 'g-overwritten2' }} className="app" />`,
          `    <div className="g-before-opaque" {...rest} />`,
          `    {React.createElement('div', { ...{ className: 'g-ce-spread' } })}`,
          `    {React.createElement('div', { ...{ className: 'g-ce-overwritten' }, className: 'app' })}`,
          `  </div>`,
          `);`,
        ].join('\n'),
        { filePath: path.join(root, 'apps/web/src/Classes.tsx') },
      );
      const unsafeMsgs = (clsRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/no-unsafe-overrides',
      );
      const joined = unsafeMsgs.map((m) => m.message).join('\n');
      expect(unsafeMsgs).toHaveLength(7);
      expect(joined).toContain('g-cast');
      expect(joined).toContain('g-bound');
      expect(joined).toContain('g-concat');
      expect(joined).toContain('g-spread');
      expect(joined).toContain('g-nested');
      expect(joined).toContain('g-before-opaque');
      expect(joined).toContain('g-ce-spread');
      expect(joined).not.toContain('g-button');
      expect(joined).not.toContain('g-overwritten');
      expect(joined).not.toContain('g-ce-overwritten');

      // sync-registry rejects --boundary-only
      const ioSync = createBufferIo();
      const syncCode = await runCli(
        ['sync-registry', '--boundary-only', '--policy', policyPath, '--format', 'json'],
        { cwd: root, io: ioSync.io, skipCompanionDiscovery: true },
      );
      expect(syncCode).toBe(2);
      expect(JSON.parse(ioSync.getStdout()).violations[0]?.ruleId).toBe(
        'gravity-compliance/invalid-cli-args',
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('Rio round-1 & round-2 regressions: restricted-entry-points (inline type imports, TSImportType, app relative paths, wildcard precedence & non-empty *, null/omitted exports, top-level null exports + unified staged root fallback, nonconventional staged target)', async () => {
    const policyObj = makePolicy({
      gravityAllowlist: {
        '@gravity-ui/uikit': '7.51.1',
        '@gravity-ui/markdown-editor': '14.0.0',
      },
      restrictedEntryPoints: [
        {
          entryPoint: '@example/ui',
          deniedApps: ['apps/blocked/**'],
        },
        {
          entryPoint: '@example/ui/editor',
          loading: 'route',
          package: '@gravity-ui/markdown-editor',
          deniedApps: ['apps/blocked/**'],
        },
        {
          entryPoint: '@example/ui/blocked-null',
          package: 'blocked-pkg',
        },
        {
          entryPoint: '@example/ui/features/special',
          package: 'special-pkg',
        },
        {
          entryPoint: '@example/ui/foo',
          package: 'foo-exact-pkg',
        },
      ],
    });
    const policy = validatePolicy(policyObj);

    const { root, policyPath } = createFixtureProject(
      policyObj,
      {
        'packages/ui/package.json': JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: {
            '.': './src/index.ts',
            './editor': './src/indexed-editor.ts',
            './blocked-null': null,
            './foo*': './src/foo-prefix/*.ts',
            './*': './src/generic/*.ts',
            './features/*': './src/features/*.ts',
          },
        }),
        'packages/ui/src/indexed-editor.ts': `export { Editor } from '@gravity-ui/markdown-editor';\n`,
      },
      { initGit: true },
    );

    try {
      const { registry } = loadRegistry(root, policy);
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
      });

      // Inline `{ type ... }` import and re-export are NOT exempted under loading: "route"
      const [inlineImp] = await eslint.lintText(
        `import { type EditorProps } from '@example/ui/editor';\nexport type P = EditorProps;\n`,
        { filePath: path.join(root, 'apps/web/src/InlineType.ts') },
      );
      expect(inlineImp?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      const [inlineReexp] = await eslint.lintText(
        `export { type EditorProps } from './indexed-editor';\n`,
        { filePath: path.join(root, 'packages/ui/src/index.ts') },
      );
      expect(inlineReexp?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Declaration-level `import type X = require(...)` and `TSImportType` ARE exempted from loading: "route" in allowed app,
      // while `TSImportType` STILL enforces deniedApps & package ownership
      const [typeReq] = await eslint.lintText(
        `import type Ed = require('@example/ui/editor');\nexport type E = Ed;\nexport type P = import('@example/ui/editor').Props;\n`,
        { filePath: path.join(root, 'apps/web/src/TypeReq.ts') },
      );
      expect(typeReq?.messages).toHaveLength(0);

      const [deniedTsImport] = await eslint.lintText(
        `export type P = import('@example/ui/editor').Props;\n`,
        { filePath: path.join(root, 'apps/blocked/src/DeniedType.ts') },
      );
      expect(deniedTsImport?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
        'gravity-compliance/restricted-entry-points',
      ]);

      const [ownedTsImport] = await eslint.lintText(
        `export type M = import('@gravity-ui/markdown-editor').MarkdownEditor;\n`,
        { filePath: path.join(root, 'packages/ui/src/index.ts') },
      );
      expect(ownedTsImport?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // App file importing route-only entry via relative path is caught
      const [appRel] = await eslint.lintText(
        `import { Editor } from '../../../packages/ui/src/indexed-editor';\nexport { Editor };\n`,
        { filePath: path.join(root, 'apps/web/src/Bypass.ts') },
      );
      expect(appRel?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Most-specific wildcard `./features/*` wins over earlier `./*`
      const [okSpecific] = await eslint.lintText(
        `import 'special-pkg';\n`,
        { filePath: path.join(root, 'packages/ui/src/features/special.ts') },
      );
      expect(okSpecific?.messages).toHaveLength(0);

      const [badGeneric] = await eslint.lintText(
        `import 'special-pkg';\n`,
        { filePath: path.join(root, 'packages/ui/src/generic/features/special.ts') },
      );
      expect(badGeneric?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Wildcard `*` requires at least 1 character: `./foo` matches `./*` (generic/foo.ts), NOT `./foo*`
      const [okStarNonEmpty] = await eslint.lintText(
        `import 'foo-exact-pkg';\n`,
        { filePath: path.join(root, 'packages/ui/src/generic/foo.ts') },
      );
      expect(okStarNonEmpty?.messages).toHaveLength(0);

      const [badEmptyStar] = await eslint.lintText(
        `import 'foo-exact-pkg';\n`,
        { filePath: path.join(root, 'packages/ui/src/foo-prefix/.ts') },
      );
      expect(badEmptyStar?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Explicit `"./blocked-null": null` does NOT fall through to conventional `src/blocked-null/`
      const [nullBlocked] = await eslint.lintText(
        `import 'blocked-pkg';\n`,
        { filePath: path.join(root, 'packages/ui/src/blocked-null/index.ts') },
      );
      expect(nullBlocked?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Incomplete prefix distinguishes ambiguous reference; overlapping entries don't duplicate
      const [ambiguous] = await eslint.lintText(
        `export const f = (suffix: string) => import('@example/ui/editor' + suffix);\n`,
        { filePath: path.join(root, 'apps/blocked/src/Amb.ts') },
      );
      expect(ambiguous?.messages).toHaveLength(2);
      expect(ambiguous?.messages.some((m) => m.message.includes('Unanalysable dynamic'))).toBe(true);

      const [overlap] = await eslint.lintText(
        `export const f = (name: string) => import('@example/ui/editor/' + name);\n`,
        { filePath: path.join(root, 'apps/blocked/src/Overlap.ts') },
      );
      expect(overlap?.messages).toHaveLength(2);

      // `check --staged` honors nonconventional indexed target `./src/indexed-editor.ts` even when working tree changes exports
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: {
            '.': './src/index.ts',
            './editor': './src/next-editor.ts',
          },
        }),
      );
      fs.writeFileSync(
        path.join(root, 'packages/ui/src/indexed-editor.ts'),
        `export { Editor } from '@gravity-ui/markdown-editor';\nexport const staged = true;\n`,
      );
      execFileSync('git', ['add', 'packages/ui/src/indexed-editor.ts'], { cwd: root, stdio: 'ignore' });

      const ioStaged = createBufferIo();
      const stagedCode = await runCli(
        ['check', '--staged', '--boundary-only', '--policy', policyPath, '--format', 'json', '--no-typecheck'],
        { cwd: root, io: ioStaged.io, skipCompanionDiscovery: true },
      );
      expect(stagedCode).toBe(0);
      expect(JSON.parse(ioStaged.getStdout()).violations).toHaveLength(0);

      // Authoritative exports omitting root `.` or a non-root subpath `./omitted` blocks ownership (no fallback)
      const rootOmittedPolicyObj = makePolicy({
        restrictedEntryPoints: [
          { entryPoint: '@example/ui', package: 'root-only-pkg' },
          { entryPoint: '@example/ui/omitted', package: 'omitted-pkg' },
        ],
      });
      const rootOmittedPolicy = validatePolicy(rootOmittedPolicyObj);
      const { root: omittedRoot } = createFixtureProject(rootOmittedPolicyObj, {
        'packages/ui/package.json': JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          main: './src/index.ts',
          exports: { './editor': './src/editor.ts' },
        }),
      });
      try {
        const { registry: regOm } = loadRegistry(omittedRoot, rootOmittedPolicy);
        const eslintOm = new ESLint({
          cwd: omittedRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: rootOmittedPolicy,
            registry: regOm,
            cwd: omittedRoot,
            extendGravityConfig: false,
          }),
        });
        const [blockedRoot] = await eslintOm.lintText(
          `import 'root-only-pkg';\n`,
          { filePath: path.join(omittedRoot, 'packages/ui/src/index.ts') },
        );
        expect(blockedRoot?.messages.map((m) => m.ruleId)).toEqual([
          'gravity-compliance/restricted-entry-points',
        ]);
        const [blockedSubpath] = await eslintOm.lintText(
          `import 'omitted-pkg';\n`,
          { filePath: path.join(omittedRoot, 'packages/ui/src/omitted.ts') },
        );
        expect(blockedSubpath?.messages.map((m) => m.ruleId)).toEqual([
          'gravity-compliance/restricted-entry-points',
        ]);
      } finally {
        fs.rmSync(omittedRoot, { recursive: true, force: true });
      }

      // Root export array grants ownership ONLY to the first valid alternative; invalid primitive `exports: false` blocks
      const arrPolicyObj = makePolicy({
        sources: {
          include: ['apps/**/*.{ts,tsx,mts,cts,css,scss}', 'packages/ui/src/**/*.{ts,tsx,mts,cts,css,scss}'],
          exclude: ['**/*.test.ts', '**/*.test.tsx'],
        },
        restrictedEntryPoints: [{ entryPoint: '@example/ui', package: 'arr-pkg' }],
      });
      const arrPolicy = validatePolicy(arrPolicyObj);
      const { root: arrRoot } = createFixtureProject(arrPolicyObj, {
        'packages/ui/package.json': JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: ['./src/public.ts', './src/internal.ts'],
        }),
      });
      try {
        const { registry: regArr } = loadRegistry(arrRoot, arrPolicy);
        const eslintArr = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        const [okFirst] = await eslintArr.lintText(`import 'arr-pkg';\n`, {
          filePath: path.join(arrRoot, 'packages/ui/src/public.ts'),
        });
        expect(okFirst?.messages).toHaveLength(0);
        const [badSecond] = await eslintArr.lintText(`import 'arr-pkg';\n`, {
          filePath: path.join(arrRoot, 'packages/ui/src/internal.ts'),
        });
        expect(badSecond?.messages.map((m) => m.ruleId)).toEqual([
          'gravity-compliance/restricted-entry-points',
        ]);

        // Primitive `exports: false` must NOT fall back to `src/index.ts`
        fs.writeFileSync(
          path.join(arrRoot, 'packages/ui/package.json'),
          JSON.stringify({ name: '@example/ui', version: '0.1.0', exports: false }),
        );
        const eslintFalse = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        const [badFalse] = await eslintFalse.lintText(`import 'arr-pkg';\n`, {
          filePath: path.join(arrRoot, 'packages/ui/src/index.ts'),
        });
        expect(badFalse?.messages.map((m) => m.ruleId)).toEqual([
          'gravity-compliance/restricted-entry-points',
        ]);

        // Array fallback skips invalid targets (including `%2e%2e`, `NODE_MODULES`, and `%6eode_modules`),
        // `null`, and `[]`, and tracks already-matched conditions across array elements so shadowed branches stay blocked.
        fs.writeFileSync(
          path.join(arrRoot, 'packages/ui/package.json'),
          JSON.stringify({
            name: '@example/ui',
            version: '0.1.0',
            exports: [
              '../outside.js',
              './%2e%2e/x.js',
              './NODE_MODULES/x.js',
              './%6eode_modules/x.js',
              null,
              [],
              { import: './src/esm.mts' },
              { import: './src/shadowed.ts', default: './src/cjs.cts' },
              './src/unreachable.ts',
            ],
          }),
        );
        const eslintCondArr = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        expect(
          (await eslintCondArr.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/esm.mts'),
          }))[0]?.messages,
        ).toHaveLength(0);
        expect(
          (await eslintCondArr.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/cjs.cts'),
          }))[0]?.messages,
        ).toHaveLength(0);
        expect(
          (await eslintCondArr.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/shadowed.ts'),
          }))[0]?.messages.map((m) => m.ruleId),
        ).toEqual(['gravity-compliance/restricted-entry-points']);
        expect(
          (await eslintCondArr.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/unreachable.ts'),
          }))[0]?.messages.map((m) => m.ruleId),
        ).toEqual(['gravity-compliance/restricted-entry-points']);

        // Conditional object respects JSON key insertion order: `default` shadows later keys
        fs.writeFileSync(
          path.join(arrRoot, 'packages/ui/package.json'),
          JSON.stringify({
            name: '@example/ui',
            version: '0.1.0',
            exports: { default: './src/first.ts', require: './src/shadowed.ts' },
          }),
        );
        const eslintDefaultOrder = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        expect(
          (await eslintDefaultOrder.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/first.ts'),
          }))[0]?.messages,
        ).toHaveLength(0);
        expect(
          (await eslintDefaultOrder.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/shadowed.ts'),
          }))[0]?.messages.map((m) => m.ruleId),
        ).toEqual(['gravity-compliance/restricted-entry-points']);

        // Exhausted nonempty array of `undefined` falls through enclosing object even from `default`,
        // whereas `[null]` stops the enclosing object, and array-index/mixed keys reject the whole export.
        fs.writeFileSync(
          path.join(arrRoot, 'packages/ui/package.json'),
          JSON.stringify({
            name: '@example/ui',
            version: '0.1.0',
            exports: { default: [{}], import: './src/ok.ts' },
          }),
        );
        const eslintUndefArr = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        expect(
          (await eslintUndefArr.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/ok.ts'),
          }))[0]?.messages,
        ).toHaveLength(0);

        fs.writeFileSync(
          path.join(arrRoot, 'packages/ui/package.json'),
          JSON.stringify({
            name: '@example/ui',
            version: '0.1.0',
            exports: { default: [null], import: './src/ok.ts' },
          }),
        );
        const eslintNullArr = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        expect(
          (await eslintNullArr.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/ok.ts'),
          }))[0]?.messages.map((m) => m.ruleId),
        ).toEqual(['gravity-compliance/restricted-entry-points']);

        fs.writeFileSync(
          path.join(arrRoot, 'packages/ui/package.json'),
          JSON.stringify({
            name: '@example/ui',
            version: '0.1.0',
            exports: [{ '0': './src/a.ts', default: './src/b.ts' }, './src/ok.ts'],
          }),
        );
        const eslintIndexKey = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        for (const deniedFile of ['packages/ui/src/a.ts', 'packages/ui/src/b.ts', 'packages/ui/src/ok.ts']) {
          expect(
            (await eslintIndexKey.lintText(`import 'arr-pkg';\n`, {
              filePath: path.join(arrRoot, deniedFile),
            }))[0]?.messages.map((m) => m.ruleId),
          ).toEqual(['gravity-compliance/restricted-entry-points']);
        }

        // Mixed subpath + non-subpath keys at root of `exports` are rejected with no ownership
        fs.writeFileSync(
          path.join(arrRoot, 'packages/ui/package.json'),
          JSON.stringify({
            name: '@example/ui',
            version: '0.1.0',
            exports: { '.': './src/a.ts', '0': './src/b.ts' },
          }),
        );
        const eslintMixedKeys = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        expect(
          (await eslintMixedKeys.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/a.ts'),
          }))[0]?.messages.map((m) => m.ruleId),
        ).toEqual(['gravity-compliance/restricted-entry-points']);

        // `.jsx` export target maps to `.tsx` and `.d.ts` source equivalents
        fs.writeFileSync(
          path.join(arrRoot, 'packages/ui/package.json'),
          JSON.stringify({
            name: '@example/ui',
            version: '0.1.0',
            exports: { '.': './dist/entry.jsx' },
          }),
        );
        const eslintJsx = new ESLint({
          cwd: arrRoot,
          overrideConfigFile: true,
          overrideConfig: createEslintConfig({
            policy: arrPolicy,
            registry: regArr,
            cwd: arrRoot,
            extendGravityConfig: false,
          }),
        });
        expect(
          (await eslintJsx.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/entry.tsx'),
          }))[0]?.messages,
        ).toHaveLength(0);
        expect(
          (await eslintJsx.lintText(`import 'arr-pkg';\n`, {
            filePath: path.join(arrRoot, 'packages/ui/src/entry.d.ts'),
          }))[0]?.messages,
        ).toHaveLength(0);
      } finally {
        fs.rmSync(arrRoot, { recursive: true, force: true });
      }

      // Top-level `"exports": null` with extensionless `"main": "./src/public"` AND `"main": "./dist/public.js"` (no dist/)
      for (const mainField of ['./src/public', './dist/public.js']) {
        const nullTopPolicyObj = makePolicy({
          restrictedEntryPoints: [{ entryPoint: '@example/ui', package: 'root-main-pkg' }],
        });
        const { root: nullTopRoot, policyPath: nullTopPolicyPath } = createFixtureProject(
          nullTopPolicyObj,
          {
            'packages/ui/package.json': JSON.stringify({
              name: '@example/ui',
              version: '0.1.0',
              exports: null,
              main: mainField,
            }),
            'packages/ui/src/public.ts': `import 'root-main-pkg';\nexport const ok = 1;\n`,
          },
          { initGit: true },
        );
        try {
          const ioFullNullTop = createBufferIo();
          expect(
            await runCli(
              ['check', '--boundary-only', '--policy', nullTopPolicyPath, '--format', 'json', '--no-typecheck'],
              { cwd: nullTopRoot, io: ioFullNullTop.io, skipCompanionDiscovery: true },
            ),
          ).toBe(0);

          fs.writeFileSync(
            path.join(nullTopRoot, 'packages/ui/src/public.ts'),
            `import 'root-main-pkg';\nexport const ok = 2;\n`,
          );
          execFileSync('git', ['add', 'packages/ui/src/public.ts'], { cwd: nullTopRoot, stdio: 'ignore' });
          // Delete the working-tree file AFTER staging to prove staged resolution uses `stagedFiles`, not fs.statSync
          fs.unlinkSync(path.join(nullTopRoot, 'packages/ui/src/public.ts'));

          const ioStagedNullTop = createBufferIo();
          expect(
            await runCli(
              ['check', '--staged', '--boundary-only', '--policy', nullTopPolicyPath, '--format', 'json', '--no-typecheck'],
              { cwd: nullTopRoot, io: ioStagedNullTop.io, skipCompanionDiscovery: true },
            ),
          ).toBe(0);
        } finally {
          fs.rmSync(nullTopRoot, { recursive: true, force: true });
        }
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
