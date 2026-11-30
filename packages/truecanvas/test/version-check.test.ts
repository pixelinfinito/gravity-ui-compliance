import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { runCli } from '@pixelinfinito/gravity-ui-compliance';
import { describe, expect, it } from 'vitest';
import {
  assertPinnedTruecanvasVersion,
  checkTruecanvasVersion,
  PINNED_TRUECANVAS_VERSION,
  TRUECANVAS_VERSION_MISMATCH_RULE_ID,
  TruecanvasVersionMismatchError,
} from '../src/version/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function createBufferIo() {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on('data', (chunk) => stdoutChunks.push(chunk.toString('utf8')));
  stderr.on('data', (chunk) => stderrChunks.push(chunk.toString('utf8')));
  return {
    io: { stdout, stderr },
    getStdout: () => stdoutChunks.join(''),
    getStderr: () => stderrChunks.join(''),
  };
}

function makeFixtureWithTruecanvas(version?: string, invalidJson = false): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-tc-version-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture' }));
  if (version !== undefined || invalidJson) {
    const tcDir = path.join(root, 'node_modules', 'truecanvas');
    fs.mkdirSync(tcDir, { recursive: true });
    fs.writeFileSync(
      path.join(tcDir, 'package.json'),
      invalidJson ? '{invalid-json' : JSON.stringify({ name: 'truecanvas', version }),
    );
  }
  return root;
}

describe('Phase 1b Task 2.2: Truecanvas startup version-mismatch check', () => {
  it('passes when resolved truecanvas matches the exact pinned peer (0.7.2)', () => {
    const root = makeFixtureWithTruecanvas(PINNED_TRUECANVAS_VERSION);
    try {
      const result = checkTruecanvasVersion({ cwd: root });
      expect(result.ok).toBe(true);
      expect(result.status).toBe('match');
      expect(result.installedVersion).toBe('0.7.2');
      expect(result.expectedVersion).toBe('0.7.2');
      expect(() => assertPinnedTruecanvasVersion({ cwd: root })).not.toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed with an explicit diagnostic when a mismatched truecanvas version is installed', async () => {
    const root = makeFixtureWithTruecanvas('0.8.0');
    try {
      const result = checkTruecanvasVersion({ cwd: root });
      expect(result.ok).toBe(false);
      expect(result.status).toBe('mismatch');
      expect(result.installedVersion).toBe('0.8.0');
      expect(result.expectedVersion).toBe('0.7.2');
      expect(result.message).toContain('Truecanvas version mismatch');
      expect(result.message).toContain('truecanvas@0.8.0');
      expect(result.message).toContain('truecanvas@0.7.2');

      expect(() => assertPinnedTruecanvasVersion({ cwd: root })).toThrow(
        TruecanvasVersionMismatchError,
      );

      // Verify CLI startup fails with exit code 2, JSON violation, and explicit stderr diagnostic
      const buf = createBufferIo();
      const exitCode = await runCli(['watch', '--format', 'json'], {
        cwd: root,
        io: buf.io,
      });
      expect(exitCode).toBe(2);
      const parsed = JSON.parse(buf.getStdout()) as {
        ok: boolean;
        command: string;
        violations: Array<{ ruleId: string; message: string }>;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.command).toBe('watch');
      expect(parsed.violations[0]?.ruleId).toBe(TRUECANVAS_VERSION_MISMATCH_RULE_ID);
      expect(parsed.violations[0]?.message).toContain('truecanvas@0.8.0');
      expect(parsed.violations[0]?.message).toContain('truecanvas@0.7.2');
      expect(buf.getStderr()).toContain('Truecanvas version mismatch');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed when truecanvas is missing, aliased/spoofed, invalid JSON, or JSON null', () => {
    const missingRoot = makeFixtureWithTruecanvas(undefined);
    const badJsonRoot = makeFixtureWithTruecanvas(undefined, true);
    const nullJsonRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-tc-null-'));
    const spoofedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-tc-spoof-'));
    try {
      const tcDir = path.join(nullJsonRoot, 'node_modules', 'truecanvas');
      fs.mkdirSync(tcDir, { recursive: true });
      fs.writeFileSync(path.join(tcDir, 'package.json'), 'null');

      const spoofDir = path.join(spoofedRoot, 'node_modules', 'truecanvas');
      fs.mkdirSync(spoofDir, { recursive: true });
      fs.writeFileSync(
        path.join(spoofDir, 'package.json'),
        JSON.stringify({ name: 'other-pkg', version: PINNED_TRUECANVAS_VERSION }),
      );

      // Verify no ancestor of missingRoot has node_modules/truecanvas and run with cleared NODE_PATH
      let ancestor = path.resolve(missingRoot);
      while (true) {
        expect(fs.existsSync(path.join(ancestor, 'node_modules', 'truecanvas', 'package.json'))).toBe(false);
        const parent = path.dirname(ancestor);
        if (parent === ancestor) break;
        ancestor = parent;
      }
      const versionModuleUrl = pathToFileURL(
        path.join(REPO_ROOT, 'packages', 'truecanvas', 'dist', 'version', 'index.js'),
      ).href;
      const missingJson = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { checkTruecanvasVersion } from ${JSON.stringify(versionModuleUrl)};
console.log(JSON.stringify(checkTruecanvasVersion({ cwd: ${JSON.stringify(missingRoot)} })));`,
        ],
        {
          cwd: missingRoot,
          env: { ...process.env, NODE_PATH: '' },
          encoding: 'utf8',
        },
      );
      const missingRes = JSON.parse(missingJson.trim()) as ReturnType<typeof checkTruecanvasVersion>;
      expect(missingRes.ok).toBe(false);
      expect(missingRes.status).toBe('missing');
      expect(missingRes.message).toContain('0.7.2');

      const spoofedRes = checkTruecanvasVersion({ cwd: spoofedRoot });
      expect(spoofedRes.ok).toBe(false);
      expect(spoofedRes.status).toBe('mismatch');
      expect(spoofedRes.message).toContain('other-pkg');

      // Non-string name with broken toString (e.g. {"name":{"toString":null}}) must not throw
      fs.writeFileSync(
        path.join(spoofDir, 'package.json'),
        JSON.stringify({ name: { toString: null }, version: PINNED_TRUECANVAS_VERSION }),
      );
      const weirdNameRes = checkTruecanvasVersion({ cwd: spoofedRoot });
      expect(weirdNameRes.ok).toBe(false);
      expect(weirdNameRes.status).toBe('mismatch');

      const badRes = checkTruecanvasVersion({ cwd: badJsonRoot });
      expect(badRes.ok).toBe(false);
      expect(badRes.status).toBe('unreadable');

      const nullRes = checkTruecanvasVersion({ cwd: nullJsonRoot });
      expect(nullRes.ok).toBe(false);
      expect(nullRes.status).toBe('unreadable');
    } finally {
      fs.rmSync(missingRoot, { recursive: true, force: true });
      fs.rmSync(badJsonRoot, { recursive: true, force: true });
      fs.rmSync(nullJsonRoot, { recursive: true, force: true });
      fs.rmSync(spoofedRoot, { recursive: true, force: true });
    }
  });
});
