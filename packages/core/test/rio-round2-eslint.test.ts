import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEslintConfig } from '../src/eslint/index.js';
import { validatePolicy } from '../src/policy/index.js';
import { loadRegistry } from '../src/registry/index.js';

function policyInput(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
    sources: {
      include: ['apps/**/*.{ts,tsx,css}', 'packages/ui/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.ts'],
    },
    deniedLibraries: [{ package: 'antd' }],
    forbiddenIntrinsicElements: [
      { selector: 'button', replacement: 'Button' },
      { selector: 'a[href]', replacement: 'Link' },
    ],
    forbiddenIntrinsicProps: ['role', 'tabIndex', 'on*'],
    accessibilityException: {
      path: 'apps/web/src/SkipLink.tsx',
      allowedIntrinsicElements: ['div'],
      allowedIntrinsicProps: ['role'],
    },
    forbiddenClassPrefixes: ['.g-'],
    forbiddenColorLiterals: ['hex', 'named'],
    ...overrides,
  };
}

describe('Rio round 2: ESLint rules', () => {
  let root: string;
  let eslint: ESLint;

  async function lint(rel: string, code: string, ruleId: string) {
    const [res] = await eslint.lintText(code, { filePath: path.join(root, rel) });
    return (res?.messages ?? []).filter((m) => m.ruleId === `gravity-compliance/${ruleId}`);
  }

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-eslint-r2-'));
    fs.mkdirSync(path.join(root, 'packages/ui/src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'test' }));
    fs.writeFileSync(
      path.join(root, 'packages/ui/package.json'),
      JSON.stringify({ name: '@example/ui', main: 'src/index.ts' }),
    );
    fs.writeFileSync(
      path.join(root, 'packages/ui/src/index.ts'),
      `export { Button } from '@gravity-ui/uikit';\n`,
    );
    const uikitDir = path.join(root, 'node_modules/@gravity-ui/uikit');
    fs.mkdirSync(uikitDir, { recursive: true });
    fs.writeFileSync(
      path.join(uikitDir, 'package.json'),
      JSON.stringify({ name: '@gravity-ui/uikit', version: '7.51.1', types: 'index.d.ts' }),
    );
    fs.writeFileSync(
      path.join(uikitDir, 'index.d.ts'),
      `import type React from 'react';
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> { view?: 'action'; }
export declare const Button: (props: ButtonProps) => JSX.Element;
`,
    );
    fs.writeFileSync(path.join(uikitDir, 'styles.css'), `:root { --g-color-text-primary: #111; }\n`);

    const policy = validatePolicy(policyInput());
    const { registry } = loadRegistry(root, policy);
    eslint = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: createEslintConfig({ policy, registry, cwd: root }),
    });
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('folds known template substitutions and compares the leading package portion', async () => {
    const hits = await lint(
      'apps/web/src/Imp.ts',
      `export const a = () => import(\`\${'@gravity-ui/'}uikit\`);
export const b = (theme: string) => import('./stories/' + theme + '/' + 'antd');
export const c = (theme: string) => import('an' + 'td/' + theme);
`,
      'no-direct-gravity-import',
    );
    expect(hits.map((m) => m.line).sort()).toEqual([1, 3]);
  });

  it('resolves tags and React factories through lexical bindings', async () => {
    const hits = await lint(
      'apps/web/src/Elem.tsx',
      `import { createElement as h } from 'react';
export function destructured() { const [Tag] = 'button'; return <Tag />; }
export function shadowed(h: (t: string) => unknown) { return h('button'); }
export function reassigned() { let R = require('react'); R = document; return R.createElement('button'); }
export function shadowRequire(require: (m: string) => any) { const R = require('react'); return R.createElement('button'); }
export function real() { return h('button'); }
`,
      'no-forbidden-intrinsic-elements',
    );
    expect(hits.map((m) => m.line)).toEqual([6]);
  });

  it('detects a createElement call that precedes its import declaration', async () => {
    const hits = await lint(
      'apps/web/src/Hoisted.ts',
      `export const el = createElement('button');\nimport { createElement } from 'react';\n`,
      'no-forbidden-intrinsic-elements',
    );
    expect(hits).toHaveLength(1);
  });

  it('does not treat a shadowed `undefined` as an absent attribute', async () => {
    const hits = await lint(
      'apps/web/src/Link.tsx',
      `export function link(undefined = '/help') { return <a href={undefined} />; }\n`,
      'no-forbidden-intrinsic-elements',
    );
    expect(hits).toHaveLength(1);
  });

  it('checks spread keys against the accessibility exception subset', async () => {
    const hits = await lint(
      'apps/web/src/SkipLink.tsx',
      `import { createElement } from 'react';
declare const handler: () => void;
declare const opaque: Record<string, unknown>;
export const a = <div {...{ role: 'link' }} />;
export const b = <div {...{ onClick: handler }} />;
export const c = <div {...opaque} />;
export const d = createElement('div', { ...{ onClick: handler } });
`,
      'no-forbidden-intrinsic-props',
    );
    expect(hits.map((m) => m.line)).toEqual([5, 6, 7]);
  });

  it('resolves static computed keys for colors and createElement style', async () => {
    const hits = await lint(
      'apps/web/src/Colors.tsx',
      `import React from 'react';
const k = 'color';
export const a = <div style={{ [k]: 'red' }} />;
export const b = React.createElement('div', { ['style']: { color: '#123456' } });
`,
      'no-hardcoded-colors',
    );
    expect(hits.map((m) => m.line)).toEqual([3, 4]);
  });

  it('no-restyle ignores shadowing locals and checks hoisted imports', async () => {
    const hits = await lint(
      'apps/web/src/Restyle.tsx',
      `export function render(Button: any) { return <Button style={{}} />; }
export const real = () => <Button className="x" />;
import { Button } from '@example/ui';
`,
      'no-restyle',
    );
    expect(hits.map((m) => m.line)).toEqual([2]);
  });

  it('valid-component-props accepts React HTML attrs and rejects nonexistent capture events', async () => {
    const hits = await lint(
      'apps/web/src/Props.tsx',
      `import { Button } from '@example/ui';
export const a = <Button color="red" autoCorrect="off" />;
export const b = <Button onMouseEnterCapture={() => {}} />;
export const c = <Button {...{ ['bogus']: 1 }} />;
`,
      'valid-component-props',
    );
    expect(hits.map((m) => m.line)).toEqual([3, 4]);
  });

  it('flags TypeScript directives followed by punctuation', async () => {
    const hits = await lint(
      'apps/web/src/Supp.ts',
      `// @ts-ignore.\nexport const x: number = 'a' as unknown as number;\n`,
      'no-raw-suppressions',
    );
    expect(hits).toHaveLength(1);
  });

  it('never applies the compliance config to stylesheet-only globs', () => {
    const policy = validatePolicy(
      policyInput({ sources: { include: ['**/*.{css,scss}', 'styles/**/*.?ss'] } }),
    );
    const { registry } = loadRegistry(root, policy);
    const cfg = createEslintConfig({ policy, registry, cwd: root });
    const gate = cfg.find((c) => c.name === 'gravity-compliance/gate');
    // `*.?ss` cannot be proven stylesheet-only, but it is AND-ed with JS/TS extensions.
    for (const entry of gate?.files ?? []) {
      expect(Array.isArray(entry)).toBe(true);
      expect((entry as string[])[1]).toMatch(/\{js,jsx/);
    }
    expect((gate?.files ?? []).some((e) => (e as string[])[0] === '**/*.{css,scss}')).toBe(false);
  });
});
