import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { checkDependencyPolicy } from '../src/checks/dependencies.js';
import { parseCatalogProtocol } from '../src/checks/pnpm-catalog.js';
import { runCli } from '../src/cli/index.js';
import { runComplianceCheck } from '../src/cli/runner.js';
import { validatePolicy } from '../src/policy/index.js';
import { computeDesignSystemHash, loadRegistry } from '../src/registry/index.js';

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

function git(root: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' });
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

function makePolicy(overrides: Record<string, unknown> = {}) {
  return validatePolicy({
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: {
      '@gravity-ui/uikit': '8.3.0',
      '@gravity-ui/icons': '2.4.0',
    },
    sources: { include: ['src/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}'] },
    forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
    forbiddenIntrinsicProps: ['role'],
    forbiddenClassPrefixes: ['.g-'],
    forbiddenColorLiterals: ['hex'],
    deniedLibraries: [{ package: 'antd', reason: 'Use @example/ui' }],
    ...overrides,
  });
}

function setupGitWorkspace(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-'));
  git(root, 'init');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test User');
  writeFiles(root, files);
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'init');
  return root;
}

describe('Issue #15A: pnpm catalog: protocol in gravity-version-pin', () => {
  it('parses default and named catalog: protocol specifiers', () => {
    expect(parseCatalogProtocol('catalog:')).toBe('default');
    expect(parseCatalogProtocol('catalog:default')).toBe('default');
    expect(parseCatalogProtocol('catalog:   ')).toBe('default');
    expect(parseCatalogProtocol('catalog:gravity')).toBe('gravity');
    expect(parseCatalogProtocol('catalog: next ')).toBe('next');
    expect(parseCatalogProtocol('8.3.0')).toBeNull();
    expect(parseCatalogProtocol('workspace:*')).toBeNull();
  });

  it('passes when default (catalog: / catalog:default) and named (catalog:<name>) entries match exact pins', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-cat-ok-'));
    try {
      writeFiles(root, {
        'pnpm-workspace.yaml': [
          'packages:',
          '  - "packages/*"',
          '  - "apps/*"',
          '',
          'catalog:',
          "  '@gravity-ui/uikit': 8.3.0 # pinned default",
          "  '@gravity-ui/icons': '2.4.0'",
          '  react: 19.0.0',
          '',
          'catalogs:',
          '  pinned:',
          '    "@gravity-ui/uikit": "8.3.0"',
          '    "@gravity-ui/icons": 2.4.0',
          '',
        ].join('\n'),
        'package.json': JSON.stringify(
          {
            name: 'root-ws',
            dependencies: {
              '@gravity-ui/uikit': 'catalog:',
              react: 'catalog:',
            },
          },
          null,
          2,
        ),
        'packages/ui/package.json': JSON.stringify(
          {
            name: '@example/ui',
            dependencies: {
              '@gravity-ui/uikit': 'catalog:default',
              '@gravity-ui/icons': 'catalog:pinned',
            },
          },
          null,
          2,
        ),
      });

      const policy = makePolicy();
      const violations = checkDependencyPolicy(root, policy, { checkInstalledNodeModules: false });
      expect(violations).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('supports catalogs.default when top-level catalog is absent, and fails closed when both are defined', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-cat-def-'));
    try {
      writeFiles(root, {
        'pnpm-workspace.yaml': [
          'catalogs:',
          '  default:',
          "    '@gravity-ui/uikit': 8.3.0",
          '',
        ].join('\n'),
        'package.json': JSON.stringify({
          name: 'app',
          dependencies: { '@gravity-ui/uikit': 'catalog:' },
        }),
      });
      const policy = makePolicy();
      expect(checkDependencyPolicy(root, policy, { checkInstalledNodeModules: false })).toEqual([]);

      // Defining both `catalog` and `catalogs.default` is invalid in pnpm and must fail closed
      // even when dependencies only reference a named catalog (e.g. `catalog:next`) or non-Gravity dep
      fs.writeFileSync(
        path.join(root, 'pnpm-workspace.yaml'),
        [
          'catalog:',
          "  '@gravity-ui/uikit': 8.3.0",
          'catalogs:',
          '  default:',
          "    '@gravity-ui/uikit': 8.3.0",
          '  next:',
          "    '@gravity-ui/uikit': 8.3.0",
          '    react: 19.0.0',
          '',
        ].join('\n'),
      );
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({
          name: 'app',
          dependencies: {
            '@gravity-ui/uikit': 'catalog:next',
            react: 'catalog:next',
          },
        }),
      );
      const conflictViolations = checkDependencyPolicy(root, policy, {
        checkInstalledNodeModules: false,
      });
      expect(
        conflictViolations.some(
          (v) =>
            v.ruleId === 'gravity-compliance/gravity-version-pin' &&
            v.message.includes('defines both "catalog" and "catalogs.default"'),
        ),
      ).toBe(true);
      expect(
        conflictViolations.some(
          (v) =>
            v.ruleId === 'gravity-compliance/manifest-parse-error' &&
            v.file === 'pnpm-workspace.yaml',
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports off-pin default and named catalog versions with resolved detail', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-cat-offpin-'));
    try {
      writeFiles(root, {
        'pnpm-workspace.yaml': [
          'catalog:',
          "  '@gravity-ui/uikit': '^8.3.0'",
          'catalogs:',
          '  next:',
          "    '@gravity-ui/icons': '2.5.0'",
          '',
        ].join('\n'),
        'packages/ui/package.json': JSON.stringify(
          {
            name: '@example/ui',
            dependencies: {
              '@gravity-ui/uikit': 'catalog:',
              '@gravity-ui/icons': 'catalog:next',
            },
          },
          null,
          2,
        ),
      });

      const policy = makePolicy();
      const violations = checkDependencyPolicy(root, policy, { checkInstalledNodeModules: false });
      expect(violations).toHaveLength(2);

      const uikitV = violations.find((v) => v.message.includes('@gravity-ui/uikit'));
      expect(uikitV?.ruleId).toBe('gravity-compliance/gravity-version-pin');
      expect(uikitV?.message).toContain('"catalog:"');
      expect(uikitV?.message).toContain('^8.3.0');
      expect(uikitV?.message).toContain('default catalog');
      expect(uikitV?.message).toContain('pnpm-workspace.yaml');
      expect(uikitV?.message).toContain('"8.3.0"');

      const iconsV = violations.find((v) => v.message.includes('@gravity-ui/icons'));
      expect(iconsV?.ruleId).toBe('gravity-compliance/gravity-version-pin');
      expect(iconsV?.message).toContain('"catalog:next"');
      expect(iconsV?.message).toContain('2.5.0');
      expect(iconsV?.message).toContain('catalog "next"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed on missing workspace file, malformed YAML, duplicate keys, missing catalog/entry, non-string entry, and nested catalog:', () => {
    const policy = makePolicy();

    // 1. Missing pnpm-workspace.yaml (isolated via empty staged snapshot so ambient TMPDIR ancestors cannot interfere)
    const missingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-cat-miss-'));
    try {
      const v = checkDependencyPolicy(missingRoot, policy, {
        stagedManifests: new Map([
          [
            'package.json',
            JSON.stringify({
              name: 'app',
              dependencies: { '@gravity-ui/uikit': 'catalog:' },
            }),
          ],
        ]),
        stagedWorkspaceManifests: new Map(),
        checkInstalledNodeModules: false,
      });
      expect(v).toHaveLength(1);
      expect(v[0]?.ruleId).toBe('gravity-compliance/gravity-version-pin');
      expect(v[0]?.message).toContain('pnpm-workspace.yaml');
    } finally {
      fs.rmSync(missingRoot, { recursive: true, force: true });
    }

    // 2. Malformed YAML (syntax error) & non-Gravity catalog entry fails closed with manifest-parse-error
    const malformedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-cat-bad-'));
    try {
      writeFiles(malformedRoot, {
        'pnpm-workspace.yaml': 'catalog:\n  [broken: yaml\n',
        'package.json': JSON.stringify({
          name: 'app',
          dependencies: {
            '@gravity-ui/uikit': 'catalog:',
            'other-pkg': 'catalog:',
          },
        }),
      });
      const v = checkDependencyPolicy(malformedRoot, policy, { checkInstalledNodeModules: false });
      expect(v.some((x) => x.ruleId === 'gravity-compliance/gravity-version-pin')).toBe(true);
      expect(
        v.some(
          (x) =>
            x.ruleId === 'gravity-compliance/manifest-parse-error' &&
            x.file === 'pnpm-workspace.yaml',
        ),
      ).toBe(true);

      // Duplicate mapping keys in pnpm-workspace.yaml fail closed
      fs.writeFileSync(
        path.join(malformedRoot, 'pnpm-workspace.yaml'),
        "catalog:\n  '@gravity-ui/uikit': 8.3.0\n  '@gravity-ui/uikit': 9.0.0\n",
      );
      const dupV = checkDependencyPolicy(malformedRoot, policy, {
        checkInstalledNodeModules: false,
      });
      expect(dupV.some((x) => x.ruleId === 'gravity-compliance/gravity-version-pin')).toBe(true);
      expect(dupV.some((x) => /duplicated mapping key/i.test(x.message))).toBe(true);
    } finally {
      fs.rmSync(malformedRoot, { recursive: true, force: true });
    }

    // 3. Missing named catalog, missing package entry, non-string value, nested catalog:
    const edgeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-cat-edge-'));
    try {
      writeFiles(edgeRoot, {
        'pnpm-workspace.yaml': [
          'catalog:',
          "  '@gravity-ui/icons': 8.3",
          'catalogs:',
          '  chained:',
          "    '@gravity-ui/uikit': 'catalog:other'",
          '  empty:',
          '    react: 19.0.0',
          '',
        ].join('\n'),
        'a/package.json': JSON.stringify({
          name: 'a',
          dependencies: { '@gravity-ui/uikit': 'catalog:missing' },
        }),
        'b/package.json': JSON.stringify({
          name: 'b',
          dependencies: { '@gravity-ui/uikit': 'catalog:empty' },
        }),
        'c/package.json': JSON.stringify({
          name: 'c',
          dependencies: { '@gravity-ui/icons': 'catalog:' },
        }),
        'd/package.json': JSON.stringify({
          name: 'd',
          dependencies: { '@gravity-ui/uikit': 'catalog:chained' },
        }),
      });
      const v = checkDependencyPolicy(edgeRoot, policy, { checkInstalledNodeModules: false });
      expect(v).toHaveLength(4);
      expect(v.every((x) => x.ruleId === 'gravity-compliance/gravity-version-pin')).toBe(true);
      expect(v.find((x) => x.file === 'a/package.json')?.message).toContain(
        'named catalog "missing" is not defined',
      );
      expect(v.find((x) => x.file === 'b/package.json')?.message).toContain('is not defined in catalog "empty"');
      expect(v.find((x) => x.file === 'c/package.json')?.message).toContain('received number');
      expect(v.find((x) => x.file === 'd/package.json')?.message).toContain(
        'cannot reference another catalog',
      );
    } finally {
      fs.rmSync(edgeRoot, { recursive: true, force: true });
    }
  });

  it('catches npm: aliases, denied libraries, and unallowlisted Gravity packages behind catalog:', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-cat-alias-'));
    try {
      writeFiles(root, {
        'pnpm-workspace.yaml': [
          'catalog:',
          "  'ok-ui': 'npm:@gravity-ui/uikit@8.3.0'",
          "  'bad-ui': 'npm:@gravity-ui/uikit@8.2.0'",
          "  'unlisted-ui': 'npm:@gravity-ui/date-components@1.0.0'",
          "  'sneaky-antd': 'npm:antd@5.20.0'",
          "  antd: '5.20.0'",
          "  '@gravity-ui/date-components': '1.0.0'",
          '',
        ].join('\n'),
        'package.json': JSON.stringify(
          {
            name: 'app',
            dependencies: {
              'ok-ui': 'catalog:',
              'bad-ui': 'catalog:',
              'unlisted-ui': 'catalog:',
              'sneaky-antd': 'catalog:',
              antd: 'catalog:',
              '@gravity-ui/date-components': 'catalog:',
            },
          },
          null,
          2,
        ),
      });

      const policy = makePolicy();
      const v = checkDependencyPolicy(root, policy, { checkInstalledNodeModules: false });
      expect(v.some((x) => x.message.includes('ok-ui'))).toBe(false);
      expect(
        v.filter((x) => x.ruleId === 'gravity-compliance/gravity-version-pin'),
      ).toHaveLength(1);
      expect(
        v.filter((x) => x.ruleId === 'gravity-compliance/gravity-allowlist'),
      ).toHaveLength(2);
      expect(
        v.filter((x) => x.ruleId === 'gravity-compliance/denied-library'),
      ).toHaveLength(2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves pnpm-workspace.yaml strictly from the Git index under --staged (including ancestor workspace)', async () => {
    const policyObj = {
      schemaVersion: 1,
      designSystem: { package: '@example/ui', path: 'packages/ui' },
      gravityAllowlist: { '@gravity-ui/uikit': '8.3.0' },
      sources: { include: ['apps/web/src/**/*.{ts,tsx}'] },
      forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
      forbiddenIntrinsicProps: ['role'],
      forbiddenClassPrefixes: ['.g-'],
      forbiddenColorLiterals: ['hex'],
    };

    const root = setupGitWorkspace({
      'pnpm-workspace.yaml': [
        'packages:',
        '  - "packages/*"',
        '  - "apps/*"',
        'catalog:',
        "  '@gravity-ui/uikit': 8.3.0",
        '',
      ].join('\n'),
      'package.json': JSON.stringify({ name: 'monorepo', private: true }),
      'packages/ui/package.json': JSON.stringify({
        name: '@example/ui',
        exports: { '.': './src/index.ts' },
        dependencies: { '@gravity-ui/uikit': 'catalog:' },
      }),
      'packages/ui/src/index.ts': 'export const Button = () => null;\n',
      'apps/web/package.json': JSON.stringify({
        name: '@example/web',
        dependencies: { '@gravity-ui/uikit': 'catalog:' },
      }),
      'apps/web/src/ok.ts': 'export const ok = 1;\n',
      'gravity-ui-compliance.policy.json': JSON.stringify(policyObj),
    });

    try {
      // 1. Unstaged corruption in pnpm-workspace.yaml MUST be ignored under --staged
      fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), 'catalog:\n  [broken yaml\n');
      fs.writeFileSync(path.join(root, 'apps/web/src/ok.ts'), 'export const ok = 2;\n');
      git(root, 'add', 'apps/web/src/ok.ts');

      const io1 = createBufferIo();
      const code1 = await runCli(
        ['check', '--staged', '--boundary-only', '--no-typecheck', '--format', 'json'],
        { cwd: root, io: io1.io, skipCompanionDiscovery: true },
      );
      expect(code1).toBe(0);
      expect(JSON.parse(io1.getStdout()).violations).toEqual([]);

      // 2. Staged off-pin version in pnpm-workspace.yaml MUST fail --staged even if working tree is restored to 8.3.0
      fs.writeFileSync(
        path.join(root, 'pnpm-workspace.yaml'),
        "catalog:\n  '@gravity-ui/uikit': '^8.3.0'\n",
      );
      git(root, 'add', 'pnpm-workspace.yaml');
      fs.writeFileSync(
        path.join(root, 'pnpm-workspace.yaml'),
        "catalog:\n  '@gravity-ui/uikit': 8.3.0\n",
      );

      const io2 = createBufferIo();
      const code2 = await runCli(
        ['check', '--staged', '--boundary-only', '--no-typecheck', '--format', 'json'],
        { cwd: root, io: io2.io, skipCompanionDiscovery: true },
      );
      expect(code2).toBe(1);
      const report2 = JSON.parse(io2.getStdout());
      expect(
        report2.violations.filter(
          (v: { ruleId: string }) => v.ruleId === 'gravity-compliance/gravity-version-pin',
        ),
      ).toHaveLength(2);

      // 3. Staged deletion of pnpm-workspace.yaml fails closed even when file still exists on disk
      git(root, 'rm', '--cached', '-f', 'pnpm-workspace.yaml');
      const io3 = createBufferIo();
      const code3 = await runCli(
        ['check', '--staged', '--boundary-only', '--no-typecheck', '--format', 'json'],
        { cwd: root, io: io3.io, skipCompanionDiscovery: true },
      );
      expect(code3).toBe(1);
      const report3 = JSON.parse(io3.getStdout());
      expect(report3.violations[0]?.ruleId).toBe('gravity-compliance/gravity-version-pin');
      expect(report3.violations[0]?.message).toContain('Git index');

      // 4. Running --staged from sub-workspace cwd (`apps/web`) still resolves ancestor `../../pnpm-workspace.yaml` from Git index
      git(root, 'add', 'pnpm-workspace.yaml');
      const subPolicyPath = path.join(root, 'apps/web/gravity-ui-compliance.policy.json');
      fs.writeFileSync(
        subPolicyPath,
        JSON.stringify({
          ...policyObj,
          designSystem: { package: '@example/ui', path: 'ui' },
          sources: { include: ['src/**/*.{ts,tsx}'] },
        }),
      );
      git(root, 'add', 'apps/web/gravity-ui-compliance.policy.json');
      // Corrupt working-tree ancestor pnpm-workspace.yaml to verify index is used
      fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), "catalog:\n  '@gravity-ui/uikit': 9.9.9\n");

      const io4 = createBufferIo();
      const code4 = await runCli(
        ['check', '--staged', '--boundary-only', '--no-typecheck', '--format', 'json'],
        { cwd: path.join(root, 'apps/web'), io: io4.io, skipCompanionDiscovery: true },
      );
      expect(code4).toBe(0);
      expect(JSON.parse(io4.getStdout()).violations).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Issue #15B: design-system manifest read from Git index under --staged', () => {
  const BASE_POLICY = {
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: { '@gravity-ui/uikit': '8.3.0' },
    sources: { include: ['src/**/*.{ts,tsx}'] },
    forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
    forbiddenIntrinsicProps: ['role'],
    forbiddenClassPrefixes: ['.g-'],
    forbiddenColorLiterals: ['hex'],
  };

  function setupDesignSystemRepo(): string {
    return setupGitWorkspace({
      'package.json': JSON.stringify({
        name: 'app',
        dependencies: { '@gravity-ui/uikit': '8.3.0' },
      }),
      'package-lock.json': JSON.stringify({ lockfileVersion: 3 }),
      'packages/ui/package.json': JSON.stringify({
        name: '@example/ui',
        version: '0.1.0',
        exports: { '.': './src/index.ts' },
        dependencies: { '@gravity-ui/uikit': '8.3.0' },
      }),
      'packages/ui/src/index.ts': 'export const DiskButton = () => null;\n',
      'packages/ui/src/staged-entry.ts': 'export const StagedButton = () => null;\n',
      'src/App.ts': 'export const ok = 1;\n',
      'gravity-ui-compliance.policy.json': JSON.stringify(BASE_POLICY),
    });
  }

  it('ignores an unstaged unparsable packages/ui/package.json when checking an unrelated staged commit', async () => {
    const root = setupDesignSystemRepo();
    try {
      // Leave an unstaged syntax error in packages/ui/package.json
      fs.writeFileSync(path.join(root, 'packages/ui/package.json'), '{ invalid json');

      // Stage an unrelated clean file
      fs.writeFileSync(path.join(root, 'src/App.ts'), 'export const ok = 2;\n');
      git(root, 'add', 'src/App.ts');

      const io = createBufferIo();
      const code = await runCli(
        ['check', '--staged', '--boundary-only', '--no-typecheck', '--format', 'json'],
        { cwd: root, io: io.io, skipCompanionDiscovery: true },
      );
      expect(code).toBe(0);
      expect(io.getStderr()).not.toContain('runtime-error');
      const report = JSON.parse(io.getStdout());
      expect(report.ok).toBe(true);
      expect(report.violations).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('evaluates staged Gravity version changes in packages/ui/package.json even when working tree is clean', async () => {
    const root = setupDesignSystemRepo();
    try {
      // Stage an off-pin version in packages/ui/package.json, then revert working tree back to 8.3.0
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: { '.': './src/index.ts' },
          dependencies: { '@gravity-ui/uikit': '9.9.9' },
        }),
      );
      git(root, 'add', 'packages/ui/package.json');
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: { '.': './src/index.ts' },
          dependencies: { '@gravity-ui/uikit': '8.3.0' },
        }),
      );

      const io = createBufferIo();
      const code = await runCli(
        ['check', '--staged', '--boundary-only', '--no-typecheck', '--format', 'json'],
        { cwd: root, io: io.io, skipCompanionDiscovery: true },
      );
      expect(code).toBe(1);
      const report = JSON.parse(io.getStdout());
      expect(report.violations).toHaveLength(1);
      expect(report.violations[0]?.ruleId).toBe('gravity-compliance/gravity-version-pin');
      expect(report.violations[0]?.file).toBe('packages/ui/package.json');
      expect(report.violations[0]?.message).toContain('"9.9.9"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads staged exports from packages/ui/package.json and bypasses stale working-tree registry cache', async () => {
    const root = setupDesignSystemRepo();
    try {
      // Warm the working-tree registry cache first (DiskButton)
      const normalizedPolicy = validatePolicy(BASE_POLICY);
      const warmed = loadRegistry(root, normalizedPolicy);
      expect(warmed.registry.designSystem.exports).toContain('DiskButton');
      expect(warmed.registry.designSystem.exports).not.toContain('StagedButton');

      // Stage packages/ui/package.json pointing to ./src/staged-entry.ts, then revert working tree to ./src/index.ts
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: { '.': './src/staged-entry.ts' },
          dependencies: { '@gravity-ui/uikit': '8.3.0' },
        }),
      );
      git(root, 'add', 'packages/ui/package.json');
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({
          name: '@example/ui',
          version: '0.1.0',
          exports: { '.': './src/index.ts' },
          dependencies: { '@gravity-ui/uikit': '8.3.0' },
        }),
      );

      const result = await runComplianceCheck({
        cwd: root,
        mode: 'staged',
        boundaryOnly: true,
        typecheck: false,
      });
      expect(result.ok).toBe(true);
      expect(result.registry.designSystem.exports).toContain('StagedButton');
      expect(result.registry.designSystem.exports).not.toContain('DiskButton');

      // Working-tree non-staged loadRegistry still sees DiskButton
      const afterDisk = loadRegistry(root, normalizedPolicy);
      expect(afterDisk.registry.designSystem.exports).toContain('DiskButton');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('handles staged invalid JSON, unstaged deletion, and staged deletion of packages/ui/package.json cleanly', async () => {
    const root = setupDesignSystemRepo();
    try {
      // 1. Staged invalid JSON in packages/ui/package.json fails closed even when working tree is valid
      fs.writeFileSync(path.join(root, 'packages/ui/package.json'), '{ broken staged json');
      git(root, 'add', 'packages/ui/package.json');
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({
          name: '@example/ui',
          exports: { '.': './src/index.ts' },
          dependencies: { '@gravity-ui/uikit': '8.3.0' },
        }),
      );
      await expect(
        runComplianceCheck({ cwd: root, mode: 'staged', boundaryOnly: true, typecheck: false }),
      ).rejects.toThrow(/Failed to parse design-system manifest/);

      // 2. Unstaged deletion of packages/ui/package.json on disk still reads staged manifest entry point
      fs.writeFileSync(
        path.join(root, 'packages/ui/package.json'),
        JSON.stringify({
          name: '@example/ui',
          exports: { '.': './src/staged-entry.ts' },
          dependencies: { '@gravity-ui/uikit': '8.3.0' },
        }),
      );
      git(root, 'add', 'packages/ui/package.json');
      fs.unlinkSync(path.join(root, 'packages/ui/package.json'));

      const afterUnstagedDelete = await runComplianceCheck({
        cwd: root,
        mode: 'staged',
        boundaryOnly: true,
        typecheck: false,
      });
      expect(afterUnstagedDelete.ok).toBe(true);
      expect(afterUnstagedDelete.registry.designSystem.exports).toContain('StagedButton');

      // 3. Staged deletion of packages/ui/package.json ignores broken working-tree copy and falls back to conventional src/index.ts
      git(root, 'rm', '--cached', 'packages/ui/package.json');
      fs.writeFileSync(path.join(root, 'packages/ui/package.json'), '{ broken disk json');

      const afterStagedDelete = await runComplianceCheck({
        cwd: root,
        mode: 'staged',
        boundaryOnly: true,
        typecheck: false,
      });
      expect(afterStagedDelete.ok).toBe(true);
      expect(afterStagedDelete.registry.designSystem.exports).toContain('DiskButton');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('gives a missing dsDir a distinct cache hash from an existing manifest-only dsDir even with stagedManifests', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-missing-ds-'));
    try {
      const manifestText = JSON.stringify({
        name: '@example/ui',
        exports: { '.': './src/index.ts' },
      });
      const stagedManifests = new Map([['packages/ui/package.json', manifestText]]);

      // Manifest-only local directory present
      writeFiles(root, { 'packages/ui/package.json': manifestText });
      const hashWhenDirExists = computeDesignSystemHash(root, 'packages/ui', stagedManifests);

      // Local directory deleted on disk while manifest stays in stagedManifests
      fs.rmSync(path.join(root, 'packages/ui'), { recursive: true, force: true });
      const hashWhenDirMissing = computeDesignSystemHash(root, 'packages/ui', stagedManifests);

      expect(hashWhenDirMissing).not.toBe(hashWhenDirExists);
      expect(hashWhenDirMissing).toBe(computeDesignSystemHash(root, 'packages/ui'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'handles symlinks (cwd ancestry, indexed pnpm-workspace.yaml symlink, symlinked DS manifest) and POSIX backslash filenames',
    async () => {
      const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue15-posix-'));
      try {
        // 1. Disk catalog lookup resolves real ancestor pnpm-workspace.yaml when cwd is a symlink
        const repoDir = path.join(outer, 'real-repo');
        writeFiles(repoDir, {
          'pnpm-workspace.yaml': "catalog:\n  '@gravity-ui/uikit': 8.3.0\n",
          'apps/web/package.json': JSON.stringify({
            name: '@example/web',
            dependencies: { '@gravity-ui/uikit': 'catalog:' },
          }),
        });
        const symlinkCwd = path.join(outer, 'web-link');
        fs.symlinkSync(path.join(repoDir, 'apps/web'), symlinkCwd);
        expect(
          checkDependencyPolicy(symlinkCwd, makePolicy(), { checkInstalledNodeModules: false }),
        ).toEqual([]);

        // 2. Indexed in-repo symlink pnpm-workspace.yaml resolves in --staged, and out-of-repo symlink fails closed
        const symRepo = setupGitWorkspace({
          'config/workspace.yaml': "catalog:\n  '@gravity-ui/uikit': 8.3.0\n",
          'package.json': JSON.stringify({
            name: 'app',
            dependencies: { '@gravity-ui/uikit': 'catalog:' },
          }),
          'packages/ui/package.json': JSON.stringify({
            name: '@example/ui',
            exports: { '.': './src/index.ts' },
          }),
          'packages/ui/src/index.ts': 'export const DiskButton = () => null;\n',
          'packages/ui/src/alt.ts': 'export const AltButton = () => null;\n',
          'src/ok.ts': 'export const ok = 1;\n',
          'gravity-ui-compliance.policy.json': JSON.stringify(BASE_POLICY),
        });
        try {
          fs.symlinkSync('config/workspace.yaml', path.join(symRepo, 'pnpm-workspace.yaml'));
          git(symRepo, 'add', 'pnpm-workspace.yaml');
          const resInRepoSym = await runComplianceCheck({
            cwd: symRepo,
            mode: 'staged',
            boundaryOnly: true,
            typecheck: false,
          });
          expect(resInRepoSym.ok).toBe(true);

          // Out-of-repo symlink fails closed with explicit symlink error
          fs.unlinkSync(path.join(symRepo, 'pnpm-workspace.yaml'));
          fs.symlinkSync('../outside.yaml', path.join(symRepo, 'pnpm-workspace.yaml'));
          git(symRepo, 'add', 'pnpm-workspace.yaml');
          const resEscapeSym = await runComplianceCheck({
            cwd: symRepo,
            mode: 'staged',
            boundaryOnly: true,
            typecheck: false,
          });
          expect(resEscapeSym.ok).toBe(false);
          expect(resEscapeSym.violations[0]?.ruleId).toBe('gravity-compliance/gravity-version-pin');
          expect(resEscapeSym.violations[0]?.message).toContain('escapes the Git repository');

          // Restore valid in-repo symlink
          fs.unlinkSync(path.join(symRepo, 'pnpm-workspace.yaml'));
          fs.symlinkSync('config/workspace.yaml', path.join(symRepo, 'pnpm-workspace.yaml'));
          git(symRepo, 'add', 'pnpm-workspace.yaml');

          // 3. Working-tree cache warmed with symlinked packages/ui/package.json does NOT collide with staged snapshot omitting it
          writeFiles(symRepo, {
            'alt-manifest.json': JSON.stringify({
              name: '@example/ui',
              exports: { '.': './src/alt.ts' },
            }),
          });
          git(symRepo, 'rm', '--cached', '-f', 'packages/ui/package.json');
          fs.unlinkSync(path.join(symRepo, 'packages/ui/package.json'));
          fs.symlinkSync('../../alt-manifest.json', path.join(symRepo, 'packages/ui/package.json'));

          const policy = validatePolicy(BASE_POLICY);
          const warmedSym = loadRegistry(symRepo, policy);
          expect(warmedSym.registry.designSystem.exports).toContain('AltButton');

          const stagedWithoutManifest = await runComplianceCheck({
            cwd: symRepo,
            mode: 'staged',
            boundaryOnly: true,
            typecheck: false,
          });
          expect(stagedWithoutManifest.registry.designSystem.exports).toContain('DiskButton');
          expect(stagedWithoutManifest.registry.designSystem.exports).not.toContain('AltButton');

          // 4. POSIX filename with literal backslash works in both --changed and --staged
          fs.writeFileSync(
            path.join(symRepo, 'src/a\\b.tsx'),
            'export const Bad = () => <button>Click</button>;\n',
          );
          const changedBackslash = await runComplianceCheck({
            cwd: symRepo,
            mode: 'changed',
            boundaryOnly: true,
            typecheck: false,
          });
          expect(
            changedBackslash.violations.some(
              (v) =>
                v.file === 'src/a\\b.tsx' &&
                v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
            ),
          ).toBe(true);

          git(symRepo, 'add', 'src/a\\b.tsx');
          const stagedBackslash = await runComplianceCheck({
            cwd: symRepo,
            mode: 'staged',
            boundaryOnly: true,
            typecheck: false,
          });
          expect(
            stagedBackslash.violations.some(
              (v) =>
                v.file === 'src/a\\b.tsx' &&
                v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
            ),
          ).toBe(true);

          // 5. Directory symlink followed by `..` expands the symlink before resolving `..`
          writeFiles(symRepo, {
            'workspace.yaml': "catalog:\n  '@gravity-ui/uikit': 9.9.9\n",
            'configs/workspace.yaml': "catalog:\n  '@gravity-ui/uikit': 8.3.0\n",
            'configs/nested/.keep': '',
          });
          fs.symlinkSync('configs/nested', path.join(symRepo, 'dir-link'));
          fs.unlinkSync(path.join(symRepo, 'pnpm-workspace.yaml'));
          fs.symlinkSync('dir-link/../workspace.yaml', path.join(symRepo, 'pnpm-workspace.yaml'));
          git(symRepo, 'rm', '--cached', '-f', 'src/a\\b.tsx');
          fs.unlinkSync(path.join(symRepo, 'src/a\\b.tsx'));
          git(
            symRepo,
            'add',
            'workspace.yaml',
            'configs/workspace.yaml',
            'configs/nested/.keep',
            'dir-link',
            'pnpm-workspace.yaml',
          );
          const resDirLinkParent = await runComplianceCheck({
            cwd: symRepo,
            mode: 'staged',
            boundaryOnly: true,
            typecheck: false,
          });
          expect(resDirLinkParent.ok).toBe(true);

          // 6. Legal POSIX filename with colon (`a:workspace.yaml`) is not rejected as a Windows drive path
          writeFiles(symRepo, {
            'a:workspace.yaml': "catalog:\n  '@gravity-ui/uikit': 8.3.0\n",
          });
          fs.unlinkSync(path.join(symRepo, 'pnpm-workspace.yaml'));
          fs.symlinkSync('a:workspace.yaml', path.join(symRepo, 'pnpm-workspace.yaml'));
          git(symRepo, 'add', 'a:workspace.yaml', 'pnpm-workspace.yaml');
          const resColonTarget = await runComplianceCheck({
            cwd: symRepo,
            mode: 'staged',
            boundaryOnly: true,
            typecheck: false,
          });
          expect(resColonTarget.ok).toBe(true);

          // 7. Non-file packages/ui/package.json (symlink to directory) throws even after warming a no-manifest cache
          const dirTarget = path.join(symRepo, 'manifest-dir');
          fs.mkdirSync(dirTarget, { recursive: true });
          fs.unlinkSync(path.join(symRepo, 'packages/ui/package.json'));
          const warmedNoManifest = loadRegistry(symRepo, policy);
          expect(warmedNoManifest.registry.designSystem.exports).toContain('DiskButton');
          fs.symlinkSync('../../manifest-dir', path.join(symRepo, 'packages/ui/package.json'));
          expect(() => loadRegistry(symRepo, policy)).toThrow(/expected a regular file/);
          fs.unlinkSync(path.join(symRepo, 'packages/ui/package.json'));

          // 8. POSIX literal backslash in DS source filename produces a distinct hash from nested path
          const hashNested = computeDesignSystemHash(symRepo, 'packages/ui');
          const idxContent = fs.readFileSync(path.join(symRepo, 'packages/ui/src/index.ts'), 'utf8');
          fs.unlinkSync(path.join(symRepo, 'packages/ui/src/index.ts'));
          fs.writeFileSync(path.join(symRepo, 'packages/ui/src\\index.ts'), idxContent);
          const hashBackslash = computeDesignSystemHash(symRepo, 'packages/ui');
          expect(hashBackslash).not.toBe(hashNested);
          fs.unlinkSync(path.join(symRepo, 'packages/ui/src\\index.ts'));
          fs.writeFileSync(path.join(symRepo, 'packages/ui/src/index.ts'), idxContent);

          // 9. Dangling package.json symlink under truecanvas.routeDir does not abort staged check
          const tcPolicy = {
            ...BASE_POLICY,
            sources: { include: ['src/**/*.{ts,tsx}'], exclude: ['src/__tc/**'] },
            truecanvas: {
              enabled: true,
              canvasGlobs: ['src/Canvas.tsx'],
              routeDir: 'src/__tc',
              acknowledgedExcludes: [],
            },
          };
          fs.writeFileSync(
            path.join(symRepo, 'gravity-ui-compliance.policy.json'),
            JSON.stringify(tcPolicy),
          );
          fs.mkdirSync(path.join(symRepo, 'src/__tc'), { recursive: true });
          fs.symlinkSync('missing-target.json', path.join(symRepo, 'src/__tc/package.json'));
          git(symRepo, 'add', 'gravity-ui-compliance.policy.json', 'src/__tc/package.json');
          const resRouteDirLink = await runComplianceCheck({
            cwd: symRepo,
            mode: 'staged',
            boundaryOnly: true,
            typecheck: false,
          });
          expect(
            resRouteDirLink.violations.some(
              (v) => v.ruleId === 'gravity-compliance/manifest-read-error',
            ),
          ).toBe(false);
          expect(
            resRouteDirLink.violations.some(
              (v) => v.ruleId === 'gravity-compliance/no-tracked-truecanvas-routedir',
            ),
          ).toBe(true);
        } finally {
          fs.rmSync(symRepo, { recursive: true, force: true });
        }
      } finally {
        fs.rmSync(outer, { recursive: true, force: true });
      }
    },
  );
});
