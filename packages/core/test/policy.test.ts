import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateIntrinsicSelector,
  loadPolicyFile,
  parseIntrinsicSelector,
  PolicyValidationError,
  validatePolicy,
} from '../src/policy/index.js';

function makeValidPolicy(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    designSystem: {
      package: '@example/ui',
      path: 'packages/ui',
    },
    gravityAllowlist: {
      '@gravity-ui/uikit': '7.51.1',
    },
    sources: {
      include: ['apps/**/*.{ts,tsx,css}', 'canvas/**/*.canvas.tsx'],
      exclude: ['**/*.test.ts'],
    },
    forbiddenIntrinsicElements: [
      { selector: 'button', replacement: 'Button' },
      { selector: 'input:not([type=hidden])', replacement: 'TextInput' },
      { selector: 'a[href]', replacement: 'Link' },
    ],
    forbiddenIntrinsicProps: ['role', 'tabIndex', 'contentEditable', 'on*'],
    forbiddenClassPrefixes: ['.g-'],
    allowedThemeRoots: ['.g-root_theme_dark', '.g-root_theme_light'],
    forbiddenColorLiterals: ['hex', 'rgb', 'rgba', 'hsl', 'hsla', 'named'],
    restrictedEntryPoints: [
      {
        entryPoint: '@example/ui/admin',
        allowedApps: ['apps/admin/**'],
        deniedApps: ['apps/web/**'],
      },
    ],
    deniedLibraries: [{ package: '@mui/material', reason: 'Use @example/ui instead.' }],
    accessibilityException: {
      path: 'packages/ui/src/SkipLink.tsx',
      allowedIntrinsicElements: ['a'],
      allowedIntrinsicProps: ['tabIndex'],
    },
    truecanvas: {
      enabled: true,
      canvasGlobs: ['canvas/**/*.canvas.tsx'],
      routeDir: 'apps/web/app/truecanvas',
    },
    ...overrides,
  };
}

describe('policy-file validator', () => {
  it('validates and normalizes a complete neutral wrapper-mode policy', () => {
    const policy = validatePolicy(makeValidPolicy());
    expect(policy.schemaVersion).toBe(1);
    expect(policy.designSystem).toEqual({
      package: '@example/ui',
      path: 'packages/ui',
      entryPoints: [],
      enforceIntrinsicProps: false,
    });
    expect(policy.forbiddenClassPrefixes).toEqual(['g-']);
    expect(policy.allowedThemeRoots).toEqual(['g-root_theme_dark', 'g-root_theme_light']);
    expect(policy.forbiddenIntrinsicElements[1]?.selector).toEqual({
      raw: 'input:not([type=hidden])',
      tag: 'input',
      condition: { kind: 'not-attr-equals', attr: 'type', value: 'hidden' },
    });
    expect(policy.accessibilityException?.path).toBe('packages/ui/src/SkipLink.tsx');
  });

  it('rejects missing or unsupported schemaVersion', () => {
    const missing = makeValidPolicy();
    delete missing.schemaVersion;
    expect(() => validatePolicy(missing)).toThrowError(PolicyValidationError);
    try {
      validatePolicy(missing);
    } catch (err) {
      expect((err as PolicyValidationError).issues[0]?.code).toBe('MISSING_SCHEMA_VERSION');
    }

    expect(() => validatePolicy(makeValidPolicy({ schemaVersion: 2 }))).toThrowError(
      /Unsupported policy schemaVersion/,
    );
  });

  it('fails closed on unknown top-level and nested fields', () => {
    expect(() => validatePolicy(makeValidPolicy({ unknownTopLevel: true }))).toThrowError(
      /Unknown policy field "unknownTopLevel"/,
    );
    expect(() =>
      validatePolicy(
        makeValidPolicy({
          designSystem: { package: '@example/ui', path: 'packages/ui', extra: 1 },
        }),
      ),
    ).toThrowError(/Unknown policy field "designSystem\.extra"/);
  });

  it('fails closed on unpinned Gravity versions or non-Gravity allowlist keys', () => {
    expect(() =>
      validatePolicy(
        makeValidPolicy({
          gravityAllowlist: { '@gravity-ui/uikit': '^7.51.1' },
        }),
      ),
    ).toThrowError(/exact pinned SemVer/);

    expect(() =>
      validatePolicy(
        makeValidPolicy({
          gravityAllowlist: { 'react': '19.1.0' },
        }),
      ),
    ).toThrowError(/must be a valid "@gravity-ui\/\*"/);
  });

  it('fails closed on unsupported intrinsic selectors', () => {
    expect(parseIntrinsicSelector('div:has(> button)')).toBeNull();
    expect(parseIntrinsicSelector('div > button')).toBeNull();
    expect(parseIntrinsicSelector('input[type^=text]')).toBeNull();
    expect(() =>
      validatePolicy(
        makeValidPolicy({
          forbiddenIntrinsicElements: ['div:has(> button)'],
        }),
      ),
    ).toThrowError(/Unsupported intrinsic selector "div:has\(> button\)"/);
  });

  it('fails closed when accessibilityException.path uses a glob wildcard', () => {
    expect(() =>
      validatePolicy(
        makeValidPolicy({
          accessibilityException: { path: 'packages/ui/src/*.tsx' },
        }),
      ),
    ).toThrowError(/glob wildcards are not permitted/);
  });

  it('fails closed when truecanvas is enabled but canvas globs are omitted or excluded', () => {
    expect(() =>
      validatePolicy(
        makeValidPolicy({
          sources: { include: ['apps/**/*.{ts,tsx}'] },
        }),
      ),
    ).toThrowError(/cover all canvas files/);

    expect(() =>
      validatePolicy(
        makeValidPolicy({
          sources: {
            include: ['apps/**/*.{ts,tsx}', 'canvas/**/*.canvas.tsx'],
            exclude: ['canvas/**'],
          },
        }),
      ),
    ).toThrowError(/exclude non-routeDir canvas files/);
  });

  it('evaluates intrinsic selectors and fails closed on opaque spreads or dynamic attributes', () => {
    const inputNotHidden = parseIntrinsicSelector('input:not([type=hidden])')!;
    expect(
      evaluateIntrinsicSelector(inputNotHidden, 'input', false, () => ({
        status: 'present-static',
        value: 'hidden',
      })),
    ).toEqual({ matched: false, unanalysable: false });
    expect(
      evaluateIntrinsicSelector(inputNotHidden, 'input', false, () => ({
        status: 'present-static',
        value: 'text',
      })),
    ).toEqual({ matched: true, unanalysable: false });
    expect(
      evaluateIntrinsicSelector(inputNotHidden, 'input', true, () => ({
        status: 'present-static',
        value: 'hidden',
      })).unanalysable,
    ).toBe(true);
    expect(
      evaluateIntrinsicSelector(inputNotHidden, 'input', false, () => ({
        status: 'unanalysable',
      })).unanalysable,
    ).toBe(true);
  });

  it('loads and hashes a policy file from disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-policy-'));
    const file = path.join(tmpDir, 'policy.json');
    fs.writeFileSync(file, JSON.stringify(makeValidPolicy(), null, 2));
    try {
      const loaded = loadPolicyFile(file);
      expect(loaded.policy.schemaVersion).toBe(1);
      expect(loaded.policyHash).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
