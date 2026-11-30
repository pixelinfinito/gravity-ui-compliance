import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractDesignSystemMetadata,
  findDesignSystemEntryFile,
} from '../src/registry/design-system-extractor.js';
import { extractGravityPackage } from '../src/registry/gravity-extractor.js';

const tmpDirs: string[] = [];

function makeTree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rio-r2b-'));
  tmpDirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

const UIKIT = 'node_modules/@gravity-ui/uikit';

function uikit(files: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {
    [`${UIKIT}/package.json`]: JSON.stringify({
      name: '@gravity-ui/uikit',
      version: '7.0.0',
      types: './index.d.ts',
    }),
  };
  for (const [rel, content] of Object.entries(files)) out[`${UIKIT}/${rel}`] = content;
  return out;
}

function gravity(root: string) {
  return extractGravityPackage(root, 'packages/ui', '@gravity-ui/uikit', '7.0.0');
}

function buttonProps(root: string): string[] {
  return gravity(root).polymorphicComponents.Button?.declaredProps ?? [];
}

function dsTree(files: Record<string, string>, pkg: Record<string, unknown> = {}): string {
  return makeTree({
    'packages/ui/package.json': JSON.stringify({ name: '@example/ui', ...pkg }),
    ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`packages/ui/${k}`, v])),
  });
}

function ds(root: string) {
  return extractDesignSystemMetadata(root, '@example/ui', 'packages/ui', {});
}

describe('rio round 2b: design-system extractor', () => {
  it('a9d6d4b2: a .d.ts barrel with .js specifiers resolves the sibling Button.d.ts', () => {
    const root = dsTree(
      {
        'dist/index.d.ts': "export { Button } from './Button.js';\n",
        'dist/Button.js': 'export const Button = (p) => null;\n',
        'dist/Button.d.ts':
          'export interface ButtonProps { tone?: string }\nexport declare const Button: (props: ButtonProps) => null;\n',
      },
      { types: './dist/index.d.ts' },
    );
    const c = ds(root).components.Button;
    expect(c?.kind).toBe('custom-wrapper');
    expect(c?.declaredProps).toEqual(['tone']);
  });

  it('062d1dd5: string exports prefer the declaration entry over runtime JS', () => {
    // The declaration lives at a distinct path with no sibling of dist/index.js, so this only
    // passes when the top-level `types` field is consulted.
    const root = dsTree(
      {
        'dist/index.js': 'export const x = 1;\n',
        'types/public.d.ts': 'export {};\n',
      },
      { exports: './dist/index.js', types: './types/public.d.ts' },
    );
    expect(findDesignSystemEntryFile(path.join(root, 'packages/ui'))).toBe(
      path.join(root, 'packages/ui/types/public.d.ts'),
    );
  });

  it('5b22fa3d: `export { Internal as Button }` resolves the local Internal binding', () => {
    const root = dsTree({
      'src/index.ts': "export { Button } from './buttons';\n",
      'src/buttons.tsx':
        'interface P { tone?: string }\nconst Internal = (props: P) => null;\nexport { Internal as Button };\n',
    });
    const c = ds(root).components.Button;
    expect(c?.kind).toBe('custom-wrapper');
    expect(c?.declaredProps).toEqual(['tone']);
  });

  it('59eef908: a private binding in an earlier star target does not shadow a later public export', () => {
    const root = dsTree({
      'src/index.ts': "export { Button } from './barrel';\n",
      'src/barrel.ts': "export * from './helpers';\nexport * from './buttons';\n",
      'src/helpers.tsx':
        'const Button = (props: { wrong?: string }) => null;\nexport const helper = Button;\n',
      'src/buttons.tsx': 'export const Button = (props: { right?: string }) => null;\n',
    });
    expect(ds(root).components.Button?.declaredProps).toEqual(['right']);
  });

  it('82b4a95d: a subpath-only exports map does not fall back to src/index.ts', () => {
    const root = dsTree(
      { 'src/index.ts': 'export const Hidden = () => null;\n' },
      { exports: { './admin': './dist/admin.js' } },
    );
    expect(findDesignSystemEntryFile(path.join(root, 'packages/ui'))).toBeNull();
    expect(ds(root).exports).toEqual([]);
  });
});

