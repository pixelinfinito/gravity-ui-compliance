import {
  formatThreeLineFooter,
  shellQuote,
  type CompanionCommand,
  type CompanionCommandContext,
  type registerCompanionCommand,
} from '@pixelinfinito/gravity-ui-compliance';
import {
  auditProductionBuild,
  PRODUCTION_BUILD_AUDIT_RULE_ID,
  type AuditFramework,
} from '../audit/index.js';
import {
  checkTruecanvasVersion,
  PINNED_TRUECANVAS_VERSION,
  TRUECANVAS_VERSION_MISMATCH_RULE_ID,
} from '../version/index.js';
import { startComplianceWatcher } from '../watch/index.js';

export { PINNED_TRUECANVAS_VERSION };

export const WATCH_USAGE = `gravity-ui-lint watch - Live <200ms policy-driven compliance watcher for Truecanvas

Usage:
  gravity-ui-lint watch [options] [-- <truecanvas args...>]

Options:
  --policy <path>            Path to JSON policy file
  --cwd <dir>                Working directory override
  --with-truecanvas          Launch Truecanvas dev server alongside the watcher
  --overlay-port <port>      Serve live diagnostics JSON/SSE for dev overlay (0-65535; 0 for ephemeral)
  --diagnostics-file <path>  Write latest diagnostics JSON snapshot to file
  --initial-scan             Check existing watched files on startup
  --format <fmt>             Output format: human | json (default: human)
  -h, --help                 Show this help message
`;

function parsePortValue(raw: string | undefined, flagName: string): { port?: number; error?: string } {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    return {
      error: `Invalid value for "${flagName}": expected an integer port in range 0-65535.`,
    };
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 0 || num > 65535) {
    return {
      error: `Invalid value for "${flagName}": "${raw}" is out of range (expected 0-65535).`,
    };
  }
  return { port: num };
}

function emitInvalidArgsError(
  command: string,
  message: string,
  helpHint: string,
  context: CompanionCommandContext,
): number {
  const violation = {
    ruleId: 'gravity-compliance/invalid-cli-args',
    file: '<cli>',
    line: 1,
    column: 1,
    message,
    severity: 'error' as const,
    replacement: null,
  };
  if (context.format === 'json') {
    context.stdout.write(
      JSON.stringify(
        {
          schemaVersion: '1.0.0',
          command,
          ok: false,
          errorCount: 1,
          warningCount: 0,
          violations: [violation],
        },
        null,
        2,
      ) + '\n',
    );
  }
  context.stderr.write(`${message}\n`);
  context.stderr.write(
    formatThreeLineFooter({
      errorCount: 1,
      warningCount: 0,
      checkedFileCount: 0,
      primaryViolation: violation,
      commandHint: helpHint,
    }),
  );
  return 2;
}

interface ParsedWatchArgs {
  help: boolean;
  withTruecanvas: boolean;
  initialScan: boolean;
  overlayPort?: number;
  diagnosticsFile?: string;
  truecanvasArgs: string[];
  parseError?: string;
}

function parseWatchArgs(args: string[]): ParsedWatchArgs {
  let help = false;
  let withTruecanvas = false;
  let initialScan = false;
  let overlayPort: number | undefined;
  let diagnosticsFile: string | undefined;
  const truecanvasArgs: string[] = [];
  let parseError: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      truecanvasArgs.push(...args.slice(i + 1));
      break;
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--with-truecanvas') {
      withTruecanvas = true;
    } else if (arg === '--initial-scan') {
      initialScan = true;
    } else if (arg === '--overlay-port') {
      const parsedPort = parsePortValue(args[i + 1], '--overlay-port');
      if (parsedPort.error) {
        parseError = parsedPort.error;
        break;
      }
      overlayPort = parsedPort.port;
      i++;
    } else if (arg.startsWith('--overlay-port=')) {
      const parsedPort = parsePortValue(arg.slice('--overlay-port='.length), '--overlay-port=');
      if (parsedPort.error) {
        parseError = parsedPort.error;
        break;
      }
      overlayPort = parsedPort.port;
    } else if (arg === '--diagnostics-file') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        parseError = 'Missing value for "--diagnostics-file".';
        break;
      }
      diagnosticsFile = next;
      i++;
    } else if (arg.startsWith('--diagnostics-file=')) {
      const val = arg.slice('--diagnostics-file='.length);
      if (!val) {
        parseError = 'Missing value for "--diagnostics-file=".';
        break;
      }
      diagnosticsFile = val;
    } else {
      parseError = `Unrecognized option for "watch": "${arg}". Run "gravity-ui-lint watch --help" for valid options.`;
      break;
    }
  }

  if (!parseError && !help && truecanvasArgs.length > 0 && !withTruecanvas) {
    parseError =
      'Passthrough arguments after "--" require "--with-truecanvas". Run "gravity-ui-lint watch --help" for usage.';
  }

  return {
    help,
    withTruecanvas,
    initialScan,
    overlayPort,
    diagnosticsFile,
    truecanvasArgs,
    parseError,
  };
}

