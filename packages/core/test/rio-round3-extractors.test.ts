import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractDesignSystemMetadata,
  findDesignSystemEntryFile,
} from '../src/registry/design-system-extractor.js';
import { extractGravityPackage, resolveDtsPath } from '../src/registry/gravity-extractor.js';
import type { GravityPackageMetadata } from '../src/registry/types.js';

const tmpDirs: string[] = [];

function makeTree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rio-r3-'));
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

function buttonProps(root: string): string[] | undefined {
  return gravity(root).polymorphicComponents.Button?.declaredProps;
}

/** A uikit package whose Button lives in components/Button/Button.d.ts. */
function buttonFile(content: string, extra: Record<string, string> = {}): string {
  return makeTree(
    uikit({
      'index.d.ts': "export { Button } from './components/Button/Button';\n",
      'components/Button/Button.d.ts': content,
      ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [`components/Button/${k}`, v])),
    }),
  );
}

function dsTree(files: Record<string, string>, pkg: Record<string, unknown> = {}): string {
  return makeTree({
    'packages/ui/package.json': JSON.stringify({ name: '@example/ui', ...pkg }),
    ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`packages/ui/${k}`, v])),
  });
}

function ds(root: string, gravityPackages: Record<string, GravityPackageMetadata> = {}) {
  return extractDesignSystemMetadata(root, '@example/ui', 'packages/ui', gravityPackages);
}

function gravityWithButton(declaredProps: string[]): Record<string, GravityPackageMetadata> {
  return {
    '@gravity-ui/uikit': {
      name: '@gravity-ui/uikit',
      expectedVersion: '7.0.0',
      installed: true,
      installedVersion: '7.0.0',
      extractionStrategy: 'exports-map',
      exports: ['Button'],
      components: ['Button'],
      polymorphicComponents: {
        Button: {
          componentName: 'Button',
          declaredProps,
          allowsHtmlProps: false,
          sourceFile: 'Button.d.ts',
        },
      },
      css: {
        styleSource: 'none',
        cssFileCount: 0,
        declaredCssVariables: [],
        variablePrefixes: [],
        internalClassPrefixes: [],
        classification: {
          publicSemanticTokens: [],
          componentVars: [],
          privatePaletteTokens: [],
          internalCalcVars: [],
        },
      },
    } as GravityPackageMetadata,
  };
}

describe('rio round 3: module-format extension substitution', () => {
  it('dfba343e: a .js specifier is not described by a sibling .d.mts', () => {
    const root = makeTree({
      'widget.js': 'export const A = 1;\n',
      'widget.mjs': 'export const B = 1;\n',
      'widget.d.mts': 'export declare const B: number;\n',
    });
    expect(resolveDtsPath(root, './widget.js')).toBe(path.join(root, 'widget.js'));
  });

  it('1a54e189: the design-system barrel does not read the ESM sibling for a .js export', () => {
    const root = dsTree({
      'src/index.ts': "export { Button } from './button.js';\n",
      'src/button.js': 'export const Button = (props) => null;\n',
      'src/button.d.mts': 'export declare const Button: (props: { esmOnly?: string }) => null;\n',
    });
    const c = ds(root).components.Button;
    expect(c?.declaredProps ?? null).toBeNull();
  });

  it('90f29e20: a .cjs export does not resolve to an unrelated same-stem .ts module', () => {
    const root = dsTree({
      'src/index.ts': "export { Control } from './control.cjs';\n",
      'src/control.cjs': 'exports.Control = function Control(props) { return null; };\n',
      'src/control.ts': 'export const Control = (props: { wrong?: string }) => null;\n',
    });
    expect(ds(root).components.Control?.declaredProps ?? null).toBeNull();
  });
});

