import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { ComplianceViolation } from '../eslint/context.js';
import type { NormalizedPolicy } from '../policy/index.js';

function runGitLines(cwd: string, args: string[]): string[] | null {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

export function checkUntrackedRouteDir(
  workspaceRoot: string,
  policy: NormalizedPolicy,
): ComplianceViolation[] {
  if (!policy.truecanvas?.enabled || !policy.truecanvas.routeDir) {
    return [];
  }

  const absRoot = path.resolve(workspaceRoot);
  const routeDir = policy.truecanvas.routeDir.replace(/\\/g, '/').replace(/\/+$/, '');

  const tracked = runGitLines(absRoot, ['ls-files', '--', routeDir]);
  if (tracked === null) {
    // Not a git repository: nothing tracked in git
    return [];
  }

  const staged = runGitLines(absRoot, ['diff', '--cached', '--name-only', '--', routeDir]) ?? [];
  const offending = [...new Set([...tracked, ...staged])].sort();

  return offending.map((file) => ({
    ruleId: 'gravity-compliance/no-tracked-truecanvas-routedir',
    file: file.replace(/\\/g, '/'),
    line: 1,
    column: 1,
    message: `Generated Truecanvas routeDir file "${file}" is tracked or staged in git. Add "${routeDir}/" to .gitignore and untrack it with "git rm --cached -r ${routeDir}".`,
    severity: 'error',
    replacement: null,
  }));
}
