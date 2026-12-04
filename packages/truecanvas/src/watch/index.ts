import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  loadPolicyFile,
  loadRegistry,
  resolvePolicyPath,
  type ComplianceRegistry,
  type NormalizedPolicy,
} from '@pixelinfinito/gravity-ui-compliance';
import {
  createEslintConfig,
  isInsideDesignSystem,
  type ComplianceViolation,
  type ViolationReplacement,
} from '@pixelinfinito/gravity-ui-compliance/eslint';
import { createStylelintConfig } from '@pixelinfinito/gravity-ui-compliance/stylelint';
import { ESLint } from 'eslint';
import picomatch from 'picomatch';
import stylelint from 'stylelint';
import {
  assertPinnedTruecanvasVersion,
  resolveInstalledTruecanvasPackageJson,
} from '../version/index.js';

const JS_TS_EXT_RE = /\.[cm]?[jt]sx?$/;
const STYLE_EXT_RE = /\.(?:css|scss|sass|less)$/;
const REPLACEMENT_MSG_RE = /Use "([^"]+)" from "([^"]+)" instead\./;
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

export interface WatchFileResult {
  file: string;
  absPath: string;
  durationMs: number;
  ok: boolean;
  errorCount: number;
  warningCount: number;
  violations: ComplianceViolation[];
}

export interface WatchDiagnosticsSnapshot {
  schemaVersion: '1.0.0';
  updatedAt: string;
  files: Record<string, WatchFileResult>;
  violations: ComplianceViolation[];
}

export interface WatcherCloseReason {
  reason: 'manual' | 'watcher-error' | 'child-exit';
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  message?: string;
}

export interface FastAstLinter {
  checkFile: (filePath: string, codeOverride?: string) => Promise<WatchFileResult>;
  isWatchedPath: (filePath: string) => boolean;
  policy: NormalizedPolicy;
  registry: ComplianceRegistry;
}

export interface StartWatcherOptions {
  cwd: string;
  policyPath?: string;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  format?: 'human' | 'json';
  debounceMs?: number;
  overlayPort?: number;
  allowedOrigins?: string[];
  diagnosticsFile?: string;
  withTruecanvas?: boolean;
  truecanvasArgs?: string[];
  truecanvasBin?: string;
  skipVersionCheck?: boolean;
  initialScan?: boolean;
  boundaryOnly?: boolean;
  extendGravityConfig?: boolean;
  onResult?: (result: WatchFileResult) => void;
}

export interface ComplianceWatcherHandle {
  cwd: string;
  policy: NormalizedPolicy;
  checkFile: (filePath: string, codeOverride?: string) => Promise<WatchFileResult>;
  getLatestDiagnostics: () => WatchDiagnosticsSnapshot;
  overlayUrl: string | null;
  truecanvasPid: number | null;
  closedPromise: Promise<WatcherCloseReason>;
  close: () => Promise<void>;
}

function extractReplacement(message: string): ViolationReplacement | null {
  const m = REPLACEMENT_MSG_RE.exec(message);
  if (m && m[1] && m[2]) {
    return { package: m[2], export: m[1] };
  }
  return null;
}

function sortViolations(violations: ComplianceViolation[]): ComplianceViolation[] {
  return [...violations].sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.column - b.column ||
      a.ruleId.localeCompare(b.ruleId) ||
      a.message.localeCompare(b.message),
  );
}

function cloneWatchFileResult(result: WatchFileResult): WatchFileResult {
  return {
    ...result,
    violations: result.violations.map((v) => ({
      ...v,
      replacement: v.replacement ? { ...v.replacement } : null,
    })),
  };
}

function getFileStatSignature(absPath: string): string | null {
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile()) return null;
    return `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    return null;
  }
}

function withCanvasIncludes(policy: NormalizedPolicy): {
  watchPolicy: NormalizedPolicy;
  includeGlobs: string[];
  excludeGlobs: string[];
  canvasGlobs: string[];
} {
  const truecanvasDisabled = policy.truecanvas?.enabled === false;
  const canvasGlobs = truecanvasDisabled
    ? []
    : policy.truecanvas?.enabled && policy.truecanvas.canvasGlobs.length > 0
      ? policy.truecanvas.canvasGlobs
      : ['canvas/**/*.canvas.tsx'];
  const includeGlobs = [...new Set([...policy.sources.include, ...canvasGlobs])];
  const excludeGlobs = [
    ...new Set([
      ...policy.sources.exclude,
      '**/node_modules/**',
      '**/.git/**',
      ...(policy.truecanvas?.enabled && policy.truecanvas.routeDir
        ? [
            `${policy.truecanvas.routeDir
              .replace(/[\\*?[\]{}()!+@|"]/g, '\\$&')
              .replace(/^#/, '\\#')}/**`,
          ]
        : []),
    ]),
  ];

  const watchPolicy: NormalizedPolicy = {
    ...policy,
    sources: {
      include: includeGlobs,
      exclude: excludeGlobs,
    },
  };

  return { watchPolicy, includeGlobs, excludeGlobs, canvasGlobs };
}

