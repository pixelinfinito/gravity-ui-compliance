import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectStaticStringFragments } from '../src/eslint/ast-helpers.js';
import { createEslintConfig } from '../src/eslint/index.js';
import { validatePolicy } from '../src/policy/index.js';
import { loadRegistry } from '../src/registry/index.js';

function writeFixture(root: string): void {
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'test' }));
  const uiSrc = path.join(root, 'packages/ui/src');
  fs.mkdirSync(uiSrc, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'packages/ui/package.json'),
    JSON.stringify({ name: '@example/ui', main: 'src/index.ts' }),
  );
  fs.writeFileSync(
    path.join(uiSrc, 'index.ts'),
    `export { Button } from '@gravity-ui/uikit';\nexport { Other } from './Other';\n`,
  );
  fs.writeFileSync(
    path.join(uiSrc, 'Other.tsx'),
    `export interface OtherProps { value?: string; }\nexport function Other(props: OtherProps) { return null; }\n`,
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
export interface ButtonCommonProps {
  view?: 'normal' | 'action';
  icon?: React.ReactNode;
  component?: React.ElementType;
  children?: React.ReactNode;
}
export interface ButtonButtonProps extends ButtonCommonProps, React.ButtonHTMLAttributes<HTMLButtonElement> {}
export type ButtonProps<T extends React.ElementType = 'button'> = ButtonButtonProps;
export declare const Button: <T extends React.ElementType = 'button'>(props: ButtonProps<T>) => JSX.Element;
`,
  );
  fs.writeFileSync(path.join(uikitDir, 'styles.css'), `:root { --g-color-text-primary: #111; }\n`);
}

function basePolicy(overrides: Record<string, unknown> = {}) {
  return validatePolicy({
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
    sources: { include: ['apps/**/*.{ts,tsx}', 'packages/ui/src/**/*.{ts,tsx}'] },
    deniedLibraries: [{ package: 'antd' }],
    forbiddenIntrinsicElements: [
      { selector: 'button', replacement: 'Button' },
      { selector: 'input[type=button]', replacement: 'Button' },
    ],
    forbiddenIntrinsicProps: ['onClick'],
    accessibilityException: {
      path: 'apps/web/src/Skip.tsx',
      allowedIntrinsicElements: ['div'],
      allowedIntrinsicProps: ['onClick'],
    },
    forbiddenClassPrefixes: [],
    forbiddenColorLiterals: [],
    ...overrides,
  });
}

describe('Rio round 3: ESLint rules', () => {
  let root: string;
  let eslint: ESLint;

  async function lint(rel: string, code: string, ruleId: string) {
    const [res] = await eslint.lintText(code, { filePath: path.join(root, rel) });
    return (res?.messages ?? []).filter((m) => m.ruleId === `gravity-compliance/${ruleId}`);
  }

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-eslint-r3-'));
    writeFixture(root);
    const policy = basePolicy();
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

  it('treats @ts-nocheck as a whole-word pragma only (348755c6)', async () => {
    const hits = await lint(
      'apps/web/src/Supp.ts',
      `// @ts-nochecked is not a pragma\n// @ts-nocheck\nexport const x = 1;\n`,
      'no-raw-suppressions',
    );
    expect(hits.map((m) => m.line)).toEqual([2]);
  });

  it('checks require() from createRequire but ignores unrelated local require functions (072a08ad)', async () => {
    const hits = await lint(
      'apps/web/src/Cr.ts',
      `import { createRequire } from 'node:module';
import * as nodeModule from 'module';
const require = createRequire(import.meta.url);
export const kit = require('@gravity-ui/uikit');
const req2 = nodeModule.createRequire(import.meta.url);
export const denied = req2('antd');
export function local(require: (m: string) => unknown) { return require('@gravity-ui/uikit'); }
`,
      'no-direct-gravity-import',
    );
    expect(hits.map((m) => m.line)).toEqual([4, 6]);
  });

  it('treats an empty-string computed key as a known key (c8026f17)', async () => {
    const hits = await lint(
      'apps/web/src/Empty.ts',
      `import { createElement } from 'react';
export const el = createElement('input', { type: 'text', ['']: 1 });
`,
      'no-forbidden-intrinsic-elements',
    );
    expect(hits).toHaveLength(0);
  });

  it('follows chains of const string aliases (a3444225, 6b30e97d)', async () => {
    const hits = await lint(
      'apps/web/src/Alias.ts',
      `const pkg = 'antd';
const alias = pkg;
export const load = () => import(alias);
const a: string = b; const b: string = a;
export const cyc = () => import(a);
`,
      'no-direct-gravity-import',
    );
    expect(hits.map((m) => m.line)).toEqual([3]);
  });

  it('uses the writes that can reach each React factory call (c7e16653, 04091740)', async () => {
    const hits = await lint(
      'apps/web/src/Reach.ts',
      `export function before() { let R = require('react'); const el = R.createElement('button'); R = document; return el; }
export function after() { let R = require('react'); R = document; return R.createElement('button'); }
export function loop() { let R = require('react'); for (let i = 0; i < 2; i++) { R.createElement('button'); R = document; } }
export function nested() { let R = require('react'); const f = () => { R = document; }; f(); return R.createElement('button'); }
`,
      'no-forbidden-intrinsic-elements',
    );
    expect(hits.map((m) => m.line)).toEqual([1]);
  });

  it('exempts opaque spreads when the exception covers every forbidden prop (6f6bc2ff)', async () => {
    const code = `declare const props: Record<string, unknown>;\nexport const el = <div {...props} />;\n`;
    expect(await lint('apps/web/src/Skip.tsx', code, 'no-forbidden-intrinsic-props')).toHaveLength(0);
    expect(await lint('apps/web/src/Other.tsx', code, 'no-forbidden-intrinsic-props')).toHaveLength(1);
  });

  it('recognizes quoted import names for createElement (a40505a0)', async () => {
    const hits = await lint(
      'apps/web/src/Quoted.ts',
      `import { 'createElement' as h } from 'react';\nexport const el = h('button');\n`,
      'no-forbidden-intrinsic-elements',
    );
    expect(hits).toHaveLength(1);
  });

  it('collects fragments of long concatenations in linear time (6e6c73bd)', () => {
    let typeReads = 0;
    const counted = (node: Record<string, unknown>) =>
      new Proxy(node, {
        get(target, key, receiver) {
          if (key === 'type') typeReads++;
          return Reflect.get(target, key, receiver);
        },
      });
    const n = 2000;
    let expr: Record<string, unknown> = counted({ type: 'Identifier', name: 'x' });
    for (let i = 0; i < n; i++) {
      const value = i === n - 1 ? '@gravity-ui/uikit' : `p${i}`;
      expr = counted({
        type: 'BinaryExpression',
        operator: '+',
        left: expr,
        right: counted({ type: 'Literal', value }),
      });
    }
    const parts = collectStaticStringFragments(expr);
    expect(parts.join('')).toContain('@gravity-ui/uikit');
    expect(typeReads).toBeLessThan(n * 20);
  });

  it('does not attribute casts inside nested JSX or skip IIFE return values (76eb03dc, bd140b35)', async () => {
    const hits = await lint(
      'apps/web/src/Casts.tsx',
      `import { Button, Other } from '@example/ui';
declare const x: unknown;
export const nested = <Button icon={<Other value={x as any} />} />;
export const iife = <Button view={(() => x as any)()} />;
export const iifeBlock = <Button view={(function () { return x as any; })()} />;
export const callback = <Button onClick={() => x as any} />;
`,
      'valid-component-props',
    );
    const castLines = hits.filter((m) => m.message.includes('as any')).map((m) => m.line);
    // Line 3 reports only the cast on <Other value>, not on <Button icon>.
    expect(hits.filter((m) => m.line === 3).map((m) => m.message).join('\n')).not.toContain('<Button icon');
    expect(castLines).toEqual(expect.arrayContaining([3, 4, 5]));
    expect(castLines).not.toContain(6);
  });

  it('resolves component targets statically and through nested literal spreads (9dcb4a3d, dd09ee37)', async () => {
    const hits = await lint(
      'apps/web/src/Targets.tsx',
      `import { Button } from '@example/ui';
declare const Link: (p: { to: string }) => null;
const tag = 'button';
export const constTag = <Button component={tag} typoA="1" />;
export const undef = <Button component={undefined} typoB="1" />;
export const nested = <Button {...{ component: Link, ...{ component: 'button' } }} typoC="1" />;
export const custom = <Button component={Link} to="/" />;
`,
      'valid-component-props',
    );
    const names = hits.map((m) => /"([^"]+)"/.exec(m.message)?.[1]);
    expect(names).toEqual(expect.arrayContaining(['typoA', 'typoB', 'typoC']));
    expect(names).not.toContain('to');
  });

  it('never resolves a lowercase intrinsic tag to a same-named import (57908f4c)', async () => {
    const hits = await lint(
      'apps/web/src/Lower.tsx',
      `import { Button as button } from '@example/ui';\nexport const el = <button bogusIntrinsic="1" />;\nexport const keep = button;\n`,
      'valid-component-props',
    );
    expect(hits).toHaveLength(0);
  });
});