describe('rio round 3: design-system extractor', () => {
  it('76ad87b6/89b0bc9b: `".": null` blocks the root even with top-level types', () => {
    const root = dsTree(
      {
        'src/index.ts': 'export const Hidden = () => null;\n',
        'index.d.ts': 'export declare const Hidden: () => null;\n',
      },
      { exports: { '.': null, './admin': './admin.js' }, types: './index.d.ts' },
    );
    expect(findDesignSystemEntryFile(path.join(root, 'packages/ui'))).toBeNull();
    expect(ds(root).exports).toEqual([]);
  });

  it('a13bdf94/8d70c100: `Kit.ButtonProps` via a namespace import uses the Gravity contract', () => {
    const root = dsTree({
      'src/index.ts': "export { Wrapper } from './wrapper';\n",
      'src/wrapper.tsx':
        "import type * as Kit from '@gravity-ui/uikit';\n" +
        'export const Wrapper = (props: Kit.ButtonProps) => null;\n',
    });
    expect(ds(root, gravityWithButton(['size', 'view'])).components.Wrapper?.declaredProps).toEqual([
      'size',
      'view',
    ]);
  });

  it('f8fb8705/52a35ad8: `NS.Public` follows a renamed type export to its declaration', () => {
    const root = dsTree({
      'src/index.ts': "export { Wrapper } from './wrapper';\n",
      'src/props.ts': 'interface Internal { size: number }\nexport type { Internal as Public };\n',
      'src/wrapper.tsx':
        "import type * as P from './props';\nexport const Wrapper = (props: P.Public) => null;\n",
    });
    expect(ds(root).components.Wrapper?.declaredProps).toEqual(['size']);
  });

  it('cba797d1/c8afdcff: an imported generic alias evaluates its default type argument', () => {
    const root = dsTree({
      'src/index.ts': "export { Wrapper } from './wrapper';\n",
      'src/props.ts': 'export type Props<P = { tone?: string }> = P;\n',
      'src/wrapper.tsx':
        "import type { Props } from './props';\nexport const Wrapper = (props: Props) => null;\n",
    });
    expect(ds(root).components.Wrapper?.declaredProps).toEqual(['tone']);
  });

  it('a280eb23/b3f989cc: an explicit FC annotation wins over the initializer contract', () => {
    const root = dsTree({
      'src/index.tsx':
        "import * as React from 'react';\n" +
        'const Internal = (props: { label: string; debug?: boolean }) => null;\n' +
        'export const Button: React.FC<{ label: string }> = Internal;\n',
    });
    expect(ds(root).components.Button?.declaredProps).toEqual(['label']);
  });

  it('089b443c/68592e18: a default-exported arrow keeps its props through `export { default as Button }`', () => {
    const root = dsTree({
      'src/index.ts': "export { default as Button } from './button';\n",
      'src/button.tsx': 'export default (props: { tone: string }) => null;\n',
    });
    const c = ds(root).components.Button;
    expect(c?.kind).toBe('custom-wrapper');
    expect(c?.declaredProps).toEqual(['tone']);
  });

  it('63034190: `import type { Props }; export { Props }` is not a runtime export', () => {
    const root = dsTree({
      'src/index.ts':
        "import type { Props } from './props';\nexport { Props };\nexport const Real = () => null;\n",
      'src/props.ts': 'export interface Props { a?: string }\n',
    });
    expect(ds(root).exports).toEqual(['Real']);
  });

  it('41e4c83a: `export { CardProps } from "./card"` of an interface is not a runtime export', () => {
    const root = dsTree({
      'src/index.ts': "export { CardProps, Card } from './card';\n",
      'src/card.tsx':
        'export interface CardProps { a?: string }\nexport const Card = (props: CardProps) => null;\n',
    });
    expect(ds(root).exports).toEqual(['Card']);
  });
});

describe('rio round 3: gravity extractor exports', () => {
  it('aebacadc/7cc5c64e: a re-export cycle keeps an alias that resolves to a value', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export declare const Card: () => null;\nexport { Alias } from './b';\n",
        'b.d.ts': "export { Card as Alias } from './index';\n",
      }),
    );
    expect(gravity(root).exports).toEqual(['Alias', 'Card']);
  });

  it('36c853a2/2899e447: a re-exported value-bearing namespace is kept', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export { Widgets } from './widgets';\n",
        'widgets.d.ts':
          'type ButtonType = () => null;\nexport declare namespace Widgets { const Button: ButtonType; }\n',
      }),
    );
    expect(gravity(root).exports).toEqual(['Widgets']);
  });

  it('36c853a2: a type-only namespace is not registered as a value', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "export { Types } from './types';\nexport declare const Real: () => null;\n",
        'types.d.ts': 'export declare namespace Types { interface A { a: string } }\n',
      }),
    );
    expect(gravity(root).exports).toEqual(['Real']);
  });

  it('b9059002/1dd46d03: `export { default as Card }` of a default interface is not registered', () => {
    const root = makeTree(
      uikit({
        'index.d.ts':
          "export { default as Card } from './card';\nexport { default as Chip } from './chip';\n",
        'card.d.ts': 'export default interface CardProps { a?: string }\n',
        'chip.d.ts': 'declare const Chip: () => null;\nexport default Chip;\n',
      }),
    );
    expect(gravity(root).exports).toEqual(['Chip']);
  });

  it('1dd46d03: a locally imported type-only default is not re-exported as a value', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "import Card from './card';\nexport { Card };\n",
        'card.d.ts': 'export default interface CardProps { a?: string }\n',
      }),
    );
    expect(gravity(root).exports).toEqual([]);
  });

  it('27fccb07: an import-equals binding is kept in a module-less export list', () => {
    const root = makeTree(
      uikit({
        'index.d.ts': "import Controls = require('./controls');\nexport { Controls };\n",
        'controls.d.ts': 'export declare const Toggle: () => null;\n',
      }),
    );
    expect(gravity(root).exports).toEqual(['Controls']);
  });
});

