import path from 'node:path';
import type { ComplianceViolation } from '../eslint/index.js';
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
  --format <fmt>   Output format: human | json (default: human)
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
  typecheck?: boolean;
  help: boolean;
  version: boolean;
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
  let typecheck: boolean | undefined;
  let help = false;
  let version = false;
  const restArgs: string[] = [];

  for (; idx < argv.length; idx++) {
    const arg = argv[idx]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '-v' || arg === '--version') {
      version = true;
    } else if (arg === '--staged') {
      mode = 'staged';
    } else if (arg === '--changed') {
      mode = 'changed';
    } else if (arg === '--no-typecheck') {
      typecheck = false;
    } else if (arg === '--typecheck') {
      typecheck = true;
    } else if (arg === '--policy' && argv[idx + 1]) {
      policyPath = argv[++idx]!;
    } else if (arg.startsWith('--policy=')) {
      policyPath = arg.slice('--policy='.length);
    } else if (arg === '--format' && argv[idx + 1]) {
      const val = argv[++idx]!;
      format = val === 'json' ? 'json' : 'human';
    } else if (arg.startsWith('--format=')) {
      const val = arg.slice('--format='.length);
      format = val === 'json' ? 'json' : 'human';
    } else if (arg === '--cwd' && argv[idx + 1]) {
      cwd = path.resolve(defaultCwd, argv[++idx]!);
    } else if (arg.startsWith('--cwd=')) {
      cwd = path.resolve(defaultCwd, arg.slice('--cwd='.length));
    } else {
      restArgs.push(arg);
    }
  }

  return { command, restArgs, policyPath, mode, format, cwd, typecheck, help, version };
}

export async function runCli(
  argv: string[],
  options: { cwd?: string; io?: CliIo; skipCompanionDiscovery?: boolean } = {},
): Promise<number> {
  const io: CliIo = options.io ?? { stdout: process.stdout, stderr: process.stderr };
  const defaultCwd = path.resolve(options.cwd ?? process.cwd());

  if (!options.skipCompanionDiscovery) {
    await discoverCompanionCommands();
  }

  const parsed = parseCliArgs(argv, defaultCwd);

  if (parsed.help) {
    io.stdout.write(formatHelp());
    return 0;
  }
  if (parsed.version) {
    io.stdout.write('0.1.0\n');
    return 0;
  }

  const policyDisplay = parsed.policyPath ?? DEFAULT_POLICY_FILENAME;
  const fullCmdHint = `npx gravity-ui-lint check --policy ${policyDisplay}`;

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
      const message = (err as Error).message;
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
    return companion.run(parsed.restArgs, {
      cwd: parsed.cwd,
      policyPath: resolvedPolicy,
      stdout: io.stdout,
      stderr: io.stderr,
    });
  }

  // Built-in: check
  try {
    const result = await runComplianceCheck({
      cwd: parsed.cwd,
      policyPath: parsed.policyPath,
      mode: parsed.mode,
      typecheck: parsed.typecheck,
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
    const message = (err as Error).message;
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
