import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const DOCS_PATH = path.join(REPO_ROOT, 'docs', 'truecanvas-prototyping.md');
const CLI_BIN = path.join(REPO_ROOT, 'packages', 'core', 'dist', 'cli', 'bin.js');

describe('Phase 1b Task 3.2: docs/truecanvas-prototyping.md CLI parity & coverage', () => {
  it('covers all required Truecanvas prototyping topics and matches live CLI help output', () => {
    const doc = fs.readFileSync(DOCS_PATH, 'utf8');

    // Required topics per truecanvas-setup spec & Task 3.2
    expect(doc).toContain('Node.js');
    expect(doc).toContain('22');
    expect(doc).toContain('React');
    expect(doc).toContain('19');
    expect(doc).toContain('0.7.2');
    expect(doc).toContain('libraries');
    expect(doc).toContain('<GravityCanvasProvider');
    expect(doc).toContain('data-theme');
    expect(doc).toContain('gravity-ui-lint watch');
    expect(doc).toContain('ComplianceOverlay');
    expect(doc).toContain('audit-build');
    expect(doc).toContain('Assets');
    expect(doc).toContain('/__preview');
    expect(doc).toContain('Phase 1');

    // Verify documented CLI commands and flags exist in live CLI --help outputs
    const mainHelp = execFileSync(process.execPath, [CLI_BIN, '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const watchHelp = execFileSync(process.execPath, [CLI_BIN, 'watch', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const auditHelp = execFileSync(process.execPath, [CLI_BIN, 'audit-build', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });

    expect(mainHelp).toContain('watch');
    expect(mainHelp).toContain('audit-build');

    for (const flag of [
      '--policy',
      '--with-truecanvas',
      '--overlay-port',
      '--diagnostics-file',
      '--initial-scan',
    ]) {
      expect(doc).toContain(flag);
      expect(watchHelp).toContain(flag);
    }

    for (const flag of ['--framework', '--route-dir', '--require-routedir']) {
      expect(doc).toContain(flag);
      expect(auditHelp).toContain(flag);
    }
  });
});
