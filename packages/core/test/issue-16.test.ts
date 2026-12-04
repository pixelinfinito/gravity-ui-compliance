import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { ESLint } from 'eslint';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli/index.js';
import createEslintConfig from '../src/eslint/index.js';
import {
  hashPolicy,
  POLICY_JSON_SCHEMA,
  PolicyValidationError,
  validatePolicy,
} from '../src/policy/index.js';

const require = createRequire(import.meta.url);
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makePolicy(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
      include: ['apps/**'],
      exclude: ['**/*.test.*', '**/*.spec.*', '**/node_modules/**'],
    },
    forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
    forbiddenIntrinsicProps: ['on*'],
    forbiddenClassPrefixes: ['.g-'],
    forbiddenColorLiterals: ['hex'],
    truecanvas: {
      enabled: true,
      canvasGlobs: ['apps/demo/canvas/start.canvas.tsx'],
      routeDir: 'apps/demo/.truecanvas',
    },
    ...overrides,
  };
}

function getIssues(input: Record<string, unknown>) {
  try {
    validatePolicy(input);
    return [];
  } catch (err) {
    if (err instanceof PolicyValidationError) {
      return err.issues;
    }
    throw err;
  }
}

function issueCodes(input: Record<string, unknown>): string[] {
  return getIssues(input).map((i) => i.code);
}

function compilePublishedSchema(): (data: unknown) => boolean {
  const eslintPkgDir = path.dirname(require.resolve('eslint/package.json'));
  const ajvPath = require.resolve('ajv', { paths: [eslintPkgDir] });
  const AjvCtor = require(ajvPath) as new (opts: Record<string, unknown>) => {
    compile: (schema: Record<string, unknown>) => (data: unknown) => boolean;
  };
  const ajv = new AjvCtor({ allErrors: true, strict: false });
  const { $schema: _ignored, ...schema } = POLICY_JSON_SCHEMA as Record<string, unknown>;
  return ajv.compile(schema);
}

function createFixtureProject(
  policyObj: Record<string, unknown>,
  files: Record<string, string>,
): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-issue16-'));
  tmpDirs.push(root);

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'issue16-fixture',
        private: true,
        dependencies: {
          '@gravity-ui/uikit': '7.51.1',
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({ name: 'issue16-fixture', lockfileVersion: 3 }, null, 2),
  );

  const uikitDir = path.join(root, 'node_modules', '@gravity-ui', 'uikit');
  fs.mkdirSync(path.join(uikitDir, 'build', 'esm'), { recursive: true });
  fs.mkdirSync(path.join(uikitDir, 'styles'), { recursive: true });
  fs.writeFileSync(
    path.join(uikitDir, 'package.json'),
    JSON.stringify({
      name: '@gravity-ui/uikit',
      version: '7.51.1',
      exports: { '.': './build/esm/index.js', './styles/styles.css': './styles/styles.css' },
    }),
  );
  fs.writeFileSync(path.join(uikitDir, 'build', 'esm', 'index.d.ts'), 'export const Button: any;\n');
  fs.writeFileSync(
    path.join(uikitDir, 'styles', 'styles.css'),
    ':root { --g-color-text-primary: #111; }\n.g-button { color: var(--g-color-text-primary); }\n',
  );

  const uiDir = path.join(root, 'packages', 'ui');
  fs.mkdirSync(path.join(uiDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(uiDir, 'package.json'),
    JSON.stringify({ name: '@example/ui', version: '1.0.0', main: './src/index.ts' }),
  );
  fs.writeFileSync(
    path.join(uiDir, 'src', 'index.ts'),
    "export { Button } from '@gravity-ui/uikit';\n",
  );

  fs.writeFileSync(
    path.join(root, 'gravity-ui-compliance.policy.json'),
    JSON.stringify(policyObj, null, 2),
  );

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }

  return root;
}

function createBufferIo() {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on('data', (c) => stdoutChunks.push(c.toString('utf8')));
  stderr.on('data', (c) => stderrChunks.push(c.toString('utf8')));
  return {
    io: { stdout, stderr },
    getStdout: () => stdoutChunks.join(''),
    getStderr: () => stderrChunks.join(''),
  };
}

