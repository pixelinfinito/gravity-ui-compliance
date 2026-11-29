import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { checkDependencyPolicy } from '../src/checks/dependencies.js';
import { checkUntrackedRouteDir } from '../src/checks/truecanvas.js';
import { runTypecheckGate } from '../src/checks/typecheck.js';
import { createEslintConfig } from '../src/eslint/index.js';
import { validatePolicy } from '../src/policy/index.js';
import { loadRegistry } from '../src/registry/index.js';
import { createStylelintConfig } from '../src/stylelint/index.js';

function createRuleTestWorkspace(uikitVersion: '7.51.1' | '8.3.0' = '7.51.1') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-rules-'));

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'neutral-fixture',
        private: true,
        dependencies: {
          '@gravity-ui/uikit': uikitVersion,
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'neutral-fixture', lockfileVersion: 3 }, null, 2),
  );

  // @gravity-ui/uikit stub (v7 or v8 Button props + CSS tokens/classes)
  const uikitDir = path.join(root, 'node_modules', '@gravity-ui', 'uikit');
  fs.mkdirSync(path.join(uikitDir, 'build', 'esm', 'components', 'Button'), { recursive: true });
  fs.mkdirSync(path.join(uikitDir, 'styles'), { recursive: true });
  fs.writeFileSync(
    path.join(uikitDir, 'package.json'),
    JSON.stringify({
      name: '@gravity-ui/uikit',
      version: uikitVersion,
      exports: {
        '.': { types: './build/esm/index.d.ts', import: './build/esm/index.js' },
      },
    }),
  );
  fs.writeFileSync(
    path.join(uikitDir, 'build', 'esm', 'index.d.ts'),
    `export * from './components/Button/Button';\nexport declare const Card: any;\nexport declare const Dialog: any;\n`,
  );
  const v8Extra = uikitVersion.startsWith('8.') ? '  onlyIcon?: boolean;\n' : '  extraProps?: Record<string, unknown>;\n';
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
${v8Extra}  qa?: string;
  children?: React.ReactNode;
}
export interface ButtonButtonProps extends ButtonCommonProps, React.ButtonHTMLAttributes<HTMLButtonElement> {}
export interface ButtonLinkProps extends ButtonCommonProps, React.AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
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
  --g-button-border-radius: 4px;
  --_g-button-height: 28px;
}
.g-button { display: inline-flex; }
.g-root_theme_dark { color-scheme: dark; }
`,
  );

  // Local design-system package (@example/ui at packages/ui)
  const uiSrc = path.join(root, 'packages', 'ui', 'src');
  fs.mkdirSync(uiSrc, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'packages', 'ui', 'package.json'),
    JSON.stringify({ name: '@example/ui', version: '0.1.0', main: 'src/index.ts' }),
  );
  fs.writeFileSync(
    path.join(uiSrc, 'CustomButton.tsx'),
    `export interface CustomButtonProps {
  intent?: 'primary' | 'secondary';
  size?: 's' | 'm' | 'l';
  children?: unknown;
  onClick?: () => void;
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
export const TextInput = () => null;
export const Link = () => null;
`,
  );

  const policy = validatePolicy({
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: { '@gravity-ui/uikit': uikitVersion },
    sources: {
      include: ['apps/**/*.{ts,tsx,css}', 'packages/ui/src/**/*.{ts,tsx}', 'canvas/**/*.canvas.tsx'],
      exclude: ['**/*.test.ts'],
    },
    forbiddenIntrinsicElements: [
      { selector: 'button', replacement: 'Button' },
      { selector: 'input:not([type=hidden])', replacement: 'TextInput' },
      { selector: 'a[href]', replacement: 'Link' },
      { selector: 'table' },
    ],
    forbiddenIntrinsicProps: ['role', 'tabIndex', 'contentEditable', 'on*'],
    forbiddenClassPrefixes: ['.g-'],
    allowedThemeRoots: ['.g-root_theme_dark'],
    forbiddenColorLiterals: ['hex', 'rgb', 'rgba', 'hsl', 'hsla', 'named'],
    restrictedEntryPoints: [
      {
        entryPoint: '@example/ui/admin',
        allowedApps: ['apps/admin/**'],
        deniedApps: ['apps/web/**'],
      },
    ],
    deniedLibraries: [{ package: '@mui/material', reason: 'Use @example/ui.' }],
    accessibilityException: {
      path: 'packages/ui/src/SkipLink.tsx',
      allowedIntrinsicElements: ['a'],
      allowedIntrinsicProps: ['tabIndex', 'onClick'],
    },
    truecanvas: {
      enabled: true,
      canvasGlobs: ['canvas/**/*.canvas.tsx'],
      routeDir: 'apps/web/app/truecanvas',
    },
  });

  const { registry } = loadRegistry(root, policy);
  const eslintConfig = createEslintConfig({ policy, registry, cwd: root });
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: eslintConfig,
  });

  const stylelintConfig = createStylelintConfig({ policy, registry, cwd: root });

  return { root, policy, registry, eslint, stylelintConfig };
}

async function lintText(eslint: ESLint, root: string, relFile: string, code: string) {
  const results = await eslint.lintText(code, { filePath: path.join(root, relFile) });
  return results[0]?.messages ?? [];
}

describe('gate-lint-rules (Tasks 3.1 - 3.4)', () => {
  it('3.1: enforces wrapper import boundary, allowlist/pin check, optional denylist, and restricted entry points', async () => {
    const { root, policy, eslint } = createRuleTestWorkspace();
    try {
      // App importing Gravity Button directly -> fails naming @example/ui Button
      const directMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Direct.tsx',
        `import { Button, Dialog } from '@gravity-ui/uikit';\nexport const X = () => <Button>Hi</Button>;\nexport const D = Dialog;\n`,
      );
      const boundaryMsgs = directMsgs.filter(
        (m) => m.ruleId === 'gravity-compliance/no-direct-gravity-import',
      );
      expect(boundaryMsgs.length).toBe(2);
      expect(boundaryMsgs[0]?.message).toContain('Use "Button" from "@example/ui"');
      // Dialog is NOT exported by @example/ui -> directs author to add & export it
      expect(boundaryMsgs[1]?.message).toContain('Add and export this primitive in "@example/ui"');
      expect(boundaryMsgs[1]?.message).not.toContain('Use "Dialog" from "@example/ui"');

      // Design-system package importing allowlisted @gravity-ui/uikit -> passes boundary
      const dsMsgs = await lintText(
        eslint,
        root,
        'packages/ui/src/Wrapper.tsx',
        `import { Button } from '@gravity-ui/uikit';\nexport const W = () => <Button view="action">Ok</Button>;\n`,
      );
      expect(dsMsgs.filter((m) => m.ruleId === 'gravity-compliance/no-direct-gravity-import')).toEqual([]);

      // Unlisted Gravity package fails even inside packages/ui
      const unlistedMsgs = await lintText(
        eslint,
        root,
        'packages/ui/src/Unlisted.tsx',
        `import { Chart } from '@gravity-ui/charts';\nexport const C = Chart;\n`,
      );
      expect(unlistedMsgs.some((m) => m.message.includes('not in policy.gravityAllowlist'))).toBe(true);

      // Optional denied library fails directing to @example/ui
      const deniedLibMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Mui.tsx',
        `import { Button } from '@mui/material';\nexport const M = Button;\n`,
      );
      expect(deniedLibMsgs.some((m) => m.message.includes('policy.deniedLibraries'))).toBe(true);

      // Restricted entry points: denied in apps/web, allowed in apps/admin
      const deniedEntryMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Page.tsx',
        `import { AdminPanel } from '@example/ui/admin';\nexport const P = AdminPanel;\n`,
      );
      expect(
        deniedEntryMsgs.some((m) => m.ruleId === 'gravity-compliance/restricted-entry-points'),
      ).toBe(true);

      const allowedEntryMsgs = await lintText(
        eslint,
        root,
        'apps/admin/src/Page.tsx',
        `import { AdminPanel } from '@example/ui/admin';\nexport const P = AdminPanel;\n`,
      );
      expect(
        allowedEntryMsgs.filter((m) => m.ruleId === 'gravity-compliance/restricted-entry-points'),
      ).toEqual([]);

      // Dependency manifest allowlist & pin checks
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify(
          {
            name: 'neutral-fixture',
            dependencies: {
              '@gravity-ui/uikit': '^7.51.1',
              '@gravity-ui/charts': '2.1.0',
              '@mui/material': '6.0.0',
            },
          },
          null,
          2,
        ),
      );
      const depViolations = checkDependencyPolicy(root, policy);
      expect(depViolations.some((v) => v.ruleId === 'gravity-compliance/gravity-version-pin')).toBe(true);
      expect(depViolations.some((v) => v.ruleId === 'gravity-compliance/gravity-allowlist')).toBe(true);
      expect(depViolations.some((v) => v.ruleId === 'gravity-compliance/denied-library')).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('3.2: enforces forbidden intrinsic elements, forbidden intrinsic props, no-restyle, and single a11y exception path', async () => {
    const { root, eslint } = createRuleTestWorkspace();
    try {
      // Forbidden intrinsic elements with attribute selectors
      const elemMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Form.tsx',
        `export function Form() {
  return (
    <div>
      <button type="button">Save</button>
      <input type="text" />
      <input type="hidden" name="csrf" value="1" />
      <a href="/home">Home</a>
      <table />
    </div>
  );
}
`,
      );
      const elemErrors = elemMsgs.filter(
        (m) => m.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
      );
      expect(elemErrors.length).toBe(4); // button, input[text], a[href], table; input[hidden] passes!
      expect(elemErrors[0]?.message).toContain('Use "Button" from "@example/ui"');
      expect(elemErrors[1]?.message).toContain('Use "TextInput" from "@example/ui"');
      expect(elemErrors[2]?.message).toContain('Use "Link" from "@example/ui"');
      expect(elemErrors[3]?.message).toContain('Add and export this primitive in "@example/ui"');
      expect(elemErrors.every((m) => !m.fix)).toBe(true);

      // Forbidden intrinsic props on raw div
      const propMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Clickable.tsx',
        `export const C = () => <div role="button" tabIndex={0} onClick={() => {}}>Click</div>;\n`,
      );
      const propErrors = propMsgs.filter(
        (m) => m.ruleId === 'gravity-compliance/no-forbidden-intrinsic-props',
      );
      expect(propErrors.length).toBe(3);

      // Fail closed on opaque spread on guarded intrinsic
      const spreadMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Spread.tsx',
        `export const S = (props: Record<string, string>) => <input type="hidden" {...props} />;\n`,
      );
      expect(spreadMsgs.some((m) => m.message.includes('Unanalysable'))).toBe(true);

      // no-restyle on design-system components
      const restyleMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Restyle.tsx',
        `import { Button, Card } from '@example/ui';
export const R = () => (
  <>
    <Button className="custom">Hi</Button>
    <Card style={{ padding: 8 }}>Body</Card>
  </>
);
`,
      );
      const restyleErrors = restyleMsgs.filter((m) => m.ruleId === 'gravity-compliance/no-restyle');
      expect(restyleErrors.length).toBe(2);
      expect(restyleErrors.every((m) => !m.fix)).toBe(true);

      // Accessibility exception works ONLY at configured path, fails when moved into app
      const a11yAllowed = await lintText(
        eslint,
        root,
        'packages/ui/src/SkipLink.tsx',
        `export const SkipLink = () => <a href="#main" tabIndex={0}>Skip</a>;\n`,
      );
      expect(
        a11yAllowed.filter((m) => m.ruleId?.startsWith('gravity-compliance/')),
      ).toEqual([]);

      const a11yMoved = await lintText(
        eslint,
        root,
        'apps/web/src/SkipLink.tsx',
        `export const SkipLink = () => <a href="#main" tabIndex={0}>Skip</a>;\n`,
      );
      expect(
        a11yMoved.some((m) => m.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements'),
      ).toBe(true);
      expect(
        a11yMoved.some((m) => m.ruleId === 'gravity-compliance/no-forbidden-intrinsic-props'),
      ).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('3.3: enforces polymorphic <Button> props (v7 and v8), custom wrapper contracts, as any casts, and tsc --noEmit', async () => {
    for (const version of ['7.51.1', '8.3.0'] as const) {
      const { root, eslint } = createRuleTestWorkspace(version);
      try {
        // Undeclared prop on transparently re-exported Button fails in both v7 and v8
        const badReexport = await lintText(
          eslint,
          root,
          'apps/web/src/BadBtn.tsx',
          `import { Button, CustomButton } from '@example/ui';
export const Page = () => (
  <>
    <Button view="action" nonExistentProp="bad">Bad</Button>
    <Button view={'action' as any}>Cast</Button>
    <CustomButton intent="primary">Valid Wrapper</CustomButton>
    <CustomButton nonExistentWrapperProp="bad">Bad Wrapper</CustomButton>
  </>
);
`,
        );
        const propRuleMsgs = badReexport.filter(
          (m) => m.ruleId === 'gravity-compliance/valid-component-props',
        );
        expect(propRuleMsgs.some((m) => m.message.includes('"nonExistentProp"'))).toBe(true);
        expect(propRuleMsgs.some((m) => m.message.includes('as any'))).toBe(true);
        expect(propRuleMsgs.some((m) => m.message.includes('"nonExistentWrapperProp"'))).toBe(true);
        expect(propRuleMsgs.some((m) => m.message.includes('"intent"'))).toBe(false);

        // Also check direct @gravity-ui/uikit Button inside design-system package
        const directBadBtn = await lintText(
          eslint,
          root,
          'packages/ui/src/DirectBadBtn.tsx',
          `import { Button } from '@gravity-ui/uikit';
export const B = () => <Button nonExistentProp="bad">Bad</Button>;
`,
        );
        expect(
          directBadBtn.some(
            (m) =>
              m.ruleId === 'gravity-compliance/valid-component-props' &&
              m.message.includes('"nonExistentProp"'),
          ),
        ).toBe(true);

        // TypeScript tsc --noEmit catches type error cleanly
        fs.mkdirSync(path.join(root, 'apps', 'web', 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(root, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext' },
            include: ['apps/web/src/type-error.ts'],
          }),
        );
        fs.writeFileSync(
          path.join(root, 'apps', 'web', 'src', 'type-error.ts'),
          `export const n: number = 'not-a-number';\n`,
        );
        const tsViolations = runTypecheckGate(root);
        expect(tsViolations.some((v) => v.ruleId === 'tsc/TS2322')).toBe(true);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it('3.4: enforces hardcoded colors, unknown tokens, unsafe overrides with allowed theme roots, raw suppressions, canvas linting, and untracked routeDir', async () => {
    const { root, policy, eslint, stylelintConfig } = createRuleTestWorkspace();
    try {
      // Stylelint rules: hardcoded colors, unknown tokens, unsafe overrides, raw suppressions
      const cssCode = `
/* stylelint-disable */
.g-root_theme_dark {
  color: var(--g-color-text-primary);
}
.g-button {
  color: #ffffff;
  background: rgb(0, 0, 0);
  border-color: var(--g-color-base-nonexistent);
}
[class*="g-"] {
  height: var(--_g-button-height);
}
.app-box {
  padding: var(--app-custom-space);
}
`;
      const slResult = await stylelint.lint({
        code: cssCode,
        codeFilename: path.join(root, 'apps/web/src/styles.css'),
        config: stylelintConfig,
        ignoreDisables: true,
      });
      const warnings = slResult.results[0]?.warnings ?? [];
      expect(warnings.some((w) => w.rule === 'gravity-compliance/no-raw-suppressions')).toBe(true);
      expect(
        warnings.some(
          (w) => w.rule === 'gravity-compliance/no-unsafe-overrides' && w.text.includes('.g-button'),
        ),
      ).toBe(true);
      expect(
        warnings.some(
          (w) =>
            w.rule === 'gravity-compliance/no-unsafe-overrides' &&
            w.text.includes('[class*="g-"]'),
        ),
      ).toBe(true);
      expect(
        warnings.some(
          (w) =>
            w.rule === 'gravity-compliance/no-unsafe-overrides' &&
            w.text.includes('g-root_theme_dark'),
        ),
      ).toBe(false);
      expect(
        warnings.filter((w) => w.rule === 'gravity-compliance/no-hardcoded-colors').length,
      ).toBe(2);
      expect(
        warnings.some(
          (w) =>
            w.rule === 'gravity-compliance/no-unknown-tokens' &&
            w.text.includes('--g-color-base-nonexistent'),
        ),
      ).toBe(true);
      expect(
        warnings.some(
          (w) =>
            w.rule === 'gravity-compliance/no-unknown-tokens' &&
            w.text.includes('--_g-button-height'),
        ),
      ).toBe(true);
      expect(
        warnings.some((w) => w.text.includes('--app-custom-space')),
      ).toBe(false);

      // ESLint raw suppressions (blanket, preset rule-named, @ts-ignore, @ts-expect-error, @ts-nocheck)
      const suppMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Suppressions.tsx',
        `// @ts-nocheck
// eslint-disable-next-line
// eslint-disable-next-line jsx-a11y/alt-text
export const Img = () => <img src="x.png" />;
// @ts-expect-error
export const a = 1;
// @ts-ignore
export const b = 2;
`,
      );
      const rawSupp = suppMsgs.filter((m) => m.ruleId === 'gravity-compliance/no-raw-suppressions');
      expect(rawSupp.length).toBe(5);
      // Because noInlineConfig: true is active, jsx-a11y/alt-text STILL fires!
      expect(suppMsgs.some((m) => m.ruleId === 'jsx-a11y/alt-text')).toBe(true);

      // ESLint inline style colors & unknown tokens
      const inlineMsgs = await lintText(
        eslint,
        root,
        'apps/web/src/Inline.tsx',
        `export const Box = () => <div style={{ color: '#fff', background: 'var(--g-color-base-fake)' }} />;\n`,
      );
      expect(
        inlineMsgs.some((m) => m.ruleId === 'gravity-compliance/no-hardcoded-colors'),
      ).toBe(true);
      expect(
        inlineMsgs.some((m) => m.ruleId === 'gravity-compliance/no-unknown-tokens'),
      ).toBe(true);

      // Truecanvas canvas file: permits <Canvas>/<Frame> from "truecanvas", fails on raw <button>
      const validCanvas = await lintText(
        eslint,
        root,
        'canvas/main.canvas.tsx',
        `import { Canvas, Frame } from 'truecanvas';
import { Button } from '@example/ui';
export default function MainCanvas() {
  return (
    <Canvas>
      <Frame name="Primary">
        <Button view="action">Save</Button>
      </Frame>
    </Canvas>
  );
}
`,
      );
      expect(
        validCanvas.filter((m) => m.ruleId?.startsWith('gravity-compliance/')),
      ).toEqual([]);

      const badCanvas = await lintText(
        eslint,
        root,
        'canvas/bad.canvas.tsx',
        `import { Canvas, Frame } from 'truecanvas';
export default function BadCanvas() {
  return (
    <Canvas>
      <Frame name="Bad">
        <button type="button">Raw</button>
      </Frame>
    </Canvas>
  );
}
`,
      );
      expect(
        badCanvas.some((m) => m.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements'),
      ).toBe(true);

      // Untracked routeDir check in a real temporary git repo
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
      const routeFile = path.join(root, 'apps/web/app/truecanvas/page.tsx');
      fs.mkdirSync(path.dirname(routeFile), { recursive: true });
      fs.writeFileSync(routeFile, 'export default function Page() { return null; }\n');
      // Untracked -> passes
      expect(checkUntrackedRouteDir(root, policy)).toEqual([]);
      // Staged -> fails!
      execFileSync('git', ['add', 'apps/web/app/truecanvas/page.tsx'], { cwd: root, stdio: 'ignore' });
      const trackedViolations = checkUntrackedRouteDir(root, policy);
      expect(trackedViolations.length).toBe(1);
      expect(trackedViolations[0]?.ruleId).toBe('gravity-compliance/no-tracked-truecanvas-routedir');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
