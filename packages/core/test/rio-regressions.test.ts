import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { detectForbiddenColorLiterals, extractVarReferences } from '../src/checks/colors.js';
import { checkDependencyPolicy } from '../src/checks/dependencies.js';
import { checkUntrackedRouteDir } from '../src/checks/truecanvas.js';
import { runTypecheckGate } from '../src/checks/typecheck.js';
import {
  clearCompanionCommands,
  registerCompanionCommand,
  runCli,
} from '../src/cli/index.js';
import { createEslintConfig } from '../src/eslint/index.js';
import { POLICY_JSON_SCHEMA, validatePolicy } from '../src/policy/index.js';
import { loadRegistry, resolveLockfile } from '../src/registry/index.js';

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

function basePolicyInput(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
    sources: {
      include: ['apps/**/*.{ts,tsx,css}', 'packages/ui/src/**/*.{ts,tsx}', 'canvas/**/*.canvas.tsx'],
      exclude: ['**/*.test.ts'],
    },
    forbiddenIntrinsicElements: [
      { selector: 'button', replacement: 'Button' },
      { selector: 'input:not([type=hidden])', replacement: 'TextInput' },
    ],
    forbiddenIntrinsicProps: ['role', 'tabIndex', 'on*'],
    forbiddenClassPrefixes: ['.g-'],
    allowedThemeRoots: ['.g-root_theme_dark'],
    forbiddenColorLiterals: ['hex', 'named'],
    truecanvas: {
      enabled: true,
      canvasGlobs: ['canvas/**/*.canvas.tsx'],
      routeDir: 'apps/web/app/truecanvas',
    },
    ...overrides,
  };
}

