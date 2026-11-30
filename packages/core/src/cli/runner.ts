import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import picomatch from 'picomatch';
import stylelint from 'stylelint';
import ts from 'typescript';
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
  loadPolicyFromString,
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
const TS_EXT_RE = /\.[cm]?tsx?$/;
const STYLE_EXT_RE = /\.(?:css|scss|sass|less)$/;
const REPLACEMENT_MSG_RE = /Use "([^"]+)" from "([^"]+)" instead\./;
const GIT_MAX_BUFFER = 128 * 1024 * 1024;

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

function runGitNullListStrict(cwd: string, args: string[]): string[] {
  let out: string;
  try {
    out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(`Git command "git ${args.join(' ')}" failed in "${cwd}": ${(err as Error).message}`);
  }
  // Preserve exact literal Git paths (no trim, no backslash rewriting)
  return out.split('\0').filter((entry) => entry.length > 0);
}

function readStagedBlobStrict(gitRoot: string, gitRelPath: string): string {
  try {
    return execFileSync('git', ['show', `:${gitRelPath}`], {
      cwd: gitRoot,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(
      `Failed to read staged Git index blob for "${gitRelPath}": ${(err as Error).message}`,
    );
  }
}

/**
 * Reads the stage-0 index entry for a path. Throws when the path is absent from the index
 * (untracked or staged for deletion) or only has conflict stages (unresolved merge), so a
 * staged check is never silently evaluated against a working-tree file outside the snapshot.
 */
function readIndexedFileStrict(gitRoot: string, gitRelPath: string, label: string): string {
  const entries = runGitNullListStrict(gitRoot, [
    '--literal-pathspecs',
    'ls-files',
    '--stage',
    '-z',
    '--',
    gitRelPath,
  ]);
  // Format: "<mode> <object> <stage>\t<path>"
  const stages = entries
    .map((entry) => /^\d+ [0-9a-f]+ (\d)\t(.*)$/s.exec(entry))
    .filter((m): m is RegExpExecArray => m !== null && m[2] === gitRelPath)
    .map((m) => m[1]);
  if (stages.length === 0) {
    throw new Error(
      `${label} "${gitRelPath}" is not in the Git index (untracked or staged for deletion). ` +
        'Stage it before running --staged, or pass --policy pointing outside the repository.',
    );
  }
  if (!stages.includes('0')) {
    throw new Error(
      `${label} "${gitRelPath}" has unresolved merge conflicts in the Git index. Resolve and stage it before running --staged.`,
    );
  }
  return readStagedBlobStrict(gitRoot, gitRelPath);
}

function resolveGitRootStrict(cwd: string): string {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out.replace(/\r?\n$/, '');
  } catch (err) {
    throw new Error(
      `Failed to resolve Git repository root from "${cwd}" (required for --staged / --changed): ${(err as Error).message}`,
    );
  }
}

/** Realpath of the deepest existing ancestor, with the non-existent remainder re-appended. */
function realpathOfExistingPrefix(p: string): string {
  let current = path.resolve(p);
  const rest: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(p);
    rest.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...rest);
}

function loadPolicyForMode(
  absCwd: string,
  resolvedPolicyPath: string,
  mode: CheckMode,
): { policy: NormalizedPolicy; gitRoot: string | null } {
  if (mode === 'staged') {
    const gitRoot = resolveGitRootStrict(absCwd);
    // `git rev-parse --show-toplevel` returns a realpath; compare like with like (e.g. macOS /tmp).
    const policyForCompare = realpathOfExistingPrefix(resolvedPolicyPath);
    const relFromGitRoot = path
      .relative(realpathOfExistingPrefix(gitRoot), policyForCompare)
      .replace(/\\/g, '/');
    const outsideRepo =
      relFromGitRoot === '..' || relFromGitRoot.startsWith('../') || path.isAbsolute(relFromGitRoot);
    if (!outsideRepo) {
      // In-repository policy: the staged snapshot's policy is authoritative.
      const stagedPolicyText = readIndexedFileStrict(gitRoot, relFromGitRoot, 'Policy file');
      return {
        policy: loadPolicyFromString(stagedPolicyText, `:${relFromGitRoot}`).policy,
        gitRoot,
      };
    }
    // Explicit external policy (outside the repository) is not part of any Git snapshot.
    return { policy: loadPolicyFile(resolvedPolicyPath).policy, gitRoot };
  }

  return {
    policy: loadPolicyFile(resolvedPolicyPath).policy,
    gitRoot: mode === 'changed' ? resolveGitRootStrict(absCwd) : null,
  };
}

function collectCandidateFiles(
  absCwd: string,
  policy: NormalizedPolicy,
  mode: CheckMode,
  gitRoot: string | null,
): {
  files: Array<{ rel: string; abs: string; stagedContent?: string }>;
  stagedManifests?: Map<string, string>;
} {
  const isIncluded = picomatch(policy.sources.include, { dot: true });
  const excludePatterns = [...policy.sources.exclude];
  if (policy.truecanvas?.enabled && policy.truecanvas.routeDir) {
    excludePatterns.push(`${policy.truecanvas.routeDir}/**`);
  }
  const isExcluded =
    excludePatterns.length > 0 ? picomatch(excludePatterns, { dot: true }) : () => false;

  if (mode === 'staged') {
    const resolvedGitRoot = gitRoot ?? resolveGitRootStrict(absCwd);
    const stagedGitPaths = runGitNullListStrict(resolvedGitRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--diff-filter=ACMR',
      '-z',
    ]);

    const files: Array<{ rel: string; abs: string; stagedContent?: string }> = [];
    for (const gitRel of stagedGitPaths) {
      const abs = path.resolve(resolvedGitRoot, gitRel);
      const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
      if (rel.startsWith('../') || rel === '..') continue;
      // Filter for relevant sources BEFORE reading blobs
      if (isIncluded(rel) && !isExcluded(rel)) {
        const content = readStagedBlobStrict(resolvedGitRoot, gitRel);
        files.push({ rel, abs, stagedContent: content });
      }
    }

    // Enumerate ALL indexed package.json manifests strictly from the Git index (never working tree)
    const stagedManifests = new Map<string, string>();
    const allIndexedPaths = runGitNullListStrict(resolvedGitRoot, ['ls-files', '-z']);
    for (const gitRel of allIndexedPaths) {
      if (path.posix.basename(gitRel) !== 'package.json') continue;
      const abs = path.resolve(resolvedGitRoot, gitRel);
      const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
      if (rel.startsWith('../') || rel === '..') continue;
      stagedManifests.set(rel, readStagedBlobStrict(resolvedGitRoot, gitRel));
    }

    return {
      files: files.sort((a, b) => a.rel.localeCompare(b.rel)),
      stagedManifests,
    };
  }

  if (mode === 'changed') {
    const resolvedGitRoot = gitRoot ?? resolveGitRootStrict(absCwd);
    const unstaged = runGitNullListStrict(resolvedGitRoot, [
      'diff',
      '--name-only',
      '--diff-filter=ACMR',
      '-z',
    ]);
    const staged = runGitNullListStrict(resolvedGitRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--diff-filter=ACMR',
      '-z',
    ]);
    // Run at gitRoot (and pass --full-name) so untracked paths are ALWAYS relative to gitRoot
    const untracked = runGitNullListStrict(resolvedGitRoot, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '--full-name',
      '-z',
    ]);
    const uniqueGitPaths = [...new Set([...unstaged, ...staged, ...untracked])].sort();
    const files: Array<{ rel: string; abs: string }> = [];
    for (const gitRel of uniqueGitPaths) {
      const abs = path.resolve(resolvedGitRoot, gitRel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
      if (rel.startsWith('../') || rel === '..') continue;
      if (isIncluded(rel) && !isExcluded(rel)) {
        files.push({ rel, abs });
      }
    }
    return { files: files.sort((a, b) => a.rel.localeCompare(b.rel)) };
  }

  // mode === 'all': follow policy.sources.include and policy.sources.exclude consistently with no file cap
  const allOnDisk = walkFilesSorted(absCwd, (fullPath) => {
    const rel = path.relative(absCwd, fullPath).replace(/\\/g, '/');
    return isIncluded(rel) && !isExcluded(rel);
  });
  const files = allOnDisk
    .map((abs) => ({
      rel: path.relative(absCwd, abs).replace(/\\/g, '/'),
      abs,
    }))
    .sort((a, b) => a.rel.localeCompare(b.rel));
  return { files };
}

