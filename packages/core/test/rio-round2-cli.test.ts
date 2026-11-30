import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  clearCompanionCommands,
  isMissingCompanionModuleError,
  registerCompanionCommand,
  runCli,
} from '../src/cli/index.js';
import { runComplianceCheck } from '../src/cli/runner.js';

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

const POLICY = {
  schemaVersion: 1,
  designSystem: { package: '@example/ui', path: 'packages/ui' },
  gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
  sources: { include: ['src/**/*.{ts,tsx}'] },
  forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
  forbiddenIntrinsicProps: ['role'],
  forbiddenClassPrefixes: ['.g-'],
  forbiddenColorLiterals: ['hex'],
};

function git(root: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' });
}

function setupRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-rio2-cli-'));
  git(root, 'init');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'T');
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'app', dependencies: { '@gravity-ui/uikit': '7.51.1' } }),
  );
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3 }));
  fs.mkdirSync(path.join(root, 'packages/ui/src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'packages/ui/package.json'),
    JSON.stringify({ name: '@example/ui', main: 'src/index.ts' }),
  );
  fs.writeFileSync(path.join(root, 'packages/ui/src/index.ts'), 'export const Button = () => null;\n');
  fs.writeFileSync(path.join(root, 'gravity-ui-compliance.policy.json'), JSON.stringify(POLICY));
  fs.writeFileSync(path.join(root, 'src/ok.ts'), 'export const ok = 1;\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'init');
  return root;
}

describe('Rio round 2: CLI', () => {
  it('distinguishes a missing companion package from a broken installed companion', () => {
    const pkg = '@pixelinfinito/gravity-ui-compliance-truecanvas';
    const missing = Object.assign(
      new Error(`Cannot find package '${pkg}' imported from /app/node_modules/x/cli.js`),
      { code: 'ERR_MODULE_NOT_FOUND' },
    );
    expect(isMissingCompanionModuleError(missing, `${pkg}/cli`)).toBe(true);

    const brokenInternal = Object.assign(
      new Error(`Cannot find package 'lodash' imported from /app/node_modules/${pkg}/dist/cli.js`),
      { code: 'ERR_MODULE_NOT_FOUND' },
    );
    expect(isMissingCompanionModuleError(brokenInternal, `${pkg}/cli`)).toBe(false);

    const noCliSubpath = Object.assign(
      new Error(
        `Package subpath './cli' is not defined by "exports" in /app/node_modules/${pkg}/package.json imported from /app/x.js`,
      ),
      { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' },
    );
    expect(isMissingCompanionModuleError(noCliSubpath, `${pkg}/cli`)).toBe(true);

    const otherPkgSubpath = Object.assign(
      new Error(
        `Package subpath './cli' is not defined by "exports" in /app/node_modules/other/package.json imported from /app/node_modules/${pkg}/dist/cli.js`,
      ),
      { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' },
    );
    expect(isMissingCompanionModuleError(otherPkgSubpath, `${pkg}/cli`)).toBe(false);
  });

  it('--staged fails when the in-repo policy is staged for deletion but still on disk', async () => {
    const root = setupRepo();
    try {
      git(root, 'rm', '--cached', 'gravity-ui-compliance.policy.json');
      await expect(runComplianceCheck({ cwd: root, mode: 'staged' })).rejects.toThrow(
        /not in the Git index/,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses program membership (not just root files) for type-aware lint eligibility', async () => {
    const root = setupRepo();
    try {
      fs.writeFileSync(
        path.join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true, module: 'esnext', moduleResolution: 'bundler', target: 'es2022' },
          files: ['src/main.ts'],
        }),
      );
      fs.writeFileSync(path.join(root, 'src/main.ts'), "import { h } from './helper';\nexport const m = h;\n");
      fs.writeFileSync(
        path.join(root, 'src/helper.ts'),
        "const data = JSON.parse('{}');\nexport const h: number = data.value.deep;\n",
      );
      const result = await runComplianceCheck({ cwd: root, mode: 'all', typecheck: true });
      const helperUnsafe = result.violations.filter(
        (v) => v.file === 'src/helper.ts' && /no-unsafe/.test(v.ruleId),
      );
      expect(helperUnsafe.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reproduce hint keeps --typecheck/--no-typecheck and names the invoked companion with its args', async () => {
    const root = setupRepo();
    clearCompanionCommands();
    try {
      for (const flag of ['--typecheck', '--no-typecheck'] as const) {
        const io = createBufferIo();
        await runCli(['check', flag], { cwd: root, io: io.io, skipCompanionDiscovery: true });
        const hint = io.getStderr().trimEnd().split('\n').at(-1)!;
        expect(hint).toMatch(/^Run: npx gravity-ui-lint check /);
        expect(hint.split(' ')).toContain(flag);
        const other = flag === '--typecheck' ? '--no-typecheck' : '--typecheck';
        expect(hint.split(' ')).not.toContain(other);
      }

      registerCompanionCommand({
        name: 'canvas',
        description: 'throws',
        run: () => {
          throw new Error('nope');
        },
      });
      const cIo = createBufferIo();
      expect(
        await runCli(['canvas', '--target', 'x y'], {
          cwd: root,
          io: cIo.io,
          skipCompanionDiscovery: true,
        }),
      ).toBe(2);
      const last = cIo.getStderr().trimEnd().split('\n').at(-1)!;
      expect(last).toMatch(/^Run: npx gravity-ui-lint canvas /);
      expect(last).toContain("--target 'x y'");
    } finally {
      clearCompanionCommands();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
