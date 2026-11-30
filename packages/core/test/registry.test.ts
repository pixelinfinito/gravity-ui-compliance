import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validatePolicy } from '../src/policy/index.js';
import { loadRegistry } from '../src/registry/index.js';

function createFixtureWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-registry-'));

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fixture-repo', private: true }, null, 2),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'fixture-repo', lockfileVersion: 3 }, null, 2),
  );

  // Allowlisted @gravity-ui/uikit stub (v7/v8 polymorphic Button shape + CSS tokens/classes)
  const uikitDir = path.join(root, 'node_modules', '@gravity-ui', 'uikit');
  fs.mkdirSync(path.join(uikitDir, 'build', 'esm', 'components', 'Button'), { recursive: true });
  fs.mkdirSync(path.join(uikitDir, 'styles'), { recursive: true });
  fs.writeFileSync(
    path.join(uikitDir, 'package.json'),
    JSON.stringify(
      {
        name: '@gravity-ui/uikit',
        version: '7.51.1',
        exports: {
          '.': {
            types: './build/esm/index.d.ts',
            import: './build/esm/index.js',
          },
          './styles/styles.css': './styles/styles.css',
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(uikitDir, 'build', 'esm', 'index.d.ts'),
    `export * from './components/Button/Button';\nexport declare const Card: any;\nexport declare const TextInput: any;\n`,
  );
  fs.writeFileSync(
    path.join(uikitDir, 'build', 'esm', 'components', 'Button', 'Button.d.ts'),
    `import type React from 'react';
export interface ButtonCommonProps {
  view?: 'normal' | 'action' | 'outlined';
  size?: 's' | 'm' | 'l';
  pin?: 'round-round' | 'brick-brick';
  width?: 'auto' | 'max';
  selected?: boolean;
  disabled?: boolean;
  loading?: boolean;
  extraProps?: Record<string, unknown>;
  qa?: string;
  children?: React.ReactNode;
}
export interface ButtonButtonProps extends ButtonCommonProps, React.ButtonHTMLAttributes<HTMLButtonElement> {}
export interface ButtonLinkProps extends ButtonCommonProps, React.AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
  target?: string;
}
export type ButtonProps<T extends React.ElementType = 'button'> = ButtonButtonProps | ButtonLinkProps;
export declare const Button: <T extends React.ElementType = 'button'>(props: ButtonProps<T>) => JSX.Element;
`,
  );
  fs.writeFileSync(
    path.join(uikitDir, 'styles', 'styles.css'),
    `:root {
  --g-color-base-background: #fff;
  --g-color-text-primary: #111;
  --g-color-private-brand-500: #ff0;
  --g-button-border-radius: 4px;
  --_g-button-height: 28px;
}
.g-button { display: inline-flex; }
.g-root_theme_dark { color-scheme: dark; }
.Settings-module__gn-settings___RP-Ow { display: block; }
`,
  );

  // Unlisted @gravity-ui/unlisted-kit — must NOT be scanned by policy-scoped registry
  const unlistedDir = path.join(root, 'node_modules', '@gravity-ui', 'unlisted-kit');
  fs.mkdirSync(unlistedDir, { recursive: true });
  fs.writeFileSync(
    path.join(unlistedDir, 'package.json'),
    JSON.stringify({ name: '@gravity-ui/unlisted-kit', version: '1.0.0', types: 'index.d.ts' }),
  );
  fs.writeFileSync(path.join(unlistedDir, 'index.d.ts'), 'export declare const UnlistedComp: any;\n');
  fs.writeFileSync(path.join(unlistedDir, 'styles.css'), ':root { --gunlisted-color: red; }\n.gunlisted-box {}');

  // Local design-system package with both transparent re-export and custom wrapper Button
  const uiSrc = path.join(root, 'packages', 'ui', 'src');
  fs.mkdirSync(uiSrc, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'packages', 'ui', 'package.json'),
    JSON.stringify({ name: '@example/ui', version: '0.1.0', main: 'src/index.ts' }),
  );
  fs.writeFileSync(
    path.join(uiSrc, 'CustomButton.tsx'),
    `import { Button as GravityButton } from '@gravity-ui/uikit';
export interface CustomButtonProps {
  intent?: 'primary' | 'secondary';
  size?: 's' | 'm' | 'l';
  disabled?: boolean;
  onClick?: () => void;
  children?: unknown;
}
export function CustomButton(props: CustomButtonProps) {
  return props.children;
}
`,
  );
  fs.writeFileSync(
    path.join(uiSrc, 'index.ts'),
    `export { Button, Card } from '@gravity-ui/uikit';
export { CustomButton } from './CustomButton';
`,
  );

  const policy = validatePolicy({
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
    sources: { include: ['apps/**/*.{ts,tsx,css}'] },
    forbiddenIntrinsicElements: ['button'],
    forbiddenIntrinsicProps: ['on*'],
    forbiddenClassPrefixes: ['.g-'],
    allowedThemeRoots: ['.g-root_theme_dark'],
    forbiddenColorLiterals: ['hex'],
  });

  return { root, policy };
}

describe('package-registry', () => {
  it('lazily caches registry, hits cache on repeat run, and invalidates on design-system export or lockfile changes', () => {
    const { root, policy } = createFixtureWorkspace();
    try {
      const run1 = loadRegistry(root, policy);
      expect(run1.cacheHit).toBe(false);
      expect(fs.existsSync(run1.cachePath)).toBe(true);
      expect(run1.cachePath).toContain(path.join('node_modules', '.cache', 'gravity-ui-compliance'));

      // Second run: cache hit and identical content
      const run2 = loadRegistry(root, policy);
      expect(run2.cacheHit).toBe(true);
      expect(JSON.stringify(run2.registry)).toBe(JSON.stringify(run1.registry));

      // Policy-scoped: only @gravity-ui/uikit scanned, NOT @gravity-ui/unlisted-kit
      expect(Object.keys(run1.registry.gravityPackages)).toEqual(['@gravity-ui/uikit']);
      expect(run1.registry.allDeclaredCssVariables).not.toContain('--gunlisted-color');

      // CSS extraction & CSS Module unwrapping
      const uikit = run1.registry.gravityPackages['@gravity-ui/uikit']!;
      expect(uikit.css.declaredCssVariables).toContain('--g-color-base-background');
      expect(uikit.css.classification.publicSemanticTokens).toContain('--g-color-base-background');
      expect(uikit.css.classification.privatePaletteTokens).toContain('--g-color-private-brand-500');
      expect(uikit.css.classification.componentVars).toContain('--g-button-border-radius');
      expect(uikit.css.classification.internalCalcVars).toContain('--_g-button-height');
      expect(uikit.css.internalClassPrefixes).toContain('g-');
      expect(uikit.css.internalClassPrefixes).toContain('gn-');

      // Polymorphic Button props extraction
      const buttonContract = uikit.polymorphicComponents.Button;
      expect(buttonContract).toBeDefined();
      expect(buttonContract?.declaredProps).toEqual(
        expect.arrayContaining(['view', 'size', 'pin', 'width', 'selected', 'disabled', 'loading', 'href', 'qa']),
      );
      expect(buttonContract?.allowsHtmlProps).toBe(true);

      // Design-system transparent re-export vs custom wrapper distinction
      expect(run1.registry.designSystem.exports).toEqual(['Button', 'Card', 'CustomButton']);
      expect(run1.registry.designSystem.components.Button).toMatchObject({
        kind: 'transparent-gravity-reexport',
        gravitySource: { package: '@gravity-ui/uikit', importName: 'Button' },
      });
      expect(run1.registry.designSystem.components.CustomButton).toMatchObject({
        kind: 'custom-wrapper',
        declaredProps: ['children', 'disabled', 'intent', 'onClick', 'size'],
        allowsHtmlProps: false,
      });

      // Rename a local design-system export WITHOUT touching lockfile or policy -> invalidates cache
      fs.writeFileSync(
        path.join(root, 'packages', 'ui', 'src', 'index.ts'),
        `export { Button, Card } from '@gravity-ui/uikit';\nexport { CustomButton as ActionButton } from './CustomButton';\n`,
      );
      const run3 = loadRegistry(root, policy);
      expect(run3.cacheHit).toBe(false);
      expect(run3.cacheKey).not.toBe(run1.cacheKey);
      expect(run3.registry.designSystem.exports).toEqual(['ActionButton', 'Button', 'Card']);
      expect(run3.registry.designSystem.components.ActionButton?.declaredProps).toContain('intent');

      // Change lockfile -> invalidates cache
      fs.writeFileSync(
        path.join(root, 'package-lock.json'),
        JSON.stringify({ name: 'fixture-repo', lockfileVersion: 3, updated: true }, null, 2),
      );
      const run4 = loadRegistry(root, policy);
      expect(run4.cacheHit).toBe(false);
      expect(run4.cacheKey).not.toBe(run3.cacheKey);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
