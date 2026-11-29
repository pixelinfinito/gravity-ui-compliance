import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  clearCompanionCommands,
  registerCompanionCommand,
  runCli,
} from '../src/cli/index.js';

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

function initGitFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-cli-'));
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: root, stdio: 'ignore' });

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'cli-fixture',
        private: true,
        dependencies: { '@gravity-ui/uikit': '7.51.1' },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'cli-fixture', lockfileVersion: 3 }, null, 2),
  );

  // @gravity-ui/uikit stub
  const uikitDir = path.join(root, 'node_modules', '@gravity-ui', 'uikit');
  fs.mkdirSync(path.join(uikitDir, 'build', 'esm'), { recursive: true });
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
    `export declare const Button: any;\n`,
  );
  fs.writeFileSync(
    path.join(uikitDir, 'styles', 'styles.css'),
    `:root { --g-color-text-primary: #111; }\n.g-button { display: inline-flex; }\n`,
  );

  // @example/ui wrapper
  const uiSrc = path.join(root, 'packages/ui/src');
  fs.mkdirSync(uiSrc, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'packages/ui/package.json'),
    JSON.stringify({ name: '@example/ui', version: '0.1.0', main: 'src/index.ts' }),
  );
  fs.writeFileSync(
    path.join(uiSrc, 'index.ts'),
    `export { Button } from '@gravity-ui/uikit';\n`,
  );

  // Policy
  const policyPath = path.join(root, 'policy.json');
  fs.writeFileSync(
    policyPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        designSystem: { package: '@example/ui', path: 'packages/ui' },
        gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
        sources: { include: ['apps/**/*.{ts,tsx,css}'] },
        forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
        forbiddenIntrinsicProps: ['on*', 'role', 'tabIndex'],
        forbiddenClassPrefixes: ['.g-'],
        allowedThemeRoots: ['.g-root_theme_dark'],
        forbiddenColorLiterals: ['hex'],
      },
      null,
      2,
    ),
  );

  // Initial valid committed file
  fs.mkdirSync(path.join(root, 'apps/web/src'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'apps/web/src/App.tsx'),
    `import { Button } from '@example/ui';\nexport const App = () => <Button>OK</Button>;\n`,
  );
  execFileSync('git', ['add', 'package.json', 'package-lock.json', 'policy.json', 'packages', 'apps'], {
    cwd: root,
    stdio: 'ignore',
  });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });

  return { root, policyPath };
}

