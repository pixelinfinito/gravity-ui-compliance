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

const COMPANION_PACKAGE_NAME = '@pixelinfinito/gravity-ui-compliance-truecanvas';

const OPTIONAL_COMPANION_PACKAGES = [
  `${COMPANION_PACKAGE_NAME}/cli`,
  COMPANION_PACKAGE_NAME,
];

/**
 * Returns true only when the probed companion package/subpath itself is absent. Errors raised
 * while loading an installed companion (e.g. one of its own imports is missing) are NOT treated
 * as "not installed", even though Node mentions the companion's path in the message.
 */
export function isMissingCompanionModuleError(err: unknown, specifier: string): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const message = String((err as { message?: unknown }).message ?? '');

  if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
    // Node: "Cannot find package '<name>' imported from <importer>"
    //   or  "Cannot find module '<name>' imported from <importer>"
    const m = /Cannot find (?:package|module) '([^']+)'/.exec(message);
    if (!m) return false;
    const missing = m[1]!;
    return missing === specifier || missing === COMPANION_PACKAGE_NAME;
  }

  if (code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
    // Node: "Package subpath './cli' is not defined by \"exports\" in <dir>/package.json imported from <importer>"
    const m = /Package subpath '([^']+)' is not defined by "exports" in (.+?package\.json)/.exec(
      message,
    );
    if (!m) return false;
    const subpath = m[1]!;
    const pkgJson = m[2]!.replace(/\\/g, '/');
    if (!pkgJson.endsWith(`/node_modules/${COMPANION_PACKAGE_NAME}/package.json`)) return false;
    const expectedSubpath =
      specifier === COMPANION_PACKAGE_NAME ? '.' : `.${specifier.slice(COMPANION_PACKAGE_NAME.length)}`;
    return subpath === expectedSubpath;
  }
  return false;
}

export async function discoverCompanionCommands(): Promise<CompanionCommand[]> {
  for (const specifier of OPTIONAL_COMPANION_PACKAGES) {
    let mod: {
      registerCommands?: (register: typeof registerCompanionCommand) => void | Promise<void>;
      companionCommands?: CompanionCommand[];
    };
    try {
      mod = (await import(specifier)) as typeof mod;
    } catch (err) {
      if (isMissingCompanionModuleError(err, specifier)) {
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
      // Await async hooks so registration completes (or rejects) before staged commands commit.
      await mod.registerCommands(stageRegister);
    } else if (Array.isArray(mod.companionCommands)) {
      for (const cmd of mod.companionCommands) {
        stageRegister(cmd);
      }
    } else {
      // Importable entry without a supported command interface: try the next candidate.
      continue;
    }

    for (const cmd of staged) {
      registeredCompanions.set(cmd.name, cmd);
    }
    break;
  }
  return listCompanionCommands();
}