export const watchCommand: CompanionCommand = {
  name: 'watch',
  description: 'Watch Truecanvas canvases and linked pages with <200ms policy checks',
  usage: WATCH_USAGE,
  async run(args: string[], context: CompanionCommandContext): Promise<number> {
    const parsed = parseWatchArgs(args);
    if (parsed.help) {
      context.stdout.write(WATCH_USAGE);
      return 0;
    }

    if (parsed.parseError) {
      return emitInvalidArgsError(
        'watch',
        parsed.parseError,
        'npx gravity-ui-lint watch --help',
        context,
      );
    }

    const versionCheck = checkTruecanvasVersion({ cwd: context.cwd });
    if (!versionCheck.ok) {
      const violation = {
        ruleId: TRUECANVAS_VERSION_MISMATCH_RULE_ID,
        file: versionCheck.packageJsonPath ?? 'package.json',
        line: 1,
        column: 1,
        message: versionCheck.message,
        severity: 'error' as const,
        replacement: null,
      };
      if (context.format === 'json') {
        context.stdout.write(
          JSON.stringify(
            {
              schemaVersion: '1.0.0',
              command: 'watch',
              ok: false,
              errorCount: 1,
              warningCount: 0,
              violations: [violation],
            },
            null,
            2,
          ) + '\n',
        );
      }
      context.stderr.write(`${versionCheck.message}\n`);
      context.stderr.write(
        formatThreeLineFooter({
          errorCount: 1,
          warningCount: 0,
          checkedFileCount: 0,
          primaryViolation: violation,
          commandHint: `npm install --save-dev --save-exact truecanvas@${PINNED_TRUECANVAS_VERSION}`,
        }),
      );
      return 2;
    }

    const handle = await startComplianceWatcher({
      cwd: context.cwd,
      policyPath: context.policyPath,
      stdout: context.stdout,
      stderr: context.stderr,
      format: context.format ?? 'human',
      overlayPort: parsed.overlayPort,
      diagnosticsFile: parsed.diagnosticsFile,
      withTruecanvas: parsed.withTruecanvas,
      truecanvasArgs: parsed.truecanvasArgs,
      initialScan: parsed.initialScan,
      skipVersionCheck: true,
    });

    const exitCode = await new Promise<number>((resolve) => {
      let settled = false;
      const finish = (code: number) => {
        if (settled) return;
        settled = true;
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        handle.close().finally(() => resolve(code));
      };
      const onSignal = () => finish(0);
      process.on('SIGINT', onSignal);
      process.on('SIGTERM', onSignal);

      handle.closedPromise.then(
        (reason) => {
          if (reason.reason === 'manual') {
            finish(0);
            return;
          }
          if (reason.reason === 'child-exit') {
            const childCode =
              reason.exitCode !== null && reason.exitCode !== undefined && reason.exitCode !== 0
                ? reason.exitCode
                : reason.signal
                  ? 1
                  : 0;
            if (childCode !== 0) {
              context.stderr.write(
                `[watch] Truecanvas exited unexpectedly (${reason.message ?? `code=${childCode}`}).\n`,
              );
            }
            finish(childCode);
            return;
          }
          // watcher-error
          context.stderr.write(
            `[watch] Fatal watcher error: ${reason.message ?? 'filesystem watcher failed'}.\n`,
          );
          finish(2);
        },
        () => finish(2),
      );
    });

    return exitCode;
  },
};

export const AUDIT_BUILD_USAGE = `gravity-ui-lint audit-build - Verify production builds contain zero Truecanvas code

Usage:
  gravity-ui-lint audit-build [options]

Options:
  --framework <next|vite|auto>  Framework build layout (default: auto)
  --build-dir <dir>             Production build output directory (default: .next or dist)
  --route-dir <dir>             Generated Truecanvas routeDir (default: app/truecanvas or .truecanvas)
  --base <prefix>               Deployment URL base prefix for Vite builds (default: /)
  --require-routedir            Fail if generated routeDir is not present on disk
  --cwd <dir>                   Working directory override
  --format <fmt>                Output format: human | json (default: human)
  -h, --help                    Show this help message
`;

interface ParsedAuditArgs {
  help: boolean;
  framework: 'auto' | AuditFramework;
  buildDir?: string;
  routeDir?: string;
  base?: string;
  requireRouteDir: boolean;
  parseError?: string;
}

