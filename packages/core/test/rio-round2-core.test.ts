import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { detectForbiddenColorLiterals } from '../src/checks/colors.js';
import { checkDependencyPolicy } from '../src/checks/dependencies.js';
import {
  evaluateIntrinsicSelector,
  parseIntrinsicSelector,
  POLICY_JSON_SCHEMA,
  PolicyValidationError,
  validatePolicy,
} from '../src/policy/index.js';
import { extractPackageCssMetadata } from '../src/registry/css-extractor.js';
import {
  collectPropsFromDeclaration,
  resolveDtsPath,
} from '../src/registry/gravity-extractor.js';
import { computeInstalledStateHash } from '../src/registry/index.js';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-r2-'));
  createdTmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of createdTmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Compiles the published POLICY_JSON_SCHEMA with Ajv (already in the dev tree via ESLint).
 * Ajv 6 implements draft-07; the schema only uses keywords shared with draft 2020-12, so the
 * `$schema` marker is dropped before compiling.
 */
function compilePublishedSchema(): (data: unknown) => boolean {
  const require = createRequire(import.meta.url);
  const Ajv = require('ajv') as new (opts: object) => {
    compile: (schema: object) => (data: unknown) => boolean;
  };
  const { $schema: _ignored, ...schema } = POLICY_JSON_SCHEMA as Record<string, unknown>;
  return new Ajv({ allErrors: true }).compile(schema);
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

describe('rio round 2: policy', () => {
  it('treats false as rendered for aria-*/data-*/enumerated attributes', () => {
    const sel = parseIntrinsicSelector('div[aria-hidden=false]')!;
    const res = evaluateIntrinsicSelector(sel, 'div', false, () => ({
      status: 'present-static',
      value: false,
    }));
    expect(res.matched).toBe(true);

    const hrefSel = parseIntrinsicSelector('a[href]')!;
    expect(
      evaluateIntrinsicSelector(hrefSel, 'a', false, () => ({ status: 'present-static', value: false }))
        .matched,
    ).toBe(false);
  });

  it('validates the final stored path representation', () => {
    expect(
      issueCodes(policyInput({ truecanvas: { enabled: true, routeDir: 'src/../' } })),
    ).toContain('INVALID_PATH');
    expect(
      issueCodes(policyInput({ designSystem: { package: '@example/ui', path: './C:/wrapper' } })),
    ).toContain('INVALID_PATH');
    expect(
      issueCodes(policyInput({ designSystem: { package: '@example/ui', path: '\\abs\\ui' } })),
    ).toContain('INVALID_PATH');
  });

  it('treats ? in an exclude basename as a glob operator', () => {
    expect(issueCodes(policyInput({ sources: { include: ['**/*.tsx'], exclude: ['canvas/**/main.canvas.ts?'] } }))).toContain(
      'TRUECANVAS_EXCLUDED_CANVAS_GLOB',
    );
  });

  it('does not accept probe-matching includes that do not structurally cover the canvas glob', () => {
    expect(
      issueCodes(policyInput({ sources: { include: ['canvas/**/*n*.canvas.tsx'] } })),
    ).toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
    expect(issueCodes(policyInput({ sources: { include: ['**/*.tsx'] } }))).toEqual([]);
  });

  it('rejects negated excludes that may hide canvas files', () => {
    expect(
      issueCodes(policyInput({ sources: { include: ['**/*.tsx'], exclude: ['!docs/**'] } })),
    ).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
  });

  it('publishes a schema requiring a non-empty allowedApps or deniedApps', () => {
    const validate = compilePublishedSchema();
    const withRestriction = (restriction: Record<string, unknown>) =>
      policyInput({ restrictedEntryPoints: [{ entryPoint: 'ds/admin', ...restriction }] });

    // Sanity: the base fixture is schema-valid.
    expect(validate(policyInput())).toBe(true);
    // Neither list, or both lists empty: rejected by the schema itself.
    expect(validate(withRestriction({}))).toBe(false);
    expect(validate(withRestriction({ allowedApps: [], deniedApps: [] }))).toBe(false);
    expect(validate(withRestriction({ allowedApps: [] }))).toBe(false);
    // Each non-empty alternative is accepted.
    expect(validate(withRestriction({ allowedApps: ['apps/admin'] }))).toBe(true);
    expect(validate(withRestriction({ deniedApps: ['apps/web'] }))).toBe(true);
    // Runtime validation agrees on the rejected shape.
    expect(issueCodes(withRestriction({})).length).toBeGreaterThan(0);
  });
});

describe('rio round 2: colors', () => {
  it('lowercases uppercase CSS property names', () => {
    expect(detectForbiddenColorLiterals('red', ['named'], 'COLOR')).toEqual([
      { kind: 'named', value: 'red' },
    ]);
    expect(detectForbiddenColorLiterals('red', ['named'], 'animation-name')).toEqual([]);
  });

  it('checks gradient color stops in any property', () => {
    expect(
      detectForbiddenColorLiterals('linear-gradient(red, blue)', ['named'], 'border-image-source'),
    ).toHaveLength(2);
  });

  it('inspects var() fallbacks', () => {
    expect(detectForbiddenColorLiterals('var(--accent, #f00)', ['hex'], 'color')).toEqual([
      { kind: 'hex', value: '#f00' },
    ]);
  });
});

describe('rio round 2: dependencies', () => {
  const policy = validatePolicy(
    policyInput({ truecanvas: { enabled: false, routeDir: 'apps/web/app/truecanvas' } }),
  );

  it('finds nested Gravity copies beneath unscoped packages', () => {
    const root = tmpDir();
    writeJson(path.join(root, 'package.json'), { name: 'root' });
    writeJson(path.join(root, 'node_modules/widget/package.json'), { name: 'widget', version: '1.0.0' });
    writeJson(path.join(root, 'node_modules/widget/node_modules/@gravity-ui/uikit/package.json'), {
      name: '@gravity-ui/uikit',
      version: '6.0.0',
    });
    const v = checkDependencyPolicy(root, policy);
    expect(v.some((x) => x.ruleId === 'gravity-compliance/gravity-version-pin')).toBe(true);
  });

  it('reports non-string dependency values', () => {
    const root = tmpDir();
    const v = checkDependencyPolicy(root, policy, {
      stagedManifests: new Map([
        ['package.json', JSON.stringify({ dependencies: { '@gravity-ui/uikit': null } })],
      ]),
    });
    expect(v.map((x) => x.ruleId)).toContain('gravity-compliance/manifest-parse-error');
  });

  it('checks hoisted ancestor installs when --cwd is a workspace package', () => {
    const root = tmpDir();
    writeJson(path.join(root, 'node_modules/@gravity-ui/uikit/package.json'), {
      name: '@gravity-ui/uikit',
      version: '7.0.0',
    });
    const app = path.join(root, 'apps/web');
    writeJson(path.join(app, 'package.json'), {
      name: 'web',
      dependencies: { '@gravity-ui/uikit': '7.51.1' },
    });
    const v = checkDependencyPolicy(app, policy);
    expect(v.some((x) => x.ruleId === 'gravity-compliance/gravity-version-pin')).toBe(true);
  });

  it('requires a valid installed version', () => {
    const root = tmpDir();
    writeJson(path.join(root, 'node_modules/@gravity-ui/uikit/package.json'), {
      name: '@gravity-ui/uikit',
    });
    const v = checkDependencyPolicy(root, policy);
    expect(v.some((x) => x.ruleId === 'gravity-compliance/gravity-version-pin')).toBe(true);
  });
});

describe('rio round 2: registry', () => {
  it('keeps declarations after unquoted url() in SCSS', () => {
    const dir = tmpDir();
    fs.writeFileSync(
      path.join(dir, 'a.scss'),
      '.a { background: url(https://example.test/a); --g-text-example: 1; }\n',
    );
    expect(extractPackageCssMetadata(dir).declaredCssVariables).toContain('--g-text-example');
  });

  it('prefers sibling declarations over runtime .js/.cjs files', () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'props.js'), '');
    fs.writeFileSync(path.join(dir, 'props.d.ts'), '');
    fs.writeFileSync(path.join(dir, 'other.cjs'), '');
    fs.writeFileSync(path.join(dir, 'other.d.cts'), '');
    expect(resolveDtsPath(dir, './props.js')).toBe(path.join(dir, 'props.d.ts'));
    expect(resolveDtsPath(dir, './other.cjs')).toBe(path.join(dir, 'other.d.cts'));
  });

  it('applies Pick/Omit/Partial in interface extends clauses', () => {
    const sf = ts.createSourceFile(
      'p.d.ts',
      `interface Base { size: string; view: string; }
       interface Props extends Pick<Base, 'size'> { label: string; }
       interface Props2 extends Omit<Base, 'view'> {}
       interface Props3 extends Partial<Base> {}`,
      ts.ScriptTarget.Latest,
      true,
    );
    const declMap = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
    for (const s of sf.statements) if (ts.isInterfaceDeclaration(s)) declMap.set(s.name.text, s);
    const resolver = () => ({ props: [], allowsHtmlProps: false });
    const props = (n: string) =>
      [...collectPropsFromDeclaration(declMap.get(n)!, declMap, resolver, new Set([n])).props].sort();
    expect(props('Props')).toEqual(['label', 'size']);
    expect(props('Props2')).toEqual(['size']);
    expect(props('Props3')).toEqual(['size', 'view']);
  });

  it('changes the installed-state hash when an allowlisted package is installed', () => {
    const root = tmpDir();
    const policy = validatePolicy(
      policyInput({ truecanvas: { enabled: false, routeDir: 'apps/web/app/truecanvas' } }),
    );
    const before = computeInstalledStateHash(root, policy);
    writeJson(path.join(root, 'node_modules/@gravity-ui/uikit/package.json'), {
      name: '@gravity-ui/uikit',
      version: '7.51.1',
    });
    expect(computeInstalledStateHash(root, policy)).not.toBe(before);
  });
});