describe('Rio round 3: ESLint preset file targeting', () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-eslint-r3-files-'));
    writeFixture(root);
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function rulesFor(include: string[], rel: string): Promise<boolean> {
    const policy = basePolicy({ sources: { include } });
    const { registry } = loadRegistry(root, policy);
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false }),
    });
    const config = await eslint.calculateConfigForFile(path.join(root, rel));
    return Boolean(config?.rules?.['gravity-compliance/no-raw-suppressions']);
  }

  it('keeps negated includes that only exclude stylesheets (6b50f267, 94d23adc)', async () => {
    expect(await rulesFor(['!**/*.{css,scss}'], 'src/main.ts')).toBe(true);
  });

  it('keeps escaped commas in mixed source/stylesheet includes (c9032c65)', async () => {
    expect(await rulesFor(['src/{a\\,b.ts,c.css}'], 'src/a,b.ts')).toBe(true);
    expect(await rulesFor(['src/{a\\,b.ts,c.css}'], 'src/b.ts')).toBe(false);
  });

  it('targets every extension the CLI routes to ESLint (9502611a)', async () => {
    expect(await rulesFor(['src/**/*.mjsx'], 'src/a.mjsx')).toBe(true);
  });

  it('still drops stylesheet-only includes', async () => {
    const policy = basePolicy({ sources: { include: ['**/*.{css,scss}'] } });
    const { registry } = loadRegistry(root, policy);
    const configs = createEslintConfig({ policy, registry, cwd: root, extendGravityConfig: false });
    expect(configs.some((c) => c.name === 'gravity-compliance/gate')).toBe(false);
  });
});