function parseAuditArgs(args: string[]): ParsedAuditArgs {
  let help = false;
  let framework: 'auto' | AuditFramework = 'auto';
  let buildDir: string | undefined;
  let routeDir: string | undefined;
  let base: string | undefined;
  let requireRouteDir = false;
  let parseError: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--require-routedir') {
      requireRouteDir = true;
    } else if (arg === '--framework') {
      const next = args[i + 1];
      if (next !== 'auto' && next !== 'next' && next !== 'vite') {
        parseError = `Invalid value for "--framework": "${String(next ?? '')}". Expected "next", "vite", or "auto".`;
        break;
      }
      framework = next;
      i++;
    } else if (arg.startsWith('--framework=')) {
      const val = arg.slice('--framework='.length);
      if (val !== 'auto' && val !== 'next' && val !== 'vite') {
        parseError = `Invalid value for "--framework=": "${val}". Expected "next", "vite", or "auto".`;
        break;
      }
      framework = val;
    } else if (arg === '--build-dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        parseError = 'Missing value for "--build-dir".';
        break;
      }
      buildDir = next;
      i++;
    } else if (arg.startsWith('--build-dir=')) {
      const val = arg.slice('--build-dir='.length);
      if (!val) {
        parseError = 'Missing value for "--build-dir=".';
        break;
      }
      buildDir = val;
    } else if (arg === '--route-dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        parseError = 'Missing value for "--route-dir".';
        break;
      }
      routeDir = next;
      i++;
    } else if (arg.startsWith('--route-dir=')) {
      const val = arg.slice('--route-dir='.length);
      if (!val) {
        parseError = 'Missing value for "--route-dir=".';
        break;
      }
      routeDir = val;
    } else if (arg === '--base') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        parseError = 'Missing value for "--base".';
        break;
      }
      base = next;
      i++;
    } else if (arg.startsWith('--base=')) {
      const val = arg.slice('--base='.length);
      if (!val) {
        parseError = 'Missing value for "--base=".';
        break;
      }
      base = val;
    } else {
      parseError = `Unrecognized option for "audit-build": "${arg}". Run "gravity-ui-lint audit-build --help" for valid options.`;
      break;
    }
  }

  return { help, framework, buildDir, routeDir, base, requireRouteDir, parseError };
}

function buildAuditCommandHint(parsed: ParsedAuditArgs, cwd: string): string {
  const parts = ['npx', 'gravity-ui-lint', 'audit-build'];
  if (parsed.framework !== 'auto') {
    parts.push('--framework', shellQuote(parsed.framework));
  }
  if (parsed.buildDir) {
    parts.push('--build-dir', shellQuote(parsed.buildDir));
  }
  if (parsed.routeDir) {
    parts.push('--route-dir', shellQuote(parsed.routeDir));
  }
  if (parsed.base) {
    parts.push('--base', shellQuote(parsed.base));
  }
  if (parsed.requireRouteDir) {
    parts.push('--require-routedir');
  }
  if (cwd && cwd !== process.cwd()) {
    parts.push('--cwd', shellQuote(cwd));
  }
  return parts.join(' ');
}

export const auditBuildCommand: CompanionCommand = {
  name: 'audit-build',
  description: 'Audit Next.js/Vite production manifests and bundles for zero Truecanvas code',
  usage: AUDIT_BUILD_USAGE,
  run(args: string[], context: CompanionCommandContext): number {
    const parsed = parseAuditArgs(args);
    if (parsed.help) {
      context.stdout.write(AUDIT_BUILD_USAGE);
      return 0;
    }
    if (parsed.parseError) {
      return emitInvalidArgsError(
        'audit-build',
        parsed.parseError,
        'npx gravity-ui-lint audit-build --help',
        context,
      );
    }

    const result = auditProductionBuild({
      cwd: context.cwd,
      framework: parsed.framework,
      buildDir: parsed.buildDir,
      routeDir: parsed.routeDir,
      base: parsed.base,
      requireRouteDirOnDisk: parsed.requireRouteDir,
    });

    const violations = result.findings.map((f) => ({
      ruleId: PRODUCTION_BUILD_AUDIT_RULE_ID,
      file: f.file,
      line: 1,
      column: 1,
      message: f.message,
      severity: 'error' as const,
      replacement: null,
    }));

    if (context.format === 'json') {
      context.stdout.write(
        JSON.stringify(
          {
            schemaVersion: '1.0.0',
            command: 'audit-build',
            ok: result.ok,
            framework: result.framework,
            buildDir: result.buildDir,
            routeDir: result.routeDir,
            routeDirPresentOnDisk: result.routeDirPresentOnDisk,
            inspectedManifests: result.inspectedManifests,
            inspectedBundlesCount: result.inspectedBundlesCount,
            totalInspectedFiles: result.totalInspectedFiles,
            errorCount: violations.length,
            warningCount: 0,
            violations,
          },
          null,
          2,
        ) + '\n',
      );
    } else if (result.ok) {
      context.stdout.write(
        `audit-build (${result.framework}): OK — 0 Truecanvas artifacts across ${result.inspectedManifests.length} manifest(s) and ${result.inspectedBundlesCount} bundle(s)\n`,
      );
    } else {
      for (const v of violations) {
        context.stderr.write(`${v.file}:1:1 [error] ${v.ruleId}: ${v.message}\n`);
      }
    }

    context.stderr.write(
      formatThreeLineFooter({
        errorCount: violations.length,
        warningCount: 0,
        checkedFileCount: result.totalInspectedFiles,
        primaryViolation: violations[0] ?? null,
        commandHint: buildAuditCommandHint(parsed, context.cwd),
      }),
    );

    return result.ok ? 0 : 1;
  },
};

export const companionCommands: CompanionCommand[] = [watchCommand, auditBuildCommand];

export function registerCommands(register: typeof registerCompanionCommand): void {
  for (const cmd of companionCommands) {
    register(cmd);
  }
}
