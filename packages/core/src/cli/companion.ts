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

const registeredCompanions = new Map<string, CompanionCommand>();

export function registerCompanionCommand(command: CompanionCommand): void {
  if (!command.name || !/^[a-z][a-z0-9-]*$/.test(command.name)) {
    throw new Error(`Invalid companion command name: "${command.name}"`);
  }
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

export async function discoverCompanionCommands(): Promise<CompanionCommand[]> {
  for (const specifier of OPTIONAL_COMPANION_PACKAGES) {
    try {
      const mod = (await import(specifier)) as {
        registerCommands?: (register: typeof registerCompanionCommand) => void;
        companionCommands?: CompanionCommand[];
      };
      if (typeof mod.registerCommands === 'function') {
        mod.registerCommands(registerCompanionCommand);
        break;
      }
      if (Array.isArray(mod.companionCommands)) {
        for (const cmd of mod.companionCommands) {
          registerCompanionCommand(cmd);
        }
        break;
      }
    } catch {
      // Companion package is optional; ignore when not installed
    }
  }
  return listCompanionCommands();
}
