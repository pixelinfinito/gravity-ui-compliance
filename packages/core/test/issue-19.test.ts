import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { runComplianceCheck } from '../src/cli/runner.js';
import { createEslintConfig } from '../src/eslint/index.js';
import { POLICY_JSON_SCHEMA, PolicyValidationError, validatePolicy } from '../src/policy/index.js';
import { loadRegistry } from '../src/registry/index.js';
import { createStylelintConfig } from '../src/stylelint/index.js';

const require = createRequire(import.meta.url);
const Ajv = require('ajv') as new (opts?: Record<string, unknown>) => {
  compile: (schema: Record<string, unknown>) => (data: unknown) => boolean;
};

function compilePolicySchema() {
  const { $schema: _ignored, ...schema } = POLICY_JSON_SCHEMA as Record<string, unknown>;
  const ajv = new Ajv({ strict: false });
  return ajv.compile(schema);
}

function makeRawPolicy(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: { '@gravity-ui/uikit': '8.3.0' },
    sources: { include: ['apps/**/*.{ts,tsx,css,scss}', 'packages/**/*.{ts,tsx,css,scss}'] },
    forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
    forbiddenIntrinsicProps: ['role'],
    noRestyle: { enabled: true, forbiddenProps: ['className', 'style'] },
    forbiddenClassPrefixes: ['.g-'],
    forbiddenCustomPropertyPrefixes: ['--g-'],
    forbiddenCssTypeSelectors: [
      'a',
      'button',
      'details',
      'embed',
      'iframe',
      'input',
      'label',
      'select',
      'textarea',
    ],
    allowedThemeRoots: ['.g-root_theme_dark'],
    forbiddenColorLiterals: [],
    ...overrides,
  };
}

function createFixtureProject(
  rawPolicy: Record<string, unknown>,
  extraFiles: Record<string, string> = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue19-'));
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name: 'issue19-fixture',
      private: true,
      dependencies: { '@gravity-ui/uikit': '8.3.0' },
    }),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3 }),
    'gravity-ui-compliance.policy.json': JSON.stringify(rawPolicy, null, 2),
    'packages/ui/package.json': JSON.stringify({
      name: '@example/ui',
      version: '0.1.0',
      exports: { '.': './src/index.ts' },
    }),
    'packages/ui/src/index.ts': [
      'export interface ButtonProps { view?: string; children?: unknown }',
      'export const Button = (_props: ButtonProps) => null;',
      'export const Card = (_props: { title?: string }) => null;',
      '',
    ].join('\n'),
    ...extraFiles,
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return root;
}

describe('Issue #19: policy schema & validation', () => {
  it('defaults optional fields to empty arrays and stays in sync with POLICY_JSON_SCHEMA', () => {
    const ajvValidate = compilePolicySchema();

    const minimal = makeRawPolicy();
    delete (minimal as Record<string, unknown>).forbiddenCustomPropertyPrefixes;
    delete (minimal as Record<string, unknown>).forbiddenCssTypeSelectors;
    expect(ajvValidate(minimal)).toBe(true);
    const normalizedMin = validatePolicy(minimal);
    expect(normalizedMin.forbiddenCustomPropertyPrefixes).toEqual([]);
    expect(normalizedMin.forbiddenCssTypeSelectors).toEqual([]);

    const configured = makeRawPolicy({
      forbiddenCustomPropertyPrefixes: ['--g-', '--ds_', '--thème-'],
      forbiddenCssTypeSelectors: ['BUTTON', 'input', 'my-widget', 'my-widget_v2'],
    });
    expect(ajvValidate(configured)).toBe(true);
    const normalizedCfg = validatePolicy(configured);
    expect(normalizedCfg.forbiddenCustomPropertyPrefixes).toEqual(['--g-', '--ds_', '--thème-']);
    expect(normalizedCfg.forbiddenCssTypeSelectors).toEqual([
      'button',
      'input',
      'my-widget',
      'my-widget_v2',
    ]);

    // Invalid custom-property prefixes
    for (const badPrefix of ['', 'g-', '--', '--g -', '-g-']) {
      const bad = makeRawPolicy({ forbiddenCustomPropertyPrefixes: [badPrefix] });
      expect(ajvValidate(bad)).toBe(false);
      expect(() => validatePolicy(bad)).toThrow(PolicyValidationError);
    }

    // Invalid CSS type selectors (including universal `*`)
    for (const badTag of ['*', '', '.button', 'button:hover', 'div span', '123', 'a>b']) {
      const bad = makeRawPolicy({ forbiddenCssTypeSelectors: [badTag] });
      expect(ajvValidate(bad)).toBe(false);
      expect(() => validatePolicy(bad)).toThrow(PolicyValidationError);
    }

    // Preserves original input array index even when earlier items are null or empty
    try {
      validatePolicy(
        makeRawPolicy({
          forbiddenCustomPropertyPrefixes: [null, 'g-'],
          forbiddenCssTypeSelectors: ['', '.button'],
        }),
      );
      expect.unreachable('Expected PolicyValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(PolicyValidationError);
      const issues = (err as PolicyValidationError).issues;
      expect(issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: 'forbiddenCustomPropertyPrefixes[0]',
            code: 'INVALID_STRING',
          }),
          expect.objectContaining({
            path: 'forbiddenCustomPropertyPrefixes[1]',
            code: 'INVALID_CUSTOM_PROPERTY_PREFIX',
          }),
          expect.objectContaining({
            path: 'forbiddenCssTypeSelectors[0]',
            code: 'INVALID_STRING',
          }),
          expect.objectContaining({
            path: 'forbiddenCssTypeSelectors[1]',
            code: 'INVALID_CSS_TYPE_SELECTOR',
          }),
        ]),
      );
    }
  });
});

