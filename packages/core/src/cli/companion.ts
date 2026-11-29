import type { NormalizedPolicy } from '../policy/index.js';
import type { ComplianceRegistry } from '../registry/index.js';

export interface CompanionCommandContext {
  cwd: string;
  policyPath: string;
  policy?: NormalizedPolicy;
  registry?: ComplianceRegistry;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
}

export interface CompanionCommand {
  name: string;
  description: string;
  usage?: string;
  run: (args: string[], context: CompanionCommandContext) => Promise<number> | number;
}

const RESERVED_BUILTIN_COMMANDS = new Set(['check', 'sync-registry']);
const registeredCompanions = new Map<string, CompanionCommand>();

function validateCompanionCommand(command: CompanionCommand): void {
  if (!command.name || !/^[a-z][a-z0-9-]*$/.test(command.name)) {
    throw new Error(`Invalid companion command name: "${command.name}"`);
  }
  if (RESERVED_BUILTIN_COMMANDS.has(command.name)) {
    throw new Error(
      `Companion command name "${command.name}" conflicts with a reserved built-in command.`,
    );
  }
}

export function registerCompanionCommand(command: CompanionCommand): void {
  validateCompanionCommand(command);
  registeredCompanions.set(command.name, command);
}

export function unregisterCompanionCommand(name: string): boolean {
  return registeredCompanions.delete(name);
}

export function clearCompanionCommands(): void {
  registeredCompanions.clear();
}

export function listCompanionCommands(): CompanionCommand[] {
  return [...registeredCompanions.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function getCompanionCommand(name: string): CompanionCommand | undefined {
  return registeredCompanions.get(name);
}

const OPTIONAL_COMPANION_PACKAGES = [
  '@pixelinfinito/gravity-ui-compliance-truecanvas/cli',
  '@pixelinfinito/gravity-ui-compliance-truecanvas',
];

function isMissingOptionalModuleError(err: unknown, specifier: string): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const message = String((err as { message?: unknown }).message ?? '');
  if (
    code === 'ERR_MODULE_NOT_FOUND' ||
    code === 'MODULE_NOT_FOUND' ||
    code === 'ERR_PACKAGE_PATH_NOT_EXPORTED'
  ) {
    // Only ignore when the missing package/subpath is the probed companion specifier itself,
    // NOT a broken internal import inside an installed companion package.
    return message.includes(specifier) || message.includes('@pixelinfinito/gravity-ui-compliance-truecanvas');
  }
  return false;
}

export async function discoverCompanionCommands(): Promise<CompanionCommand[]> {
  for (const specifier of OPTIONAL_COMPANION_PACKAGES) {
    let mod: {
      registerCommands?: (register: typeof registerCompanionCommand) => void;
      companionCommands?: CompanionCommand[];
    };
    try {
      mod = (await import(specifier)) as typeof mod;
    } catch (err) {
      if (isMissingOptionalModuleError(err, specifier)) {
        continue;
      }
      throw new Error(
        `Failed to load installed companion package "${specifier}": ${(err as Error).message}`,
      );
    }

    // Stage registrations and commit atomically only after the companion hook succeeds
    const staged: CompanionCommand[] = [];
    const stageRegister = (cmd: CompanionCommand): void => {
      validateCompanionCommand(cmd);
      staged.push(cmd);
    };

    if (typeof mod.registerCommands === 'function') {
      mod.registerCommands(stageRegister);
    } else if (Array.isArray(mod.companionCommands)) {
      for (const cmd of mod.companionCommands) {
        stageRegister(cmd);
      }
    }

    for (const cmd of staged) {
      registeredCompanions.set(cmd.name, cmd);
    }
    break;
  }
  return listCompanionCommands();
}
