import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectForbiddenColorLiterals } from '../src/checks/colors.js';
import { checkDependencyPolicy } from '../src/checks/dependencies.js';
import {
  getProjectSourceFileSet,
  loadTypeScriptProject,
  runTypecheckGate,
} from '../src/checks/typecheck.js';
import {
  clearCompanionCommands,
  discoverCompanionCommands,
  isMissingCompanionModuleError,
  listCompanionCommands,
} from '../src/cli/companion.js';
import { runComplianceCheck } from '../src/cli/runner.js';
import {
  evaluateIntrinsicSelector,
  parseIntrinsicSelector,
  PolicyValidationError,
  validatePolicy,
} from '../src/policy/index.js';
import { extractPackageCssMetadata } from '../src/registry/css-extractor.js';

const COMPANION = '@pixelinfinito/gravity-ui-compliance-truecanvas';

const createdTmpDirs: string[] = [];

function tmpDir(prefix = 'gc-r3-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  clearCompanionCommands();
  for (const dir of createdTmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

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

function canvasPolicy(canvasGlobs: string[], include: string[], exclude: string[] = []) {
  return policyInput({
    sources: { include, exclude },
    truecanvas: { enabled: true, canvasGlobs, routeDir: 'apps/web/app/truecanvas' },
  });
}

describe('rio round 3: companion discovery', () => {
  it('8d5270e0/81cb442a: treats a legacy package missing only its /cli file as an absent candidate', () => {
    const err = Object.assign(
      new Error(
        `Cannot find module '/repo/node_modules/${COMPANION}/cli' imported from /repo/node_modules/@pixelinfinito/gravity-ui-compliance/dist/cli/companion.js`,
      ),
      { code: 'ERR_MODULE_NOT_FOUND' },
    );
    expect(isMissingCompanionModuleError(err, `${COMPANION}/cli`)).toBe(true);

    // The same missing path imported from inside the companion is a broken install.
    const internal = Object.assign(
      new Error(
        `Cannot find module '/repo/node_modules/${COMPANION}/cli' imported from /repo/node_modules/${COMPANION}/index.js`,
      ),
      { code: 'ERR_MODULE_NOT_FOUND' },
    );
    expect(isMissingCompanionModuleError(internal, `${COMPANION}/cli`)).toBe(false);
  });

  it('81cb442a: falls through to the root entry when the /cli candidate is absent', async () => {
    const seen: string[] = [];
    const commands = await discoverCompanionCommands({
      resolveCandidate: (specifier) => {
        seen.push(specifier);
        return specifier.endsWith('/cli') ? null : 'memory:root';
      },
      importModule: async () => ({
        companionCommands: [{ name: 'canvas', description: 'd', run: () => 0 }],
      }),
    });
    expect(seen).toEqual([`${COMPANION}/cli`, COMPANION]);
    expect(commands.map((c) => c.name)).toEqual(['canvas']);
  });

  it('81cb442a: a failure while loading a resolved candidate is reported, not skipped', async () => {
    await expect(
      discoverCompanionCommands({
        resolveCandidate: () => 'memory:cli',
        importModule: async () => {
          throw Object.assign(new Error("Cannot find package 'left-pad'"), {
            code: 'ERR_MODULE_NOT_FOUND',
          });
        },
      }),
    ).rejects.toThrow(/Failed to load installed companion package.*left-pad/);
  });

  it('61197d87: a package exporting neither ./cli nor . is an absent candidate', () => {
    const err = Object.assign(
      new Error(
        `No "exports" main defined in /repo/node_modules/${COMPANION}/package.json imported from /repo/x.js`,
      ),
      { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' },
    );
    expect(isMissingCompanionModuleError(err, COMPANION)).toBe(true);
    expect(isMissingCompanionModuleError(err, `${COMPANION}/cli`)).toBe(false);
  });

  it('an uninstalled companion yields no commands through the default resolver', async () => {
    // Exercise Node's real import.meta.resolve against the real companion package name in an
    // isolated core-only fixture where the companion is absent.
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-core-only-'));
    try {
      const coreDist = path.resolve(import.meta.dirname, '..', 'dist');
      const corePkg = path.resolve(import.meta.dirname, '..', 'package.json');
      const installedCore = path.join(tmpRoot, 'node_modules', '@pixelinfinito', 'gravity-ui-compliance');
      fs.cpSync(coreDist, path.join(installedCore, 'dist'), { recursive: true });
      fs.copyFileSync(corePkg, path.join(installedCore, 'package.json'));
      const modUrl = pathToFileURL(
        path.join(installedCore, 'dist', 'cli', 'companion.js'),
      ).href;
      const out = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { discoverCompanionCommands, resolveCompanionCandidate } from ${JSON.stringify(modUrl)};
const r = resolveCompanionCandidate(${JSON.stringify(`${COMPANION}/cli`)});
const cmds = await discoverCompanionCommands();
console.log(JSON.stringify({ resolved: r, count: cmds.length }));`,
        ],
        { cwd: tmpRoot, encoding: 'utf8' },
      );
      expect(JSON.parse(out.trim())).toEqual({ resolved: null, count: 0 });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('efd9b3fe/b7211d19: normalizes non-Error rejections from registerCommands', async () => {
    for (const reason of [null, 'boom-string']) {
      await expect(
        discoverCompanionCommands({
          resolveCandidate: () => 'memory:cli',
          importModule: async () => ({ registerCommands: () => Promise.reject(reason) }),
        }),
      ).rejects.toThrow(
        new RegExp(`failed to register commands: ${reason === null ? 'null' : 'boom-string'}`),
      );
    }
    expect(listCompanionCommands()).toEqual([]);
  });
});

function git(root: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' });
}

const CLI_POLICY = {
  schemaVersion: 1,
  designSystem: { package: '@example/ui', path: 'packages/ui' },
  gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
  sources: { include: ['src/**/*.{ts,tsx}'] },
  forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
  forbiddenIntrinsicProps: [],
  forbiddenClassPrefixes: [],
  forbiddenColorLiterals: [],
};

function setupRepo(): string {
  const root = tmpDir('gc-r3-cli-');
  git(root, 'init');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'T');
  writeJson(path.join(root, 'package.json'), {
    name: 'app',
    dependencies: { '@gravity-ui/uikit': '7.51.1' },
  });
  writeJson(path.join(root, 'package-lock.json'), { lockfileVersion: 3 });
  writeJson(path.join(root, 'packages/ui/package.json'), { name: '@example/ui', main: 'src/index.ts' });
  write(path.join(root, 'packages/ui/src/index.ts'), 'export const Button = () => null;\n');
  writeJson(path.join(root, 'gravity-ui-compliance.policy.json'), CLI_POLICY);
  write(path.join(root, 'src/ok.ts'), 'export const ok = 1;\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'init');
  return root;
}

describe('rio round 3: --staged policy source', () => {
  it('faec9f0a: an unstaged working-tree symlink does not redirect the indexed policy', async () => {
    const root = setupRepo();
    write(path.join(root, 'src/bad.tsx'), 'export const B = () => <button />;\n');
    git(root, 'add', 'src/bad.tsx');

    const external = path.join(tmpDir('gc-r3-ext-'), 'lenient.json');
    writeJson(external, { ...CLI_POLICY, forbiddenIntrinsicElements: [] });
    const policyPath = path.join(root, 'gravity-ui-compliance.policy.json');
    fs.rmSync(policyPath);
    fs.symlinkSync(external, policyPath);

    const result = await runComplianceCheck({ cwd: root, mode: 'staged' });
    expect(result.violations.some((v) => v.file === 'src/bad.tsx')).toBe(true);
  });

  it('faec9f0a: rejects a policy that is a symlink in the index', async () => {
    const root = setupRepo();
    const policyPath = path.join(root, 'gravity-ui-compliance.policy.json');
    const real = path.join(root, 'policy-real.json');
    fs.renameSync(policyPath, real);
    fs.symlinkSync('policy-real.json', policyPath);
    git(root, 'add', '-A');
    await expect(runComplianceCheck({ cwd: root, mode: 'staged' })).rejects.toThrow(
      /not a regular file in the Git index/,
    );
  });
});

describe('rio round 3: TypeScript project sharing', () => {
  function tsProject(): string {
    const root = tmpDir('gc-r3-ts-');
    writeJson(path.join(root, 'tsconfig.json'), {
      compilerOptions: { strict: true, noEmit: true, skipLibCheck: true },
      include: ['src/**/*'],
    });
    write(path.join(root, 'src/main.ts'), 'export const x: number = 1;\n');
    write(path.join(root, 'src/globals.d.ts'), 'declare const APP_VERSION: string;\n');
    return root;
  }

  it('fa1eccd1: keeps authored .d.ts files and drops default-library files', () => {
    const root = tsProject();
    const members = getProjectSourceFileSet(loadTypeScriptProject(root))!;
    expect(members.has(path.resolve(root, 'src/globals.d.ts'))).toBe(true);
    expect(members.has(path.resolve(root, 'src/main.ts'))).toBe(true);
    expect([...members].some((f) => /lib\..*\.d\.ts$/.test(path.basename(f)))).toBe(false);
  });

  it('acd3b872: the typecheck gate reuses a preloaded project instead of rebuilding it', () => {
    const root = tmpDir('gc-r3-ts-');
    // A broken tsconfig on disk: re-reading it would yield a config error instead of the sentinel.
    write(path.join(root, 'tsconfig.json'), '{ not json');
    const sentinel = {
      ruleId: 'tsc/sentinel',
      file: 'tsconfig.json',
      line: 1,
      column: 1,
      message: 'from preloaded project',
      severity: 'error' as const,
      replacement: null,
    };
    const violations = runTypecheckGate(root, undefined, {
      absRoot: root,
      relConfigPath: 'tsconfig.json',
      program: null,
      configViolations: [sentinel],
    });
    expect(violations).toEqual([sentinel]);
  });
});

describe('rio round 3: canvas coverage', () => {
  it('337676c2: a single-level include does not cover a canvas glob with a wildcard directory', () => {
    expect(
      issueCodes(canvasPolicy(['canvas/*/*.canvas.tsx'], ['canvas/*.tsx'])),
    ).toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
    expect(issueCodes(canvasPolicy(['canvas/*.canvas.tsx'], ['canvas/*.tsx']))).toEqual([]);
  });

  it('8f3e6565: a literal canvas path is covered by an include for its directory', () => {
    expect(issueCodes(canvasPolicy(['canvas/main.canvas.tsx'], ['canvas/*.tsx']))).toEqual([]);
    expect(
      issueCodes(canvasPolicy(['canvas/main.canvas.tsx'], ['other/*.tsx'])),
    ).toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
  });

  it('e3cb04b0: identical brace patterns cover each other; each alternative must be covered', () => {
    expect(
      issueCodes(canvasPolicy(['canvas/**/*.{tsx,jsx}'], ['canvas/**/*.{tsx,jsx}'])),
    ).toEqual([]);
    expect(
      issueCodes(canvasPolicy(['canvas/**/*.{tsx,jsx}'], ['canvas/**/*.tsx', 'canvas/**/*.jsx'])),
    ).toEqual([]);
    expect(
      issueCodes(canvasPolicy(['canvas/**/*.{tsx,jsx}'], ['canvas/**/*.tsx'])),
    ).toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
  });

  it('2362bc58: thousands of brace groups fail closed without exhausting the stack', () => {
    const huge = `${'{a,b}'.repeat(5000)}/**/*.tsx`;
    const codes = issueCodes(
      canvasPolicy(['canvas/**/*.canvas.tsx'], ['canvas/**/*.canvas.tsx', huge], [huge]),
    );
    expect(codes).toContain('TRUECANVAS_EXCLUDED_CANVAS_GLOB');
    expect(codes).not.toContain('TRUECANVAS_UNCOVERED_CANVAS_GLOB');
  });
});

describe('rio round 3: installed dependency scan', () => {
  const policy = validatePolicy(
    policyInput({ truecanvas: { enabled: false, routeDir: 'apps/web/app/truecanvas' } }),
  );

  it('9fcf68c1/294bdeb4: finds transitive Gravity copies in the pnpm virtual store', () => {
    const root = tmpDir();
    writeJson(path.join(root, 'package.json'), { name: 'root' });
    writeJson(
      path.join(root, 'node_modules/.pnpm/widget@1.0.0/node_modules/widget/package.json'),
      { name: 'widget', version: '1.0.0' },
    );
    writeJson(
      path.join(
        root,
        'node_modules/.pnpm/widget@1.0.0/node_modules/@gravity-ui/uikit/package.json',
      ),
      { name: '@gravity-ui/uikit', version: '6.0.0' },
    );
    const v = checkDependencyPolicy(root, policy);
    expect(v.some((x) => x.ruleId === 'gravity-compliance/gravity-version-pin')).toBe(true);
  });

  it('d93793f2/95a839de: scans a symlinked workspace-root node_modules', () => {
    const shared = tmpDir('gc-r3-shared-');
    writeJson(path.join(shared, 'node_modules/@gravity-ui/navigation/package.json'), {
      name: '@gravity-ui/navigation',
      version: '1.0.0',
    });
    const root = tmpDir();
    writeJson(path.join(root, 'package.json'), { name: 'root' });
    fs.symlinkSync(path.join(shared, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    const v = checkDependencyPolicy(root, policy);
    expect(v.some((x) => x.ruleId === 'gravity-compliance/gravity-allowlist')).toBe(true);
  });

  it('d0a345b3/39a679b8: reports an unreadable non-Gravity scope as an incomplete scan', () => {
    const root = tmpDir();
    writeJson(path.join(root, 'package.json'), { name: 'root' });
    const vendor = path.join(root, 'node_modules/@vendor');
    writeJson(path.join(vendor, 'lib/package.json'), { name: '@vendor/lib', version: '1.0.0' });
    fs.chmodSync(vendor, 0o000);
    try {
      let enforced = true;
      try {
        fs.readdirSync(vendor);
        enforced = false;
      } catch {
        // permissions enforced
      }
      if (!enforced) {
        // Running as root: simulate the read failure for that scope only.
        fs.chmodSync(vendor, 0o755);
        const original = fs.readdirSync;
        vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
          if (path.resolve(String(p)) === vendor) {
            throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
          }
          return (original as (p: fs.PathLike, o?: unknown) => unknown)(p, opts);
        }) as typeof fs.readdirSync);
      }
      const v = checkDependencyPolicy(root, policy);
      expect(
        v.some(
          (x) => x.ruleId === 'gravity-compliance/install-scan-error' && x.message.includes('@vendor'),
        ),
      ).toBe(true);
    } finally {
      fs.chmodSync(vendor, 0o755);
    }
  });
});

describe('rio round 3: colors, selectors, SCSS', () => {
  it('53d285d6: attr() attribute names are not color literals, but fallbacks are checked', () => {
    expect(
      detectForbiddenColorLiterals(
        'linear-gradient(attr(red type(<color>)), currentColor)',
        ['named'],
        'border-image-source',
      ),
    ).toEqual([]);
    expect(
      detectForbiddenColorLiterals(
        'linear-gradient(attr(data-c type(<color>), red), blue)',
        ['named'],
        'border-image-source',
      ).map((d) => d.value),
    ).toEqual(['red', 'blue']);
  });

  it('ad2151a6: translate/autoCorrect false is omitted; booleanish strings serialize "false"', () => {
    const present = () => ({ status: 'present-static' as const, value: false });
    expect(
      evaluateIntrinsicSelector(parseIntrinsicSelector('div[translate]')!, 'div', false, present)
        .matched,
    ).toBe(false);
    expect(
      evaluateIntrinsicSelector(parseIntrinsicSelector('input[autocorrect]')!, 'input', false, present)
        .matched,
    ).toBe(false);
    expect(
      evaluateIntrinsicSelector(parseIntrinsicSelector('div[draggable]')!, 'div', false, present)
        .matched,
    ).toBe(true);
  });

  it('fa09fc9e: a quoted ")" inside SCSS interpolation in url() does not end the URL', () => {
    const dir = tmpDir();
    write(
      path.join(dir, 'styles.scss'),
      '.a { background: url(#{asset(")")}); --g-spacing-custom: 2px; }\n.b { --g-text-after: 1; }\n',
    );
    const meta = extractPackageCssMetadata(dir);
    expect(meta.declaredCssVariables).toEqual(
      expect.arrayContaining(['--g-spacing-custom', '--g-text-after']),
    );
  });
});