function deriveWarmupFilePath(
  absCwd: string,
  canvasGlobs: string[],
  includeGlobs: string[] = [],
  isWatchedPath?: (p: string) => boolean,
): string {
  const candidates: string[] = [];
  const pushCandidatesForGlob = (glob: string, preferCanvasExt: boolean) => {
    const normalized = glob.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    const parts = normalized.split('/');
    const staticDirParts: string[] = [];
    for (const part of parts.slice(0, -1)) {
      if (/[*?[\]{}!]/.test(part)) break;
      staticDirParts.push(part);
    }
    const baseDir = staticDirParts.length > 0 ? path.join(absCwd, ...staticDirParts) : absCwd;
    const extOrder: string[] = [];
    if (normalized.includes('.canvas.tsx') || preferCanvasExt) extOrder.push('.canvas.tsx');
    const braceExtMatch = /\.(\{[^}]+\})$/.exec(normalized);
    if (braceExtMatch?.[1]) {
      for (const ext of braceExtMatch[1].slice(1, -1).split(',')) {
        const trimmed = ext.trim();
        if (trimmed) extOrder.push(`.${trimmed}`);
      }
    }
    const singleExtMatch = /(\.[a-z0-9]+)$/i.exec(normalized);
    if (singleExtMatch?.[1]) {
      extOrder.push(singleExtMatch[1]);
    }
    for (const fallbackExt of ['.tsx', '.ts', '.jsx', '.js']) {
      extOrder.push(fallbackExt);
    }
    for (const ext of new Set(extOrder)) {
      candidates.push(path.join(baseDir, `__warmup__${ext}`));
    }
  };

  for (const glob of canvasGlobs) {
    pushCandidatesForGlob(glob, true);
  }
  for (const glob of includeGlobs) {
    pushCandidatesForGlob(glob, false);
  }

  if (isWatchedPath) {
    for (const candidate of candidates) {
      if (isWatchedPath(candidate)) {
        return candidate;
      }
    }
  }
  return candidates[0] ?? path.join(absCwd, 'canvas', '__warmup__.canvas.tsx');
}

/**
 * Builds a pre-warmed pure-AST ESLint + Stylelint evaluator for `< 200 ms` per-edit watch checks.
 */
export function createFastAstLinter(options: {
  cwd: string;
  policy: NormalizedPolicy;
  registry?: ComplianceRegistry;
  boundaryOnly?: boolean;
  extendGravityConfig?: boolean;
}): FastAstLinter {
  const absCwd = path.resolve(options.cwd);
  const { watchPolicy, includeGlobs, excludeGlobs } = withCanvasIncludes(options.policy);
  const registry = options.registry ?? loadRegistry(absCwd, watchPolicy).registry;
  const extendGravityConfig = options.boundaryOnly ? false : (options.extendGravityConfig ?? true);

  const isIncluded = picomatch(includeGlobs, { dot: true });
  const isExcluded =
    excludeGlobs.length > 0 ? picomatch(excludeGlobs, { dot: true }) : () => false;
  const hasDeniedSpecifiers = (watchPolicy.deniedImportSpecifiers?.length ?? 0) > 0;
  const hasPackageOwnership = (watchPolicy.restrictedEntryPoints ?? []).some((r) =>
    Boolean(r.package),
  );
  const hasDsIntrinsicProps = Boolean(
    watchPolicy.designSystem.enforceIntrinsicProps &&
      (watchPolicy.forbiddenIntrinsicProps?.length ?? 0) > 0,
  );

  const eslintConfig = createEslintConfig({
    policy: watchPolicy,
    registry,
    cwd: absCwd,
    typeChecked: false,
    extendGravityConfig,
  });

  const eslint = new ESLint({
    cwd: absCwd,
    overrideConfigFile: true,
    overrideConfig: eslintConfig,
  });

  const stylelintConfig = createStylelintConfig({
    policy: watchPolicy,
    registry,
    cwd: absCwd,
    extendGravityConfig,
  });

  const isWatchedPath = (filePath: string): boolean => {
    const abs = path.resolve(absCwd, filePath);
    const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('../') || rel === '..') return false;
    const segments = rel.split('/');
    if (segments.includes('node_modules') || segments.includes('.git')) return false;
    if (!JS_TS_EXT_RE.test(rel) && !STYLE_EXT_RE.test(rel)) return false;
    if (!isIncluded(rel)) return false;
    if (!isExcluded(rel)) return true;
    if (!JS_TS_EXT_RE.test(rel)) return false;
    return (
      hasDeniedSpecifiers ||
      hasPackageOwnership ||
      (hasDsIntrinsicProps && isInsideDesignSystem(rel, watchPolicy))
    );
  };

  const checkFile = async (filePath: string, codeOverride?: string): Promise<WatchFileResult> => {
    const abs = path.resolve(absCwd, filePath);
    const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
    const started = performance.now();

    const code = codeOverride ?? fs.readFileSync(abs, 'utf8');
    const violations: ComplianceViolation[] = [];

    if (JS_TS_EXT_RE.test(rel)) {
      const results = await eslint.lintText(code, { filePath: abs });
      for (const res of results) {
        for (const msg of res.messages) {
          violations.push({
            ruleId: msg.ruleId ?? 'eslint/syntax',
            file: rel,
            line: msg.line ?? 1,
            column: msg.column ?? 1,
            message: msg.message,
            severity: msg.severity === 1 ? 'warning' : 'error',
            replacement: extractReplacement(msg.message),
          });
        }
      }
    } else if (STYLE_EXT_RE.test(rel)) {
      const slRes = await stylelint.lint({
        code,
        codeFilename: abs,
        config: stylelintConfig,
        ignoreDisables: true,
      });
      for (const res of slRes.results) {
        for (const warning of res.warnings) {
          violations.push({
            ruleId: warning.rule,
            file: rel,
            line: warning.line ?? 1,
            column: warning.column ?? 1,
            message: warning.text,
            severity: warning.severity === 'warning' ? 'warning' : 'error',
            replacement: null,
          });
        }
      }
    }

    const sorted = sortViolations(violations);
    const durationMs = Math.round((performance.now() - started) * 100) / 100;
    const errorCount = sorted.filter((v) => v.severity === 'error').length;
    const warningCount = sorted.filter((v) => v.severity === 'warning').length;

    return {
      file: rel,
      absPath: abs,
      durationMs,
      ok: errorCount === 0,
      errorCount,
      warningCount,
      violations: sorted,
    };
  };

  return { checkFile, isWatchedPath, policy: watchPolicy, registry };
}

