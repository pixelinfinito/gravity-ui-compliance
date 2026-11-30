import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/index.js';

const NEUTRAL_POLICY = {
  schemaVersion: 1,
  designSystem: {
    package: '@example/ui',
    path: 'packages/ui',
  },
  gravityAllowlist: {
    '@gravity-ui/uikit': '7.51.1',
  },
  sources: {
    include: ['apps/**/*.{ts,tsx,css}', 'packages/ui/src/**/*.{ts,tsx}', 'canvas/**/*.canvas.tsx'],
    exclude: ['**/*.test.ts'],
  },
  forbiddenIntrinsicElements: [
    { selector: 'button', replacement: 'Button' },
    { selector: 'input:not([type=hidden])', replacement: 'TextInput' },
    { selector: 'a[href]', replacement: 'Link' },
  ],
  forbiddenIntrinsicProps: ['role', 'tabIndex', 'contentEditable', 'on*'],
  forbiddenClassPrefixes: ['.g-'],
  allowedThemeRoots: ['.g-root_theme_dark', '.g-root_theme_light'],
  forbiddenColorLiterals: ['hex', 'rgb', 'rgba', 'hsl', 'hsla', 'named'],
  restrictedEntryPoints: [
    {
      entryPoint: '@example/ui/admin',
      allowedApps: ['apps/admin/**'],
      deniedApps: ['apps/web/**'],
      reason: 'Admin primitives are restricted to apps/admin.',
    },
  ],
  accessibilityException: {
    path: 'packages/ui/src/SkipLink.tsx',
    allowedIntrinsicElements: ['a'],
    allowedIntrinsicProps: ['tabIndex', 'onClick'],
    reason: 'Single skip-navigation anchor owned by the design system.',
  },
  truecanvas: {
    enabled: true,
    canvasGlobs: ['canvas/**/*.canvas.tsx'],
    routeDir: 'apps/web/app/truecanvas',
  },
};

function createBaseNeutralRepo(extraFiles: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-neutral-fixture-'));

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'neutral-example-monorepo',
        private: true,
        dependencies: {
          '@gravity-ui/uikit': '7.51.1',
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'neutral-example-monorepo', lockfileVersion: 3 }, null, 2),
  );
  fs.writeFileSync(
    path.join(root, 'gravity-ui-compliance.policy.json'),
    JSON.stringify(NEUTRAL_POLICY, null, 2),
  );

  // @gravity-ui/uikit stub
  const uikitDir = path.join(root, 'node_modules', '@gravity-ui', 'uikit');
  fs.mkdirSync(path.join(uikitDir, 'build', 'esm', 'components', 'Button'), { recursive: true });
  fs.mkdirSync(path.join(uikitDir, 'styles'), { recursive: true });
  fs.writeFileSync(
    path.join(uikitDir, 'package.json'),
    JSON.stringify({
      name: '@gravity-ui/uikit',
      version: '7.51.1',
      exports: { '.': { types: './build/esm/index.d.ts', import: './build/esm/index.js' } },
    }),
  );
  fs.writeFileSync(
    path.join(uikitDir, 'build', 'esm', 'index.d.ts'),
    `export * from './components/Button/Button';\nexport declare const TextInput: any;\nexport declare const Link: any;\n`,
  );
  fs.writeFileSync(
    path.join(uikitDir, 'build', 'esm', 'components', 'Button', 'Button.d.ts'),
    `import type React from 'react';
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  view?: 'normal' | 'action' | 'outlined';
  size?: 's' | 'm' | 'l';
  children?: React.ReactNode;
}
export declare const Button: (props: ButtonProps) => JSX.Element;
`,
  );
  fs.writeFileSync(
    path.join(uikitDir, 'styles', 'styles.css'),
    `:root {
  --g-color-base-background: #ffffff;
  --g-color-text-primary: #111111;
}
.g-button { display: inline-flex; }
.g-root_theme_dark { color-scheme: dark; }
`,
  );

  // Neutral design-system wrapper (@example/ui)
  const uiSrc = path.join(root, 'packages', 'ui', 'src');
  fs.mkdirSync(uiSrc, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'packages', 'ui', 'package.json'),
    JSON.stringify({
      name: '@example/ui',
      version: '0.1.0',
      main: 'src/index.ts',
      dependencies: {
        '@gravity-ui/uikit': '7.51.1',
      },
    }),
  );
  fs.writeFileSync(
    path.join(uiSrc, 'index.ts'),
    `export { Button, Link, TextInput } from '@gravity-ui/uikit';\n`,
  );
  fs.writeFileSync(
    path.join(uiSrc, 'SkipLink.tsx'),
    `export function SkipLink() {\n  return <a href="#content" tabIndex={0}>Skip to content</a>;\n}\n`,
  );

  for (const [relPath, content] of Object.entries(extraFiles)) {
    const abs = path.join(root, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }

  return root;
}