describe('Issue #19.1: forbiddenCustomPropertyPrefixes', () => {
  it('rejects forbidden CSS custom-property declarations outside designSystem.path (even on theme roots) while allowing reads and DS files', async () => {
    const rawPolicy = makeRawPolicy();
    const root = createFixtureProject(rawPolicy);
    try {
      const policy = validatePolicy(rawPolicy);
      const { registry } = loadRegistry(root, policy);
      const stylelintConfig = createStylelintConfig({
        policy,
        registry,
        cwd: root,
        extendGravityConfig: false,
      });

      // Application CSS outside designSystem.path
      const appCss = [
        '.promo { --g-color-base-brand: var(--brand); }',
        ':root { --g-color-base-brand: var(--brand); }',
        '.g-root_theme_dark { --g-color-base-brand: var(--brand); }',
        '[data-theme="dark"] { --g-color-text-primary: var(--fg); }',
        '@property --g-spacing-base { syntax: "<length>"; inherits: true; initial-value: 4px; }',
        '@keyframes hack { to { --g-color-base-brand: var(--brand); } }',
        '.escaped { --\\67 -color-base-brand: var(--brand); }',
        '.interp-bad { --#{$name}: 1px; --g#{$rest}: 2px; #{$prefix}color: red; -#{$other}: 3px; }',
        // Allowed rules: reads, app-owned custom props, layout composition, unrelated interpolations
        '.action-bar { display: flex; justify-content: flex-end; padding-block: 0.75rem; color: var(--g-color-text-primary); border-#{$side}: 1px; }',
        '.app-theme { --brand: var(--g-color-base-brand); --app-#{$size}: 1rem; }',
      ].join('\n');

      const appRes = await stylelint.lint({
        code: appCss,
        codeFilename: path.join(root, 'apps/app/src/App.scss'),
        config: stylelintConfig,
        ignoreDisables: true,
      });
      const overrideWarnings = (appRes.results[0]?.warnings ?? []).filter(
        (w) => w.rule === 'gravity-compliance/no-unsafe-overrides',
      );
      expect(overrideWarnings).toHaveLength(11);
      expect(overrideWarnings.some((w) => w.text.includes('--brand'))).toBe(false);
      expect(overrideWarnings.some((w) => w.text.includes('--app-'))).toBe(false);
      expect(overrideWarnings.some((w) => w.text.includes('border-'))).toBe(false);

      // Inside designSystem.path: custom-property declarations are allowed
      const dsRes = await stylelint.lint({
        code: [
          ':root { --g-color-base-brand: var(--brand); }',
          '.theme { --g-color-text-primary: var(--fg); }',
        ].join('\n'),
        codeFilename: path.join(root, 'packages/ui/src/theme.css'),
        config: stylelintConfig,
        ignoreDisables: true,
      });
      const dsWarnings = (dsRes.results[0]?.warnings ?? []).filter(
        (w) => w.rule === 'gravity-compliance/no-unsafe-overrides',
      );
      expect(dsWarnings).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects forbidden inline JSX/factory style custom-property keys and unanalysable computed keys outside designSystem.path, while allowing layoutVar and var() reads', async () => {
    const rawPolicy = makeRawPolicy();
    const root = createFixtureProject(rawPolicy);
    try {
      const policy = validatePolicy(rawPolicy);
      const { registry } = loadRegistry(root, policy);
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({
          policy,
          registry,
          cwd: root,
          extendGravityConfig: false,
        }),
      });

      const appFile = path.join(root, 'apps/app/src/View.tsx');
      const [badRes] = await eslint.lintText(
        [
          "import React, { createElement, cloneElement } from 'react';",
          "const dynConstKey = '--g-color-base-brand';",
          'export function View({ prop, name, value, layoutVar, cond }: any) {',
          '  return (',
          '    <div>',
          "      <div style={{ '--g-color-base-brand': 'var(--brand)' } as React.CSSProperties} />",
          "      <div style={{ ['--g-color-text-primary']: 'var(--fg)' } as React.CSSProperties} />",
          '      <div style={{ [dynConstKey]: value } as React.CSSProperties} />',
          '      <div style={{ [prop]: value } as React.CSSProperties} />',
          '      <div style={{ [`--g-${name}`]: value } as React.CSSProperties} />',
          "      <div style={{ ...{ '--g-spacing-1': '4px' } } as React.CSSProperties} />",
          "      <div style={cond ? ({ '--g-radius': '2px' } as React.CSSProperties) : layoutVar} />",
          "      <div {...(cond && { style: { '--g-cond-spread': '1px' } as React.CSSProperties })} />",
          "      {createElement('div', { style: { '--g-color-base-brand': 'var(--brand)' } })}",
          "      {cloneElement(<div />, { style: { '--g-color-base-brand': 'var(--brand)' } })}",
          '    </div>',
          '  );',
          '}',
          '',
        ].join('\n'),
        { filePath: appFile },
      );
      const badOverrides = (badRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/no-unsafe-overrides',
      );
      expect(badOverrides).toHaveLength(10);
      expect(badOverrides.filter((m) => /Unanalysable computed key/.test(m.message))).toHaveLength(2);

      // Allowed patterns outside designSystem.path (including later unconditional safe style overriding a conditional spread)
      const [okRes] = await eslint.lintText(
        [
          "import { Button } from '@example/ui';",
          'export function Layout({ layoutVar, active }: { layoutVar: React.CSSProperties; active?: boolean }) {',
          '  return (',
          "    <section style={{ display: 'flex', gap: '1rem' }}>",
          '      <div style={layoutVar} />',
          "      <div style={{ ...layoutVar, gap: '0.5rem' }} />",
          "      <div style={{ color: 'var(--g-color-text-primary)', '--app-gap': '1rem' } as React.CSSProperties} />",
          "      <div {...(active && { style: { '--g-color': 'red' } as React.CSSProperties })} style={{ display: 'flex' }} />",
          '      <Button />',
          '    </section>',
          '  );',
          '}',
          '',
        ].join('\n'),
        { filePath: appFile },
      );
      const okOverrides = (okRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/no-unsafe-overrides',
      );
      expect(okOverrides).toEqual([]);

      // Exempt inside designSystem.path
      const [dsRes] = await eslint.lintText(
        [
          'export function Theme({ prop, value }: any) {',
          "  return <div style={{ '--g-color-base-brand': 'var(--brand)', [prop]: value } as any} />;",
          '}',
          '',
        ].join('\n'),
        { filePath: path.join(root, 'packages/ui/src/Theme.tsx') },
      );
      const dsOverrides = (dsRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/no-unsafe-overrides',
      );
      expect(dsOverrides).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Issue #19.2: forbiddenCssTypeSelectors', () => {
  it('rejects forbidden HTML type selectors (including inside :is/:where/:has/:not/:nth-child(of ...)) while allowing * and non-selector pseudos', async () => {
    const rawPolicy = makeRawPolicy();
    const root = createFixtureProject(rawPolicy);
    try {
      const policy = validatePolicy(rawPolicy);
      const { registry } = loadRegistry(root, policy);
      const stylelintConfig = createStylelintConfig({
        policy,
        registry,
        cwd: root,
        extendGravityConfig: false,
      });

      const appCss = [
        '.toolbar button { padding: 4px; }',
        '.toolbar :is(button, input) { margin: 0; }',
        '.toolbar :where(a, select) { outline: none; }',
        '.toolbar :has(> textarea) { border: 0; }',
        '.toolbar :not(label) { display: block; }',
        '.list :nth-child(2n of .item, details) { gap: 4px; }',
        '.upper BUTTON { font-weight: 700; }',
        '.escaped b\\75 tton { opacity: 0.5; }',
        '.nested { & > iframe { width: 100%; } }',
        'video::cue(a) { color: inherit; }',
        '@scope (button) to (input) { :scope { padding: 0; } }',
        '.button button { margin: 0; }',
        // Legitimate layout & non-selector functional pseudos that MUST pass
        '.stack > * { min-width: 0; }',
        '.action-bar { display: flex; justify-content: flex-end; padding-block: 0.75rem; }',
        '.button, [data-button], #button { display: inline-flex; }',
        '.i18n:lang(a) { direction: ltr; }',
        '.host::part(button) { display: block; }',
        '.grid > div:nth-child(2n+1) { min-width: 0; }',
        '@keyframes fade { from { opacity: 0; } to { opacity: 1; } }',
      ].join('\n');

      const res = await stylelint.lint({
        code: appCss,
        codeFilename: path.join(root, 'apps/app/src/Layout.scss'),
        config: stylelintConfig,
        ignoreDisables: true,
      });
      const warnings = (res.results[0]?.warnings ?? []).filter(
        (w) => w.rule === 'gravity-compliance/no-unsafe-overrides',
      );
      // 11 original + ::cue(a) + @scope (button) + @scope to (input) + `.button button` = 15
      expect(warnings).toHaveLength(15);
      expect(warnings.some((w) => w.text.includes('*'))).toBe(false);
      expect(warnings.some((w) => w.text.includes('div'))).toBe(false);
      // `.button button` warning points to the `button` tag at column 9, not `.button` at column 1/2
      const dotButtonWarning = warnings.find((w) => w.line === 12);
      expect(dotButtonWarning?.column).toBe(9);

      // Exempt inside designSystem.path
      const dsRes = await stylelint.lint({
        code: '.wrapper button, .wrapper :is(input, a) { margin: 0; }\n',
        codeFilename: path.join(root, 'packages/ui/src/Button.css'),
        config: stylelintConfig,
        ignoreDisables: true,
      });
      const dsWarnings = (dsRes.results[0]?.warnings ?? []).filter(
        (w) => w.rule === 'gravity-compliance/no-unsafe-overrides',
      );
      expect(dsWarnings).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Issue #19.3: no-restyle covers React.cloneElement and intrinsic <style>', () => {
  it('rejects React.cloneElement / cloneElement restyling of DS components and intrinsic <style> elements outside designSystem.path', async () => {
    const rawPolicy = makeRawPolicy();
    const root = createFixtureProject(rawPolicy);
    try {
      const policy = validatePolicy(rawPolicy);
      const { registry } = loadRegistry(root, policy);
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({
          policy,
          registry,
          cwd: root,
          extendGravityConfig: false,
        }),
      });

      const appFile = path.join(root, 'apps/app/src/Bypass.tsx');
      const [badRes] = await eslint.lintText(
        [
          "import React, { cloneElement, cloneElement as ce, createElement } from 'react';",
          "import * as UI from '@example/ui';",
          "import { Button } from '@example/ui';",
          'export function Bypass({ extra, keyName, cond }: any) {',
          '  const btnEl = <Button />;',
          '  const ceBtn = createElement(Button, null);',
          "  const styleTag = 'style';",
          "  const StyleAlias = 'style' as const;",
          '  return (',
          '    <div>',
          "      {React.cloneElement(<Button />, { className: 'override' })}",
          "      {React!.cloneElement(<Button />, { className: 'wrapped-receiver' })}",
          "      {cloneElement(createElement(UI['Button']), { className: 'computed-ns' })}",
          "      {cloneElement(<Button />, { style: { display: 'block' } })}",
          '      {ce(<Button />, { ...extra })}',
          '      {React.cloneElement(<Button />, extra)}',
          "      {cloneElement(<Button />, { [keyName]: 'x' })}",
          "      {cloneElement(btnEl, { className: 'via-const' })}",
          "      {cloneElement(ceBtn, { className: 'via-createElement' })}",
          "      {cloneElement(cloneElement(<Button />, { view: 'action' }), { className: 'nested' })}",
          "      {cloneElement(cond ? <Button /> : <div />, { className: 'branch' })}",
          "      <style>{'.g-button { color: red; }'}</style>",
          "      <StyleAlias>{'.g-button { color: red; }'}</StyleAlias>",
          "      <style dangerouslySetInnerHTML={{ __html: '.g-button {}' }} />",
          "      {React.createElement('style', null, '.g-button {}')}",
          "      {createElement('STYLE', null, '.g-button {}')}",
          "      {createElement(styleTag, null, '.g-button {}')}",
          '    </div>',
          '  );',
          '}',
          '',
        ].join('\n'),
        { filePath: appFile },
      );
      const badRestyle = (badRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/no-restyle',
      );
      expect(badRestyle).toHaveLength(17);

      // CommonJS require('react') cloneElement is also caught
      const [cjsRes] = await eslint.lintText(
        [
          "const { cloneElement } = require('react');",
          "import { Button } from '@example/ui';",
          "export const el = cloneElement(<Button />, { className: 'override' });",
          '',
        ].join('\n'),
        { filePath: appFile },
      );
      expect(
        (cjsRes?.messages ?? []).filter((m) => m.ruleId === 'gravity-compliance/no-restyle'),
      ).toHaveLength(1);

      // Legitimate usages that MUST pass
      const [okRes] = await eslint.lintText(
        [
          "import React, { cloneElement } from 'react';",
          "import { Button } from '@example/ui';",
          'const Style = () => null;',
          'export function Allowed(child: React.ReactElement, shadowFn: (cloneElement: any) => any) {',
          "  const s = shadowFn((cloneElement: any) => cloneElement(<Button />, { className: 'ok-shadow' }));",
          '  return (',
          '    <div>',
          "      {React.cloneElement(<Button />, { view: 'action' })}",
          '      {cloneElement(<Button />)}',
          '      {cloneElement(<Button />, null)}',
          '      {cloneElement(<Button />, undefined)}',
          "      {React.cloneElement(<div />, { className: 'app-layout' })}",
          "      {React.cloneElement(child, { className: 'app-layout' })}",
          '      <Style />',
          '      {s}',
          '    </div>',
          '  );',
          '}',
          '',
        ].join('\n'),
        { filePath: appFile },
      );
      const okRestyle = (okRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/no-restyle',
      );
      expect(okRestyle).toEqual([]);

      // Exempt inside designSystem.path
      const [dsRes] = await eslint.lintText(
        [
          "import React from 'react';",
          "import { Button } from '@example/ui';",
          'export function DsInternal() {',
          '  return (',
          '    <div>',
          "      {React.cloneElement(<Button />, { className: 'internal' })}",
          "      <style>{'.internal {}'}</style>",
          '    </div>',
          '  );',
          '}',
          '',
        ].join('\n'),
        { filePath: path.join(root, 'packages/ui/src/Internal.tsx') },
      );
      expect(
        (dsRes?.messages ?? []).filter((m) => m.ruleId === 'gravity-compliance/no-restyle'),
      ).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Issue #19: end-to-end CLI check integration', () => {
  it('enforces all three bypass protections in apps/app while exempting packages/ui', async () => {
    const rawPolicy = makeRawPolicy();
    const root = createFixtureProject(rawPolicy, {
      'packages/ui/src/theme.css': ':root { --g-color-base-brand: var(--brand); }\n.ds button { margin: 0; }\n',
      'apps/app/src/Layout.css': '.stack > * { min-width: 0; }\n.toolbar button { padding: 4px; }\n:root { --g-color-base-brand: var(--brand); }\n',
      'apps/app/src/Page.tsx': [
        "import React from 'react';",
        "import { Button } from '@example/ui';",
        'export function Page({ layoutVar }: { layoutVar: React.CSSProperties }) {',
        '  return (',
        '    <section style={layoutVar}>',
        "      <div style={{ '--g-color-base-brand': 'var(--brand)' } as React.CSSProperties} />",
        "      {React.cloneElement(<Button />, { className: 'override' })}",
        "      <style>{'.g-button { color: red; }'}</style>",
        '    </section>',
        '  );',
        '}',
        '',
      ].join('\n'),
    });
    try {
      const result = await runComplianceCheck({
        cwd: root,
        mode: 'all',
        boundaryOnly: true,
        typecheck: false,
      });
      expect(result.ok).toBe(false);
      // Nothing reported in packages/ui/src/theme.css
      expect(result.violations.filter((v) => v.file.startsWith('packages/ui/'))).toEqual([]);
      // Layout.css reports both forbidden type selector (`button`) and forbidden custom property (`--g-color-base-brand`)
      const cssViolations = result.violations.filter((v) => v.file === 'apps/app/src/Layout.css');
      expect(cssViolations).toHaveLength(2);
      expect(cssViolations.every((v) => v.ruleId === 'gravity-compliance/no-unsafe-overrides')).toBe(
        true,
      );
      // Page.tsx reports inline custom property (`no-unsafe-overrides`), cloneElement (`no-restyle`), and <style> (`no-restyle`)
      const tsxViolations = result.violations.filter((v) => v.file === 'apps/app/src/Page.tsx');
      expect(tsxViolations.map((v) => v.ruleId).sort()).toEqual([
        'gravity-compliance/no-restyle',
        'gravity-compliance/no-restyle',
        'gravity-compliance/no-unsafe-overrides',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'classifies CSS designSystem.path lexically so unstaged symlinks cannot exempt staged CSS and symlinked DS directories stay exempt',
    async () => {
      const rawPolicy = makeRawPolicy();
      const root = createFixtureProject(rawPolicy, {
        'packages/ui/src/theme.css': ':root { --g-color-base-brand: var(--brand); }\n.ds button { margin: 0; }\n',
        'apps/app/src/App.css': ':root { --g-color-base-brand: var(--brand); }\n.toolbar button { padding: 4px; }\n',
      });
      try {
        execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: root, stdio: 'ignore' });
        execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });

        // Stage a violating application stylesheet, then replace its working-tree copy with an unstaged symlink into packages/ui
        fs.writeFileSync(
          path.join(root, 'apps/app/src/App.css'),
          ':root { --g-color-base-brand: var(--brand); }\n.toolbar button { padding: 8px; }\n',
        );
        execFileSync('git', ['add', 'apps/app/src/App.css'], { cwd: root, stdio: 'ignore' });
        fs.unlinkSync(path.join(root, 'apps/app/src/App.css'));
        fs.symlinkSync('../../../packages/ui/src/theme.css', path.join(root, 'apps/app/src/App.css'));

        const stagedRes = await runComplianceCheck({
          cwd: root,
          mode: 'staged',
          boundaryOnly: true,
          typecheck: false,
        });
        expect(stagedRes.ok).toBe(false);
        expect(
          stagedRes.violations.filter(
            (v) => v.file === 'apps/app/src/App.css' && v.ruleId === 'gravity-compliance/no-unsafe-overrides',
          ),
        ).toHaveLength(2);

        // Symlinked designSystem.path (`packages/ui` -> `libs/ui`) still exempts `packages/ui/src/theme.css`
        const libsUi = path.join(root, 'libs/ui');
        fs.mkdirSync(path.dirname(libsUi), { recursive: true });
        fs.renameSync(path.join(root, 'packages/ui'), libsUi);
        fs.symlinkSync('../libs/ui', path.join(root, 'packages/ui'));

        const policy = validatePolicy(rawPolicy);
        const { registry } = loadRegistry(root, policy);
        const slConfig = createStylelintConfig({
          policy,
          registry,
          cwd: root,
          extendGravityConfig: false,
        });
        const dsRes = await stylelint.lint({
          code: ':root { --g-color-base-brand: var(--brand); }\n.ds button { margin: 0; }\n',
          codeFilename: path.join(root, 'packages/ui/src/theme.css'),
          config: slConfig,
          ignoreDisables: true,
        });
        expect(
          (dsRes.results[0]?.warnings ?? []).filter(
            (w) => w.rule === 'gravity-compliance/no-unsafe-overrides',
          ),
        ).toEqual([]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('handles non-ASCII JSX <style> alias, ASCII-only tag folding, escaped literal #{, unreachable branches, and raw selector offsets', async () => {
    const rawPolicy = makeRawPolicy({
      forbiddenCustomPropertyPrefixes: ['--g-'],
      forbiddenCssTypeSelectors: ['button', 'my-Ä'],
    });
    const root = createFixtureProject(rawPolicy);
    try {
      const policy = validatePolicy(rawPolicy);
      const { registry } = loadRegistry(root, policy);
      const eslintConfig = createEslintConfig({
        policy,
        registry,
        cwd: root,
        extendGravityConfig: false,
      });
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: eslintConfig as any,
      });
      const slConfig = createStylelintConfig({
        policy,
        registry,
        cwd: root,
        extendGravityConfig: false,
      });

      const lintTsx = async (code: string) => {
        const [res] = await eslint.lintText(code, {
          filePath: path.join(root, 'apps/app/src/Test.tsx'),
        });
        const messages = res?.messages ?? [];
        expect(messages.filter((m) => m.fatal)).toEqual([]);
        return messages;
      };
      const lintCss = async (code: string) => {
        const res = await stylelint.lint({
          code,
          codeFilename: path.join(root, 'apps/app/src/Test.css'),
          config: slConfig,
          ignoreDisables: true,
        });
        const first = res.results[0];
        expect(first?.parseErrors ?? []).toEqual([]);
        expect((first?.warnings ?? []).filter((w) => w.rule === 'CssSyntaxError')).toEqual([]);
        return (first?.warnings ?? []).filter(
          (w) => w.rule === 'gravity-compliance/no-unsafe-overrides',
        );
      };

      // 1. Non-ASCII JSX value reference (`const Ω = 'style' as const; <Ω />`) is caught
      const omegaStyle = await lintTsx(`
        export function Bad() {
          const Ω = 'style' as const;
          return <Ω>{'.x { color: red; }'}</Ω>;
        }
      `);
      expect(omegaStyle.filter((m) => m.ruleId === 'gravity-compliance/no-restyle')).toHaveLength(1);

      // 2. Unreachable fallback in `primary ?? <Button />` does not flag when `primary` is a plain JSX element
      const unreachableClone = await lintTsx(`
        import { cloneElement } from 'react';
        import { Button } from '@example/ui';
        export function Safe() {
          const primary = <div />;
          return cloneElement(primary ?? <Button />, { className: 'layout' });
        }
      `);
      expect(
        unreachableClone.filter((m) => m.ruleId === 'gravity-compliance/no-restyle'),
      ).toEqual([]);

      // 3. Statically unreachable conditional/logical spread branches do not produce false positives
      const unreachableSpreads = await lintTsx(`
        export function Safe() {
          return (
            <div>
              <div {...(false ? { className: 'g-hidden' } : {})} />
              <div {...({} || { className: 'g-hidden' })} />
              <div {...(false && { className: 'g-hidden' })} />
              <div {...({} ?? { className: 'g-hidden' })} />
            </div>
          );
        }
      `);
      expect(
        unreachableSpreads.filter((m) => m.ruleId === 'gravity-compliance/no-unsafe-overrides'),
      ).toEqual([]);

      // 4. HTML ASCII case-folding keeps `my-Ä` and `my-ä` distinct
      const nonAsciiAllowed = await lintCss('my-ä { color: red; }\n');
      expect(nonAsciiAllowed).toEqual([]);
      const nonAsciiForbidden = await lintCss('MY-Ä { color: red; }\n');
      expect(nonAsciiForbidden).toHaveLength(1);

      // 5. Escaped literal `\#\{x` is not mistaken for Sass interpolation
      const escapedPunct = await lintCss('.card { \\#\\{x: 1; }\n');
      expect(escapedPunct).toEqual([]);

      // 6. Comment before forbidden type selector preserves exact source column in raw selector
      const commentedSel = await lintCss('.toolbar /* explanation */ button { margin: 0; }\n');
      expect(commentedSel).toHaveLength(1);
      expect(commentedSel[0]?.column).toBe('.toolbar /* explanation */ '.length + 1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