describe('rio round 2b: gravity extractor', () => {
  it('b6761ae9: React namespace imported under another name keeps HTML attributes', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export { Button } from './components/Button/Button';\n",
        'components/Button/Button.d.ts':
          "import type * as R from 'react';\n" +
          'export interface ButtonProps extends R.ButtonHTMLAttributes<HTMLButtonElement> { view?: string }\n' +
          'export declare const Button: (props: ButtonProps) => null;\n',
      }),
    );
    const b = gravity(root).polymorphicComponents.Button;
    expect(b?.allowsHtmlProps).toBe(true);
    expect(b?.declaredProps).toEqual(['view']);
  });

  it('207ed06e: `export * as Widgets` adds the namespace name to exports', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export * as Widgets from './widgets';\n",
        'widgets.d.ts': 'export declare const Inner: () => null;\n',
      }),
    );
    const exp = gravity(root).exports;
    expect(exp).toContain('Widgets');
    expect(exp).not.toContain('Inner');
  });

  it('a0878429: a type-only name in a plain export list is not registered', () => {
    const root = makeTree(
      uikit({
        'index.d.ts':
          'interface CardProps { a?: string }\ndeclare const Card: (p: CardProps) => null;\nexport { CardProps, Card };\n',
      }),
    );
    const g = gravity(root);
    expect(g.exports).toEqual(['Card']);
    expect(g.components).toEqual(['Card']);
  });

  it('1ab6c4b0: `export default class Button` is not a named export', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export * from './b';\n",
        'b.d.ts': 'export default class Button {}\nexport declare function Link(): null;\n',
      }),
    );
    expect(gravity(root).exports).toEqual(['Link']);
  });

  it('0170e2ea: a local interface does not shadow a qualified React type', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export { Button } from './components/Button/Button';\n",
        'components/Button/Button.d.ts':
          "import * as React from 'react';\n" +
          'interface ButtonHTMLAttributes { local?: string }\n' +
          'export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> { view?: string }\n' +
          'export declare const Button: (props: ButtonProps) => null;\n',
      }),
    );
    const b = gravity(root).polymorphicComponents.Button;
    expect(b?.allowsHtmlProps).toBe(true);
    expect(b?.declaredProps).toEqual(['view']);
  });

  it('7437a9bc: follows the public `Button` export alias, not a private helper', () => {
    const root = makeTree(
      uikit({
        'index.d.ts':
          'declare function Button(props: { helper?: string }): null;\n' +
          'declare function PublicButton(props: { view?: string }): null;\n' +
          'export { PublicButton as Button };\n',
      }),
    );
    expect(buttonProps(root)).toEqual(['view']);
  });

  it('f19ba572: a generic "Polymorphic" alias is resolved, keeping its own props', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export { Button } from './components/Button/Button';\n",
        'components/Button/Button.d.ts':
          'type PolymorphicProps<P> = P & { asChild?: boolean };\n' +
          'export interface ButtonProps { view?: string }\n' +
          'export declare const Button: (props: PolymorphicProps<ButtonProps>) => null;\n',
      }),
    );
    expect(buttonProps(root)).toEqual(['asChild', 'view']);
  });

  it('36a93b96: unrelated `component` members and marker mentions do not add Button props', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export { Button } from './components/Button/Button';\n",
        'components/Button/Button.d.ts':
          '// Mentions QAProps and DOMProps in a comment only\n' +
          'interface Unrelated { component?: string }\n' +
          'export interface ButtonProps { view?: string }\n' +
          'export declare const Button: (props: ButtonProps) => null;\n',
      }),
    );
    expect(buttonProps(root)).toEqual(['view']);
  });

  it('fd6de050: a generic callable type substitutes its props argument', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export { Button } from './components/Button/Button';\n",
        'components/Button/Button.d.ts':
          // Not named `ButtonProps`, so the extractor's fallback cannot produce the expected props
          'interface Control<Tag, P> { (props: P): null }\n' +
          'export interface ControlOptions { view?: string }\n' +
          "export declare const Button: Control<'button', ControlOptions>;\n",
      }),
    );
    expect(buttonProps(root)).toEqual(['view']);
  });
});