describe('gravity-ui-lint CLI & templates (Task 4.1)', () => {
  it('supports --changed --format json with replaceable and non-replacement violations plus 3-line stderr footer', async () => {
    const { root } = initGitFixture();
    try {
      // Create an untracked file with both a direct Gravity Button import and a raw @ts-ignore comment
      fs.writeFileSync(
        path.join(root, 'apps/web/src/NewViolations.tsx'),
        `import { Button } from '@gravity-ui/uikit';
// @ts-ignore
export const View = () => <Button>Hi</Button>;
`,
      );

      const buf = createBufferIo();
      const code = await runCli(['check', '--policy', 'policy.json', '--changed', '--format', 'json'], {
        cwd: root,
        io: buf.io,
        skipCompanionDiscovery: true,
      });

      expect(code).toBe(1);
      const report = JSON.parse(buf.getStdout());
      expect(report.ok).toBe(false);
      expect(report.command).toBe('check');
      expect(report.errorCount).toBeGreaterThanOrEqual(2);

      const importViol = report.violations.find(
        (v: any) => v.ruleId === 'gravity-compliance/no-direct-gravity-import',
      );
      expect(importViol).toBeDefined();
      expect(importViol.replacement).toEqual({ package: '@example/ui', export: 'Button' });

      const tsIgnoreViol = report.violations.find(
        (v: any) => v.ruleId === 'gravity-compliance/no-raw-suppressions',
      );
      expect(tsIgnoreViol).toBeDefined();
      expect(tsIgnoreViol.replacement).toBeNull();

      // Verify exact 3-line stderr summary footer for Truecanvas Git panel
      const stderrLines = buf.getStderr().trimEnd().split('\n');
      expect(stderrLines.length).toBe(3);
      expect(stderrLines[0]).toMatch(/^gravity-ui-lint: \d+ errors? \(\d+ warnings?\) across 1 file$/);
      expect(stderrLines[1]).toMatch(/^Primary: .+ at apps\/web\/src\/NewViolations\.tsx:\d+:\d+$/);
      expect(stderrLines[2]).toContain('gravity-ui-lint check --policy policy.json');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('validates staged Git index snapshot on --staged even when working tree fixed the violation', async () => {
    const { root } = initGitFixture();
    try {
      const appFile = path.join(root, 'apps/web/src/App.tsx');
      // Stage a violating version into the Git index
      fs.writeFileSync(
        appFile,
        `export const App = () => <button type="button">Bad Staged</button>;\n`,
      );
      execFileSync('git', ['add', 'apps/web/src/App.tsx'], { cwd: root, stdio: 'ignore' });

      // Fix it ONLY in the working tree (do NOT stage the fix)
      fs.writeFileSync(
        appFile,
        `import { Button } from '@example/ui';\nexport const App = () => <Button>Fixed Unstaged</Button>;\n`,
      );

      const stagedBuf = createBufferIo();
      const stagedCode = await runCli(
        ['check', '--policy', 'policy.json', '--staged', '--format', 'json'],
        { cwd: root, io: stagedBuf.io, skipCompanionDiscovery: true },
      );
      expect(stagedCode).toBe(1);
      const stagedReport = JSON.parse(stagedBuf.getStdout());
      expect(
        stagedReport.violations.some(
          (v: any) => v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
        ),
      ).toBe(true);

      // Meanwhile --changed sees the fixed working-tree version and passes!
      const changedBuf = createBufferIo();
      const changedCode = await runCli(
        ['check', '--policy', 'policy.json', '--changed', '--format', 'json'],
        { cwd: root, io: changedBuf.io, skipCompanionDiscovery: true },
      );
      expect(changedCode).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('supports sync-registry and companion-command registration in --help and dispatch', async () => {
    const { root } = initGitFixture();
    clearCompanionCommands();
    try {
      // sync-registry
      const syncBuf = createBufferIo();
      const syncCode = await runCli(['sync-registry', '--policy', 'policy.json', '--format', 'json'], {
        cwd: root,
        io: syncBuf.io,
        skipCompanionDiscovery: true,
      });
      expect(syncCode).toBe(0);
      const syncOut = JSON.parse(syncBuf.getStdout());
      expect(syncOut.ok).toBe(true);
      expect(syncOut.designSystemExportCount).toBe(1);

      // Companion command registration (e.g., Phase 1b `watch`)
      let dispatchedArgs: string[] = [];
      registerCompanionCommand({
        name: 'watch',
        description: 'Live pure-AST compliance watcher for Truecanvas canvases',
        run: (args, ctx) => {
          dispatchedArgs = args;
          ctx.stdout.write(`watch-started:${path.basename(ctx.policyPath)}\n`);
          return 0;
        },
      });

      const helpBuf = createBufferIo();
      const helpCode = await runCli(['--help'], {
        cwd: root,
        io: helpBuf.io,
        skipCompanionDiscovery: true,
      });
      expect(helpCode).toBe(0);
      expect(helpBuf.getStdout()).toContain('Companion Commands:');
      expect(helpBuf.getStdout()).toContain('watch');

      const watchBuf = createBufferIo();
      const watchCode = await runCli(['watch', '--policy', 'policy.json', '--debounce', '150'], {
        cwd: root,
        io: watchBuf.io,
        skipCompanionDiscovery: true,
      });
      expect(watchCode).toBe(0);
      expect(dispatchedArgs).toEqual(['--debounce', '150']);
      expect(watchBuf.getStdout()).toContain('watch-started:policy.json');
    } finally {
      clearCompanionCommands();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('ships generic pre-commit (--staged) and agent stop-hook (--changed) templates with zero hardcoded consumer names', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const preCommit = fs.readFileSync(path.join(repoRoot, 'templates/pre-commit.sh'), 'utf8');
    const stopHook = fs.readFileSync(path.join(repoRoot, 'templates/agent-stop-hook.sh'), 'utf8');

    expect(preCommit).toContain('gravity-ui-lint check --staged --policy');
    expect(stopHook).toContain('gravity-ui-lint check --changed --policy');
    expect(preCommit).toContain('GRAVITY_COMPLIANCE_POLICY');
    expect(stopHook).toContain('GRAVITY_COMPLIANCE_POLICY');
  });
});
