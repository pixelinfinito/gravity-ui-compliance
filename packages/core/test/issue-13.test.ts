import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { ESLint } from 'eslint';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import {
  checkRouteLoadingBundleReport,
  ROUTE_LOADING_BUNDLE_RULE_ID,
} from '../src/checks/bundle-report.js';
import { runCli } from '../src/cli/index.js';
import createEslintConfig, { createEslintConfigAsync } from '../src/eslint/index.js';
import { validatePolicy } from '../src/policy/index.js';
import { loadRegistry } from '../src/registry/index.js';
import createStylelintConfig, { createStylelintConfigAsync } from '../src/stylelint/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function makePolicy(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    designSystem: {
      package: '@example/ui',
      path: 'packages/ui',
    },
    gravityAllowlist: {
      '@gravity-ui/uikit': '7.51.1',
    },
    sources: {
      include: ['apps/**/*.{ts,tsx,css,scss}', 'packages/ui/src/**/*.{ts,tsx,css,scss}'],
      exclude: ['**/*.test.ts', '**/*.test.tsx'],
    },
    forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
    forbiddenIntrinsicProps: ['role', 'tabIndex', 'on*'],
    forbiddenClassPrefixes: ['.g-'],
    allowedThemeRoots: ['.g-root_theme_dark'],
    forbiddenColorLiterals: ['hex', 'color'],
    ...overrides,
  };
}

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

function createFixtureProject(
  policyObj: Record<string, unknown>,
  extraFiles: Record<string, string> = {},
  { initGit = false }: { initGit?: boolean } = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue13-'));

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'issue13-fixture',
        private: true,
        dependencies: {
          '@gravity-ui/uikit': '7.51.1',
          ...(policyObj.gravityAllowlist as Record<string, string>),
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'issue13-fixture', lockfileVersion: 3 }, null, 2),
  );

  for (const [pkg, ver] of Object.entries(policyObj.gravityAllowlist as Record<string, string>)) {
    const pkgDir = path.join(root, 'node_modules', ...pkg.split('/'));
    fs.mkdirSync(path.join(pkgDir, 'build', 'esm'), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, 'styles'), { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({
        name: pkg,
        version: ver,
        exports: { '.': './build/esm/index.js', './styles/styles.css': './styles/styles.css' },
      }),
    );
    fs.writeFileSync(path.join(pkgDir, 'build', 'esm', 'index.d.ts'), 'export const Button: any;\n');
    fs.writeFileSync(
      path.join(pkgDir, 'styles', 'styles.css'),
      ':root { --g-color-text-primary: #111; }\n.g-button { color: var(--g-color-text-primary); }\n',
    );
  }

  const policyPath = path.join(root, 'gravity-ui-compliance.policy.json');
  fs.writeFileSync(policyPath, JSON.stringify(policyObj, null, 2));

  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }

  if (initGit) {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root });
  }

  return { root, policyPath };
}

