import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { NormalizedPolicy } from '../policy/index.js';
import type { ComplianceRegistry } from '../registry/index.js';

export interface CompanionCommandContext {
  cwd: string;
  policyPath: string;
  format?: 'human' | 'json';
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
    //   or  "Cannot find module '<name-or-absolute-path>' imported from <importer>"
    const m = /Cannot find (?:package|module) '([^']+)'(?: imported from (.+))?/.exec(message);
    if (!m) return false;
    const missing = m[1]!.replace(/\\/g, '/');
    if (missing === specifier || missing === COMPANION_PACKAGE_NAME) return true;
    // A package without an "exports" map reports a missing subpath by absolute path. Accept it
    // only when the missing path is exactly the probed target and the importer is not a file
    // inside the companion itself (which would mean an internal import of the companion broke).
    if (missing.endsWith(`/node_modules/${specifier}`)) {
      const importer = (m[2] ?? '').replace(/\\/g, '/');
      return !importer.includes(`/node_modules/${COMPANION_PACKAGE_NAME}/`);
    }
    return false;
  }

  if (code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
    // Node: "Package subpath './cli' is not defined by \"exports\" in <dir>/package.json ..."
    //   or  "No \"exports\" main defined in <dir>/package.json ..." (root not exported)
    const sub = /Package subpath '([^']+)' is not defined by "exports" in (.+?package\.json)/.exec(
      message,
    );
    const root = sub ? null : /No "exports" main defined in (.+?package\.json)/.exec(message);
    const subpath = sub ? sub[1]! : root ? '.' : null;
    const pkgJsonRaw = sub ? sub[2] : root ? root[1] : null;
    if (subpath === null || !pkgJsonRaw) return false;
    const pkgJson = pkgJsonRaw.replace(/\\/g, '/');
    if (!pkgJson.endsWith(`/node_modules/${COMPANION_PACKAGE_NAME}/package.json`)) return false;
    const expectedSubpath =
      specifier === COMPANION_PACKAGE_NAME ? '.' : `.${specifier.slice(COMPANION_PACKAGE_NAME.length)}`;
    return subpath === expectedSubpath;
  }
  return false;
}

/**
 * Resolves a companion candidate without loading it. Returns null when the candidate itself is
 * absent (package not installed, subpath not exported, or legacy subpath file missing); rethrows
 * any other resolution failure (e.g. an invalid package.json).
 */
export function resolveCompanionCandidate(specifier: string): string | null {
  const resolve = (import.meta as { resolve?: (s: string) => string }).resolve;
  if (typeof resolve !== 'function') return specifier;
  let url: string;
  try {
    url = resolve(specifier);
  } catch (err) {
    if (isMissingCompanionModuleError(err, specifier)) return null;
    throw err;
  }
  // Legacy (no "exports") resolution does not check that the target file exists.
  if (url.startsWith('file:') && !existsSync(fileURLToPath(url))) return null;
  return url;
}

export interface CompanionDiscoveryOptions {
  /** Returns the module URL to import, or null if the candidate is not installed. */
  resolveCandidate?: (specifier: string) => string | null;
  importModule?: (url: string) => Promise<unknown>;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return String(err);
  } catch {
    return 'Unknown error';
  }
}

export async function discoverCompanionCommands(
  options: CompanionDiscoveryOptions = {},
): Promise<CompanionCommand[]> {
  const resolveCandidate = options.resolveCandidate ?? resolveCompanionCandidate;
  const importModule = options.importModule ?? ((url: string) => import(url));
  for (const specifier of OPTIONAL_COMPANION_PACKAGES) {
    let mod: {
      registerCommands?: (register: typeof registerCompanionCommand) => void | Promise<void>;
      companionCommands?: CompanionCommand[];
    };
    let target: string | null;
    try {
      target = resolveCandidate(specifier);
    } catch (err) {
      throw new Error(
        `Failed to resolve installed companion package "${specifier}": ${errorMessage(err)}`,
      );
    }
    if (target === null) continue;
    try {
      mod = (await importModule(target)) as typeof mod;
    } catch (err) {
      // Fallback path (no import.meta.resolve): the import itself is the probe.
      if (target === specifier && isMissingCompanionModuleError(err, specifier)) {
        continue;
      }
      // The candidate resolved, so any failure while loading it is a broken companion.
      throw new Error(
        `Failed to load installed companion package "${specifier}": ${errorMessage(err)}`,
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
      try {
        await mod.registerCommands(stageRegister);
      } catch (err) {
        throw new Error(
          `Companion package "${specifier}" failed to register commands: ${errorMessage(err)}`,
        );
      }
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
