import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PolicyValidationError, validatePolicy } from '../src/policy/index.js';
import { extractPackageCssMetadata, walkFilesSorted } from '../src/registry/css-extractor.js';
import { computeDesignSystemHash, computeInstalledStateHash } from '../src/registry/index.js';

function policyInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    designSystem: { package: '@example/ui', path: 'packages/ui' },
    gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
    sources: { include: ['apps/**/*.tsx', 'canvas/**/*.canvas.tsx'] },
    forbiddenIntrinsicElements: [],
    forbiddenIntrinsicProps: [],
    forbiddenClassPrefixes: [],
    forbiddenColorLiterals: [],
    truecanvas: {
      enabled: true,
      canvasGlobs: ['canvas/**/*.canvas.tsx'],
      routeDir: 'apps/web/app/truecanvas',
    },
    ...overrides,
  };
}

function issueCodes(input: Record<string, unknown>): string[] {
  try {
    validatePolicy(input);
    return [];
  } catch (err) {
    if (err instanceof PolicyValidationError) return err.issues.map((i) => i.code);
    throw err;
  }
}

const createdTmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-r2b-'));
  createdTmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of createdTmpDirs.splice(0)) {
    try {
      fs.chmodSync(dir, 0o755);
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

describe('rio round 2b: policy canvas coverage', () => {
  it('b3444b50: does not rewrite literal braces like {canvas} into the canvas directory', () => {
    expect(
      issueCodes(policyInput({ sources: { include: ['apps/**/*.tsx', '{canvas}/**/*.canvas.tsx'] } })),
    ).toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
    // Real comma alternation is still expanded and accepted
    expect(
      issueCodes(policyInput({ sources: { include: ['{apps,canvas}/**/*.tsx'] } })),
    ).not.toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
  });

  it('10d23e19: bounds brace expansion instead of materialising the Cartesian product', () => {
    // 8 binary groups = 256 alternatives, over the 64-result budget but cheap to materialise
    // even if the budget regressed, so a regression fails the assertions rather than the worker.
    const exploding = `${'{a,b}/'.repeat(8)}**/*.tsx`;
    const codes = issueCodes(
      policyInput({
        sources: { include: ['canvas/**/*.canvas.tsx', exploding], exclude: [exploding] },
      }),
    );
    // Unprovable exclude fails closed; the plain include still covers the canvas glob
    expect(codes).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
    expect(codes).not.toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
  });

  it('6ca10628: skips the coverage requirement for canvas globs confined to routeDir', () => {
    expect(
      issueCodes(
        policyInput({
          sources: { include: ['src/**/*.tsx'] },
          truecanvas: {
            enabled: true,
            routeDir: 'generated',
            canvasGlobs: ['generated/**/*.canvas.tsx', 'src/**/*.canvas.tsx'],
          },
        }),
      ),
    ).toEqual([]);
  });
});

describe('rio round 2b: css extractor', () => {
  it('26b8813b: an escaped quote in a selector does not start a string', () => {
    const dir = tmpDir();
    write(
      path.join(dir, 'styles.css'),
      '.a\\"b { --g-text-example: 1; }\n.c { --g-color-text-primary: red; }\n',
    );
    const meta = extractPackageCssMetadata(dir);
    expect(meta.declaredCssVariables).toEqual(
      expect.arrayContaining(['--g-text-example', '--g-color-text-primary']),
    );
  });

  it('14b48255: a filled non-throwing sample stops before enumerating later siblings', () => {
    const dir = tmpDir();
    write(path.join(dir, 'a', 'one.css'), '');
    write(path.join(dir, 'a', 'two.css'), '');
    write(path.join(dir, 'b', 'three.css'), '');
    const laterSibling = path.join(dir, 'b');
    // Independent of host permissions (e.g. running as root): observe enumeration directly.
    const readdirSpy = vi.spyOn(fs, 'readdirSync');
    const files = walkFilesSorted(dir, (f) => f.endsWith('.css'), { maxFiles: 2 });
    expect(files).toHaveLength(2);
    const enumerated = readdirSpy.mock.calls.map((call) => path.resolve(String(call[0])));
    expect(enumerated).toContain(path.resolve(dir, 'a'));
    expect(enumerated).not.toContain(path.resolve(laterSibling));
  });
});

describe('rio round 2b: registry cache inputs', () => {
  it('2aa24525: design-system hash covers .jsx entry files', () => {
    const root = tmpDir();
    write(
      path.join(root, 'packages/ui/package.json'),
      JSON.stringify({ name: '@example/ui', main: 'dist/index.jsx' }),
    );
    write(path.join(root, 'packages/ui/dist/index.jsx'), 'export const A = 1;\n');
    const before = computeDesignSystemHash(root, 'packages/ui');
    write(path.join(root, 'packages/ui/dist/index.jsx'), 'export const A = 1; export const B = 2;\n');
    expect(computeDesignSystemHash(root, 'packages/ui')).not.toBe(before);
  });

  it('cf2ccfb0: installed-state hash is independent of the checkout location', () => {
    const policy = validatePolicy(policyInput());
    const make = (): string => {
      const root = tmpDir();
      write(
        path.join(root, 'node_modules/@gravity-ui/uikit/package.json'),
        JSON.stringify({ name: '@gravity-ui/uikit', version: '7.51.1' }),
      );
      fs.mkdirSync(path.join(root, 'packages/ui'), { recursive: true });
      return root;
    };
    expect(computeInstalledStateHash(make(), policy)).toBe(computeInstalledStateHash(make(), policy));
  });
});
