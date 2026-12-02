import path from 'node:path';
import type { ComplianceViolation } from '../eslint/index.js';
import { PACKAGE_VERSION } from '../package-info.js';
import {
  DEFAULT_POLICY_FILENAME,
  loadPolicyFile,
  PolicyValidationError,
  resolvePolicyPath,
} from '../policy/index.js';
import { syncRegistry } from '../registry/index.js';
import {
  discoverCompanionCommands,
  getCompanionCommand,
  listCompanionCommands,
} from './companion.js';
import { CheckMode, runComplianceCheck } from './runner.js';

export * from './companion.js';
export * from './runner.js';

export interface CliIo {
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
}

export interface FooterInput {
  errorCount: number;
  warningCount: number;
  checkedFileCount: number;
  primaryViolation: ComplianceViolation | null;
  commandHint: string;
}

export function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Formats the compact three-line stderr summary footer required for the Truecanvas Git panel
 * (which surfaces only the final three lines of stderr).
 */
export function formatThreeLineFooter(input: FooterInput): string {
  const errLabel = input.errorCount === 1 ? 'error' : 'errors';
  const warnLabel = input.warningCount === 1 ? 'warning' : 'warnings';
  const fileLabel = input.checkedFileCount === 1 ? 'file' : 'files';

  const line1 = `gravity-ui-lint: ${input.errorCount} ${errLabel} (${input.warningCount} ${warnLabel}) across ${input.checkedFileCount} ${fileLabel}`;
  const line2 = input.primaryViolation
    ? `Primary: ${input.primaryViolation.ruleId} at ${input.primaryViolation.file}:${input.primaryViolation.line}:${input.primaryViolation.column}`
    : 'Primary: none';
  const line3 = `Run: ${input.commandHint}`;

  return `${line1}\n${line2}\n${line3}\n`;
}

function formatHelp(): string {
  const companions = listCompanionCommands();
  const companionSection =
    companions.length > 0
      ? `\nCompanion Commands:\n${companions
          .map((c) => `  ${c.name.padEnd(16)} ${c.description}`)
          .join('\n')}\n`
      : '';

  return `gravity-ui-lint - Policy-driven Gravity UI compliance gate

Usage:
  gravity-ui-lint [check] [options]
  gravity-ui-lint sync-registry [options]

Commands:
  check            Run compliance checks against policy (default)
  sync-registry    Force rebuild of the policy-scoped package registry cache
${companionSection}
Options:
  --policy <path>  Path to JSON policy file (default: ${DEFAULT_POLICY_FILENAME})
  --staged         Check staged Git index snapshot (for pre-commit hooks)
  --changed        Check modified and untracked working-tree files (for agent hooks)
  --boundary-only         Run compliance boundary rules only (do not extend Gravity ESLint/Stylelint configs)
  --bundle-report <path>  Check bundler module-to-chunk JSON report for route-loaded entry points
  --format <fmt>          Output format: human | json (default: human)
  --cwd <dir>      Working directory override
  --no-typecheck   Skip tsc --noEmit type-checking
  --typecheck      Force tsc --noEmit type-checking
  -h, --help       Show this help message
  -v, --version    Show version
`;
}

interface ParsedArgs {
  command: string;
  restArgs: string[];
  policyPath?: string;
  mode: CheckMode;
  format: 'human' | 'json';
  cwd: string;
  cwdExplicit?: string;
  typecheck?: boolean;
  boundaryOnly: boolean;
  bundleReportPath?: string;
  help: boolean;
  version: boolean;
  parseError?: string;
}