export function formatWatchResult(result: WatchFileResult, format: 'human' | 'json'): string {
  if (format === 'json') {
    return (
      JSON.stringify({
        schemaVersion: '1.0.0',
        event: 'check',
        file: result.file,
        durationMs: result.durationMs,
        ok: result.ok,
        errorCount: result.errorCount,
        warningCount: result.warningCount,
        violations: result.violations,
      }) + '\n'
    );
  }

  if (result.violations.length === 0) {
    return `[watch] ✓ ${result.file} (${result.durationMs.toFixed(1)}ms) — 0 violations\n`;
  }

  const label = result.violations.length === 1 ? 'violation' : 'violations';
  const lines = [
    `[watch] ✗ ${result.file} (${result.durationMs.toFixed(1)}ms) — ${result.violations.length} ${label}`,
  ];
  for (const v of result.violations) {
    lines.push(`  ${v.file}:${v.line}:${v.column} [${v.severity}] ${v.ruleId}: ${v.message}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Resolves the JS CLI entry point from the exact version-checked `truecanvas` package so:
 * 1. We never fall back to an unverified `truecanvas` binary on PATH.
 * 2. We invoke it with `process.execPath`, avoiding Windows `.cmd` shim `spawn` failures.
 */
function resolveTruecanvasLaunchSpec(
  cwd: string,
  truecanvasPkgJsonPath: string | null,
  overrideBin?: string,
): { command: string; prefixArgs: string[] } {
  if (overrideBin) {
    if (/\.[cm]?js$/i.test(overrideBin)) {
      return { command: process.execPath, prefixArgs: [overrideBin] };
    }
    return { command: overrideBin, prefixArgs: [] };
  }

  const pkgJsonPath = truecanvasPkgJsonPath ?? resolveInstalledTruecanvasPackageJson(cwd);
  if (!pkgJsonPath) {
    throw new Error(
      `Cannot launch Truecanvas: could not resolve installed "truecanvas/package.json" from "${path.resolve(cwd)}".`,
    );
  }

  let pkgRaw: unknown;
  try {
    pkgRaw = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `Cannot launch Truecanvas: failed to parse "${pkgJsonPath}" (${err instanceof Error ? err.message : String(err)}).`,
    );
  }

  if (pkgRaw === null || typeof pkgRaw !== 'object' || Array.isArray(pkgRaw)) {
    throw new Error(
      `Cannot launch Truecanvas: "${pkgJsonPath}" did not contain a valid package.json object.`,
    );
  }
  const pkgName = (pkgRaw as { name?: unknown }).name;
  if (pkgName !== 'truecanvas') {
    throw new Error(
      `Cannot launch Truecanvas: "${pkgJsonPath}" has unexpected package name ${JSON.stringify(pkgName)} (expected "truecanvas").`,
    );
  }

  const pkgDir = path.dirname(pkgJsonPath);
  const realPkgDir = fs.realpathSync(pkgDir);
  const binField = (pkgRaw as { bin?: unknown }).bin;

  let relBin: string | undefined;
  if (typeof binField === 'string' && binField.trim().length > 0) {
    relBin = binField.trim();
  } else if (binField !== null && typeof binField === 'object' && !Array.isArray(binField)) {
    const tcEntry = (binField as Record<string, unknown>).truecanvas;
    if (typeof tcEntry === 'string' && tcEntry.trim().length > 0) {
      relBin = tcEntry.trim();
    }
  }

  if (relBin) {
    const absBin = path.resolve(pkgDir, relBin);
    const relFromPkg = path.relative(pkgDir, absBin).replace(/\\/g, '/');
    if (
      !relFromPkg ||
      relFromPkg === '.' ||
      relFromPkg === '..' ||
      relFromPkg.startsWith('../') ||
      path.isAbsolute(relFromPkg)
    ) {
      throw new Error(
        `Cannot launch Truecanvas: resolved bin "${absBin}" from "${pkgJsonPath}" escapes package directory.`,
      );
    }
    let realBin: string;
    try {
      realBin = fs.realpathSync(absBin);
      if (!fs.statSync(realBin).isFile()) {
        throw new Error('target is not a regular file');
      }
    } catch (err) {
      throw new Error(
        `Cannot launch Truecanvas: resolved bin "${absBin}" from "${pkgJsonPath}" does not exist as a regular file (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
    const relReal = path.relative(realPkgDir, realBin).replace(/\\/g, '/');
    if (
      !relReal ||
      relReal === '.' ||
      relReal === '..' ||
      relReal.startsWith('../') ||
      path.isAbsolute(relReal)
    ) {
      throw new Error(
        `Cannot launch Truecanvas: resolved bin "${realBin}" escapes package directory "${realPkgDir}".`,
      );
    }
    return { command: process.execPath, prefixArgs: [realBin] };
  }

  throw new Error(
    `Cannot launch Truecanvas: "${pkgJsonPath}" does not declare a runnable "bin" entry.`,
  );
}

function collectWatchedFilesInTree(
  dir: string,
  isWatchedPath: (p: string) => boolean,
): string[] {
  const found: string[] = [];
  const alwaysSkipDirs = new Set(['node_modules', '.git']);

  const walk = (cur: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (alwaysSkipDirs.has(entry.name)) continue;
        walk(path.join(cur, entry.name));
      } else if (entry.isFile()) {
        const abs = path.join(cur, entry.name);
        if (isWatchedPath(abs)) {
          found.push(abs);
        }
      }
    }
  };

  if (fs.existsSync(dir)) {
    walk(dir);
  }
  return found.sort();
}