describe('Rio review regressions', () => {
  it('policy validator: strict SemVer, backslash paths, canvas subtree exclusion, and schema anyOf', () => {
    expect(() =>
      validatePolicy(basePolicyInput({ gravityAllowlist: { '@gravity-ui/uikit': '01.2.3' } })),
    ).toThrowError(/strict exact pinned SemVer/);
    expect(() =>
      validatePolicy(basePolicyInput({ gravityAllowlist: { '@gravity-ui/uikit': '1.2.3-alpha..1' } })),
    ).toThrowError(/strict exact pinned SemVer/);
    expect(() =>
      validatePolicy(
        basePolicyInput({ designSystem: { package: '@example/ui', path: '\\packages\\ui' } }),
      ),
    ).toThrowError(/valid relative path/);
    expect(() =>
      validatePolicy(
        basePolicyInput({
          sources: {
            include: ['apps/**/*.{ts,tsx}', 'canvas/**/*.canvas.tsx'],
            exclude: ['canvas/private/**'],
          },
        }),
      ),
    ).toThrowError(/may exclude non-routeDir canvas files/);

    expect(POLICY_JSON_SCHEMA.properties.restrictedEntryPoints.items.anyOf).toHaveLength(2);
  });

  it('registry: multi-hop barrel re-exports, manifest public entry, dist hash, parent lockfile, installed state, and prop extraction precision', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-reg-rio-'));
    try {
      // Parent monorepo lockfile + nested workspace package.json
      fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
      const wsDir = path.join(root, 'packages', 'app');
      fs.mkdirSync(wsDir, { recursive: true });
      fs.writeFileSync(path.join(wsDir, 'package.json'), JSON.stringify({ name: 'child-app' }));
      expect(resolveLockfile(wsDir).name).toBe('pnpm-lock.yaml');

      // Installed state invalidation: first run with uikit missing, then install uikit without touching lockfile
      const uiDir = path.join(root, 'packages', 'ui');
      fs.mkdirSync(path.join(uiDir, 'src'), { recursive: true });
      fs.mkdirSync(path.join(uiDir, 'dist'), { recursive: true });
      fs.writeFileSync(
        path.join(uiDir, 'package.json'),
        JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
        }),
      );
      // Conventional src/index.ts exports a decoy symbol; package.json#exports["."] points to dist/index.d.ts
      fs.writeFileSync(path.join(uiDir, 'src', 'index.ts'), `export const InternalOnly = 1;\n`);
      fs.writeFileSync(
        path.join(uiDir, 'dist', 'buttons.d.ts'),
        `export { Button } from '@gravity-ui/uikit';\n`,
      );
      fs.writeFileSync(
        path.join(uiDir, 'dist', 'types.d.ts'),
        `export interface BaseProps { a?: string; b?: string; size?: 's' | 'm'; }\nexport interface BillingAttributes { accountId?: string; }\n`,
      );
      fs.writeFileSync(
        path.join(uiDir, 'dist', 'wrappers.d.ts'),
        `import type React from 'react';
import type { BaseProps as Shared, BillingAttributes } from './types';
export type RebuiltProps = Omit<Shared, 'a'> & Shared & BillingAttributes;
export interface PickedProps extends Pick<Shared, 'size'> {}
export type OmittedHtmlProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'> & { label: string };
export declare function RebuiltBtn(props: RebuiltProps): JSX.Element;
export declare function PickedBtn(props: PickedProps): JSX.Element;
export declare function NoDisabledBtn(props: OmittedHtmlProps): JSX.Element;
`,
      );
      fs.writeFileSync(
        path.join(uiDir, 'dist', 'index.d.ts'),
        `export { Button } from './buttons';\nexport { RebuiltBtn, PickedBtn, NoDisabledBtn } from './wrappers';\n`,
      );

      const policy = validatePolicy(basePolicyInput());
      const beforeInstall = loadRegistry(root, policy);
      expect(beforeInstall.registry.gravityPackages['@gravity-ui/uikit']?.installed).toBe(false);
      // Manifest entry wins over src/index.ts
      expect(beforeInstall.registry.designSystem.exports).not.toContain('InternalOnly');
      // Multi-hop barrel preserves transparent-gravity-reexport contract!
      expect(beforeInstall.registry.designSystem.components.Button).toMatchObject({
        kind: 'transparent-gravity-reexport',
        gravitySource: { package: '@gravity-ui/uikit', importName: 'Button' },
      });
      // Per-branch cycle guard restores `a`, BillingAttributes does NOT grant HTML props
      expect(beforeInstall.registry.designSystem.components.RebuiltBtn).toMatchObject({
        kind: 'custom-wrapper',
        declaredProps: ['a', 'accountId', 'b', 'size'],
        allowsHtmlProps: false,
      });
      // Interface heritage Pick<Shared, 'size'> works
      expect(beforeInstall.registry.designSystem.components.PickedBtn).toMatchObject({
        kind: 'custom-wrapper',
        declaredProps: ['size'],
        allowsHtmlProps: false,
      });
      // Omit<ButtonHTMLAttributes, 'disabled'> records omittedHtmlProps
      expect(beforeInstall.registry.designSystem.components.NoDisabledBtn).toMatchObject({
        kind: 'custom-wrapper',
        allowsHtmlProps: true,
        omittedHtmlProps: ['disabled'],
      });

      // Now install @gravity-ui/uikit WITHOUT touching pnpm-lock.yaml -> cache MUST invalidate
      const uikitDir = path.join(root, 'node_modules', '@gravity-ui', 'uikit');
      fs.mkdirSync(uikitDir, { recursive: true });
      fs.writeFileSync(
        path.join(uikitDir, 'package.json'),
        JSON.stringify({ name: '@gravity-ui/uikit', version: '7.51.1', types: 'index.d.ts' }),
      );
      fs.writeFileSync(
        path.join(uikitDir, 'index.d.ts'),
        `export interface ButtonProps { view?: 'action'; }\nexport interface ButtonGroupProps { orientation?: 'horizontal'; }\nexport declare const Button: (props: ButtonProps) => JSX.Element;\nexport namespace Widgets { export const NestedOnly: any; }\n`,
      );

      const afterInstall = loadRegistry(root, policy);
      expect(afterInstall.cacheHit).toBe(false);
      expect(afterInstall.registry.gravityPackages['@gravity-ui/uikit']?.installed).toBe(true);
      // Bundled ButtonGroupProps does NOT leak orientation onto Button
      expect(
        afterInstall.registry.gravityPackages['@gravity-ui/uikit']?.polymorphicComponents.Button
          ?.declaredProps,
      ).toEqual(['view']);
      // Namespace-nested symbol is NOT advertised as top-level export
      expect(afterInstall.registry.gravityPackages['@gravity-ui/uikit']?.exports).not.toContain(
        'NestedOnly',
      );

      // Editing dist/index.d.ts invalidates cache
      fs.appendFileSync(path.join(uiDir, 'dist', 'index.d.ts'), `export declare const Extra: any;\n`);
      const afterDistEdit = loadRegistry(root, policy);
      expect(afterDistEdit.cacheHit).toBe(false);
      expect(afterDistEdit.registry.designSystem.exports).toContain('Extra');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('checks: colors, dependencies (aliases/JSON lines/null root/installed), truecanvas staged deletion, and typecheck errors', () => {
    // Named color ignored on animation-name, flagged on color
    expect(detectForbiddenColorLiterals('red', ['named'], 'animation-name')).toEqual([]);
    expect(detectForbiddenColorLiterals('red', ['named'], 'color')).toEqual([
      { kind: 'named', value: 'red' },
    ]);
    // Case-insensitive VAR(
    expect(extractVarReferences('VAR(--g-color-missing)')).toEqual(['--g-color-missing']);

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-checks-rio-'));
    try {
      const policy = validatePolicy(
        basePolicyInput({ deniedLibraries: ['@mui/material'] }),
      );

      // Manifest with valid pin in dependencies (line 4) and mismatched pin in peerDependencies (line 7) + npm aliases
      fs.writeFileSync(
        path.join(root, 'package.json'),
        `{
  "name": "dep-test",
  "dependencies": {
    "@gravity-ui/uikit": "7.51.1",
    "kit": "npm:@gravity-ui/charts@2.1.0",
    "bad": "npm:@mui/material@6.0.0"
  },
  "peerDependencies": {
    "@gravity-ui/uikit": "^7.51.1"
  }
}
`,
      );
      // Nested null manifest
      fs.mkdirSync(path.join(root, 'packages', 'broken'), { recursive: true });
      fs.writeFileSync(path.join(root, 'packages', 'broken', 'package.json'), 'null\n');
      // Unlisted installed Gravity package
      const unlistedNm = path.join(root, 'node_modules', '@gravity-ui', 'charts');
      fs.mkdirSync(unlistedNm, { recursive: true });
      fs.writeFileSync(
        path.join(unlistedNm, 'package.json'),
        JSON.stringify({ name: '@gravity-ui/charts', version: '2.1.0' }),
      );

      const depViols = checkDependencyPolicy(root, policy);
      const pinViol = depViols.find((v) => v.ruleId === 'gravity-compliance/gravity-version-pin');
      expect(pinViol?.line).toBe(9);
      expect(
        depViols.some(
          (v) => v.ruleId === 'gravity-compliance/gravity-allowlist' && v.message.includes('@gravity-ui/charts') && v.file === 'package.json',
        ),
      ).toBe(true);
      expect(
        depViols.some(
          (v) => v.ruleId === 'gravity-compliance/denied-library' && v.message.includes('@mui/material'),
        ),
      ).toBe(true);
      expect(
        depViols.some(
          (v) => v.ruleId === 'gravity-compliance/manifest-parse-error' && v.file === 'packages/broken/package.json',
        ),
      ).toBe(true);
      expect(
        depViols.some(
          (v) => v.ruleId === 'gravity-compliance/gravity-allowlist' && v.file.includes('node_modules/@gravity-ui/charts'),
        ),
      ).toBe(true);

      // Truecanvas: staged deletion (`git rm --cached`) of previously tracked routeDir file MUST PASS
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'T'], { cwd: root, stdio: 'ignore' });
      const genFile = path.join(root, 'apps/web/app/truecanvas/page.tsx');
      fs.mkdirSync(path.dirname(genFile), { recursive: true });
      fs.writeFileSync(genFile, 'export default null;\n');
      execFileSync('git', ['add', 'apps/web/app/truecanvas/page.tsx'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'add gen'], { cwd: root, stdio: 'ignore' });
      expect(checkUntrackedRouteDir(root, policy).length).toBe(1);
      execFileSync('git', ['rm', '--cached', 'apps/web/app/truecanvas/page.tsx'], { cwd: root, stdio: 'ignore' });
      expect(checkUntrackedRouteDir(root, policy)).toEqual([]);

      // Typecheck: explicit missing tsconfigPath reports error; unknown compilerOption reports error
      const missingTs = runTypecheckGate(root, 'does-not-exist.json');
      expect(missingTs.some((v) => v.ruleId === 'tsc/config')).toBe(true);

      fs.mkdirSync(path.join(root, 'tscheck'), { recursive: true });
      fs.writeFileSync(path.join(root, 'tscheck/ok.ts'), 'export const ok: number = 1;\n');
      fs.writeFileSync(
        path.join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { unknownCompilerOptionXYZ: true, noEmit: true },
          include: ['tscheck/**/*.ts'],
        }),
      );
      const badTs = runTypecheckGate(root);
      expect(badTs.some((v) => v.message.includes('unknownCompilerOptionXYZ'))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('ESLint rules & presets: prose comments, import-equals, concatenation, scoped Tag, spread precedence, aliased createElement, typos, CSS-only preset', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-eslint-rio-'));
    try {
      const uiSrc = path.join(root, 'packages/ui/src');
      fs.mkdirSync(uiSrc, { recursive: true });
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'test' }));
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({ name: '@example/ui', main: 'src/index.ts' }),
      );
      fs.writeFileSync(
        path.join(uiSrc, 'index.ts'),
        `import type React from 'react';
export { Button } from '@gravity-ui/uikit';
export type NoDisabledProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'> & { label: string };
export function NoDisabledBtn(props: NoDisabledProps) { return props.label; }
`,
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

      const policy = validatePolicy(basePolicyInput());
      const { registry } = loadRegistry(root, policy);

      // CSS-only policy omits compliance config instead of broadening to all JS/TS
      const cssOnlyPolicy = validatePolicy(
        basePolicyInput({
          sources: { include: ['styles/**/*.css'] },
          truecanvas: { enabled: false, routeDir: 'apps/web/app/truecanvas' },
        }),
      );
      const cssOnlyCfg = createEslintConfig({ policy: cssOnlyPolicy, registry, cwd: root });
      expect(cssOnlyCfg.some((c) => c.name === 'gravity-compliance/gate')).toBe(false);

      // extendGravityConfig: false does not reference unregistered @typescript-eslint plugin
      const standaloneCfg = createEslintConfig({
        policy,
        registry,
        cwd: root,
        extendGravityConfig: false,
      });
      const gateBlock = standaloneCfg.find((c) => c.name === 'gravity-compliance/gate');
      expect(Object.keys(gateBlock?.rules ?? {}).some((r) => r.startsWith('@typescript-eslint/'))).toBe(
        false,
      );

      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({ policy, registry, cwd: root }),
      });

      // Prose comments & eslint-enable do NOT false-positive
      const [proseRes] = await eslint.lintText(
        `// Do not use eslint-disable here.\n// Replaced the old @ts-ignore with a type guard.\n/* eslint-enable */\nexport const ok = 1;\n`,
        { filePath: path.join(root, 'apps/web/src/Prose.ts') },
      );
      expect(
        proseRes?.messages.filter((m) => m.ruleId === 'gravity-compliance/no-raw-suppressions'),
      ).toEqual([]);

      // Dynamic concat & TS import-equals fail
      const [impRes] = await eslint.lintText(
        `import kit = require('@gravity-ui/uikit');\nexport const load = (k: string) => import('@gravity-ui/' + k);\nexport const x = kit;\n`,
        { filePath: path.join(root, 'apps/web/src/Imp.ts') },
      );
      expect(
        impRes?.messages.filter((m) => m.ruleId === 'gravity-compliance/no-direct-gravity-import')
          .length,
      ).toBe(2);

      // Substitution-free template inside designSystem passes
      const [dsTplRes] = await eslint.lintText(
        `export const load = () => import(\`@gravity-ui/uikit\`);\n`,
        { filePath: path.join(root, 'packages/ui/src/Lazy.ts') },
      );
      expect(
        dsTplRes?.messages.filter((m) => m.ruleId === 'gravity-compliance/no-direct-gravity-import'),
      ).toEqual([]);

      // document.createElement passes; aliased React createElement fails; scoped Tag does not bleed; spread precedence works
      const [elemRes] = await eslint.lintText(
        `import { createElement as h } from 'react';
import { Button } from '@example/ui';
export function detect(tag: string) { return document.createElement(tag); }
export function fn1() { const Tag = 'button'; return <Tag />; }
export function fn2() { const Tag = Button; return <Tag />; }
export function spreadOk(props: Record<string, string>) { return <input {...props} type="hidden" />; }
export function aliased() { return h('button', null, 'Raw'); }
export function aliasedRestyle() { return h(Button, { className: 'bad' }); }
export function aliasedToken() { return h('div', { style: { color: 'var(--g-color-missing)' } }); }
`,
        { filePath: path.join(root, 'apps/web/src/Elem.tsx') },
      );
      const elemMsgs = elemRes?.messages ?? [];
      // fn1 and aliased hit no-forbidden-intrinsic-elements (NOT detect, NOT fn2, NOT spreadOk!)
      const intrinsicHits = elemMsgs.filter(
        (m) => m.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
      );
      expect(intrinsicHits.length).toBe(2);
      expect(elemMsgs.some((m) => m.ruleId === 'gravity-compliance/no-restyle')).toBe(true);
      expect(elemMsgs.some((m) => m.ruleId === 'gravity-compliance/no-unknown-tokens')).toBe(true);

      // valid-component-props catches onClik typo, inline spread undeclared prop, and omitted HTML prop
      const [propsRes] = await eslint.lintText(
        `import { Button, NoDisabledBtn } from '@example/ui';
export const P = () => (
  <>
    <Button onClik={() => {}} />
    <Button {...{ nonExistentProp: 'bad' }} />
    <NoDisabledBtn label="x" disabled />
  </>
);
`,
        { filePath: path.join(root, 'apps/web/src/Props.tsx') },
      );
      const propErrors = (propsRes?.messages ?? []).filter(
        (m) => m.ruleId === 'gravity-compliance/valid-component-props',
      );
      expect(propErrors.some((m) => m.message.includes('"onClik"'))).toBe(true);
      expect(propErrors.some((m) => m.message.includes('"nonExistentProp"'))).toBe(true);
      expect(propErrors.some((m) => m.message.includes('"disabled"'))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('CLI: staged policy/manifests isolation, --changed --cwd untracked path, unknown args, reserved companion, and type-aware full check', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-cli-rio-'));
    clearCompanionCommands();
    try {
      // Reserved companion name rejected
      expect(() =>
        registerCompanionCommand({ name: 'check', description: 'dup', run: () => 0 }),
      ).toThrowError(/reserved built-in/);

      // Companion promise rejection produces 3-line stderr footer
      registerCompanionCommand({
        name: 'boom',
        description: 'rejects',
        run: async () => {
          throw new Error('companion exploded');
        },
      });
      const boomIo = createBufferIo();
      const boomCode = await runCli(['boom'], {
        cwd: root,
        io: boomIo.io,
        skipCompanionDiscovery: true,
      });
      expect(boomCode).toBe(2);
      expect(boomIo.getStderr().trimEnd().split('\n').slice(-3)[0]).toMatch(/^gravity-ui-lint:/);

      // Unknown CLI flag rejected on built-in check
      const badFlagIo = createBufferIo();
      expect(
        await runCli(['check', '--stageed'], {
          cwd: root,
          io: badFlagIo.io,
          skipCompanionDiscovery: true,
        }),
      ).toBe(2);

      // Missing --policy value rejected
      const missingValIo = createBufferIo();
      expect(
        await runCli(['check', '--policy'], {
          cwd: root,
          io: missingValIo.io,
          skipCompanionDiscovery: true,
        }),
      ).toBe(2);

      // Set up real git monorepo with spaced policy filename
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'T'], { cwd: root, stdio: 'ignore' });

      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'mono', dependencies: { '@gravity-ui/uikit': '7.51.1' } }, null, 2),
      );
      fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3 }));
      fs.mkdirSync(path.join(root, 'policy files'), { recursive: true });
      fs.mkdirSync(path.join(root, 'packages/ui/src'), { recursive: true });
      fs.mkdirSync(path.join(root, 'apps/web/src'), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({ name: '@example/ui', main: 'src/index.ts' }),
      );
      fs.writeFileSync(path.join(root, 'packages/ui/src/index.ts'), `export const Button = () => null;\n`);

      const policyRel = 'policy files/ui.json';
      const policyObj = basePolicyInput({
        sources: { include: ['apps/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'] },
        deniedLibraries: ['@mui/material'],
        truecanvas: { enabled: false, routeDir: 'apps/web/app/truecanvas' },
      });
      fs.writeFileSync(path.join(root, policyRel), JSON.stringify(policyObj, null, 2));
      fs.writeFileSync(
        path.join(root, 'apps/web/src/Ok.tsx'),
        `import { Button } from '@example/ui';\nexport const Ok = () => <Button />;\n`,
      );
      execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });

      // 1. Stage a clean TSX change, leave an UNSTAGED denied dependency in package.json -> --staged MUST PASS!
      fs.writeFileSync(
        path.join(root, 'apps/web/src/Ok.tsx'),
        `import { Button } from '@example/ui';\nexport const Ok = () => <Button />;\n// clean edit\n`,
      );
      execFileSync('git', ['add', 'apps/web/src/Ok.tsx'], { cwd: root, stdio: 'ignore' });
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify(
          { name: 'mono', dependencies: { '@gravity-ui/uikit': '7.51.1', '@mui/material': '6.0.0' } },
          null,
          2,
        ),
      );

      const stagedCleanIo = createBufferIo();
      const stagedCleanCode = await runCli(
        ['check', '--policy', policyRel, '--staged', '--format', 'json'],
        { cwd: root, io: stagedCleanIo.io, skipCompanionDiscovery: true },
      );
      expect(stagedCleanCode).toBe(0);

      // Restore package.json
      execFileSync('git', ['checkout', '--', 'package.json'], { cwd: root, stdio: 'ignore' });

      // 2. Stage a violating file, then edit ONLY the working-tree policy to exclude it -> --staged MUST STILL FAIL (uses indexed policy)!
      fs.writeFileSync(
        path.join(root, 'apps/web/src/Ok.tsx'),
        `export const Ok = () => <button type="button">Raw</button>;\n`,
      );
      execFileSync('git', ['add', 'apps/web/src/Ok.tsx'], { cwd: root, stdio: 'ignore' });
      fs.writeFileSync(
        path.join(root, policyRel),
        JSON.stringify({ ...policyObj, sources: { include: ['apps/**/*.tsx'], exclude: ['apps/**'] } }),
      );

      const stagedBypassIo = createBufferIo();
      const stagedBypassCode = await runCli(
        ['check', '--policy', policyRel, '--staged', '--format', 'json'],
        { cwd: root, io: stagedBypassIo.io, skipCompanionDiscovery: true },
      );
      expect(stagedBypassCode).toBe(1);
      // Footer quotes policy path with space and includes --staged
      const footerLines = stagedBypassIo.getStderr().trimEnd().split('\n').slice(-3);
      expect(footerLines[2]).toContain("'policy files/ui.json'");
      expect(footerLines[2]).toContain('--staged');

      // Restore policy & Ok.tsx
      execFileSync('git', ['checkout', '--', policyRel], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['reset', 'HEAD', 'apps/web/src/Ok.tsx'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['checkout', '--', 'apps/web/src/Ok.tsx'], { cwd: root, stdio: 'ignore' });

      // 3. --changed --cwd apps/web catches newly created untracked apps/web/src/new.tsx
      fs.writeFileSync(
        path.join(root, 'apps/web/src/new.tsx'),
        `export const NewBad = () => <button type="button">Raw</button>;\n`,
      );
      const cwdChangedIo = createBufferIo();
      const cwdChangedCode = await runCli(
        ['check', '--cwd', 'apps/web', '--policy', '../../policy files/ui.json', '--changed', '--format', 'json'],
        { cwd: root, io: cwdChangedIo.io, skipCompanionDiscovery: true },
      );
      expect(cwdChangedCode).toBe(1);
      const cwdReport = JSON.parse(cwdChangedIo.getStdout());
      expect(cwdReport.violations.some((v: any) => v.file === 'src/new.tsx')).toBe(true);

      // 4. Full check with tsconfig.json enables type-aware @typescript-eslint/no-unsafe-* rules
      fs.unlinkSync(path.join(root, 'apps/web/src/new.tsx'));
      fs.writeFileSync(
        path.join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext' },
          include: ['apps/web/src/UnsafeJson.ts'],
        }),
      );
      fs.writeFileSync(
        path.join(root, 'apps/web/src/UnsafeJson.ts'),
        `export function readFoo(raw: string): string {\n  const parsed = JSON.parse(raw);\n  return parsed.foo;\n}\n`,
      );
      const fullIo = createBufferIo();
      const fullCode = await runCli(
        ['check', '--policy', policyRel, '--format', 'json'],
        { cwd: root, io: fullIo.io, skipCompanionDiscovery: true },
      );
      expect(fullCode).toBe(1);
      const fullReport = JSON.parse(fullIo.getStdout());
      expect(
        fullReport.violations.some((v: any) => String(v.ruleId).startsWith('@typescript-eslint/no-unsafe-')),
      ).toBe(true);
    } finally {
      clearCompanionCommands();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
