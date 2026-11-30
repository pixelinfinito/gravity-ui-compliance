import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { ComplianceViolation } from '../eslint/context.js';
import type { NormalizedPolicy } from '../policy/index.js';

const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function isNotAGitRepoError(err: unknown): boolean {
  const stderr =
    err && typeof err === 'object' && 'stderr' in err
      ? String((err as { stderr?: unknown }).stderr ?? '')
      : '';
  return /not a git repository/i.test(stderr);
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

  // Confirm whether absRoot is inside a Git working tree, pinning LC_ALL=C so localized
  // git stderr never misclassifies a non-repository as an inspection failure.
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: absRoot,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    if (isNotAGitRepoError(err)) {
      return [];
    }
    return [
      {
        ruleId: 'gravity-compliance/truecanvas-git-check-failed',
        file: routeDir,
        line: 1,
        column: 1,
        message: `Failed to verify Truecanvas routeDir "${routeDir}" is untracked in git: ${(err as Error).message}`,
        severity: 'error',
        replacement: null,
      },
    ];
  }

  // `git ls-files -z` reads the Git index directly: includes tracked files and staged additions,
  // excludes staged deletions (`git rm --cached`), and preserves exact NUL-terminated paths.
  let rawOut: string;
  try {
    rawOut = execFileSync('git', ['ls-files', '-z', '--', routeDir], {
      cwd: absRoot,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    return [
      {
        ruleId: 'gravity-compliance/truecanvas-git-check-failed',
        file: routeDir,
        line: 1,
        column: 1,
        message: `Failed to enumerate indexed files under Truecanvas routeDir "${routeDir}": ${(err as Error).message}`,
        severity: 'error',
        replacement: null,
      },
    ];
  }

  const offending = rawOut
    .split('\0')
    .filter((entry) => entry.length > 0)
    .sort();

  return offending.map((file) => ({
    ruleId: 'gravity-compliance/no-tracked-truecanvas-routedir',
    file,
    line: 1,
    column: 1,
    message: `Generated Truecanvas routeDir file "${file}" is tracked or staged in git. Add "${routeDir}/" to .gitignore and untrack it with "git rm --cached -r ${routeDir}".`,
    severity: 'error',
    replacement: null,
  }));
}