describe('Issue #13: 0.1.3 follow-up fixes', () => {
  it('Item A: enforces restrictedEntryPoints[n].package and designSystem.enforceIntrinsicProps even when sources.exclude lists designSystem.path', async () => {
    const policyObj = makePolicy({
      designSystem: {
        package: '@example/ui',
        path: 'packages/ui',
        enforceIntrinsicProps: true,
      },
      accessibilityException: {
        path: 'packages/ui/src/primitives',
      },
      sources: {
        include: ['apps/**/*.{ts,tsx}', 'packages/ui/src/**/*.{ts,tsx}'],
        exclude: ['packages/ui/**', '**/*.test.tsx'],
      },
      restrictedEntryPoints: [
        {
          entryPoint: '@example/ui/editor',
          package: 'heavy-editor',
          loading: 'route',
          deniedApps: ['apps/blocked/**'],
        },
      ],
    });
    const policy = validatePolicy(policyObj);

    const { root, policyPath } = createFixtureProject(
      policyObj,
      {
        'packages/ui/package.json': JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: {
            '.': './src/index.ts',
            './editor': './src/editor/index.ts',
          },
        }),
        'packages/ui/src/editor/index.ts': `import 'heavy-editor';\nexport const Editor = () => null;\n`,
        // Excluded by `packages/ui/**`: MUST catch `heavy-editor` ownership AND forbidden intrinsic props,
        // but MUST NOT run application rules like `no-forbidden-intrinsic-elements` or `no-hardcoded-colors`.
        'packages/ui/src/Other.tsx': `import 'heavy-editor';\nexport const Other = () => <><button /><div onClick={() => {}} style={{ color: '#fff' }} /></>;\n`,
        // Inside directory accessibilityException: intrinsic props exempted; no owned package imported.
        'packages/ui/src/primitives/ButtonBase.tsx': `export const ButtonBase = () => <div onClick={() => {}} role="button" tabIndex={0} />;\n`,
        // Excluded app test file: MUST still catch `heavy-editor` package ownership,
        // MUST NOT enforce `loading: "route"` / `deniedApps` or `no-forbidden-intrinsic-props`.
        'apps/blocked/src/Page.test.tsx': `import '@example/ui/editor';\nimport 'heavy-editor';\nexport const T = () => <div onClick={() => {}} />;\n`,
        // Non-excluded app file: MUST enforce `loading: "route"` / `deniedApps` (confirming `complianceConfig` overrides `package-only`).
        'apps/blocked/src/Page.tsx': `import '@example/ui/editor';\nexport const Page = () => null;\n`,
      },
      { initGit: true },
    );

    try {
      const { registry } = loadRegistry(root, policy);

      // Test both default mode (extendGravityConfig: true) and boundary-only mode (false)
      for (const extendGravityConfig of [true, false]) {
        const eslint = new ESLint({
          cwd: root,
          overrideConfigFile: true,
          overrideConfig: await createEslintConfigAsync({
            policy,
            registry,
            cwd: root,
            extendGravityConfig,
          }),
        });

        // 1. Entry module itself is allowed to import owned package
        const [editorRes] = await eslint.lintFiles([path.join(root, 'packages/ui/src/editor/index.ts')]);
        expect(editorRes?.messages).toHaveLength(0);

        // 2. Other DS file (excluded by `packages/ui/**`): catches package ownership + intrinsic props ONLY
        const [otherRes] = await eslint.lintFiles([path.join(root, 'packages/ui/src/Other.tsx')]);
        const otherRules = (otherRes?.messages ?? []).map((m) => m.ruleId).sort();
        expect(otherRules).toEqual([
          'gravity-compliance/no-forbidden-intrinsic-props',
          'gravity-compliance/restricted-entry-points',
        ]);

        // 3. Directory accessibilityException inside excluded DS path is clean
        const [primRes] = await eslint.lintFiles([
          path.join(root, 'packages/ui/src/primitives/ButtonBase.tsx'),
        ]);
        expect(primRes?.messages).toHaveLength(0);

        // 4. Excluded app test file catches ONLY `package` ownership (not `deniedApps`/`loading`/`intrinsic-props`)
        const [testRes] = await eslint.lintFiles([path.join(root, 'apps/blocked/src/Page.test.tsx')]);
        expect(testRes?.messages.map((m) => m.ruleId)).toEqual([
          'gravity-compliance/restricted-entry-points',
        ]);
        expect(testRes?.messages[0]?.message).toContain('heavy-editor');

        // 5. Non-excluded app file enforces full `restricted-entry-points` (`deniedApps`/`loading`)
        const [pageRes] = await eslint.lintFiles([path.join(root, 'apps/blocked/src/Page.tsx')]);
        expect(pageRes?.messages.map((m) => m.ruleId)).toEqual([
          'gravity-compliance/restricted-entry-points',
        ]);
        expect(pageRes?.messages[0]?.message).toContain('@example/ui/editor');
      }

      // Verify CLI `check --boundary-only --no-typecheck` in `all` mode
      const ioAll = createBufferIo();
      const codeAll = await runCli(
        ['check', '--boundary-only', '--policy', policyPath, '--format', 'json', '--no-typecheck'],
        { cwd: root, io: ioAll.io, skipCompanionDiscovery: true },
      );
      expect(codeAll).toBe(1);
      const reportAll = JSON.parse(ioAll.getStdout()) as {
        violations: Array<{ file: string; ruleId: string; message: string }>;
      };
      expect(
        reportAll.violations.map((v) => `${v.file}:${v.ruleId}`).sort(),
      ).toEqual([
        'apps/blocked/src/Page.test.tsx:gravity-compliance/restricted-entry-points',
        'apps/blocked/src/Page.tsx:gravity-compliance/restricted-entry-points',
        'packages/ui/src/Other.tsx:gravity-compliance/no-forbidden-intrinsic-props',
        'packages/ui/src/Other.tsx:gravity-compliance/restricted-entry-points',
      ]);

      // Verify CLI `--staged` mode picks up excluded DS file changes
      fs.writeFileSync(
        path.join(root, 'packages/ui/src/Other.tsx'),
        `import 'heavy-editor';\nexport const Other = () => <div tabIndex={0} />;\n`,
      );
      execFileSync('git', ['add', 'packages/ui/src/Other.tsx'], { cwd: root });
      const ioStaged = createBufferIo();
      const codeStaged = await runCli(
        [
          'check',
          '--staged',
          '--boundary-only',
          '--policy',
          policyPath,
          '--format',
          'json',
          '--no-typecheck',
        ],
        { cwd: root, io: ioStaged.io, skipCompanionDiscovery: true },
      );
      expect(codeStaged).toBe(1);
      const reportStaged = JSON.parse(ioStaged.getStdout()) as {
        violations: Array<{ file: string; ruleId: string }>;
      };
      expect(
        reportStaged.violations.map((v) => `${v.file}:${v.ruleId}`).sort(),
      ).toEqual([
        'packages/ui/src/Other.tsx:gravity-compliance/no-forbidden-intrinsic-props',
        'packages/ui/src/Other.tsx:gravity-compliance/restricted-entry-points',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('Item C: declares Gravity lint configs as optional peers and parses SCSS in boundary-only mode via postcss-scss', async () => {
    const corePkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'packages', 'core', 'package.json'), 'utf8'),
    ) as {
      dependencies: Record<string, string>;
      peerDependencies: Record<string, string>;
      peerDependenciesMeta: Record<string, { optional?: boolean }>;
    };

    expect(corePkg.dependencies['@gravity-ui/eslint-config']).toBeUndefined();
    expect(corePkg.dependencies['@gravity-ui/stylelint-config']).toBeUndefined();
    expect(corePkg.dependencies['postcss-scss']).toBeTruthy();
    expect(corePkg.peerDependencies['@gravity-ui/eslint-config']).toBeTruthy();
    expect(corePkg.peerDependencies['@gravity-ui/stylelint-config']).toBeTruthy();
    expect(corePkg.peerDependenciesMeta['@gravity-ui/eslint-config']?.optional).toBe(true);
    expect(corePkg.peerDependenciesMeta['@gravity-ui/stylelint-config']?.optional).toBe(true);

    // Stylelint boundary-only mode parses SCSS cleanly and catches color/override violations
    const policyObj = makePolicy();
    const policy = validatePolicy(policyObj);
    const { root } = createFixtureProject(policyObj);
    try {
      const { registry } = loadRegistry(root, policy);
      const syncCfg = createStylelintConfig({
        policy,
        registry,
        cwd: root,
        extendGravityConfig: false,
      });
      const asyncCfg = await createStylelintConfigAsync({
        policy,
        registry,
        cwd: root,
        extendGravityConfig: false,
      });
      expect(syncCfg.customSyntax).toBeTruthy();
      expect(asyncCfg.customSyntax).toBeTruthy();

      const slRes = await stylelint.lint({
        code: `$accent: #ff0000;\n// scss line comment\n.card { color: #ff0000; }\n`,
        codeFilename: path.join(root, 'apps/web/src/card.scss'),
        config: asyncCfg,
        ignoreDisables: true,
      });
      const rules = slRes.results[0]?.warnings.map((w) => w.rule) ?? [];
      expect(rules).toContain('gravity-compliance/no-hardcoded-colors');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('Item D: treats ambient `declare` declarations of `require` as the global loader while preserving real local shadowing', async () => {
    const policyObj = makePolicy({
      deniedImportSpecifiers: ['legacy-pkg'],
      restrictedEntryPoints: [
        { entryPoint: '@example/ui/editor', loading: 'route', package: 'heavy-editor' },
      ],
    });
    const policy = validatePolicy(policyObj);
    const { root } = createFixtureProject(policyObj, {
      'packages/ui/package.json': JSON.stringify({
        name: '@example/ui',
        version: '0.1.0',
        exports: { './editor': './src/editor/index.ts' },
      }),
    });
    try {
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
      const appFile = path.join(root, 'apps/web/src/a.ts');

      // 1. `declare const require` -> treated as global loader (catches denied specifiers, unanalysable dynamic require, package ownership, route loading)
      const [declConst] = await eslint.lintText(
        `declare const require: (s: string) => unknown;\nrequire('legacy-pkg/sub');\n`,
        { filePath: appFile },
      );
      expect(declConst?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-denied-import-specifiers',
      ]);

      const [declDynamic] = await eslint.lintText(
        `declare let require: (s: string) => unknown;\nexport function load(name: string) { return require(name); }\n`,
        { filePath: appFile },
      );
      expect(declDynamic?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-denied-import-specifiers',
      ]);

      const [declFn] = await eslint.lintText(
        `declare function require(id: string): unknown;\nrequire('heavy-editor');\nrequire('@gravity-ui/uikit');\n`,
        { filePath: appFile },
      );
      expect(declFn?.messages.map((m) => m.ruleId).sort()).toEqual([
        'gravity-compliance/no-direct-gravity-import',
        'gravity-compliance/restricted-entry-points',
      ]);

      const [declGlobal] = await eslint.lintText(
        `declare global { const require: (s: string) => unknown; }\nrequire('legacy-pkg');\nexport {};\n`,
        { filePath: appFile },
      );
      expect(declGlobal?.messages.map((m) => m.ruleId)).toEqual([
        'gravity-compliance/no-denied-import-specifiers',
      ]);

      // 2. Real local shadowing MUST remain ignored (not the global loader)
      const [realLocal] = await eslint.lintText(
        `const require = (s: string) => s;\nrequire('legacy-pkg');\n`,
        { filePath: appFile },
      );
      expect(realLocal?.messages).toHaveLength(0);

      // 3. Inner parameter shadowing an outer ambient `declare const require` MUST remain ignored
      const [innerParam] = await eslint.lintText(
        `declare const require: (s: string) => unknown;\nexport function f(require: (s: string) => unknown) { return require('legacy-pkg'); }\n`,
        { filePath: appFile },
      );
      expect(innerParam?.messages).toHaveLength(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('Item F: verifies route-loaded entry points against Webpack, esbuild, Rollup, and Vite bundle reports and CLI --bundle-report', async () => {
    const policyObj = makePolicy({
      restrictedEntryPoints: [
        {
          entryPoint: '@example/ui/editor',
          loading: 'route',
          package: 'heavy-editor',
          reason: 'Keep editor out of initial bundle',
        },
      ],
    });
    const policy = validatePolicy(policyObj);

    const { root, policyPath } = createFixtureProject(policyObj, {
      'packages/ui/package.json': JSON.stringify({
        name: '@example/ui',
        version: '0.1.0',
        exports: {
          '.': './src/index.ts',
          './editor': './src/editor/index.ts',
        },
      }),
      'apps/web/src/App.tsx': `export const loadEditor = () => import('@example/ui/editor');\n`,
    });

    try {
      // 1. Webpack stats JSON: clean when route entry is in async chunk (initial: false), caught when in initial chunk (including ConcatenatedModule and pnpm node_modules)
      const webpackCleanPath = path.join(root, 'webpack-clean.json');
      fs.writeFileSync(
        webpackCleanPath,
        JSON.stringify({
          chunks: [
            {
              id: 'main',
              names: ['main'],
              initial: true,
              modules: [{ name: './apps/web/src/App.tsx' }],
            },
            {
              id: 'editor-async',
              names: ['editor'],
              initial: false,
              modules: [
                { name: './packages/ui/src/editor/index.ts' },
                { name: './node_modules/.pnpm/heavy-editor@1.0.0/node_modules/heavy-editor/index.js' },
              ],
            },
          ],
        }),
      );
      expect(checkRouteLoadingBundleReport(root, policy, webpackCleanPath)).toHaveLength(0);

      const webpackBadPath = path.join(root, 'webpack-bad.json');
      fs.writeFileSync(
        webpackBadPath,
        JSON.stringify({
          chunks: [
            {
              id: 'vendor-initial',
              names: ['vendors'],
              initial: true,
              modules: [
                {
                  name: './packages/ui/src/index.ts + 2 modules',
                  modules: [
                    { name: 'babel-loader!./packages/ui/src/editor/index.ts?v=1' },
                  ],
                },
              ],
            },
          ],
          modules: [
            {
              name: './node_modules/.pnpm/heavy-editor@1.0.0/node_modules/heavy-editor/dist/index.js',
              chunks: ['vendor-initial'],
            },
          ],
        }),
      );
      const webpackViolations = checkRouteLoadingBundleReport(root, policy, webpackBadPath);
      expect(webpackViolations).toHaveLength(2);
      expect(webpackViolations.every((v) => v.ruleId === ROUTE_LOADING_BUNDLE_RULE_ID)).toBe(true);

      // 2. esbuild metafile JSON: static `import-statement` chunk leaks; `dynamic-import` chunk is allowed
      const esbuildPath = path.join(root, 'esbuild-meta.json');
      fs.writeFileSync(
        esbuildPath,
        JSON.stringify({
          outputs: {
            'dist/main.js': {
              entryPoint: 'apps/web/src/App.tsx',
              inputs: { 'apps/web/src/App.tsx': { bytesInOutput: 100 } },
              imports: [
                { path: 'dist/shared.js', kind: 'import-statement' },
                { path: 'dist/lazy.js', kind: 'dynamic-import' },
              ],
            },
            'dist/shared.js': {
              inputs: { 'packages/ui/src/editor/sub.ts': { bytesInOutput: 500 } },
              imports: [],
            },
            'dist/lazy.js': {
              inputs: { 'node_modules/heavy-editor/index.js': { bytesInOutput: 9000 } },
              imports: [],
            },
          },
        }),
      );
      const esbuildViolations = checkRouteLoadingBundleReport(root, policy, esbuildPath);
      expect(esbuildViolations).toHaveLength(1);
      expect(esbuildViolations[0]?.message).toContain('dist/shared.js');
      expect(esbuildViolations[0]?.message).toContain('packages/ui/src/editor/sub.ts');

      // 3. Rollup / generic chunk report JSON (OutputChunk `modules` object + static `imports`)
      const rollupPath = path.join(root, 'rollup-chunks.json');
      fs.writeFileSync(
        rollupPath,
        JSON.stringify({
          chunks: [
            {
              fileName: 'entry.js',
              isEntry: true,
              imports: ['common.js'],
              modules: { [path.join(root, 'apps/web/src/App.tsx')]: { renderedLength: 50 } },
            },
            {
              fileName: 'common.js',
              isEntry: false,
              imports: [],
              modules: { [path.join(root, 'packages/ui/src/editor/index.ts')]: { renderedLength: 400 } },
            },
          ],
        }),
      );
      const rollupViolations = checkRouteLoadingBundleReport(root, policy, rollupPath);
      expect(rollupViolations).toHaveLength(1);
      expect(rollupViolations[0]?.message).toContain('common.js');

      // 4. Vite manifest.json: static `imports` leak caught, `dynamicImports` allowed
      const viteManifestPath = path.join(root, 'vite-manifest.json');
      fs.writeFileSync(
        viteManifestPath,
        JSON.stringify({
          'apps/web/src/App.tsx': {
            file: 'assets/main.js',
            isEntry: true,
            imports: ['_vendor.js'],
            dynamicImports: ['packages/ui/src/editor/lazy-ok.ts'],
          },
          '_vendor.js': {
            file: 'assets/vendor.js',
            src: 'packages/ui/src/editor/index.ts',
          },
          'packages/ui/src/editor/lazy-ok.ts': {
            file: 'assets/editor.js',
            isDynamicEntry: true,
            src: 'packages/ui/src/editor/index.ts',
          },
        }),
      );
      const viteViolations = checkRouteLoadingBundleReport(root, policy, viteManifestPath);
      expect(viteViolations).toHaveLength(1);
      expect(viteViolations[0]?.message).toContain('assets/vendor.js');

      // 5. Missing, malformed, and unrecognized reports fail closed
      expect(
        checkRouteLoadingBundleReport(root, policy, path.join(root, 'missing.json'))[0]?.ruleId,
      ).toBe(ROUTE_LOADING_BUNDLE_RULE_ID);

      const badJsonPath = path.join(root, 'bad.json');
      fs.writeFileSync(badJsonPath, '{not json');
      expect(checkRouteLoadingBundleReport(root, policy, badJsonPath)[0]?.ruleId).toBe(
        ROUTE_LOADING_BUNDLE_RULE_ID,
      );

      const unknownShapePath = path.join(root, 'unknown.json');
      fs.writeFileSync(unknownShapePath, JSON.stringify({ hello: 'world' }));
      expect(checkRouteLoadingBundleReport(root, policy, unknownShapePath)[0]?.ruleId).toBe(
        ROUTE_LOADING_BUNDLE_RULE_ID,
      );

      // 6. CLI `--bundle-report` end-to-end (clean -> 0, leaky -> 1, rejected on sync-registry -> 2)
      const ioClean = createBufferIo();
      expect(
        await runCli(
          [
            'check',
            '--boundary-only',
            '--policy',
            policyPath,
            '--bundle-report',
            webpackCleanPath,
            '--format',
            'json',
            '--no-typecheck',
          ],
          { cwd: root, io: ioClean.io, skipCompanionDiscovery: true },
        ),
      ).toBe(0);

      const ioBad = createBufferIo();
      expect(
        await runCli(
          [
            'check',
            '--boundary-only',
            '--policy',
            policyPath,
            `--bundle-report=${webpackBadPath}`,
            '--format',
            'json',
            '--no-typecheck',
          ],
          { cwd: root, io: ioBad.io, skipCompanionDiscovery: true },
        ),
      ).toBe(1);
      const badJsonOut = JSON.parse(ioBad.getStdout()) as {
        violations: Array<{ ruleId: string }>;
      };
      expect(badJsonOut.violations.some((v) => v.ruleId === ROUTE_LOADING_BUNDLE_RULE_ID)).toBe(
        true,
      );

      const ioSyncErr = createBufferIo();
      expect(
        await runCli(['sync-registry', '--bundle-report', webpackCleanPath], {
          cwd: root,
          io: ioSyncErr.io,
          skipCompanionDiscovery: true,
        }),
      ).toBe(2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