describe('rio round 3: gravity extractor Button contract', () => {
  it('6e8009a7: MemoExoticComponent<T> resolves the wrapped component signature', () => {
    const root = buttonFile(
      "import * as React from 'react';\n" +
        'export declare const Button: React.MemoExoticComponent<(props: { size: number }) => JSX.Element>;\n',
    );
    expect(buttonProps(root)).toEqual(['size']);
  });

  it('ebf93a1b: Omit<P, K> sees the literal bound to K through a generic alias', () => {
    const root = buttonFile(
      'type Without<P, K extends keyof P> = Omit<P, K>;\n' +
        "type Props = Without<{ size: number; hidden: boolean }, 'hidden'>;\n" +
        'export declare const Button: (props: Props) => null;\n',
    );
    expect(buttonProps(root)).toEqual(['size']);
  });

  it('7540fd65: Omit<Base, K> with only the key parameter substituted', () => {
    const root = buttonFile(
      'interface Base { size?: number; disabled?: boolean }\n' +
        'type Without<K extends keyof Base> = Omit<Base, K>;\n' +
        "export declare const Button: (props: Without<'disabled'>) => null;\n",
    );
    expect(buttonProps(root)).toEqual(['size']);
  });

  it('71b1e4d6/c6d4a022: an aliased React FC import is recognized as a wrapper', () => {
    const root = buttonFile(
      "import type { FC as Component } from 'react';\n" +
        'export declare const Button: Component<{ tone?: string }>;\n',
    );
    expect(buttonProps(root)).toEqual(['tone']);
  });

  it('71b1e4d6: a local type named FC is not treated as React FC', () => {
    const root = buttonFile(
      'interface FC<Tag> { (props: { local?: string }): null }\n' +
        "export declare const Button: FC<{ notProps?: string }>;\n",
    );
    expect(buttonProps(root)).toEqual(['local']);
  });

  it('d947a181: an interface extending React.FC<P> contributes its call signature', () => {
    const root = buttonFile(
      "import * as React from 'react';\n" +
        'interface Control<P> extends React.FC<P> {}\n' +
        'export declare const Button: Control<{ size: number }>;\n',
    );
    expect(buttonProps(root)).toEqual(['size']);
  });

  it('acf7ac76: call signatures inherited from a callable base interface', () => {
    const root = buttonFile(
      'interface Callable<P> { (props: P): null }\n' +
        'interface Control<P> extends Callable<P> {}\n' +
        'export declare const Button: Control<{ tone?: string }>;\n',
    );
    expect(buttonProps(root)).toEqual(['tone']);
  });

  it('f61bad51/7394d8ee: `export { Internal as default }` supplies the Button contract', () => {
    const root = buttonFile("export { default as Button } from './impl';\n", {
      'impl.d.ts': 'declare function Internal(props: { tone?: string }): null;\nexport { Internal as default };\n',
    });
    expect(buttonProps(root)).toEqual(['tone']);
  });

  it('2ae3facd/b3d10eca: a direct zero-argument Button does not borrow a star target contract', () => {
    const root = buttonFile("export declare function Button(): null;\nexport * from './legacy';\n", {
      'legacy.d.ts': 'export declare function Button(props: { legacy: boolean }): null;\n',
    });
    expect(buttonProps(root)).toEqual([]);
  });

  it('2e752735: a callable interface imported through a type re-export barrel resolves', () => {
    const root = buttonFile(
      "import type { Control } from './types';\n" +
        'export declare const Button: Control<{ size?: number }>;\n',
      {
        'types.d.ts': "export type { Control } from './control';\n",
        'control.d.ts': 'export interface Control<P> { (props: P): null }\n',
      },
    );
    expect(buttonProps(root)).toEqual(['size']);
  });
});