describe('Issue #16: literal canvas path matching against sources.exclude', () => {
  it('accepts a literal canvas path next to non-matching test and node_modules excludes', () => {
    const policy = validatePolicy(makePolicy());
    expect(policy.truecanvas).toEqual({
      enabled: true,
      canvasGlobs: ['apps/demo/canvas/start.canvas.tsx'],
      routeDir: 'apps/demo/.truecanvas',
    });
  });

  it('accepts brace-alternated literal canvas paths and brace-alternated excludes when none match', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: {
            include: ['apps/**'],
            exclude: ['**/*.{test,spec}.*', '**/node_modules/**', '**/dist', '**/dist/', '*.test.tsx'],
          },
          truecanvas: {
            enabled: true,
            canvasGlobs: [
              './apps/demo/canvas/start.canvas.tsx',
              'apps/demo/canvas/{home,settings}.canvas.tsx',
            ],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toEqual([]);
  });

  it('still refuses a literal canvas path when an exclude directly matches it', () => {
    const matchingExcludes = [
      'apps/demo/canvas/start.canvas.tsx',
      './apps/demo/canvas/start.canvas.tsx',
      '/apps/demo/canvas/start.canvas.tsx',
      'apps/demo/canvas/*.tsx',
      'apps/demo/canvas/**',
      '**/*.canvas.tsx',
      'apps/demo/canvas/start.canvas.ts?',
      'apps/demo/canvas/[!x]tart.canvas.tsx',
      'apps//demo/canvas/start.canvas.tsx',
      'apps/demo/canvas/start\\.canvas\\.tsx',
      'apps\\demo\\canvas\\start.canvas.tsx',
      '**/*.{test,canvas}.*',
      'apps/demo/canvas/!(other).canvas.tsx',
    ];

    for (const ex of matchingExcludes) {
      expect(
        issueCodes(
          makePolicy({
            sources: { include: ['apps/**'], exclude: [ex] },
          }),
        ),
        `expected exclude "${ex}" to be refused`,
      ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
    }

    // Matching a test-named literal canvas path or node_modules literal canvas path
    expect(
      issueCodes(
        makePolicy({
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/start.test.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    expect(
      issueCodes(
        makePolicy({
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/node_modules/start.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // One matching literal alternative inside brace alternation is refused
    expect(
      issueCodes(
        makePolicy({
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/{start,x.test}.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('refuses a literal canvas path when an exclude matches any ancestor directory (ESLint global ignores)', () => {
    const ancestorExcludes = [
      'apps/demo/canvas',
      'apps/demo/canvas/',
      'apps/demo',
      'apps/demo/',
      'apps',
      'apps/',
      '**/canvas',
      '**/canvas/',
      'apps/*/canvas',
      'apps/*/canvas/',
      'apps/demo/*',
      '*',
    ];

    for (const ex of ancestorExcludes) {
      expect(
        issueCodes(
          makePolicy({
            sources: { include: ['apps/**'], exclude: [ex] },
          }),
        ),
        `expected ancestor exclude "${ex}" to be refused`,
      ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
    }

    // Ancestor directory matching **/*.test.* or **/.*
    expect(
      issueCodes(
        makePolicy({
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/foo.test.bar/canvas/start.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/.*'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/.canvas/start.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('fails closed on negated, range-brace, exploding-brace, or traversal patterns for literal canvas paths', () => {
    for (const ex of [
      '!docs/**',
      '!(docs)/**',
      'apps/demo/canvas/start.canvas.ts{x..z}',
      `${'{a,b}/'.repeat(8)}**/*.tsx`,
      'apps/other/../demo/canvas/start.canvas.tsx',
    ]) {
      expect(
        issueCodes(
          makePolicy({
            sources: { include: ['apps/**'], exclude: [ex] },
          }),
        ),
        `expected unanalysable/negated exclude "${ex}" to fail closed`,
      ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
    }

    // Traversal inside canvasGlob escaping routeDir must NOT be skipped as inside routeDir
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/*.test.*'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/.truecanvas/../canvas/start.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('preserves the conservative check for wildcard canvas globs without acknowledgement', () => {
    for (const canvasGlob of ['apps/demo/canvas/**/*.canvas.tsx', 'apps/demo/canvas/*.canvas.tsx']) {
      const issues = getIssues(
        makePolicy({
          truecanvas: {
            enabled: true,
            canvasGlobs: [canvasGlob],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      );
      const excludedIssues = issues.filter((i) => i.code === 'TRUECANVAS_EXCLUDED_CANVAS_GLOB');
      expect(excludedIssues).toHaveLength(3);
    }
  });
});

describe('Issue #16: truecanvas.acknowledgedExcludes for wildcard canvas globs', () => {
  it('accepts acknowledged partial intersections with string and object entries', () => {
    const policy = validatePolicy(
      makePolicy({
        truecanvas: {
          enabled: true,
          canvasGlobs: ['apps/demo/canvas/**/*.canvas.tsx'],
          routeDir: 'apps/demo/.truecanvas',
          acknowledgedExcludes: [
            {
              pattern: '**/*.test.*',
              reason: 'Separate CI check rejects test-named files in the canvas directory.',
            },
            '**/*.spec.*',
            { pattern: '**/node_modules/**' },
          ],
        },
      }),
    );

    expect(policy.truecanvas?.acknowledgedExcludes).toEqual([
      {
        pattern: '**/*.test.*',
        reason: 'Separate CI check rejects test-named files in the canvas directory.',
      },
      { pattern: '**/*.spec.*' },
      { pattern: '**/node_modules/**' },
    ]);
  });

  it('still refuses unacknowledged intersecting excludes', () => {
    const issues = getIssues(
      makePolicy({
        truecanvas: {
          enabled: true,
          canvasGlobs: ['apps/demo/canvas/**/*.canvas.tsx'],
          routeDir: 'apps/demo/.truecanvas',
          acknowledgedExcludes: ['**/*.test.*'],
        },
      }),
    );
    expect(issues.filter((i) => i.code === 'TRUECANVAS_EXCLUDED_CANVAS_GLOB')).toHaveLength(2);
    expect(issues.map((i) => i.message).join('\n')).not.toContain('**/*.test.*');
    expect(issues.map((i) => i.message).join('\n')).toContain('**/*.spec.*');
    expect(issues.map((i) => i.message).join('\n')).toContain('**/node_modules/**');
  });

  it('refuses to acknowledge exclusions that swallow the entire canvas glob or a literal canvas path', () => {
    // Literal canvas path directly excluded cannot be acknowledged
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/*.test.*'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/start.test.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['**/*.test.*'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Wildcard canvas glob completely covered by exclude cannot be acknowledged
    const totalExcludes = [
      'apps/demo/canvas/**',
      'apps/demo/canvas/',
      'apps/demo/canvas',
      'apps/demo/canvas/*',
      '**/*.tsx',
      '**/*.canvas.tsx',
      '**/canvas/**',
      '**/canvas/**/*',
      '**/canvas/**/*.tsx',
      'apps/demo/**',
      '**',
      '*',
    ];
    for (const ex of totalExcludes) {
      const issues = getIssues(
        makePolicy({
          sources: { include: ['apps/**'], exclude: [ex] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/**/*.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: [ex],
          },
        }),
      );
      expect(
        issues.map((i) => i.code),
        `expected total exclude "${ex}" to remain refused even when acknowledged`,
      ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
      expect(issues.some((i) => i.message.includes('cannot be acknowledged'))).toBe(true);
    }

    // Ancestor directory of wildcard canvas glob matching **/*.test.* cannot be acknowledged
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/*.test.*'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/foo.test.bar/canvas/**/*.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['**/*.test.*'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('validates acknowledgedExcludes types, rejects negated patterns, and matches POLICY_JSON_SCHEMA', () => {
    const validateSchema = compilePublishedSchema();

    const validWithAck = makePolicy({
      truecanvas: {
        enabled: true,
        canvasGlobs: ['apps/demo/canvas/**/*.canvas.tsx'],
        routeDir: 'apps/demo/.truecanvas',
        acknowledgedExcludes: [
          '**/*.test.*',
          { pattern: '**/*.spec.*', reason: 'Enforced externally' },
          '**/node_modules/**',
        ],
      },
    });
    expect(validateSchema(validWithAck)).toBe(true);
    expect(issueCodes(validWithAck)).toEqual([]);

    // Invalid shapes rejected by both schema and runtime validator
    const badShapes: unknown[] = [
      '**/*.test.*',
      [''],
      [' '],
      ['\t'],
      ['!docs/**'],
      ['./!docs/**'],
      ['  !docs/**'],
      ['a\nb'],
      [{ reason: 'missing pattern' }],
      [{ pattern: ' ' }],
      [{ pattern: '!docs/**' }],
      [{ pattern: '**/*.test.*', extra: true }],
      [{ pattern: '**/*.test.*', reason: 123 }],
    ];
    for (const bad of badShapes) {
      const input = makePolicy({
        truecanvas: {
          enabled: false,
          canvasGlobs: ['apps/demo/canvas/start.canvas.tsx'],
          routeDir: 'apps/demo/.truecanvas',
          acknowledgedExcludes: bad,
        },
      });
      expect(validateSchema(input)).toBe(false);
      expect(issueCodes(input).length).toBeGreaterThan(0);
    }

    // Negated patterns in acknowledgedExcludes rejected at runtime
    expect(
      issueCodes(
        makePolicy({
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/**/*.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['!docs/**'],
          },
        }),
      ),
    ).toContain('INVALID_PATTERN');

    // Omitting acknowledgedExcludes keeps normalized policy hash stable (no extra key added)
    const pWithout = validatePolicy(makePolicy());
    const pEmpty = validatePolicy(
      makePolicy({
        truecanvas: {
          enabled: true,
          canvasGlobs: ['apps/demo/canvas/start.canvas.tsx'],
          routeDir: 'apps/demo/.truecanvas',
          acknowledgedExcludes: [],
        },
      }),
    );
    expect(pWithout.truecanvas).not.toHaveProperty('acknowledgedExcludes');
    expect(hashPolicy(pWithout)).toBe(hashPolicy(pEmpty));
  });
});

describe('Issue #16: end-to-end CLI check with truecanvas literal path and acknowledgedExcludes', () => {
  it('lints literal canvas file while keeping test excludes active in gravity-ui-lint check', async () => {
    const root = createFixtureProject(makePolicy(), {
      'apps/demo/canvas/start.canvas.tsx': 'export function StartCanvas() { return <button>Bad</button>; }\n',
      'apps/demo/src/app.test.tsx': 'export function TestHelper() { return <button>Ignored</button>; }\n',
    });

    const { io, getStdout } = createBufferIo();
    const exitCode = await runCli(
      ['check', '--cwd', root, '--boundary-only', '--no-typecheck', '--format', 'json'],
      { io, skipCompanionDiscovery: true },
    );

    expect(exitCode).toBe(1);
    const report = JSON.parse(getStdout()) as {
      ok: boolean;
      violations: Array<{ file: string; ruleId: string }>;
    };
    expect(report.ok).toBe(false);
    expect(
      report.violations.some(
        (v) =>
          v.file === 'apps/demo/canvas/start.canvas.tsx' &&
          v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
      ),
    ).toBe(true);
    expect(report.violations.some((v) => v.file === 'apps/demo/src/app.test.tsx')).toBe(false);
  });

  it('lints wildcard canvas files with acknowledgedExcludes while keeping test excludes active', async () => {
    const root = createFixtureProject(
      makePolicy({
        truecanvas: {
          enabled: true,
          canvasGlobs: ['apps/demo/canvas/**/*.canvas.tsx'],
          routeDir: 'apps/demo/.truecanvas',
          acknowledgedExcludes: [
            { pattern: '**/*.test.*', reason: 'External check bans test-named canvas files.' },
            '**/*.spec.*',
            '**/node_modules/**',
          ],
        },
      }),
      {
        'apps/demo/canvas/start.canvas.tsx': 'export function StartCanvas() { return <button>Bad</button>; }\n',
        'apps/demo/src/app.test.tsx': 'export function TestHelper() { return <button>Ignored</button>; }\n',
      },
    );

    const { io, getStdout } = createBufferIo();
    const exitCode = await runCli(
      ['check', '--cwd', root, '--boundary-only', '--no-typecheck', '--format', 'json'],
      { io, skipCompanionDiscovery: true },
    );

    expect(exitCode).toBe(1);
    const report = JSON.parse(getStdout()) as {
      ok: boolean;
      violations: Array<{ file: string; ruleId: string }>;
    };
    expect(report.ok).toBe(false);
    expect(
      report.violations.some(
        (v) =>
          v.file === 'apps/demo/canvas/start.canvas.tsx' &&
          v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
      ),
    ).toBe(true);
    expect(report.violations.some((v) => v.file === 'apps/demo/src/app.test.tsx')).toBe(false);
  });
});

describe('Issue #16: Rio round 1 review regressions', () => {
  it('d10981f2: refuses acknowledging excludes that swallow wildcard directory segments or unprovable canvas globs', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['apps/*/canvas/**'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/*/canvas/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['apps/*/canvas/**'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Wildcard suffix exclude that covers every canvas match cannot be acknowledged
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/*.canvas.*'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/**/*.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['**/*.canvas.*'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Complex character-class canvas glob cannot be proven partial -> fails closed even when acknowledged
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/*.test.*'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/[a-z]*.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['**/*.test.*'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('28fe30de: does not expand comma-separated braces inside character classes', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['apps/[{a,b}].tsx'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/,.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Non-matching literal under the same prefix passes (proving the class compiled, not unanalysable)
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['apps/[{a,b}].tsx'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/9.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toEqual([]);
  });

  it('b67ecff1: compares acknowledgement keys by exact pattern string without slash collision', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/test\\.tsx'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/**/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['**/test/.tsx'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('47ad0cd8: fails closed when canvasGlob contains backslash escapes instead of trusting slash-normalized prefix', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['apps/start.canvas.tsx'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/start\\.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('89c9cbe8: catches directory excludes matching directories after the first canvas wildcard', () => {
    // Unacknowledged
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/generated'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/*/generated/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Also cannot be acknowledged because every match under apps/*/generated/*.tsx is excluded
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/generated'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/*/generated/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['**/generated'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Bare directory exclude without trailing /** still intersects wildcard canvas glob
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/node_modules'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/**/*.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('fdd02155: treats literal @ and + without extglob parens as literal canvas path characters', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: {
            include: ['apps/**'],
            exclude: ['**/*.test.*', '**/*.spec.*', '**/node_modules/**'],
          },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/@team/start.canvas.tsx', 'apps/+demo/start.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toEqual([]);
  });
});

describe('Issue #16: Rio round 2 & round 3 review regressions', () => {
  it('ad102893/00660b0f/24d6d4b1: preserves POSIX character-class boundaries and compiles braces inside character classes', () => {
    // Comma is matched by the preserved character class -> refused
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['apps/[[:alpha:]{a,b}].tsx'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/,.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Digit `9` is outside `[:alpha:]{a,b}` -> accepted (proves the class compiled instead of failing as unanalysable)
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['apps/[[:alpha:]{a,b}].tsx'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/9.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toEqual([]);
  });

  it('27749264: does not treat dotted directory exclude (**/cache.tmp) as disjoint from wildcard-directory canvas glob', () => {
    // Unacknowledged: refused as partial intersection
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/cache.tmp'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/*/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Acknowledged: allowed because a concrete witness (e.g. apps/gucwitness0/gucwitness0.tsx) survives
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/cache.tmp'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/*/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['**/cache.tmp'],
          },
        }),
      ),
    ).toEqual([]);
  });

  it('95940378/100faee4: direct ESLint flat-config runs skip globally excluded JS and test files with real violations/syntax errors', async () => {
    const policyObj = makePolicy({
      sources: {
        include: ['apps/**'],
        exclude: ['generated/**', '**/*.test.ts'],
      },
      truecanvas: {
        enabled: true,
        canvasGlobs: ['apps/demo/canvas/start.canvas.tsx'],
        routeDir: 'apps/demo/.truecanvas',
      },
    });
    const root = createFixtureProject(policyObj, {
      'apps/demo/canvas/start.canvas.tsx': 'export function Start() { return <button>Bad</button>; }\n',
      'apps/demo/src/app.test.ts': "import { Button } from '@gravity-ui/uikit';\nexport const b = Button;\n",
      'generated/bundle.js': 'const syntaxError = {{{;\n',
    });

    const eslintConfig = createEslintConfig({
      cwd: root,
      policy: validatePolicy(policyObj),
      extendGravityConfig: false,
    });
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: eslintConfig,
    });
    const results = await eslint.lintFiles(['.']);
    const messagesByFile = new Map(
      results.map((r) => [path.relative(root, r.filePath).replace(/\\/g, '/'), r.messages]),
    );

    expect(
      messagesByFile
        .get('apps/demo/canvas/start.canvas.tsx')
        ?.some((m) => m.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements'),
    ).toBe(true);
    expect(messagesByFile.has('generated/bundle.js')).toBe(false);
    expect(messagesByFile.has('apps/demo/src/app.test.ts')).toBe(false);
  });

  it('295c6f0a: escapes glob metacharacters in truecanvas.routeDir across ESLint and CLI', async () => {
    const policyObj = makePolicy({
      sources: {
        include: ['apps/**'],
        exclude: [],
      },
      truecanvas: {
        enabled: true,
        canvasGlobs: ['apps/d/routes/page.tsx'],
        routeDir: 'apps/[demo]/routes',
      },
    });
    const root = createFixtureProject(policyObj, {
      'apps/[demo]/routes/page.tsx': 'export function GeneratedRoute() { return <button>Ignored</button>; }\n',
      'apps/d/routes/page.tsx': 'export function HandwrittenPage() { return <button>Bad</button>; }\n',
    });

    // Direct ESLint check
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: createEslintConfig({
        cwd: root,
        policy: validatePolicy(policyObj),
        extendGravityConfig: false,
      }),
    });
    expect(await eslint.isPathIgnored('apps/[demo]/routes/page.tsx')).toBe(true);
    expect(await eslint.isPathIgnored('apps/d/routes/page.tsx')).toBe(false);

    // End-to-end CLI check
    const { io, getStdout } = createBufferIo();
    const exitCode = await runCli(
      ['check', '--cwd', root, '--boundary-only', '--no-typecheck', '--format', 'json'],
      { io, skipCompanionDiscovery: true },
    );
    expect(exitCode).toBe(1);
    const report = JSON.parse(getStdout()) as {
      violations: Array<{ file: string; ruleId: string }>;
    };
    expect(
      report.violations.some(
        (v) =>
          v.file === 'apps/d/routes/page.tsx' &&
          v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
      ),
    ).toBe(true);
    expect(report.violations.some((v) => v.file === 'apps/[demo]/routes/page.tsx')).toBe(false);

    // Leading `#` runs on-disk on all platforms; `|` and `"` are illegal filename characters on
    // Windows, so always test ESLint synthetic path matching and run on-disk CLI checks on POSIX.
    for (const [specialRouteDir, insideFile, outsideFile, posixOnlyDisk] of [
      ['#routes', '#routes/gen.tsx', 'apps/demo/canvas/start.canvas.tsx', false],
      ['apps/a|b', 'apps/a|b/gen.tsx', 'b/page.tsx', true],
      ['apps/a"b', 'apps/a"b/gen.tsx', 'apps/ab/page.tsx', true],
    ] as const) {
      const specialPolicy = makePolicy({
        sources: { include: ['**/*.tsx'], exclude: [] },
        truecanvas: {
          enabled: true,
          canvasGlobs: [outsideFile],
          routeDir: specialRouteDir,
        },
      });
      const canWriteOnDisk = !posixOnlyDisk || process.platform !== 'win32';
      const specialRoot = createFixtureProject(
        specialPolicy,
        canWriteOnDisk
          ? {
              [insideFile]: 'export function Gen() { return <button>Ignored</button>; }\n',
              [outsideFile]: 'export function Real() { return <button>Bad</button>; }\n',
            }
          : {},
      );
      const specialEslint = new ESLint({
        cwd: specialRoot,
        overrideConfigFile: true,
        overrideConfig: createEslintConfig({
          cwd: specialRoot,
          policy: validatePolicy(specialPolicy),
          extendGravityConfig: false,
        }),
      });
      expect(await specialEslint.isPathIgnored(insideFile)).toBe(true);
      expect(await specialEslint.isPathIgnored(outsideFile)).toBe(false);

      if (canWriteOnDisk) {
        const specialBuf = createBufferIo();
        const specialCode = await runCli(
          ['check', '--cwd', specialRoot, '--boundary-only', '--no-typecheck', '--format', 'json'],
          { io: specialBuf.io, skipCompanionDiscovery: true },
        );
        expect(specialCode).toBe(1);
        const specialReport = JSON.parse(specialBuf.getStdout()) as {
          violations: Array<{ file: string; ruleId: string }>;
        };
        expect(
          specialReport.violations.some(
            (v) =>
              v.file === outsideFile &&
              v.ruleId === 'gravity-compliance/no-forbidden-intrinsic-elements',
          ),
        ).toBe(true);
        expect(specialReport.violations.some((v) => v.file === insideFile)).toBe(false);
      }
    }
  });

  it('487188bc/8916a0af: refuses complementary acknowledged excludes without a common witness, accepts when deeper paths survive', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: {
            include: ['apps/**'],
            exclude: ['apps/*.tsx', 'apps/*/**/*.tsx'],
          },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/**/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['apps/*.tsx', 'apps/*/**/*.tsx'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');

    // Positive counterpart: apps/*.tsx + apps/*/*.tsx still leaves apps/a/b/page.tsx in scope
    expect(
      issueCodes(
        makePolicy({
          sources: {
            include: ['apps/**'],
            exclude: ['apps/*.tsx', 'apps/*/*.tsx'],
          },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/**/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['apps/*.tsx', 'apps/*/*.tsx'],
          },
        }),
      ),
    ).toEqual([]);
  });

  it('e9fb4302: skips disjoint brace alternatives when checking common surviving witnesses', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: {
            include: ['**'],
            exclude: ['apps/first.tsx', 'apps/second.tsx'],
          },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['{docs/[ab]*.tsx,apps/*.tsx}'],
            routeDir: 'generated',
            acknowledgedExcludes: ['apps/first.tsx', 'apps/second.tsx'],
          },
        }),
      ),
    ).toEqual([]);
  });

  it('87e719bf: does not strip repeated leading ./ segments in include coverage proof', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['./apps/**'], exclude: [] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/start.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toEqual([]);

    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['././././apps/**'], exclude: [] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/start.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
  });

  it('e3c66790: refuses canvas glob under a static directory matched by global ESLint ignore', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/*.test.ts'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/foo.test.ts/*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['**/*.test.ts'],
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('ba45e81b: an unsupported exclude branch under a disjoint prefix does not invalidate supported branches', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: {
            include: ['apps/**'],
            exclude: ['{docs/{1..3}/**,apps/canvas/*.test.tsx}'],
          },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/canvas/start.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toEqual([]);

    // When the canvas path IS under docs/, the unsupported docs/{1..3}/** branch still fails closed
    expect(
      issueCodes(
        makePolicy({
          sources: {
            include: ['docs/**'],
            exclude: ['{docs/{1..3}/**,apps/canvas/*.test.tsx}'],
          },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['docs/1/start.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('ee6e5c49: include coverage proof fails closed on ambiguous backslash escapes', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: [] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/start\\.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');

    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps\\**'], exclude: [] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/demo/canvas/start.canvas.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
  });

  it('516b0c68: proves single-level character-class canvas globs disjoint from incompatible suffixes without requiring witnesses', () => {
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['**/*.css'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/[ab]*.tsx'],
            routeDir: 'apps/demo/.truecanvas',
          },
        }),
      ),
    ).toEqual([]);
  });

  it('6a0bb445: finds surviving ? witnesses outside [xy] and reports unanalysable (not total) when witness exhaustion occurs without containment proof', () => {
    // apps/?.tsx with acknowledged apps/[xy].tsx finds apps/z.tsx as a surviving witness
    expect(
      issueCodes(
        makePolicy({
          sources: { include: ['apps/**'], exclude: ['apps/[xy].tsx'] },
          truecanvas: {
            enabled: true,
            canvasGlobs: ['apps/?.tsx'],
            routeDir: 'apps/demo/.truecanvas',
            acknowledgedExcludes: ['apps/[xy].tsx'],
          },
        }),
      ),
    ).toEqual([]);

    // When all sampled witnesses are excluded without a formal containment proof (e.g. apps/*/canvas/**),
    // validation still refuses acknowledgement and reports unanalysable rather than unproven total coverage
    const issues = getIssues(
      makePolicy({
        sources: { include: ['apps/**'], exclude: ['apps/*/canvas/**'] },
        truecanvas: {
          enabled: true,
          canvasGlobs: ['apps/*/canvas/*.tsx'],
          routeDir: 'apps/demo/.truecanvas',
          acknowledgedExcludes: ['apps/*/canvas/**'],
        },
      }),
    );
    expect(issues.map((i) => i.code)).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
    expect(issues.some((i) => i.message.includes('cannot be statically analysed'))).toBe(true);
  });
});
