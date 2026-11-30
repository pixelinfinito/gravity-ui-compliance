import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PINNED_TRUECANVAS_VERSION } from '../src/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CORE_PKG_DIR = path.join(REPO_ROOT, 'packages', 'core');
const TRUECANVAS_PKG_DIR = path.join(REPO_ROOT, 'packages', 'truecanvas');

describe('Phase 1b Task 2.1: companion package scaffold & CLI registration', () => {
  it('declares exact truecanvas@0.7.2 and core peer dependencies while keeping core free of truecanvas', () => {
    const truecanvasPkg = JSON.parse(
      fs.readFileSync(path.join(TRUECANVAS_PKG_DIR, 'package.json'), 'utf8'),
    ) as {
      name: string;
      peerDependencies: Record<string, string>;
      engines?: Record<string, string>;
    };
    const corePkg = JSON.parse(
      fs.readFileSync(path.join(CORE_PKG_DIR, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };

    expect(truecanvasPkg.name).toBe('@pixelinfinito/gravity-ui-compliance-truecanvas');
    expect(truecanvasPkg.peerDependencies.truecanvas).toBe(PINNED_TRUECANVAS_VERSION);
    expect(truecanvasPkg.peerDependencies.truecanvas).toBe('0.7.2');
    expect(truecanvasPkg.peerDependencies['@pixelinfinito/gravity-ui-compliance']).toBeDefined();
    expect(truecanvasPkg.engines?.node).toBe('>=22.0.0');

    expect(corePkg.dependencies?.truecanvas).toBeUndefined();
    expect(corePkg.peerDependencies?.truecanvas).toBeUndefined();
  });

  it('lists watch in gravity-ui-lint --help from an installed consumer fixture', () => {
    const consumerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-tc-consumer-'));
    try {
      const scopeDir = path.join(consumerRoot, 'node_modules', '@pixelinfinito');
      const binDir = path.join(consumerRoot, 'node_modules', '.bin');
      fs.mkdirSync(scopeDir, { recursive: true });
      fs.mkdirSync(binDir, { recursive: true });

      fs.writeFileSync(
        path.join(consumerRoot, 'package.json'),
        JSON.stringify(
          {
            name: 'neutral-consumer-fixture',
            private: true,
            type: 'module',
            devDependencies: {
              '@pixelinfinito/gravity-ui-compliance': '^0.1.0',
              '@pixelinfinito/gravity-ui-compliance-truecanvas': '^0.1.0',
              truecanvas: '0.7.2',
            },
          },
          null,
          2,
        ),
      );

      // Copy built packages (mirroring a real consumer install where core & companion live inside consumer node_modules)
      const installedCore = path.join(scopeDir, 'gravity-ui-compliance');
      const installedCompanion = path.join(scopeDir, 'gravity-ui-compliance-truecanvas');
      fs.cpSync(path.join(CORE_PKG_DIR, 'dist'), path.join(installedCore, 'dist'), {
        recursive: true,
      });
      fs.copyFileSync(
        path.join(CORE_PKG_DIR, 'package.json'),
        path.join(installedCore, 'package.json'),
      );
      fs.cpSync(path.join(TRUECANVAS_PKG_DIR, 'dist'), path.join(installedCompanion, 'dist'), {
        recursive: true,
      });
      fs.copyFileSync(
        path.join(TRUECANVAS_PKG_DIR, 'package.json'),
        path.join(installedCompanion, 'package.json'),
      );

      // Symlink runtime dependencies from workspace root node_modules so core's CLI boots cleanly
      const rootNodeModules = path.join(REPO_ROOT, 'node_modules');
      for (const entry of fs.readdirSync(rootNodeModules)) {
        if (entry === '@pixelinfinito' || entry === '.bin') continue;
        const target = path.join(rootNodeModules, entry);
        const dest = path.join(consumerRoot, 'node_modules', entry);
        if (!fs.existsSync(dest)) {
          fs.symlinkSync(target, dest);
        }
      }

      const binTarget = path.join(installedCore, 'dist', 'cli', 'bin.js');
      const binLink = path.join(binDir, 'gravity-ui-lint');
      fs.symlinkSync(binTarget, binLink);

      const helpOut = execFileSync(process.execPath, [binLink, '--help'], {
        cwd: consumerRoot,
        encoding: 'utf8',
      });

      expect(helpOut).toContain('Companion Commands:');
      expect(helpOut).toMatch(/\bwatch\b/);

      const watchHelpOut = execFileSync(process.execPath, [binLink, 'watch', '--help'], {
        cwd: consumerRoot,
        encoding: 'utf8',
      });
      expect(watchHelpOut).toContain('gravity-ui-lint watch');
      expect(watchHelpOut).toContain('--with-truecanvas');
    } finally {
      fs.rmSync(consumerRoot, { recursive: true, force: true });
    }
  });
});