function parseCliArgs(argv: string[], defaultCwd: string): ParsedArgs {
  let command = 'check';
  let idx = 0;

  if (argv[0] && !argv[0].startsWith('-')) {
    command = argv[0];
    idx = 1;
  }

  let policyPath: string | undefined;
  let mode: CheckMode = 'all';
  let format: 'human' | 'json' = 'human';
  let cwd = defaultCwd;
  let cwdExplicit: string | undefined;
  let typecheck: boolean | undefined;
  let boundaryOnly = false;
  let bundleReportPath: string | undefined;
  let help = false;
  let version = false;
  let parseError: string | undefined;
  const restArgs: string[] = [];

  for (; idx < argv.length; idx++) {
    const arg = argv[idx]!;
    if (arg === '--') {
      restArgs.push(...argv.slice(idx));
      break;
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '-v' || arg === '--version') {
      version = true;
    } else if (arg === '--staged') {
      mode = 'staged';
    } else if (arg === '--changed') {
      mode = 'changed';
    } else if (arg === '--boundary-only' && command === 'check') {
      boundaryOnly = true;
    } else if (arg === '--bundle-report' && command === 'check') {
      const next = argv[idx + 1];
      if (!next || next.startsWith('-')) {
        parseError = 'Missing value for "--bundle-report". Expected a path to a bundler JSON report.';
        break;
      }
      bundleReportPath = next;
      idx++;
    } else if (arg.startsWith('--bundle-report=') && command === 'check') {
      const val = arg.slice('--bundle-report='.length);
      if (!val) {
        parseError = 'Missing value for "--bundle-report=". Expected a path to a bundler JSON report.';
        break;
      }
      bundleReportPath = val;
    } else if (arg === '--no-typecheck') {
      typecheck = false;
    } else if (arg === '--typecheck') {
      typecheck = true;
    } else if (arg === '--policy') {
      const next = argv[idx + 1];
      if (!next || next.startsWith('-')) {
        parseError = 'Missing value for "--policy". Expected a path to a policy JSON file.';
        break;
      }
      policyPath = next;
      idx++;
    } else if (arg.startsWith('--policy=')) {
      const val = arg.slice('--policy='.length);
      if (!val) {
        parseError = 'Missing value for "--policy=". Expected a path to a policy JSON file.';
        break;
      }
      policyPath = val;
    } else if (arg === '--format') {
      const next = argv[idx + 1];
      if (next !== 'human' && next !== 'json') {
        parseError = `Invalid "--format" value "${String(next ?? '')}". Expected "human" or "json".`;
        break;
      }
      format = next;
      idx++;
    } else if (arg.startsWith('--format=')) {
      const val = arg.slice('--format='.length);
      if (val !== 'human' && val !== 'json') {
        parseError = `Invalid "--format" value "${val}". Expected "human" or "json".`;
        break;
      }
      format = val;
    } else if (arg === '--cwd') {
      const next = argv[idx + 1];
      if (!next || next.startsWith('-')) {
        parseError = 'Missing value for "--cwd". Expected a directory path.';
        break;
      }
      cwdExplicit = next;
      cwd = path.resolve(defaultCwd, next);
      idx++;
    } else if (arg.startsWith('--cwd=')) {
      const val = arg.slice('--cwd='.length);
      if (!val) {
        parseError = 'Missing value for "--cwd=". Expected a directory path.';
        break;
      }
      cwdExplicit = val;
      cwd = path.resolve(defaultCwd, val);
    } else {
      restArgs.push(arg);
    }
  }

  return {
    command,
    restArgs,
    policyPath,
    mode,
    format,
    cwd,
    cwdExplicit,
    typecheck,
    boundaryOnly,
    bundleReportPath,
    help,
    version,
    parseError,
  };
}

/** Normalizes any thrown/rejected value (including null or a string) into a message. */
function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (err === null || err === undefined) return `Unknown error (${String(err)})`;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

const BUILTIN_COMMANDS = new Set(['check', 'sync-registry']);

/** Builds a command that re-runs the operation that was actually invoked, with its gate flags. */
function buildReproduceCommandHint(parsed: ParsedArgs): string {
  const parts = ['npx', 'gravity-ui-lint', shellQuote(parsed.command)];
  const policyDisplay = parsed.policyPath ?? DEFAULT_POLICY_FILENAME;
  parts.push('--policy', shellQuote(policyDisplay));
  if (parsed.command === 'check') {
    if (parsed.mode === 'staged') parts.push('--staged');
    if (parsed.mode === 'changed') parts.push('--changed');
    if (parsed.boundaryOnly) parts.push('--boundary-only');
    if (parsed.bundleReportPath) parts.push('--bundle-report', shellQuote(parsed.bundleReportPath));
    if (parsed.typecheck === true) parts.push('--typecheck');
    if (parsed.typecheck === false) parts.push('--no-typecheck');
  }
  if (parsed.cwdExplicit) parts.push('--cwd', shellQuote(parsed.cwdExplicit));
  if (!BUILTIN_COMMANDS.has(parsed.command)) {
    for (const arg of parsed.restArgs) parts.push(shellQuote(arg));
  }
  return parts.join(' ');
}