async function runNeutralCheck(root: string) {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on('data', (c) => stdoutChunks.push(c.toString('utf8')));
  stderr.on('data', (c) => stderrChunks.push(c.toString('utf8')));

  const exitCode = await runCli(
    ['check', '--policy', 'gravity-ui-compliance.policy.json', '--format', 'json'],
    {
      cwd: root,
      io: { stdout, stderr },
      skipCompanionDiscovery: true,
    },
  );
  return {
    exitCode,
    report: JSON.parse(stdoutChunks.join('')),
    stderr: stderrChunks.join(''),
  };
}

describe('Phase 1 exit verification: neutral fixture suite (1 pass + 6 failures) (Task 4.2)', () => {
  it('valid fixture passes cleanly under the neutral policy', async () => {
    const root = createBaseNeutralRepo({
      'apps/web/src/ValidPage.tsx': `import { Button, Link, TextInput } from '@example/ui';

export function ValidPage() {
  return (
    <main>
      <input type="hidden" name="csrf" value="token" />
      <TextInput placeholder="Search" />
      <Button view="action">Submit</Button>
      <Link href="/docs">Docs</Link>
    </main>
  );
}
`,
      'apps/web/src/valid.css': `.g-root_theme_dark {
  background: var(--g-color-base-background);
  color: var(--g-color-text-primary);
}
`,
      'apps/admin/src/AdminPage.tsx': `import { AdminTable } from '@example/ui/admin';

export function AdminPage() {
  return <AdminTable />;
}
`,
      'canvas/main.canvas.tsx': `import { Canvas, Frame } from 'truecanvas';
import { Button } from '@example/ui';

export default function MainCanvas() {
  return (
    <Canvas>
      <Frame name="Default">
        <Button view="action">Action</Button>
      </Frame>
    </Canvas>
  );
}
`,
    });

    try {
      const { exitCode, report } = await runNeutralCheck(root);
      expect(report.violations).toEqual([]);
      expect(exitCode).toBe(0);
      expect(report.ok).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  const invalidCases: Array<{
    name: string;
    files: Record<string, string>;
    expectedRuleId: string;
  }> = [
    {
      name: '1. raw <button> rendered in an application file',
      files: {
        'apps/web/src/RawButton.tsx': `export function RawButton() {\n  return <button type="button">Save</button>;\n}\n`,
      },
      expectedRuleId: 'gravity-compliance/no-forbidden-intrinsic-elements',
    },
    {
      name: '2. application file importing directly from @gravity-ui/*',
      files: {
        'apps/web/src/DirectGravityImport.tsx': `import { Button } from '@gravity-ui/uikit';\nexport function DirectGravityImport() {\n  return <Button view="action">Save</Button>;\n}\n`,
      },
      expectedRuleId: 'gravity-compliance/no-direct-gravity-import',
    },
    {
      name: '3. accessibility exception pattern moved into an application file',
      files: {
        'apps/web/src/MovedSkipLink.tsx': `export function MovedSkipLink() {\n  return <a href="#content" tabIndex={0}>Skip to content</a>;\n}\n`,
      },
      expectedRuleId: 'gravity-compliance/no-forbidden-intrinsic-elements',
    },
    {
      name: '4. forbidden intrinsic prop passed on a raw intrinsic element',
      files: {
        'apps/web/src/ForbiddenIntrinsicProp.tsx': `export function ForbiddenIntrinsicProp() {\n  return <div role="button" tabIndex={0} onClick={() => {}}>Click</div>;\n}\n`,
      },
      expectedRuleId: 'gravity-compliance/no-forbidden-intrinsic-props',
    },
    {
      name: '5. Gravity internal class name targeted in application styles',
      files: {
        'apps/web/src/gravity-override.css': `.g-button {\n  padding: 12px;\n}\n`,
      },
      expectedRuleId: 'gravity-compliance/no-unsafe-overrides',
    },
    {
      name: '6. restricted entry point imported by a denied application',
      files: {
        'apps/web/src/DeniedRestrictedEntry.tsx': `import { AdminTable } from '@example/ui/admin';\nexport function DeniedRestrictedEntry() {\n  return <AdminTable />;\n}\n`,
      },
      expectedRuleId: 'gravity-compliance/restricted-entry-points',
    },
  ];

  for (const testCase of invalidCases) {
    it(`invalid fixture fails: ${testCase.name}`, async () => {
      const root = createBaseNeutralRepo(testCase.files);
      try {
        const { exitCode, report } = await runNeutralCheck(root);
        expect(exitCode).toBe(1);
        expect(report.ok).toBe(false);
        expect(
          report.violations.some((v: any) => v.ruleId === testCase.expectedRuleId),
        ).toBe(true);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it('verifies optional parser peer dependencies are not pulled into workspace node_modules', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    expect(fs.existsSync(path.join(repoRoot, 'node_modules', 'postcss-less'))).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, 'node_modules', 'postcss-html'))).toBe(false);
  });
});