function isOriginAllowed(origin: string, allowedOrigins?: string[]): boolean {
  if (allowedOrigins && allowedOrigins.length > 0) {
    return allowedOrigins.includes(origin);
  }
  return LOOPBACK_ORIGIN_RE.test(origin);
}

interface SseClientState {
  res: http.ServerResponse;
  draining: boolean;
  pendingPayload: string | null;
}

export async function startComplianceWatcher(
  options: StartWatcherOptions,
): Promise<ComplianceWatcherHandle> {
  const absCwd = path.resolve(options.cwd);
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const format = options.format ?? 'human';
  const debounceMs = options.debounceMs ?? 20;

  let verifiedPkgJsonPath: string | null = null;
  if (!options.skipVersionCheck) {
    const versionRes = assertPinnedTruecanvasVersion({ cwd: absCwd });
    verifiedPkgJsonPath = versionRes.packageJsonPath;
  }

  const resolvedPolicy = resolvePolicyPath(absCwd, options.policyPath);
  const { policy } = loadPolicyFile(resolvedPolicy);
  const { canvasGlobs, includeGlobs } = withCanvasIncludes(policy);
  const linter = createFastAstLinter({
    cwd: absCwd,
    policy,
    boundaryOnly: options.boundaryOnly,
    extendGravityConfig: options.extendGravityConfig,
  });

  if (options.diagnosticsFile) {
    const absDiag = path.resolve(absCwd, options.diagnosticsFile);
    if (linter.isWatchedPath(absDiag)) {
      throw new Error(
        `Invalid diagnosticsFile "${options.diagnosticsFile}": destination matches watched source globs and would self-trigger the watcher.`,
      );
    }
  }

  const latestFiles: Record<string, WatchFileResult> = {};
  let nextCheckToken = 0;
  const activeTokens = new Map<string, number>();
  const lastFileStat = new Map<string, string>();
  const knownTrackedDirs = new Set<string>();
  const sseClients = new Set<SseClientState>();

  const registerTrackedAncestors = (rel: string): void => {
    let idx = rel.indexOf('/');
    while (idx !== -1) {
      knownTrackedDirs.add(rel.slice(0, idx));
      idx = rel.indexOf('/', idx + 1);
    }
  };
  const timers = new Map<string, NodeJS.Timeout>();
  const watchers: fs.FSWatcher[] = [];
  let overlayServer: http.Server | null = null;
  let overlayUrl: string | null = null;
  let truecanvasProc: ChildProcess | null = null;
  let closed = false;
  let closePromise: Promise<void> | null = null;

  let resolveClosed!: (reason: WatcherCloseReason) => void;
  let closedResolved = false;
  const closedPromise = new Promise<WatcherCloseReason>((resolve) => {
    resolveClosed = (reason) => {
      if (closedResolved) return;
      closedResolved = true;
      resolve(reason);
    };
  });

  const allocateToken = (rel: string): number => {
    const token = ++nextCheckToken;
    activeTokens.set(rel, token);
    registerTrackedAncestors(rel);
    return token;
  };

  const buildSnapshot = (): WatchDiagnosticsSnapshot => {
    const files: Record<string, WatchFileResult> = {};
    for (const [rel, entry] of Object.entries(latestFiles)) {
      files[rel] = cloneWatchFileResult(entry);
    }
    const violations = sortViolations(
      Object.values(latestFiles).flatMap((entry) =>
        entry.violations.map((v) => ({
          ...v,
          replacement: v.replacement ? { ...v.replacement } : null,
        })),
      ),
    );
    return {
      schemaVersion: '1.0.0',
      updatedAt: new Date().toISOString(),
      files,
      violations,
    };
  };

  const writeSsePayload = (client: SseClientState, payload: string): void => {
    if (client.res.writableEnded || client.res.destroyed) {
      sseClients.delete(client);
      return;
    }
    if (client.draining) {
      client.pendingPayload = payload;
      return;
    }
    try {
      const ok = client.res.write(payload);
      if (!ok) {
        client.draining = true;
        client.res.once('drain', () => {
          client.draining = false;
          const queued = client.pendingPayload;
          client.pendingPayload = null;
          if (queued && !closed) {
            writeSsePayload(client, queued);
          }
        });
      }
    } catch {
      sseClients.delete(client);
    }
  };

  const broadcastSnapshot = (): void => {
    if (closed) return;
    if (sseClients.size === 0 && !options.diagnosticsFile) {
      return;
    }
    const snapshot = buildSnapshot();
    if (options.diagnosticsFile) {
      try {
        const absOut = path.resolve(absCwd, options.diagnosticsFile);
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.writeFileSync(absOut, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
      } catch (err) {
        stderr.write(
          `[watch] failed to write diagnostics file "${options.diagnosticsFile}": ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
    }
    if (sseClients.size > 0) {
      const payload = `event: diagnostics\ndata: ${JSON.stringify(snapshot)}\n\n`;
      for (const client of [...sseClients]) {
        writeSsePayload(client, payload);
      }
    }
  };

  const terminateChildProcess = async (proc: ChildProcess): Promise<void> => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      return;
    }
    await new Promise<void>((resolve) => {
      let finished = false;
      let killTimer: NodeJS.Timeout | null = null;
      let hardDeadlineTimer: NodeJS.Timeout | null = null;

      const done = () => {
        if (finished) return;
        finished = true;
        if (killTimer) clearTimeout(killTimer);
        if (hardDeadlineTimer) clearTimeout(hardDeadlineTimer);
        proc.off('exit', done);
        resolve();
      };

      proc.once('exit', done);

      killTimer = setTimeout(() => {
        if (finished || proc.exitCode !== null || proc.signalCode !== null) {
          done();
          return;
        }
        try {
          proc.kill('SIGKILL');
        } catch (err) {
          stderr.write(
            `[watch] failed to SIGKILL Truecanvas child (pid ${String(proc.pid ?? '?')}): ${err instanceof Error ? err.message : String(err)}\n`,
          );
          done();
          return;
        }
        // Wait for confirmed exit after SIGKILL up to a bounded secondary timeout
        hardDeadlineTimer = setTimeout(() => {
          stderr.write(
            `[watch] Truecanvas child (pid ${String(proc.pid ?? '?')}) did not confirm exit after SIGKILL.\n`,
          );
          done();
        }, 1500);
      }, 1500);

      try {
        proc.kill('SIGTERM');
      } catch {
        done();
      }
    });
  };

  const closeWithReason = (closeReason: WatcherCloseReason): Promise<void> => {
    if (closePromise) {
      return closePromise;
    }
    closed = true;
    closePromise = (async () => {
      activeTokens.clear();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch {
          // Ignore close errors
        }
      }
      watchers.length = 0;

      for (const client of sseClients) {
        try {
          client.res.end();
        } catch {
          // Ignore
        }
      }
      sseClients.clear();

      if (overlayServer) {
        const srv = overlayServer;
        overlayServer = null;
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }

      if (closeReason.reason !== 'child-exit' && truecanvasProc) {
        await terminateChildProcess(truecanvasProc);
      }

      resolveClosed(closeReason);
    })();
    return closePromise;
  };

  const close = (): Promise<void> => closeWithReason({ reason: 'manual' });

  const publishResult = (
    result: WatchFileResult,
    opts: { publish?: boolean } = {},
  ): void => {
    try {
      stdout.write(formatWatchResult(result, format));
      if (opts.publish !== false) {
        broadcastSnapshot();
      }
      options.onResult?.(cloneWatchFileResult(result));
    } catch (pubErr) {
      stderr.write(
        `[watch] error publishing result for ${result.file}: ${pubErr instanceof Error ? pubErr.message : String(pubErr)}\n`,
      );
    }
  };

  const checkAndReport = async (
    filePath: string,
    codeOverride?: string,
    opts: { publish?: boolean; expectedToken?: number } = {},
  ): Promise<WatchFileResult> => {
    const abs = path.resolve(absCwd, filePath);
    const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
    const token = opts.expectedToken ?? allocateToken(rel);
    if (codeOverride === undefined) {
      const sig = getFileStatSignature(abs);
      if (sig !== null) {
        lastFileStat.set(rel, sig);
      }
    }
    const result = await linter.checkFile(abs, codeOverride);
    if (closed || activeTokens.get(rel) !== token) {
      return cloneWatchFileResult(result);
    }
    activeTokens.delete(rel);
    latestFiles[result.file] = cloneWatchFileResult(result);
    publishResult(result, opts);

    return cloneWatchFileResult(result);
  };

  let scanningInitial = false;
  const bufferedInitialEvents = new Set<string | null>();

  const scheduleFileCheck = (absFile: string): void => {
    if (closed || !linter.isWatchedPath(absFile)) return;
    const rel = path.relative(absCwd, absFile).replace(/\\/g, '/');
    // Immediately invalidate any in-flight check as soon as a newer event arrives
    const token = allocateToken(rel);

    const prev = timers.get(absFile);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      timers.delete(absFile);
      if (closed || activeTokens.get(rel) !== token) return;
      if (!fs.existsSync(absFile)) {
        activeTokens.delete(rel);
        lastFileStat.delete(rel);
        if (rel in latestFiles) {
          delete latestFiles[rel];
          broadcastSnapshot();
        }
        return;
      }
      checkAndReport(absFile, undefined, { expectedToken: token }).catch((err) => {
        if (closed || activeTokens.get(rel) !== token) return;
        activeTokens.delete(rel);
        const message = err instanceof Error ? err.message : String(err);
        stderr.write(`[watch] error checking ${rel}: ${message}\n`);
        // Replace stale clean entry with an explicit error result so consumers don't see stale OK
        const errResult: WatchFileResult = {
          file: rel,
          absPath: absFile,
          durationMs: 0,
          ok: false,
          errorCount: 1,
          warningCount: 0,
          violations: [
            {
              ruleId: 'gravity-compliance/watch-check-failed',
              file: rel,
              line: 1,
              column: 1,
              message: `Failed to check "${rel}": ${message}`,
              severity: 'error',
              replacement: null,
            },
          ],
        };
        latestFiles[rel] = errResult;
        publishResult(errResult);
      });
    }, debounceMs);
    timers.set(absFile, timer);
  };

  /**
   * Reconciles a directory subtree (or entire workspace when filename is omitted) so directory
   * renames remove vanished paths (including in-flight/debounced checks) and schedule checks for newly appearing files.
   */
  const reconcileSubtree = (
    absDir: string,
    opts: { onlyChanged?: boolean } = {},
  ): void => {
    if (closed) return;
    const relDir = path.relative(absCwd, absDir).replace(/\\/g, '/');
    const prefix = relDir && relDir !== '.' ? `${relDir}/` : '';
    const trackedKeys = new Set<string>([
      ...Object.keys(latestFiles),
      ...activeTokens.keys(),
      ...lastFileStat.keys(),
    ]);
    for (const timerAbs of timers.keys()) {
      trackedKeys.add(path.relative(absCwd, timerAbs).replace(/\\/g, '/'));
    }

    let removedAny = false;
    for (const trackedRel of trackedKeys) {
      if (prefix && trackedRel !== relDir && !trackedRel.startsWith(prefix)) continue;
      const absTracked = path.resolve(absCwd, trackedRel);
      let isFile = false;
      try {
        isFile = fs.existsSync(absTracked) && fs.statSync(absTracked).isFile();
      } catch {
        isFile = false;
      }
      if (!isFile) {
        const pendingTimer = timers.get(absTracked);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          timers.delete(absTracked);
        }
        activeTokens.delete(trackedRel);
        lastFileStat.delete(trackedRel);
        if (trackedRel in latestFiles) {
          delete latestFiles[trackedRel];
          removedAny = true;
        }
      }
    }
    if (removedAny) {
      broadcastSnapshot();
    }
    let dirExists = false;
    try {
      dirExists = fs.existsSync(absDir) && fs.statSync(absDir).isDirectory();
    } catch {
      dirExists = false;
    }
    if (dirExists) {
      const files = collectWatchedFilesInTree(absDir, linter.isWatchedPath);
      for (const f of files) {
        if (opts.onlyChanged) {
          const rel = path.relative(absCwd, f).replace(/\\/g, '/');
          const sig = getFileStatSignature(f);
          if (sig !== null && lastFileStat.get(rel) === sig) {
            continue;
          }
        }
        scheduleFileCheck(f);
      }
    }
  };

  const handleWatchEvent = (filename: string | null): void => {
    if (closed) return;
    if (scanningInitial) {
      bufferedInitialEvents.add(filename);
      return;
    }
    if (!filename) {
      reconcileSubtree(absCwd, { onlyChanged: true });
      return;
    }
    const absPath = path.resolve(absCwd, filename);
    const relPath = path.relative(absCwd, absPath).replace(/\\/g, '/');
    if (
      !relPath ||
      relPath === '..' ||
      relPath.startsWith('../') ||
      path.isAbsolute(relPath)
    ) {
      return;
    }
    const segments = relPath.split('/');
    if (segments.some((seg) => seg === 'node_modules' || seg === '.git')) {
      return;
    }

    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(absPath);
    } catch {
      stat = null;
    }

    // O(1) fast path for ordinary regular file edits; if this path previously held a tracked
    // directory replaced by a file, reconcile its vanished descendants first.
    if (stat?.isFile()) {
      if (knownTrackedDirs.has(relPath)) {
        reconcileSubtree(absPath);
        knownTrackedDirs.delete(relPath);
      }
      if (linter.isWatchedPath(absPath)) {
        scheduleFileCheck(absPath);
      }
      return;
    }
    if (stat?.isDirectory()) {
      reconcileSubtree(absPath);
      return;
    }

    // Path no longer exists on disk (deleted or renamed away): check tracked descendants/entries
    const dirPrefix = `${relPath}/`;
    const hasTrackedDescendants =
      Object.keys(latestFiles).some((k) => k.startsWith(dirPrefix)) ||
      [...activeTokens.keys()].some((k) => k.startsWith(dirPrefix)) ||
      [...lastFileStat.keys()].some((k) => k.startsWith(dirPrefix)) ||
      [...timers.keys()].some((k) => {
        const r = path.relative(absCwd, k).replace(/\\/g, '/');
        return r.startsWith(dirPrefix);
      });

    if (hasTrackedDescendants) {
      reconcileSubtree(absPath);
      return;
    }
    if (linter.isWatchedPath(absPath)) {
      scheduleFileCheck(absPath);
      return;
    }
    const hasExactTracked =
      relPath in latestFiles ||
      activeTokens.has(relPath) ||
      lastFileStat.has(relPath) ||
      timers.has(absPath);
    if (hasExactTracked) {
      reconcileSubtree(absPath);
    }
  };

  try {
    // 1. Optional loopback overlay HTTP/SSE server (strict local-origin CORS)
    if (options.overlayPort !== undefined && options.overlayPort >= 0) {
      overlayServer = http.createServer((req, res) => {
        const origin = req.headers.origin;
        if (origin !== undefined) {
          if (!isOriginAllowed(origin, options.allowedOrigins)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Origin not allowed' }) + '\n');
            return;
          }
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
        }
        res.setHeader('Cache-Control', 'no-cache');

        if (req.url === '/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            Connection: 'keep-alive',
          });
          const client: SseClientState = { res, draining: false, pendingPayload: null };
          sseClients.add(client);
          writeSsePayload(client, `event: diagnostics\ndata: ${JSON.stringify(buildSnapshot())}\n\n`);
          req.on('close', () => {
            sseClients.delete(client);
          });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(buildSnapshot(), null, 2) + '\n');
      });

      await new Promise<void>((resolve, reject) => {
        overlayServer!.once('error', reject);
        overlayServer!.listen(options.overlayPort, '127.0.0.1', () => {
          const addr = overlayServer!.address();
          if (addr && typeof addr === 'object') {
            overlayUrl = `http://127.0.0.1:${addr.port}`;
          }
          resolve();
        });
      });
    }

    // 2. Warm up ESLint parser on a policy-matching path verified by isWatchedPath
    await linter.checkFile(
      deriveWarmupFilePath(absCwd, canvasGlobs, includeGlobs, linter.isWatchedPath),
      'export const __warmup__ = 0;\n',
    );

    // Seed file stat baselines BEFORE attaching fs.watch when !initialScan so any edit
    // that races with watcher registration differs from the baseline and is scheduled.
    if (!options.initialScan) {
      const preWatchFiles = collectWatchedFilesInTree(absCwd, linter.isWatchedPath);
      for (const absFile of preWatchFiles) {
        const rel = path.relative(absCwd, absFile).replace(/\\/g, '/');
        const sig = getFileStatSignature(absFile);
        if (sig !== null) {
          lastFileStat.set(rel, sig);
          registerTrackedAncestors(rel);
        }
      }
    }

    // 3. Attach recursive fs.watch while buffering startup events; fail closed on startup or runtime watcher errors
    scanningInitial = true;
    const rootWatcher = fs.watch(absCwd, { recursive: true }, (_eventType, filename) => {
      handleWatchEvent(filename ? filename.toString() : null);
    });
    rootWatcher.on('error', (err) => {
      stderr.write(`[watch] fs.watch fatal error: ${err.message}\n`);
      void closeWithReason({ reason: 'watcher-error', message: err.message });
    });
    watchers.push(rootWatcher);

    // 4. Initial scan or post-registration baseline reconciliation, then replay buffered startup events
    try {
      if (options.initialScan) {
        const initialFiles = collectWatchedFilesInTree(absCwd, linter.isWatchedPath);
        for (const absFile of initialFiles) {
          if (closed) break;
          if (!fs.existsSync(absFile)) continue;
          await checkAndReport(absFile, undefined, { publish: false });
        }
        broadcastSnapshot();
      } else {
        if (options.diagnosticsFile) {
          broadcastSnapshot();
        }
        // Reconcile any file modified between pre-watch stat seeding and fs.watch registration
        reconcileSubtree(absCwd, { onlyChanged: true });
      }
    } finally {
      scanningInitial = false;
    }
    for (const pending of bufferedInitialEvents) {
      handleWatchEvent(pending);
    }
    bufferedInitialEvents.clear();

    if (closed) {
      throw new Error('Compliance watcher closed during startup.');
    }

    // 5. Optional Truecanvas child dev server (resolved from verified package & monitored for exit)
    if (options.withTruecanvas) {
      const launch = resolveTruecanvasLaunchSpec(absCwd, verifiedPkgJsonPath, options.truecanvasBin);
      const tcArgs =
        options.truecanvasArgs && options.truecanvasArgs.length > 0
          ? options.truecanvasArgs
          : ['dev'];
      const proc = spawn(launch.command, [...launch.prefixArgs, ...tcArgs], {
        cwd: absCwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      truecanvasProc = proc;

      const childStdoutTarget = format === 'json' ? stderr : stdout;
      proc.stdout?.on('data', (chunk) => childStdoutTarget.write(chunk));
      proc.stderr?.on('data', (chunk) => stderr.write(chunk));

      await new Promise<void>((resolve, reject) => {
        const onSpawn = () => {
          proc.off('error', onError);
          resolve();
        };
        const onError = (err: Error) => {
          proc.off('spawn', onSpawn);
          reject(
            new Error(
              `Failed to start Truecanvas (${launch.command} ${launch.prefixArgs.join(' ')}): ${err.message}`,
            ),
          );
        };
        proc.once('spawn', onSpawn);
        proc.once('error', onError);
      });

      if (closed) {
        await terminateChildProcess(proc);
        throw new Error('Compliance watcher closed while starting Truecanvas.');
      }

      // Monitor unexpected child termination after spawn and close the watcher session
      proc.on('exit', (code, signal) => {
        if (!closed) {
          void closeWithReason({
            reason: 'child-exit',
            exitCode: code,
            signal,
            message: signal ? `terminated by ${signal}` : `exited with code ${String(code)}`,
          });
        }
      });
    }

    if (closed) {
      throw new Error('Compliance watcher closed before becoming ready.');
    }

    if (format === 'json') {
      stdout.write(
        JSON.stringify({
          schemaVersion: '1.0.0',
          event: 'ready',
          cwd: absCwd,
          overlayUrl: overlayUrl ? `${overlayUrl}/events` : null,
          truecanvasPid: truecanvasProc?.pid ?? null,
        }) + '\n',
      );
    } else {
      stdout.write(
        `[watch] Gravity UI compliance watcher active in ${absCwd}${overlayUrl ? ` (overlay: ${overlayUrl}/events)` : ''}\n`,
      );
    }
  } catch (err) {
    await close();
    throw err;
  }

  return {
    cwd: absCwd,
    policy: linter.policy,
    checkFile: async (filePath: string, codeOverride?: string) => {
      if (!linter.isWatchedPath(filePath)) {
        throw new Error(
          `Cannot publish check for "${filePath}": path is outside the watcher's policy scope.`,
        );
      }
      return checkAndReport(filePath, codeOverride);
    },
    getLatestDiagnostics: buildSnapshot,
    overlayUrl,
    truecanvasPid: truecanvasProc?.pid ?? null,
    closedPromise,
    close,
  };
}
