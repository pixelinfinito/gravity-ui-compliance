import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const PINNED_TRUECANVAS_VERSION = '0.7.2' as const;
export const TRUECANVAS_VERSION_MISMATCH_RULE_ID =
  'gravity-compliance/truecanvas-version-mismatch' as const;

export type TruecanvasVersionStatus = 'match' | 'mismatch' | 'missing' | 'unreadable';

export interface TruecanvasVersionCheckResult {
  ok: boolean;
  status: TruecanvasVersionStatus;
  expectedVersion: string;
  installedVersion: string | null;
  packageJsonPath: string | null;
  message: string;
}

export class TruecanvasVersionMismatchError extends Error {
  public readonly ruleId = TRUECANVAS_VERSION_MISMATCH_RULE_ID;
  public readonly result: TruecanvasVersionCheckResult;

  constructor(result: TruecanvasVersionCheckResult) {
    super(result.message);
    this.name = 'TruecanvasVersionMismatchError';
    this.result = result;
  }
}

export function resolveInstalledTruecanvasPackageJson(cwd: string): string | null {
  const absCwd = path.resolve(cwd);

  // 1. Walk up ancestor node_modules from cwd (fast, works even without package.json in cwd)
  let current = absCwd;
  while (true) {
    const candidate = path.join(current, 'node_modules', 'truecanvas', 'package.json');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  // 2. Fallback to Node module resolution anchored at cwd (supports PnP / custom NODE_PATH)
  try {
    const req = createRequire(path.join(absCwd, 'package.json'));
    const resolved = req.resolve('truecanvas/package.json');
    if (fs.existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // Not resolvable from cwd
  }

  return null;
}

export function checkTruecanvasVersion(options: {
  cwd: string;
  expectedVersion?: string;
}): TruecanvasVersionCheckResult {
  const expectedVersion = options.expectedVersion ?? PINNED_TRUECANVAS_VERSION;
  const packageJsonPath = resolveInstalledTruecanvasPackageJson(options.cwd);

  if (!packageJsonPath) {
    return {
      ok: false,
      status: 'missing',
      expectedVersion,
      installedVersion: null,
      packageJsonPath: null,
      message:
        `Truecanvas version check failed: could not resolve installed "truecanvas" from "${path.resolve(options.cwd)}". ` +
        `@pixelinfinito/gravity-ui-compliance-truecanvas requires exact peer "truecanvas@${expectedVersion}". ` +
        `Install it with: npm install --save-dev --save-exact truecanvas@${expectedVersion}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      status: 'unreadable',
      expectedVersion,
      installedVersion: null,
      packageJsonPath,
      message:
        `Truecanvas version check failed: could not parse "${packageJsonPath}" (${err instanceof Error ? err.message : String(err)}). ` +
        `Expected exact peer "truecanvas@${expectedVersion}".`,
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 'unreadable',
      expectedVersion,
      installedVersion: null,
      packageJsonPath,
      message:
        `Truecanvas version check failed: "${packageJsonPath}" did not contain a valid JSON object. ` +
        `Expected exact peer "truecanvas@${expectedVersion}".`,
    };
  }

  const nameField = (parsed as { name?: unknown }).name;
  if (nameField !== 'truecanvas') {
    let formattedName: string;
    try {
      formattedName = JSON.stringify(nameField) ?? typeof nameField;
    } catch {
      formattedName = `[${typeof nameField}]`;
    }
    return {
      ok: false,
      status: 'mismatch',
      expectedVersion,
      installedVersion: null,
      packageJsonPath,
      message:
        `Truecanvas version check failed: resolved "${packageJsonPath}" declares package name ${formattedName} instead of "truecanvas". ` +
        `@pixelinfinito/gravity-ui-compliance-truecanvas requires the genuine "truecanvas@${expectedVersion}" package.`,
    };
  }

  const versionField = (parsed as { version?: unknown }).version;

  if (typeof versionField !== 'string' || versionField.trim().length === 0) {
    return {
      ok: false,
      status: 'unreadable',
      expectedVersion,
      installedVersion: null,
      packageJsonPath,
      message:
        `Truecanvas version check failed: "${packageJsonPath}" does not declare a valid string "version" field. ` +
        `Expected exact peer "truecanvas@${expectedVersion}".`,
    };
  }

  const installedVersion = versionField.trim();
  if (installedVersion !== expectedVersion) {
    return {
      ok: false,
      status: 'mismatch',
      expectedVersion,
      installedVersion,
      packageJsonPath,
      message:
        `Truecanvas version mismatch: resolved "truecanvas@${installedVersion}" at "${packageJsonPath}", ` +
        `but @pixelinfinito/gravity-ui-compliance-truecanvas requires exact peer "truecanvas@${expectedVersion}". ` +
        `Pin the exact supported version with: npm install --save-dev --save-exact truecanvas@${expectedVersion}`,
    };
  }

  return {
    ok: true,
    status: 'match',
    expectedVersion,
    installedVersion,
    packageJsonPath,
    message: `Resolved supported truecanvas@${installedVersion}.`,
  };
}

export function assertPinnedTruecanvasVersion(options: {
  cwd: string;
  expectedVersion?: string;
}): TruecanvasVersionCheckResult {
  const result = checkTruecanvasVersion(options);
  if (!result.ok) {
    throw new TruecanvasVersionMismatchError(result);
  }
  return result;
}
