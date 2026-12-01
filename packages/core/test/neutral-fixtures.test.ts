import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/index.js';
import { createBaseNeutralRepo, invalidCases, validFiles } from './fixtures/neutral.mjs';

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
    const root = createBaseNeutralRepo(validFiles);

    try {
      const { exitCode, report } = await runNeutralCheck(root);
      expect(report.violations).toEqual([]);
      expect(exitCode).toBe(0);
      expect(report.ok).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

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
