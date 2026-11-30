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

function withCanvasIncludes(policy: NormalizedPolicy): {
  watchPolicy: NormalizedPolicy;
  includeGlobs: string[];
  excludeGlobs: string[];
  canvasGlobs: string[];
} {
  const canvasGlobs =
    policy.truecanvas?.enabled && policy.truecanvas.canvasGlobs.length > 0
      ? policy.truecanvas.canvasGlobs
      : ['canvas/**/*.canvas.tsx'];
  const includeGlobs = [...new Set([...policy.sources.include, ...canvasGlobs])];
  const excludeGlobs = [
    ...new Set([
      ...policy.sources.exclude,
      '**/node_modules/**',
      '**/.git/**',
      ...(policy.truecanvas?.enabled && policy.truecanvas.routeDir
        ? [`${policy.truecanvas.routeDir}/**`]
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

function deriveWarmupFilePath(absCwd: string, canvasGlobs: string[]): string {
  for (const glob of canvasGlobs) {
    const normalized = glob.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    const m = /^([^*?[\]{}]+?)\/(?:\*\*\/)?\*\.canvas\.tsx$/.exec(normalized);
    if (m?.[1]) {
      return path.join(absCwd, m[1], '__warmup__.canvas.tsx');
    }
  }
  return path.join(absCwd, 'canvas', '__warmup__.canvas.tsx');
}

/**
 * Builds a pre-warmed pure-AST ESLint + Stylelint evaluator for `< 200 ms` per-edit watch checks.
 */
export function createFastAstLinter(options: {
  cwd: string;
  policy: NormalizedPolicy;
  registry?: ComplianceRegistry;
}): FastAstLinter {
  const absCwd = path.resolve(options.cwd);
  const { watchPolicy, includeGlobs, excludeGlobs } = withCanvasIncludes(options.policy);
  const registry = options.registry ?? loadRegistry(absCwd, watchPolicy).registry;

  const isIncluded = picomatch(includeGlobs, { dot: true });
  const isExcluded =
    excludeGlobs.length > 0 ? picomatch(excludeGlobs, { dot: true }) : () => false;

  const eslintConfig = createEslintConfig({
    policy: watchPolicy,
    registry,
    cwd: absCwd,
    typeChecked: false,
    extendGravityConfig: true,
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
  });

  const isWatchedPath = (filePath: string): boolean => {
    const abs = path.resolve(absCwd, filePath);
    const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('../') || rel === '..') return false;
    if (!JS_TS_EXT_RE.test(rel) && !STYLE_EXT_RE.test(rel)) return false;
    return isIncluded(rel) && !isExcluded(rel);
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

  const pkgDir = path.dirname(pkgJsonPath);
  const binField =
    pkgRaw !== null && typeof pkgRaw === 'object' && !Array.isArray(pkgRaw)
      ? (pkgRaw as { bin?: unknown }).bin
      : undefined;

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
    if (relFromPkg.startsWith('../') || relFromPkg === '..' || !fs.existsSync(absBin)) {
      throw new Error(
        `Cannot launch Truecanvas: resolved bin "${absBin}" from "${pkgJsonPath}" does not exist inside the package.`,
      );
    }
    return { command: process.execPath, prefixArgs: [absBin] };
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
  const { canvasGlobs } = withCanvasIncludes(policy);
  const linter = createFastAstLinter({ cwd: absCwd, policy });

  if (options.diagnosticsFile) {
    const absDiag = path.resolve(absCwd, options.diagnosticsFile);
    if (linter.isWatchedPath(absDiag)) {
      throw new Error(
        `Invalid diagnosticsFile "${options.diagnosticsFile}": destination matches watched source globs and would self-trigger the watcher.`,
      );
    }
  }

  const latestFiles: Record<string, WatchFileResult> = {};
  const fileGenerations = new Map<string, number>();
  const sseClients = new Set<SseClientState>();
  const timers = new Map<string, NodeJS.Timeout>();
  const watchers: fs.FSWatcher[] = [];
  let overlayServer: http.Server | null = null;
  let overlayUrl: string | null = null;
  let truecanvasProc: ChildProcess | null = null;
  let closed = false;

  let resolveClosed!: (reason: WatcherCloseReason) => void;
  let closedResolved = false;
  const closedPromise = new Promise<WatcherCloseReason>((resolve) => {
    resolveClosed = (reason) => {
      if (closedResolved) return;
      closedResolved = true;
      resolve(reason);
    };
  });

  const bumpGeneration = (rel: string): number => {
    const next = (fileGenerations.get(rel) ?? 0) + 1;
    fileGenerations.set(rel, next);
    return next;
  };

  const buildSnapshot = (): WatchDiagnosticsSnapshot => {
    const violations = sortViolations(
      Object.values(latestFiles).flatMap((entry) => entry.violations),
    );
    return {
      schemaVersion: '1.0.0',
      updatedAt: new Date().toISOString(),
      files: { ...latestFiles },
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

  const closeWithReason = async (closeReason: WatcherCloseReason): Promise<void> => {
    if (closed) {
      resolveClosed(closeReason);
      return;
    }
    closed = true;
    for (const rel of fileGenerations.keys()) {
      bumpGeneration(rel);
    }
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

    if (truecanvasProc && truecanvasProc.exitCode === null && !truecanvasProc.killed) {
      const proc = truecanvasProc;
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // Ignore
          }
          resolve();
        }, 1500);
        proc.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
        try {
          proc.kill('SIGTERM');
        } catch {
          clearTimeout(killTimer);
          resolve();
        }
      });
    }

    resolveClosed(closeReason);
  };

  const close = (): Promise<void> => closeWithReason({ reason: 'manual' });

  const checkAndReport = async (
    filePath: string,
    codeOverride?: string,
    opts: { publish?: boolean; expectedGen?: number } = {},
  ): Promise<WatchFileResult> => {
    const abs = path.resolve(absCwd, filePath);
    const rel = path.relative(absCwd, abs).replace(/\\/g, '/');
    const gen = opts.expectedGen ?? bumpGeneration(rel);
    const result = await linter.checkFile(abs, codeOverride);
    if (closed || fileGenerations.get(rel) !== gen) {
      return result;
    }
    latestFiles[result.file] = result;
    stdout.write(formatWatchResult(result, format));
    if (opts.publish !== false) {
      broadcastSnapshot();
    }
    options.onResult?.(result);
    return result;
  };

  let scanningInitial = false;
  const bufferedInitialEvents = new Set<string | null>();

  const scheduleFileCheck = (absFile: string): void => {
    if (closed || !linter.isWatchedPath(absFile)) return;
    const rel = path.relative(absCwd, absFile).replace(/\\/g, '/');
    // Immediately invalidate any in-flight check as soon as a newer event arrives
    const gen = bumpGeneration(rel);

    const prev = timers.get(absFile);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      timers.delete(absFile);
      if (closed || fileGenerations.get(rel) !== gen) return;
      if (!fs.existsSync(absFile)) {
        delete latestFiles[rel];
        broadcastSnapshot();
        return;
      }
      checkAndReport(absFile, undefined, { expectedGen: gen }).catch((err) => {
        if (closed || fileGenerations.get(rel) !== gen) return;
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
        broadcastSnapshot();
        options.onResult?.(errResult);
      });
    }, debounceMs);
    timers.set(absFile, timer);
  };

  /**
   * Reconciles a directory subtree (or entire workspace when filename is omitted) so directory
   * renames remove vanished paths from `latestFiles` and schedule checks for newly appearing files.
   */
  const reconcileSubtree = (absDir: string): void => {
    if (closed) return;
    const relDir = path.relative(absCwd, absDir).replace(/\\/g, '/');
    const prefix = relDir && relDir !== '.' ? `${relDir}/` : '';
    let removedAny = false;
    for (const trackedRel of Object.keys(latestFiles)) {
      if (prefix && trackedRel !== relDir && !trackedRel.startsWith(prefix)) continue;
      const absTracked = path.resolve(absCwd, trackedRel);
      if (!fs.existsSync(absTracked)) {
        bumpGeneration(trackedRel);
        delete latestFiles[trackedRel];
        removedAny = true;
      }
    }
    if (removedAny) {
      broadcastSnapshot();
    }
    if (fs.existsSync(absDir)) {
      const files = collectWatchedFilesInTree(absDir, linter.isWatchedPath);
      for (const f of files) {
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
      reconcileSubtree(absCwd);
      return;
    }
    const absPath = path.resolve(absCwd, filename);
    if (linter.isWatchedPath(absPath)) {
      scheduleFileCheck(absPath);
      return;
    }
    // Handle directory create/rename/delete events (e.g. renaming a populated canvas subdirectory)
    const relPath = path.relative(absCwd, absPath).replace(/\\/g, '/');
    if (
      relPath &&
      !relPath.startsWith('../') &&
      relPath !== '..' &&
      !relPath.startsWith('node_modules') &&
      !relPath.startsWith('.git')
    ) {
      let isDir = false;
      try {
        isDir = fs.existsSync(absPath) && fs.statSync(absPath).isDirectory();
      } catch {
        isDir = false;
      }
      const hadTrackedUnderDir = Object.keys(latestFiles).some(
        (k) => k === relPath || k.startsWith(`${relPath}/`),
      );
      if (isDir || hadTrackedUnderDir) {
        reconcileSubtree(absPath);
      }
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

    // 2. Warm up ESLint parser on a policy-matching canvas path
    await linter.checkFile(
      deriveWarmupFilePath(absCwd, canvasGlobs),
      'export const __warmup__ = 0;\n',
    );

    // 3. Attach recursive fs.watch BEFORE initial scan; fail closed on startup or runtime watcher errors
    const rootWatcher = fs.watch(absCwd, { recursive: true }, (_eventType, filename) => {
      handleWatchEvent(filename ? filename.toString() : null);
    });
    rootWatcher.on('error', (err) => {
      stderr.write(`[watch] fs.watch fatal error: ${err.message}\n`);
      void closeWithReason({ reason: 'watcher-error', message: err.message });
    });
    watchers.push(rootWatcher);

    // 4. Optional initial scan (batch snapshot broadcast once at the end, then replay buffered edits)
    if (options.initialScan) {
      scanningInitial = true;
      try {
        const initialFiles = collectWatchedFilesInTree(absCwd, linter.isWatchedPath);
        for (const absFile of initialFiles) {
          if (closed) break;
          if (!fs.existsSync(absFile)) continue;
          await checkAndReport(absFile, undefined, { publish: false });
        }
        broadcastSnapshot();
      } finally {
        scanningInitial = false;
      }
      for (const pending of bufferedInitialEvents) {
        handleWatchEvent(pending);
      }
      bufferedInitialEvents.clear();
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
