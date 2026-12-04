import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import picomatch from 'picomatch';
import stylelint from 'stylelint';
import { checkRouteLoadingBundleReport } from '../checks/bundle-report.js';
import { checkDependencyPolicy } from '../checks/dependencies.js';
import {
  PNPM_WORKSPACE_FILENAME,
  type StagedWorkspaceManifestValue,
} from '../checks/pnpm-catalog.js';
import { checkUntrackedRouteDir } from '../checks/truecanvas.js';
import {
  getProjectSourceFileSet,
  loadTypeScriptProject,
  runTypecheckGate,
  type TypeScriptProject,
} from '../checks/typecheck.js';
import {
  ComplianceViolation,
  createEslintConfigAsync,
  isInsideDesignSystem,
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
import { createStylelintConfigAsync } from '../stylelint/index.js';

export type CheckMode = 'all' | 'staged' | 'changed';

export interface RunCheckOptions {
  cwd: string;
  policyPath?: string;
  mode?: CheckMode;
  typecheck?: boolean;
  boundaryOnly?: boolean;
  extendGravityConfig?: boolean;
  bundleReportPath?: string;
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
  const matches = entries
    .map((entry) => /^(\d+) [0-9a-f]+ (\d)\t(.*)$/s.exec(entry))
    .filter((m): m is RegExpExecArray => m !== null && m[3] === gitRelPath);
  const stages = matches.map((m) => m[2]);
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
  const stage0 = matches.find((m) => m[2] === '0')!;
  if (stage0[1] !== '100644' && stage0[1] !== '100755') {
    throw new Error(
      `${label} "${gitRelPath}" is not a regular file in the Git index (mode ${stage0[1]}). ` +
        'Symlinked or submodule policy files are not supported with --staged.',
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
    // Canonicalize only the containing directory: following a working-tree symlink at the policy
    // path itself would let an unstaged link redirect --staged away from the indexed blob.
    const policyForCompare = path.join(
      realpathOfExistingPrefix(path.dirname(path.resolve(resolvedPolicyPath))),
      path.basename(resolvedPolicyPath),
    );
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

function isInsideNodeModulesOrGit(relPath: string): boolean {
  const segments = relPath.split('/');
  return segments.includes('node_modules') || segments.includes('.git');
}

function isExcludedJsTsFileNeeded(rel: string, policy: NormalizedPolicy): boolean {
  if (!JS_TS_EXT_RE.test(rel)) return false;
  if (policy.deniedImportSpecifiers.length > 0) return true;
  if (policy.restrictedEntryPoints.some((r) => Boolean(r.package))) return true;
  if (
    policy.designSystem.enforceIntrinsicProps &&
    policy.forbiddenIntrinsicProps.length > 0 &&
    isInsideDesignSystem(rel, policy)
  ) {
    return true;
  }
  return false;
}

function toPosixRel(nativeRel: string): string {
  return path.sep === '\\' ? nativeRel.replace(/\\/g, '/') : nativeRel;
}

function resolveRelativeIndexPath(
  baseDir: string,
  target: string,
  allowDot = false,
): string | null {
  if (!target || target.startsWith('/') || /^[A-Za-z]:/.test(target)) {
    return null;
  }
  const joined = baseDir === '.' ? target : `${baseDir}/${target}`;
  const normalized = path.posix.normalize(joined);
  if (
    !normalized ||
    (!allowDot && normalized === '.') ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.startsWith('/')
  ) {
    return null;
  }
  return normalized;
}

/**
 * Resolves a Git-indexed file (including in-repository symlink chains) strictly from the Git index.
 * Rejects unresolved merge conflicts, non-regular target modes, out-of-repo symlinks, and cycles.
 */
function resolveIndexedFileBlob(
  gitRoot: string,
  gitRel: string,
  stage0Modes: ReadonlyMap<string, string>,
  conflictPaths: ReadonlySet<string>,
  label: string,
): { ok: true; content: string } | { ok: false; error: string } {
  let cur = gitRel;
  const visited = new Set<string>();

  for (let hop = 0; hop < 32; hop++) {
    if (visited.has(cur)) {
      return {
        ok: false,
        error: `${label} "${gitRel}" contains a symlink cycle in the Git index`,
      };
    }
    visited.add(cur);

    // Expand any intermediate directory symlink present in the Git index
    const segments = cur.split('/');
    let expandedDirLink = false;
    for (let i = 0; i < segments.length - 1; i++) {
      const prefix = segments.slice(0, i + 1).join('/');
      if (conflictPaths.has(prefix)) {
        return {
          ok: false,
          error: `${label} "${gitRel}" traverses conflicted path "${prefix}" in the Git index`,
        };
      }
      if (stage0Modes.get(prefix) === '120000') {
        const linkTarget = readStagedBlobStrict(gitRoot, prefix);
        const resolvedPrefix = resolveRelativeIndexPath(
          path.posix.dirname(prefix),
          linkTarget,
          true,
        );
        if (!resolvedPrefix) {
          return {
            ok: false,
            error: `${label} "${gitRel}" symlink "${prefix}" -> "${linkTarget}" escapes the Git repository`,
          };
        }
        const remainder = segments.slice(i + 1).join('/');
        const nextPath = resolveRelativeIndexPath(resolvedPrefix, remainder);
        if (!nextPath) {
          return {
            ok: false,
            error: `${label} "${gitRel}" symlink target escapes the Git repository`,
          };
        }
        cur = nextPath;
        expandedDirLink = true;
        break;
      }
    }
    if (expandedDirLink) continue;

    if (conflictPaths.has(cur)) {
      return {
        ok: false,
        error: `${label} "${cur}" has unresolved merge conflicts in the Git index`,
      };
    }

    const mode = stage0Modes.get(cur);
    if (!mode) {
      return {
        ok: false,
        error: `${label} "${gitRel}" symlink target "${cur}" is not in the Git index`,
      };
    }
    if (mode === '100644' || mode === '100755') {
      return { ok: true, content: readStagedBlobStrict(gitRoot, cur) };
    }
    if (mode === '120000') {
      const linkTarget = readStagedBlobStrict(gitRoot, cur);
      const nextPath = resolveRelativeIndexPath(path.posix.dirname(cur), linkTarget);
      if (!nextPath) {
        return {
          ok: false,
          error: `${label} "${gitRel}" symlink target "${linkTarget}" escapes the Git repository and is not supported under --staged`,
        };
      }
      cur = nextPath;
      continue;
    }
    return {
      ok: false,
      error: `${label} "${cur}" is not a regular file in the Git index (mode ${mode})`,
    };
  }

  return {
    ok: false,
    error: `${label} "${gitRel}" exceeded maximum symlink depth in the Git index`,
  };
}

function collectCandidateFiles(
  absCwd: string,
  policy: NormalizedPolicy,
  mode: CheckMode,
  gitRoot: string | null,
): {
  files: Array<{ rel: string; abs: string; stagedContent?: string }>;
  excludedScopeOnlyFiles: Array<{ rel: string; abs: string; stagedContent?: string }>;
  stagedManifests?: Map<string, string>;
  stagedWorkspaceManifests?: Map<string, StagedWorkspaceManifestValue>;
  stagedFiles?: Set<string>;
} {
  const isIncluded = picomatch(policy.sources.include, { dot: true });
  const normRouteDir =
    policy.truecanvas?.enabled && policy.truecanvas.routeDir
      ? policy.truecanvas.routeDir.replace(/\\/g, '/').replace(/\/+$/, '')
      : null;
  const isInRouteDir = (rel: string): boolean =>
    Boolean(normRouteDir && (rel === normRouteDir || rel.startsWith(`${normRouteDir}/`)));
  const isExcludedByPatterns =
    policy.sources.exclude.length > 0 ? picomatch(policy.sources.exclude, { dot: true }) : () => false;
  const isExcluded = (rel: string): boolean => isInRouteDir(rel) || isExcludedByPatterns(rel);

  if (mode === 'staged') {
    const resolvedGitRoot = gitRoot ?? resolveGitRootStrict(absCwd);
    const compareCwd = realpathOfExistingPrefix(absCwd);
    const compareGitRoot = realpathOfExistingPrefix(resolvedGitRoot);
    const stagedGitPaths = runGitNullListStrict(resolvedGitRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--diff-filter=ACMR',
      '-z',
    ]);

    const files: Array<{ rel: string; abs: string; stagedContent?: string }> = [];
    const excludedScopeOnlyFiles: Array<{ rel: string; abs: string; stagedContent?: string }> = [];
    for (const gitRel of stagedGitPaths) {
      const realAbs = path.resolve(compareGitRoot, gitRel);
      const nativeRel = path.relative(compareCwd, realAbs);
      const rel = toPosixRel(nativeRel);
      if (rel.startsWith('../') || rel === '..' || isInsideNodeModulesOrGit(rel)) continue;
      if (!isIncluded(rel)) continue;
      const abs = path.resolve(absCwd, nativeRel);
      // Filter for relevant sources BEFORE reading blobs
      if (!isExcluded(rel)) {
        const content = readStagedBlobStrict(resolvedGitRoot, gitRel);
        files.push({ rel, abs, stagedContent: content });
      } else if (isExcludedJsTsFileNeeded(rel, policy)) {
        const content = readStagedBlobStrict(resolvedGitRoot, gitRel);
        excludedScopeOnlyFiles.push({ rel, abs, stagedContent: content });
      }
    }

    // Enumerate ALL indexed files, package.json manifests, and pnpm-workspace.yaml files
    // strictly from the Git index (never working tree), capturing modes & conflict stages.
    const stagedManifests = new Map<string, string>();
    const stagedWorkspaceManifests = new Map<string, StagedWorkspaceManifestValue>();
    const stagedFiles = new Set<string>();
    const ancestorWorkspaceRe = new RegExp(
      `^(?:\\.\\.\\/)+${PNPM_WORKSPACE_FILENAME.replace('.', '\\.')}$`,
    );
    const rawStageEntries = runGitNullListStrict(resolvedGitRoot, ['ls-files', '--stage', '-z']);
    const stage0Modes = new Map<string, string>();
    const conflictPaths = new Set<string>();
    const uniqueIndexedPaths: string[] = [];
    const seenIndexed = new Set<string>();
    for (const entry of rawStageEntries) {
      const m = /^(\d+) [0-9a-f]+ (\d)\t(.*)$/s.exec(entry);
      if (!m) continue;
      const entryMode = m[1]!;
      const stage = m[2]!;
      const gitRel = m[3]!;
      if (stage === '0') {
        stage0Modes.set(gitRel, entryMode);
      } else {
        conflictPaths.add(gitRel);
      }
      if (!seenIndexed.has(gitRel)) {
        seenIndexed.add(gitRel);
        uniqueIndexedPaths.push(gitRel);
      }
    }

    for (const gitRel of uniqueIndexedPaths) {
      const realAbs = path.resolve(compareGitRoot, gitRel);
      const nativeRel = path.relative(compareCwd, realAbs);
      const rel = toPosixRel(nativeRel);
      const basename = path.posix.basename(gitRel);
      if (rel.startsWith('../') || rel === '..') {
        if (
          basename === PNPM_WORKSPACE_FILENAME &&
          ancestorWorkspaceRe.test(rel) &&
          !isInsideNodeModulesOrGit(gitRel)
        ) {
          const resolved = resolveIndexedFileBlob(
            resolvedGitRoot,
            gitRel,
            stage0Modes,
            conflictPaths,
            'Workspace manifest',
          );
          stagedWorkspaceManifests.set(rel, resolved.ok ? resolved.content : { error: resolved.error });
        }
        continue;
      }
      stagedFiles.add(rel);
      if (basename === 'package.json') {
        const resolved = resolveIndexedFileBlob(
          resolvedGitRoot,
          gitRel,
          stage0Modes,
          conflictPaths,
          'Package manifest',
        );
        if (!resolved.ok) {
          throw new Error(resolved.error);
        }
        stagedManifests.set(rel, resolved.content);
      } else if (basename === PNPM_WORKSPACE_FILENAME && !isInsideNodeModulesOrGit(rel)) {
        const resolved = resolveIndexedFileBlob(
          resolvedGitRoot,
          gitRel,
          stage0Modes,
          conflictPaths,
          'Workspace manifest',
        );
        stagedWorkspaceManifests.set(rel, resolved.ok ? resolved.content : { error: resolved.error });
      }
    }

    return {
      files: files.sort((a, b) => a.rel.localeCompare(b.rel)),
      excludedScopeOnlyFiles: excludedScopeOnlyFiles.sort((a, b) => a.rel.localeCompare(b.rel)),
      stagedManifests,
      stagedWorkspaceManifests,
      stagedFiles,
    };
  }

  if (mode === 'changed') {
    const resolvedGitRoot = gitRoot ?? resolveGitRootStrict(absCwd);
    const compareCwd = realpathOfExistingPrefix(absCwd);
    const compareGitRoot = realpathOfExistingPrefix(resolvedGitRoot);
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
    const excludedScopeOnlyFiles: Array<{ rel: string; abs: string }> = [];
    for (const gitRel of uniqueGitPaths) {
      const realAbs = path.resolve(compareGitRoot, gitRel);
      if (!fs.existsSync(realAbs) || !fs.statSync(realAbs).isFile()) continue;
      const nativeRel = path.relative(compareCwd, realAbs);
      const rel = toPosixRel(nativeRel);
      if (rel.startsWith('../') || rel === '..' || isInsideNodeModulesOrGit(rel)) continue;
      if (!isIncluded(rel)) continue;
      const abs = path.resolve(absCwd, nativeRel);
      if (!isExcluded(rel)) {
        files.push({ rel, abs });
      } else if (isExcludedJsTsFileNeeded(rel, policy)) {
        excludedScopeOnlyFiles.push({ rel, abs });
      }
    }
    return {
      files: files.sort((a, b) => a.rel.localeCompare(b.rel)),
      excludedScopeOnlyFiles: excludedScopeOnlyFiles.sort((a, b) => a.rel.localeCompare(b.rel)),
    };
  }

  // mode === 'all': follow policy.sources.include and policy.sources.exclude consistently with no file cap
  const files: Array<{ rel: string; abs: string }> = [];
  const excludedScopeOnlyFiles: Array<{ rel: string; abs: string }> = [];
  const allOnDisk = walkFilesSorted(absCwd, (fullPath) => {
    const rel = path.relative(absCwd, fullPath).replace(/\\/g, '/');
    if (!isIncluded(rel)) return false;
    if (!isExcluded(rel)) return true;
    return isExcludedJsTsFileNeeded(rel, policy);
  });
  for (const abs of allOnDisk) {
    const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
    if (!isExcluded(rel)) {
      files.push({ rel, abs });
    } else {
      excludedScopeOnlyFiles.push({ rel, abs });
    }
  }
  return {
    files: files.sort((a, b) => a.rel.localeCompare(b.rel)),
    excludedScopeOnlyFiles: excludedScopeOnlyFiles.sort((a, b) => a.rel.localeCompare(b.rel)),
  };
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
  const {
    files,
    excludedScopeOnlyFiles,
    stagedManifests,
    stagedWorkspaceManifests,
    stagedFiles,
  } = collectCandidateFiles(absCwd, policy, mode, gitRoot);
  const { registry } = loadRegistry(absCwd, policy, { stagedManifests });
  const jsFiles = files.filter((f) => JS_TS_EXT_RE.test(f.rel));
  const styleFiles = files.filter((f) => STYLE_EXT_RE.test(f.rel));

  const violations: ComplianceViolation[] = [];
  const shouldTypecheck = options.typecheck ?? mode === 'all';
  const extendGravityConfig = options.boundaryOnly ? false : (options.extendGravityConfig ?? true);
  // Build the TypeScript project at most once; shared by type-aware lint membership and tsc.
  let tsProject: TypeScriptProject | undefined;
  const getTsProject = (): TypeScriptProject => (tsProject ??= loadTypeScriptProject(absCwd));

  // 1. ESLint gate (enable type-aware rules for in-project TS files during full type-checked runs)
  if (jsFiles.length > 0 || excludedScopeOnlyFiles.length > 0) {
    const tsProjectFiles =
      extendGravityConfig && shouldTypecheck && mode !== 'staged'
        ? getProjectSourceFileSet(getTsProject())
        : null;

    const typeCheckedJsFiles = tsProjectFiles
      ? jsFiles.filter((f) => TS_EXT_RE.test(f.rel) && tsProjectFiles.has(path.resolve(f.abs)))
      : [];
    const plainJsFiles = [
      ...(tsProjectFiles
        ? jsFiles.filter((f) => !(TS_EXT_RE.test(f.rel) && tsProjectFiles.has(path.resolve(f.abs))))
        : jsFiles),
      ...excludedScopeOnlyFiles,
    ];

    const runEslintBatch = async (
      batch: typeof jsFiles,
      typeChecked: boolean,
    ): Promise<void> => {
      if (batch.length === 0) return;
      const eslintConfig = await createEslintConfigAsync({
        policy,
        registry,
        cwd: absCwd,
        typeChecked,
        extendGravityConfig,
        stagedManifests,
        stagedFiles,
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
    const stylelintConfig = await createStylelintConfigAsync({
      policy,
      registry,
      cwd: absCwd,
      extendGravityConfig,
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
      stagedWorkspaceManifests,
      checkInstalledNodeModules: mode !== 'staged',
    }),
  );

  // 4. Untracked Truecanvas routeDir check
  violations.push(...checkUntrackedRouteDir(absCwd, policy));

  // 5. Optional bundler module-to-chunk report check for `loading: "route"` entries
  if (options.bundleReportPath) {
    violations.push(
      ...checkRouteLoadingBundleReport(absCwd, policy, options.bundleReportPath, {
        stagedManifests,
        stagedFiles,
      }),
    );
  }

  // 6. TypeScript tsc --noEmit gate
  if (shouldTypecheck) {
    violations.push(...runTypecheckGate(absCwd, undefined, getTsProject()));
  }

  const finalViolations = sortAndDedupeViolations(violations);
  const errorCount = finalViolations.filter((v) => v.severity === 'error').length;
  const warningCount = finalViolations.filter((v) => v.severity === 'warning').length;

  return {
    schemaVersion: '1.0.0',
    command: 'check',
    ok: errorCount === 0,
    policyPath: path.relative(absCwd, resolvedPolicyPath).replace(/\\/g, '/'),
    checkedFileCount: files.length + excludedScopeOnlyFiles.length,
    errorCount,
    warningCount,
    violations: finalViolations,
    policy,
    registry,
  };
}
