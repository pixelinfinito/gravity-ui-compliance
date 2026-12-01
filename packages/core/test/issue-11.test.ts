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

      // Non-Gravity heavy package allowed in its conventional entry file, blocked elsewhere
      const [okChart] = await eslint.lintText(
        `import * as echarts from 'echarts';\nexport { echarts };\n`,
        { filePath: path.join(root, 'packages/ui/src/charts.ts') },
      );
      expect(okChart?.messages).toHaveLength(0);

      const [badChartApp] = await eslint.lintText(
        `import * as echarts from 'echarts';\nexport { echarts };\n`,
        { filePath: path.join(root, 'apps/web/src/Chart.tsx') },
      );
      expect(badChartApp?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);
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

  it('8. admits ESLint 10, Stylelint 17+, and TypeScript 7 in peerDependencies', () => {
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
    expect(semver.satisfies('6.0.0', corePkg.peerDependencies.typescript!)).toBe(true);
    expect(semver.satisfies('7.0.2', corePkg.peerDependencies.typescript!)).toBe(true);

    expect(semver.satisfies('10.16.0', tcPkg.peerDependencies.eslint!)).toBe(true);
    expect(semver.satisfies('18.1.0', tcPkg.peerDependencies.stylelint!)).toBe(true);
  });

  it('Rio round-1 regressions: TSImportType, ASCII class whitespace, spreads & TS casts, --boundary-only command scoping, scoped underscore pkgs', async () => {
    // Finding 17: valid scoped packages starting with `_`
    expect(
      validatePolicy(
        makePolicy({
          deniedLibraries: ['@scope/_internal', '@_org/foo'],
          restrictedEntryPoints: [{ entryPoint: '@example/ui/mod', package: '@scope/_pkg' }],
        }),
      ).deniedLibraries,
    ).toEqual([{ package: '@scope/_internal' }, { package: '@_org/foo' }]);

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

      // Finding 5: TSImportType inline import() type reference
      const [tsImportTypeRes] = await eslint.lintText(
        `export type P = import('@gravity-ui/uikit/legacy').Props;\nexport type Ok = import('./other').Ok;\n`,
        { filePath: path.join(root, 'apps/web/src/Types.ts') },
      );
      expect(tsImportTypeRes?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-denied-import-specifiers',
      ]);

      // Finding 6, 7, 16: NBSP is not HTML whitespace; inline JSX spread, nested createElement spread, and `as const` ARE caught
      const [clsRes] = await eslint.lintText(
        [
          `import React from 'react';`,
          `export const V = () => (`,
          `  <div>`,
          `    <span className={'app\\u00a0g-button'} />`,
          `    <span className={'g-cast' as const} />`,
          `    <div {...{ className: 'g-spread' }} />`,
          `    <div {...({ ...{ className: 'g-nested' } } as const)} />`,
          `    {React.createElement('div', { ...{ className: 'g-ce-spread' } })}`,
          `  </div>`,
          `);`,
        ].join('\n'),
        { filePath: path.join(root, 'apps/web/src/Classes.tsx') },
      );
      const unsafeMsgs = (clsRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/no-unsafe-overrides',
      );
      expect(unsafeMsgs).toHaveLength(4);
      expect(unsafeMsgs.map((m) => m.message).join('\n')).not.toContain('g-button');

      // Finding 4: sync-registry rejects --boundary-only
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

  it('Rio round-1 regressions: restricted-entry-points (inline type imports, app relative paths, wildcard precedence, null exports, staged manifests, incomplete prefix, no duplicates, type-only import=require)', async () => {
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
            './editor': './src/editor.ts',
            './blocked-null': null,
            './*': './src/generic/*.ts',
            './features/*': './src/features/*.ts',
          },
        }),
        'packages/ui/src/editor.ts': `export { Editor } from '@gravity-ui/markdown-editor';\n`,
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

      // Findings 1 & 14: inline `{ type ... }` import and re-export are NOT exempted under loading: "route"
      const [inlineImp] = await eslint.lintText(
        `import { type EditorProps } from '@example/ui/editor';\nexport type P = EditorProps;\n`,
        { filePath: path.join(root, 'apps/web/src/InlineType.ts') },
      );
      expect(inlineImp?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      const [inlineReexp] = await eslint.lintText(
        `export { type EditorProps } from './editor';\n`,
        { filePath: path.join(root, 'packages/ui/src/index.ts') },
      );
      expect(inlineReexp?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Finding 12: declaration-level `import type X = require(...)` IS exempted from loading: "route"
      const [typeReq] = await eslint.lintText(
        `import type Ed = require('@example/ui/editor');\nexport type E = Ed;\n`,
        { filePath: path.join(root, 'apps/web/src/TypeReq.ts') },
      );
      expect(typeReq?.messages).toHaveLength(0);

      // Finding 3: app file importing route-only entry via relative path is caught
      const [appRel] = await eslint.lintText(
        `import { Editor } from '../../../packages/ui/src/editor';\nexport { Editor };\n`,
        { filePath: path.join(root, 'apps/web/src/Bypass.ts') },
      );
      expect(appRel?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Finding 8: most-specific wildcard `./features/*` wins over earlier `./*`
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

      // Finding 9: explicit `"./blocked-null": null` does NOT fall through to conventional `src/blocked-null/`
      const [nullBlocked] = await eslint.lintText(
        `import 'blocked-pkg';\n`,
        { filePath: path.join(root, 'packages/ui/src/blocked-null/index.ts') },
      );
      expect(nullBlocked?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/restricted-entry-points',
      ]);

      // Findings 10 & 11: incomplete prefix distinguishes ambiguous reference; overlapping entries don't duplicate
      const [ambiguous] = await eslint.lintText(
        `export const f = (suffix: string) => import('@example/ui/editor' + suffix);\n`,
        { filePath: path.join(root, 'apps/blocked/src/Amb.ts') },
      );
      // Matches `@example/ui/` (confirmed) + `@example/ui/editor` (unanalysable), each ONCE (not 4 times)
      expect(ambiguous?.messages).toHaveLength(2);
      expect(ambiguous?.messages.some((m) => m.message.includes('Unanalysable dynamic'))).toBe(true);

      const [overlap] = await eslint.lintText(
        `export const f = (name: string) => import('@example/ui/editor/' + name);\n`,
        { filePath: path.join(root, 'apps/blocked/src/Overlap.ts') },
      );
      // Exactly 2 reports (one for `@example/ui`, one for `@example/ui/editor`), NOT 4
      expect(overlap?.messages).toHaveLength(2);

      // Finding 2: `check --staged` honors indexed `packages/ui/package.json`, ignoring unstaged edits
      // Index maps `./editor` -> `./src/editor.ts`. Modify working-tree manifest to point to `./src/next-editor.ts` (unstaged!),
      // then stage a harmless change in `packages/ui/src/editor.ts` that imports `@gravity-ui/markdown-editor`.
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
        path.join(root, 'packages/ui/src/editor.ts'),
        `export { Editor } from '@gravity-ui/markdown-editor';\nexport const staged = true;\n`,
      );
      execFileSync('git', ['add', 'packages/ui/src/editor.ts'], { cwd: root, stdio: 'ignore' });

      const ioStaged = createBufferIo();
      const stagedCode = await runCli(
        ['check', '--staged', '--boundary-only', '--policy', policyPath, '--format', 'json', '--no-typecheck'],
        { cwd: root, io: ioStaged.io, skipCompanionDiscovery: true },
      );
      expect(stagedCode).toBe(0);
      expect(JSON.parse(ioStaged.getStdout()).violations).toHaveLength(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
