import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import picomatch from 'picomatch';
import stylelint from 'stylelint';
import { checkDependencyPolicy } from '../checks/dependencies.js';
import { checkUntrackedRouteDir } from '../checks/truecanvas.js';
import { runTypecheckGate } from '../checks/typecheck.js';
import {
  ComplianceViolation,
  createEslintConfig,
  ViolationReplacement,
} from '../eslint/index.js';
import {
  loadPolicyFile,
  NormalizedPolicy,
  resolvePolicyPath,
} from '../policy/index.js';
import { walkFilesSorted } from '../registry/css-extractor.js';
import { ComplianceRegistry, loadRegistry } from '../registry/index.js';
import { createStylelintConfig } from '../stylelint/index.js';

export type CheckMode = 'all' | 'staged' | 'changed';

export interface RunCheckOptions {
  cwd: string;
  policyPath?: string;
  mode?: CheckMode;
  typecheck?: boolean;
}

export interface RunCheckResult {
  schemaVersion: '1.0.0';
  command: 'check';
  ok: boolean;
  policyPath: string;
  checkedFileCount: number;
  errorCount: number;
  warningCount: number;
  violations: ComplianceViolation[];
  policy: NormalizedPolicy;
  registry: ComplianceRegistry;
}

const JS_TS_EXT_RE = /\.[cm]?[jt]sx?$/;
const STYLE_EXT_RE = /\.(?:css|scss|sass|less)$/;
const REPLACEMENT_MSG_RE = /Use "([^"]+)" from "([^"]+)" instead\./;

function extractReplacementFromMessage(message: string): ViolationReplacement | null {
  const m = REPLACEMENT_MSG_RE.exec(message);
  if (m && m[1] && m[2]) {
    return {
      package: m[2],
      export: m[1],
    };
  }
  return null;
}

function runGitNullList(cwd: string, args: string[]): string[] {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out
      .split('\0')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.replace(/\\/g, '/'));
  } catch {
    return [];
  }
}