export async function runCli(
  argv: string[],
  options: { cwd?: string; io?: CliIo; skipCompanionDiscovery?: boolean } = {},
): Promise<number> {
  const io: CliIo = options.io ?? { stdout: process.stdout, stderr: process.stderr };
  const defaultCwd = path.resolve(options.cwd ?? process.cwd());

  // Parse first so discovery failures can still honour --format json.
  const parsed = parseCliArgs(argv, defaultCwd);

  if (!options.skipCompanionDiscovery) {
    try {
      await discoverCompanionCommands();
    } catch (err) {
      const message = describeError(err);
      const violation: ComplianceViolation = {
        ruleId: 'gravity-compliance/companion-error',
        file: '<cli>',
        line: 1,
        column: 1,
        message,
        severity: 'error',
        replacement: null,
      };
      if (parsed.format === 'json') {
        io.stdout.write(
          JSON.stringify(
            {
              schemaVersion: '1.0.0',
              command: parsed.command,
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
      io.stderr.write(`${message}\n`);
      io.stderr.write(
        formatThreeLineFooter({
          errorCount: 1,
          warningCount: 0,
          checkedFileCount: 0,
          primaryViolation: violation,
          commandHint: 'npx gravity-ui-lint --help',
        }),
      );
      return 2;
    }
  }

  if (parsed.help) {
    if (!BUILTIN_COMMANDS.has(parsed.command)) {
      const companion = getCompanionCommand(parsed.command);
      if (companion) {
        io.stdout.write(companion.usage ?? formatHelp());
        return 0;
      }
    }
    io.stdout.write(formatHelp());
    return 0;
  }
  if (parsed.version) {
    io.stdout.write(`${PACKAGE_VERSION}\n`);
    return 0;
  }

  const policyDisplay = parsed.policyPath ?? DEFAULT_POLICY_FILENAME;
  const fullCmdHint = buildReproduceCommandHint(parsed);

  if (parsed.parseError) {
    const violation: ComplianceViolation = {
      ruleId: 'gravity-compliance/invalid-cli-args',
      file: policyDisplay,
      line: 1,
      column: 1,
      message: parsed.parseError,
      severity: 'error',
      replacement: null,
    };
    if (parsed.format === 'json') {
      io.stdout.write(
        JSON.stringify(
          {
            schemaVersion: '1.0.0',
            command: parsed.command,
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
    io.stderr.write(`${parsed.parseError}\n`);
    io.stderr.write(
      formatThreeLineFooter({
        errorCount: 1,
        warningCount: 0,
        checkedFileCount: 0,
        primaryViolation: violation,
        commandHint: 'npx gravity-ui-lint --help',
      }),
    );
    return 2;
  }

  // Reject unrecognized flags/positional arguments on built-in commands
  if (BUILTIN_COMMANDS.has(parsed.command) && parsed.restArgs.length > 0) {
    const msg = `Unrecognized argument(s) for "${parsed.command}": ${parsed.restArgs.join(' ')}. Run "gravity-ui-lint --help" for valid options.`;
    const violation: ComplianceViolation = {
      ruleId: 'gravity-compliance/invalid-cli-args',
      file: policyDisplay,
      line: 1,
      column: 1,
      message: msg,
      severity: 'error',
      replacement: null,
    };
    if (parsed.format === 'json') {
      io.stdout.write(
        JSON.stringify(
          {
            schemaVersion: '1.0.0',
            command: parsed.command,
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
    io.stderr.write(`${msg}\n`);
    io.stderr.write(
      formatThreeLineFooter({
        errorCount: 1,
        warningCount: 0,
        checkedFileCount: 0,
        primaryViolation: violation,
        commandHint: 'npx gravity-ui-lint --help',
      }),
    );
    return 2;
  }

  // Built-in: sync-registry
  if (parsed.command === 'sync-registry') {
    try {
      const resolvedPolicy = resolvePolicyPath(parsed.cwd, parsed.policyPath);
      const { policy } = loadPolicyFile(resolvedPolicy);
      const res = syncRegistry(parsed.cwd, policy);
      if (parsed.format === 'json') {
        io.stdout.write(
          JSON.stringify(
            {
              schemaVersion: '1.0.0',
              command: 'sync-registry',
              ok: true,
              cacheKey: res.cacheKey,
              cachePath: path.relative(parsed.cwd, res.cachePath).replace(/\\/g, '/'),
              gravityPackageCount: Object.keys(res.registry.gravityPackages).length,
              designSystemExportCount: res.registry.designSystem.exports.length,
            },
            null,
            2,
          ) + '\n',
        );
      } else {
        io.stdout.write(
          `Synced registry (${res.cacheKey}) -> ${path.relative(parsed.cwd, res.cachePath)}\n`,
        );
      }
      io.stderr.write(
        formatThreeLineFooter({
          errorCount: 0,
          warningCount: 0,
          checkedFileCount: 0,
          primaryViolation: null,
          commandHint: fullCmdHint,
        }),
      );
      return 0;
    } catch (err) {
      const message = describeError(err);
      const violation: ComplianceViolation = {
        ruleId:
          err instanceof PolicyValidationError
            ? 'gravity-compliance/invalid-policy'
            : 'gravity-compliance/registry-error',
        file: policyDisplay,
        line: 1,
        column: 1,
        message,
        severity: 'error',
        replacement: null,
      };
      if (parsed.format === 'json') {
        io.stdout.write(
          JSON.stringify(
            {
              schemaVersion: '1.0.0',
              command: 'sync-registry',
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
      io.stderr.write(`${message}\n`);
      io.stderr.write(
        formatThreeLineFooter({
          errorCount: 1,
          warningCount: 0,
          checkedFileCount: 0,
          primaryViolation: violation,
          commandHint: fullCmdHint,
        }),
      );
      return 2;
    }
  }

  // Companion command dispatch
  if (parsed.command !== 'check') {
    const companion = getCompanionCommand(parsed.command);
    if (!companion) {
      const msg = `Unknown command "${parsed.command}". Run "gravity-ui-lint --help" for available commands.`;
      io.stderr.write(`${msg}\n`);
      io.stderr.write(
        formatThreeLineFooter({
          errorCount: 1,
          warningCount: 0,
          checkedFileCount: 0,
          primaryViolation: {
            ruleId: 'gravity-compliance/unknown-command',
            file: policyDisplay,
            line: 1,
            column: 1,
            message: msg,
            severity: 'error',
            replacement: null,
          },
          commandHint: 'npx gravity-ui-lint --help',
        }),
      );
      return 2;
    }

    const resolvedPolicy = resolvePolicyPath(parsed.cwd, parsed.policyPath);
    try {
      return await companion.run(parsed.restArgs, {
        cwd: parsed.cwd,
        policyPath: resolvedPolicy,
        format: parsed.format,
        stdout: io.stdout,
        stderr: io.stderr,
      });
    } catch (err) {
      const message = describeError(err);
      const violation: ComplianceViolation = {
        ruleId: 'gravity-compliance/companion-error',
        file: policyDisplay,
        line: 1,
        column: 1,
        message,
        severity: 'error',
        replacement: null,
      };
      if (parsed.format === 'json') {
        io.stdout.write(
          JSON.stringify(
            {
              schemaVersion: '1.0.0',
              command: parsed.command,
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
      io.stderr.write(`${message}\n`);
      io.stderr.write(
        formatThreeLineFooter({
          errorCount: 1,
          warningCount: 0,
          checkedFileCount: 0,
          primaryViolation: violation,
          commandHint: fullCmdHint,
        }),
      );
      return 2;
    }
  }

  // Built-in: check
  try {
    const result = await runComplianceCheck({
      cwd: parsed.cwd,
      policyPath: parsed.policyPath,
      mode: parsed.mode,
      typecheck: parsed.typecheck,
      boundaryOnly: parsed.boundaryOnly,
      bundleReportPath: parsed.bundleReportPath,
    });

    if (parsed.format === 'json') {
      const payload = {
        schemaVersion: result.schemaVersion,
        command: result.command,
        ok: result.ok,
        policyPath: result.policyPath,
        checkedFileCount: result.checkedFileCount,
        errorCount: result.errorCount,
        warningCount: result.warningCount,
        violations: result.violations,
      };
      io.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    } else if (result.violations.length > 0) {
      for (const v of result.violations) {
        io.stderr.write(
          `${v.file}:${v.line}:${v.column} [${v.severity}] ${v.ruleId}: ${v.message}\n`,
        );
      }
    }

    const primary =
      result.violations.find((v) => v.severity === 'error') ?? result.violations[0] ?? null;

    io.stderr.write(
      formatThreeLineFooter({
        errorCount: result.errorCount,
        warningCount: result.warningCount,
        checkedFileCount: result.checkedFileCount,
        primaryViolation: primary,
        commandHint: fullCmdHint,
      }),
    );

    return result.ok ? 0 : 1;
  } catch (err) {
    const message = describeError(err);
    const ruleId =
      err instanceof PolicyValidationError
        ? 'gravity-compliance/invalid-policy'
        : 'gravity-compliance/runtime-error';
    const violation: ComplianceViolation = {
      ruleId,
      file: policyDisplay,
      line: 1,
      column: 1,
      message,
      severity: 'error',
      replacement: null,
    };

    if (parsed.format === 'json') {
      io.stdout.write(
        JSON.stringify(
          {
            schemaVersion: '1.0.0',
            command: 'check',
            ok: false,
            policyPath: policyDisplay,
            checkedFileCount: 0,
            errorCount: 1,
            warningCount: 0,
            violations: [violation],
          },
          null,
          2,
        ) + '\n',
      );
    }

    io.stderr.write(`${message}\n`);
    io.stderr.write(
      formatThreeLineFooter({
        errorCount: 1,
        warningCount: 0,
        checkedFileCount: 0,
        primaryViolation: violation,
        commandHint: fullCmdHint,
      }),
    );
    return 2;
  }
}