function getTsProjectFileSet(absCwd: string): Set<string> | null {
  const tsconfigPath = path.join(absCwd, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return null;
  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (configFile.error) return null;
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    absCwd,
    { noEmit: true },
    tsconfigPath,
  );
  if (parsed.errors.some((e) => e.category === ts.DiagnosticCategory.Error)) {
    return null;
  }
  // Membership is the resolved program (root files plus everything they import), not just
  // the root file list, so imported sources outside `include` also get type-aware rules.
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true },
  });
  const members = new Set<string>();
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    if (program.isSourceFileFromExternalLibrary(sf)) continue;
    members.add(path.resolve(sf.fileName));
  }
  return members;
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
  const mode: CheckMode = options.mode ?? 'all';
  const resolvedPolicyPath = resolvePolicyPath(absCwd, options.policyPath);
  const { policy, gitRoot } = loadPolicyForMode(absCwd, resolvedPolicyPath, mode);
  const { registry } = loadRegistry(absCwd, policy);

  const { files, stagedManifests } = collectCandidateFiles(absCwd, policy, mode, gitRoot);
  const jsFiles = files.filter((f) => JS_TS_EXT_RE.test(f.rel));
  const styleFiles = files.filter((f) => STYLE_EXT_RE.test(f.rel));

  const violations: ComplianceViolation[] = [];
  const shouldTypecheck = options.typecheck ?? mode === 'all';

  // 1. ESLint gate (enable type-aware rules for in-project TS files during full type-checked runs)
  if (jsFiles.length > 0) {
    const tsProjectFiles =
      shouldTypecheck && mode !== 'staged' ? getTsProjectFileSet(absCwd) : null;

    const typeCheckedJsFiles = tsProjectFiles
      ? jsFiles.filter((f) => TS_EXT_RE.test(f.rel) && tsProjectFiles.has(path.resolve(f.abs)))
      : [];
    const plainJsFiles = tsProjectFiles
      ? jsFiles.filter((f) => !(TS_EXT_RE.test(f.rel) && tsProjectFiles.has(path.resolve(f.abs))))
      : jsFiles;

    const runEslintBatch = async (
      batch: typeof jsFiles,
      typeChecked: boolean,
    ): Promise<void> => {
      if (batch.length === 0) return;
      const eslintConfig = createEslintConfig({
        policy,
        registry,
        cwd: absCwd,
        typeChecked,
      });
      const eslint = new ESLint({
        cwd: absCwd,
        overrideConfigFile: true,
        overrideConfig: eslintConfig,
      });

      for (const file of batch) {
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
    };

    await runEslintBatch(typeCheckedJsFiles, true);
    await runEslintBatch(plainJsFiles, false);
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
  violations.push(
    ...checkDependencyPolicy(absCwd, policy, {
      stagedManifests,
      checkInstalledNodeModules: mode !== 'staged',
    }),
  );

  // 4. Untracked Truecanvas routeDir check
  violations.push(...checkUntrackedRouteDir(absCwd, policy));

  // 5. TypeScript tsc --noEmit gate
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