function readStagedBlob(cwd: string, relPosixPath: string): string | null {
  try {
    return execFileSync('git', ['show', `:${relPosixPath}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

function resolveGitRoot(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return cwd;
  }
}

function collectCandidateFiles(
  absCwd: string,
  policy: NormalizedPolicy,
  mode: CheckMode,
): {
  files: Array<{ rel: string; abs: string; stagedContent?: string }>;
  manifestOverrides: Map<string, string>;
} {
  const isIncluded = picomatch(policy.sources.include, { dot: true });
  const excludePatterns = [...policy.sources.exclude];
  if (policy.truecanvas?.enabled && policy.truecanvas.routeDir) {
    excludePatterns.push(`${policy.truecanvas.routeDir}/**`);
  }
  const isExcluded =
    excludePatterns.length > 0 ? picomatch(excludePatterns, { dot: true }) : () => false;

  const manifestOverrides = new Map<string, string>();

  if (mode === 'staged') {
    const gitRoot = resolveGitRoot(absCwd);
    const stagedGitPaths = runGitNullList(absCwd, [
      'diff',
      '--cached',
      '--name-only',
      '--diff-filter=ACMR',
      '-z',
    ]);
    const files: Array<{ rel: string; abs: string; stagedContent?: string }> = [];
    for (const gitRel of stagedGitPaths) {
      const abs = path.resolve(gitRoot, gitRel);
      const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
      if (rel.startsWith('../')) continue;
      const content = readStagedBlob(gitRoot, gitRel);
      if (content === null) continue;
      if (path.posix.basename(rel) === 'package.json') {
        manifestOverrides.set(rel, content);
      }
      if (isIncluded(rel) && !isExcluded(rel)) {
        files.push({ rel, abs, stagedContent: content });
      }
    }
    return { files: files.sort((a, b) => a.rel.localeCompare(b.rel)), manifestOverrides };
  }

  if (mode === 'changed') {
    const gitRoot = resolveGitRoot(absCwd);
    const unstaged = runGitNullList(absCwd, ['diff', '--name-only', '--diff-filter=ACMR', '-z']);
    const staged = runGitNullList(absCwd, [
      'diff',
      '--cached',
      '--name-only',
      '--diff-filter=ACMR',
      '-z',
    ]);
    const untracked = runGitNullList(absCwd, ['ls-files', '--others', '--exclude-standard', '-z']);
    const uniqueGitPaths = [...new Set([...unstaged, ...staged, ...untracked])].sort();
    const files: Array<{ rel: string; abs: string }> = [];
    for (const gitRel of uniqueGitPaths) {
      const abs = path.resolve(gitRoot, gitRel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
      if (rel.startsWith('../')) continue;
      if (isIncluded(rel) && !isExcluded(rel)) {
        files.push({ rel, abs });
      }
    }
    return { files: files.sort((a, b) => a.rel.localeCompare(b.rel)), manifestOverrides };
  }

  // mode === 'all'
  const allOnDisk = walkFilesSorted(
    absCwd,
    (fullPath) => {
      const rel = path.relative(absCwd, fullPath).replace(/\\/g, '/');
      if (rel.startsWith('dist/') || rel.includes('/dist/')) return false;
      return isIncluded(rel) && !isExcluded(rel);
    },
    5000,
  );
  const files = allOnDisk
    .map((abs) => ({
      rel: path.relative(absCwd, abs).replace(/\\/g, '/'),
      abs,
    }))
    .sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, manifestOverrides };
}

function sortAndDedupeViolations(violations: ComplianceViolation[]): ComplianceViolation[] {
  const sorted = [...violations].sort((a, b) => {
    return (
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.column - b.column ||
      a.ruleId.localeCompare(b.ruleId) ||
      a.message.localeCompare(b.message)
    );
  });

  const seen = new Set<string>();
  const deduped: ComplianceViolation[] = [];
  for (const v of sorted) {
    const key = `${v.file}:${v.line}:${v.column}:${v.ruleId}:${v.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(v);
    }
  }
  return deduped;
}

export async function runComplianceCheck(options: RunCheckOptions): Promise<RunCheckResult> {
  const absCwd = path.resolve(options.cwd);
  const resolvedPolicyPath = resolvePolicyPath(absCwd, options.policyPath);
  const { policy } = loadPolicyFile(resolvedPolicyPath);
  const { registry } = loadRegistry(absCwd, policy);
  const mode: CheckMode = options.mode ?? 'all';

  const { files, manifestOverrides } = collectCandidateFiles(absCwd, policy, mode);
  const jsFiles = files.filter((f) => JS_TS_EXT_RE.test(f.rel));
  const styleFiles = files.filter((f) => STYLE_EXT_RE.test(f.rel));

  const violations: ComplianceViolation[] = [];

  // 1. ESLint gate
  if (jsFiles.length > 0) {
    const eslintConfig = createEslintConfig({
      policy,
      registry,
      cwd: absCwd,
      typeChecked: false,
    });
    const eslint = new ESLint({
      cwd: absCwd,
      overrideConfigFile: true,
      overrideConfig: eslintConfig,
    });

    for (const file of jsFiles) {
      const code =
        file.stagedContent !== undefined
          ? file.stagedContent
          : fs.readFileSync(file.abs, 'utf8');
      const results = await eslint.lintText(code, { filePath: file.abs });
      for (const res of results) {
        for (const msg of res.messages) {
          violations.push({
            ruleId: msg.ruleId ?? 'eslint/syntax',
            file: file.rel,
            line: msg.line ?? 1,
            column: msg.column ?? 1,
            message: msg.message,
            severity: msg.severity === 1 ? 'warning' : 'error',
            replacement: extractReplacementFromMessage(msg.message),
          });
        }
      }
    }
  }

  // 2. Stylelint gate (ignoreDisables: true so raw stylelint-disable cannot silence errors)
  if (styleFiles.length > 0) {
    const stylelintConfig = createStylelintConfig({
      policy,
      registry,
      cwd: absCwd,
    });

    for (const file of styleFiles) {
      const code =
        file.stagedContent !== undefined
          ? file.stagedContent
          : fs.readFileSync(file.abs, 'utf8');
      const slRes = await stylelint.lint({
        code,
        codeFilename: file.abs,
        config: stylelintConfig,
        ignoreDisables: true,
      });
      for (const r of slRes.results) {
        for (const w of r.warnings) {
          violations.push({
            ruleId: w.rule,
            file: file.rel,
            line: w.line ?? 1,
            column: w.column ?? 1,
            message: w.text,
            severity: w.severity === 'warning' ? 'warning' : 'error',
            replacement: null,
          });
        }
      }
    }
  }

  // 3. Dependency allowlist, version pin, and deniedLibraries check
  violations.push(...checkDependencyPolicy(absCwd, policy, { manifestOverrides }));

  // 4. Untracked Truecanvas routeDir check
  violations.push(...checkUntrackedRouteDir(absCwd, policy));

  // 5. TypeScript tsc --noEmit gate (full check unless disabled; skipped in --staged fast path)
  const shouldTypecheck = options.typecheck ?? mode === 'all';
  if (shouldTypecheck) {
    violations.push(...runTypecheckGate(absCwd));
  }

  const finalViolations = sortAndDedupeViolations(violations);
  const errorCount = finalViolations.filter((v) => v.severity === 'error').length;
  const warningCount = finalViolations.filter((v) => v.severity === 'warning').length;

  return {
    schemaVersion: '1.0.0',
    command: 'check',
    ok: errorCount === 0,
    policyPath: path.relative(absCwd, resolvedPolicyPath).replace(/\\/g, '/'),
    checkedFileCount: files.length,
    errorCount,
    warningCount,
    violations: finalViolations,
    policy,
    registry,
  };
}
