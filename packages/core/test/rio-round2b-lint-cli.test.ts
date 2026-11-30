import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEslintConfig } from '../src/eslint/index.js';
import { validatePolicy } from '../src/policy/index.js';
import { loadRegistry } from '../src/registry/index.js';

const RULE = 'gravity-compliance/valid-component-props';

describe('Rio round 2b: valid-component-props', () => {
  let root: string;
  let eslint: ESLint;

  async function lint(code: string) {
    const [res] = await eslint.lintText(code, { filePath: path.join(root, 'apps/web/src/P.tsx') });
    return (res?.messages ?? []).filter((m) => m.ruleId === RULE);
  }

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-r2b-lint-'));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'test' }));
    const uiSrc = path.join(root, 'packages/ui/src');
    fs.mkdirSync(uiSrc, { recursive: true });
    fs.writeFileSync(
      path.join(root, 'packages/ui/package.json'),
      JSON.stringify({ name: '@example/ui', main: 'src/index.ts' }),
    );
    fs.writeFileSync(
      path.join(uiSrc, 'Wrapper.tsx'),
      `export interface WrapperProps { component?: string; intent?: 'a' | 'b'; }
export function Wrapper(props: WrapperProps) { return null; }
`,
    );
    fs.writeFileSync(
      path.join(uiSrc, 'index.ts'),
      `export { Button } from '@gravity-ui/uikit';\nexport { Wrapper } from './Wrapper';\n`,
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
  component?: React.ElementType;
  children?: React.ReactNode;
}
export interface ButtonButtonProps extends ButtonCommonProps, React.ButtonHTMLAttributes<HTMLButtonElement> {}
export type ButtonProps<T extends React.ElementType = 'button'> = ButtonButtonProps;
export declare const Button: <T extends React.ElementType = 'button'>(props: ButtonProps<T>) => JSX.Element;
`,
    );
    fs.writeFileSync(path.join(uikitDir, 'styles.css'), `:root { --g-color-text-primary: #111; }\n`);

    const policy = validatePolicy({
      schemaVersion: 1,
      designSystem: { package: '@example/ui', path: 'packages/ui' },
      gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
      sources: { include: ['apps/**/*.{ts,tsx}', 'packages/ui/src/**/*.{ts,tsx}'] },
      forbiddenIntrinsicElements: [],
      forbiddenIntrinsicProps: [],
      forbiddenClassPrefixes: [],
      forbiddenColorLiterals: [],
    });
    const { registry } = loadRegistry(root, policy);
    expect(registry.gravityPackages['@gravity-ui/uikit']?.polymorphicComponents.Button?.declaredProps).toContain(
      'component',
    );
    eslint = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: createEslintConfig({ policy, registry, cwd: root }),
    });
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('finds `as any` casts nested in conditional, logical and array prop values (04436fd6)', async () => {
    const hits = await lint(`import { Button } from '@example/ui';
declare const ready: boolean; declare const value: unknown;
export const a = <Button view={ready ? (value as any) : 'normal'} />;
export const b = <Button view={(value as any) || 'normal'} />;
export const c = <Button data-x={[value as any]} />;
export const ok = <Button onClick={() => value as any} view="normal" />;
`);
    expect(hits.filter((m) => m.message.includes('as any')).map((m) => m.line)).toEqual([3, 4, 5]);
  });

  it('resolves components through their import binding, not spelling (bb156ad1)', async () => {
    const hits = await lint(`export function render(Button: (p: { intent: string }) => null) {
  return <Button intent="x" />;
}
export const late = () => <Button bogusLate="1" />;
import { Button } from '@example/ui';
`);
    expect(hits.map((m) => m.message).join('\n')).not.toContain('"intent"');
    expect(hits.some((m) => m.message.includes('"bogusLate"'))).toBe(true);
  });

  it('limits the `component` exemption to custom targets on polymorphic contracts (06524d92, 4771762b)', async () => {
    const hits = await lint(`import { Button, Wrapper } from '@example/ui';
declare const Link: (p: { to: string }) => null;
export const intrinsic = <Button component="button" nonExistentProp="bad" />;
export const intrinsicExpr = <Button component={'a'} badTwo="bad" />;
export const custom = <Button component={Link} to="/" />;
export const spreadCustom = <Button {...{ component: Link, to: '/' }} />;
export const wrapper = <Wrapper component="x" wrapperBogus="1" />;
`);
    const names = hits.map((m) => /"([^"]+)"/.exec(m.message)?.[1]);
    expect(names).toContain('nonExistentProp');
    expect(names).toContain('badTwo');
    expect(names).toContain('wrapperBogus');
    expect(names).not.toContain('to');
  });
});
