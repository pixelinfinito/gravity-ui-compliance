#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function runCmd(cmd, args, cwd, env = process.env) {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', env });
  return {
    status: res.status,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
  };
}

function runSandbox(sandboxDir) {
  const abs = path.resolve(sandboxDir);
  const bin = (name) => path.join(abs, 'node_modules', '.bin', name);

  // 1. tsc on clean fixture (using temp tsconfig excluding ViolationsFixture)
  const validTsconfig = path.join(abs, 'tsconfig.valid.json');
  fs.writeFileSync(
    validTsconfig,
    JSON.stringify({ extends: './tsconfig.json', include: ['src/ValidFixture.tsx'] }, null, 2),
  );
  const tscValid = runCmd(bin('tsc'), ['-p', 'tsconfig.valid.json', '--noEmit'], abs);
  fs.unlinkSync(validTsconfig);

  // 2. tsc on all fixtures (including ViolationsFixture)
  const tscAll = runCmd(bin('tsc'), ['--noEmit'], abs);

  // 3. ESLint on ValidFixture.tsx and ViolationsFixture.tsx
  const eslintValid = runCmd(bin('eslint'), ['--format', 'json', 'src/ValidFixture.tsx'], abs);
  const eslintViolations = runCmd(bin('eslint'), ['--format', 'json', 'src/ViolationsFixture.tsx'], abs);

  const parseEslint = (res) => {
    try {
      const arr = JSON.parse(res.stdout || '[]');
      const msgs = arr.flatMap((f) =>
        f.messages.map((m) => ({ ruleId: m.ruleId, severity: m.severity, line: m.line, message: m.message })),
      );
      return { exitCode: res.status, messageCount: msgs.length, messages: msgs, stderr: res.stderr || null };
    } catch {
      return { exitCode: res.status, parseError: true, stdout: res.stdout, stderr: res.stderr };
    }
  };

  // 4. Stylelint on valid.css and violations.css
  const stylelintValid = runCmd(bin('stylelint'), ['--formatter', 'json', 'src/valid.css'], abs);
  const stylelintViolations = runCmd(bin('stylelint'), ['--formatter', 'json', 'src/violations.css'], abs);

  const parseStylelint = (res) => {
    try {
      // stylelint --formatter json writes JSON to stderr or stdout depending on version
      const raw = res.stdout.startsWith('[') ? res.stdout : res.stderr;
      const arr = JSON.parse(raw || '[]');
      const warnings = arr.flatMap((f) =>
        (f.warnings ?? []).map((w) => ({ rule: w.rule, severity: w.severity, line: w.line, text: w.text })),
      );
      return { exitCode: res.status, warningCount: warnings.length, warnings };
    } catch {
      return { exitCode: res.status, parseError: true, stdout: res.stdout, stderr: res.stderr };
    }
  };

  const eslintViolParsed = parseEslint(eslintViolations);
  const deprecatedCaught = (eslintViolParsed.messages ?? [])
    .filter((m) => m.ruleId === '@typescript-eslint/no-deprecated')
    .map((m) => ({ line: m.line, message: m.message }));
  const a11yCaught = (eslintViolParsed.messages ?? [])
    .filter((m) => m.ruleId?.startsWith('jsx-a11y/'))
    .map((m) => ({ ruleId: m.ruleId, line: m.line, message: m.message }));

  const pkg = JSON.parse(fs.readFileSync(path.join(abs, 'package.json'), 'utf8'));
  const tsPkg = JSON.parse(fs.readFileSync(path.join(abs, 'node_modules/typescript/package.json'), 'utf8'));
  const eslintPkg = JSON.parse(fs.readFileSync(path.join(abs, 'node_modules/eslint/package.json'), 'utf8'));
  const stylelintPkg = JSON.parse(fs.readFileSync(path.join(abs, 'node_modules/stylelint/package.json'), 'utf8'));

  return {
    sandbox: path.basename(abs),
    versions: {
      uikit: pkg.dependencies['@gravity-ui/uikit'],
      typescript: tsPkg.version,
      eslint: eslintPkg.version,
      eslintConfig: pkg.devDependencies['@gravity-ui/eslint-config'],
      stylelint: stylelintPkg.version,
      stylelintConfig: pkg.devDependencies['@gravity-ui/stylelint-config'],
    },
    tsc: {
      validFixturePass: tscValid.status === 0,
      validFixtureOutput: tscValid.stdout || tscValid.stderr || null,
      violationsFixtureExitCode: tscAll.status,
      caughtUndeclaredCardProp: /nonExistentCardProp/.test(tscAll.stdout + tscAll.stderr),
      caughtInvalidButtonEnum: /invalid-view/.test(tscAll.stdout + tscAll.stderr),
      caughtPolymorphicButtonExtraProp: /nonExistentProp/.test(tscAll.stdout + tscAll.stderr),
      violationsOutput: (tscAll.stdout || tscAll.stderr).split('\n').slice(0, 15),
    },
    eslint: {
      validFixture: parseEslint(eslintValid),
      violationsFixture: eslintViolParsed,
      deprecatedCaught,
      a11yCaught,
    },
    stylelint: {
      validFixture: parseStylelint(stylelintValid),
      violationsFixture: parseStylelint(stylelintViolations),
    },
  };
}

function checkTs6Interop() {
  const tcTsPath = path.resolve('spikes/phase-0/truecanvas-vite/node_modules/truecanvas/node_modules/typescript');
  const tcTsBin = path.join(tcTsPath, 'bin', 'tsc');
  const eslintCfgPkg = JSON.parse(
    fs.readFileSync(path.resolve('spikes/phase-0/gravity-v8/node_modules/@gravity-ui/eslint-config/package.json'), 'utf8'),
  );
  const tsEstreePkg = JSON.parse(
    fs.readFileSync(
      path.resolve('spikes/phase-0/gravity-v8/node_modules/@typescript-eslint/typescript-estree/package.json'),
      'utf8',
    ),
  );
  const ts6Version = fs.existsSync(path.join(tcTsPath, 'package.json'))
    ? JSON.parse(fs.readFileSync(path.join(tcTsPath, 'package.json'), 'utf8')).version
    : null;

  // Test running tsc@6.0.3 directly against gravity-v8 ValidFixture
  let tsc6ValidPass = false;
  let tsc6Output = null;
  if (ts6Version && fs.existsSync(tcTsBin)) {
    const absV8 = path.resolve('spikes/phase-0/gravity-v8');
    const validTsconfig = path.join(absV8, 'tsconfig.ts6check.json');
    fs.writeFileSync(
      validTsconfig,
      JSON.stringify({ extends: './tsconfig.json', include: ['src/ValidFixture.tsx'] }, null, 2),
    );
    const res = runCmd(process.execPath, [tcTsBin, '-p', 'tsconfig.ts6check.json', '--noEmit'], absV8);
    fs.unlinkSync(validTsconfig);
    tsc6ValidPass = res.status === 0;
    tsc6Output = res.stdout || res.stderr || null;
  }

  return {
    truecanvasInstalledTypescript: ts6Version,
    gravityEslintConfigTypescriptPeer: eslintCfgPkg.peerDependencies?.typescript ?? null,
    tsEstreeVersion: tsEstreePkg.version,
    tsEstreeTypescriptPeer: tsEstreePkg.peerDependencies?.typescript ?? null,
    ts6WithinGravityEslintPeerBound: Boolean(ts6Version && ts6Version.startsWith('6.0.')),
    tsc6ValidFixturePass: tsc6ValidPass,
    tsc6Output,
    note:
      'truecanvas@0.7.2 pins typescript ^6.0.3 (nested when root uses TS 5.x). @gravity-ui/eslint-config@4.3.2 and @typescript-eslint@8.74.0 declare >=4.8.4 <6.1.0, so TS 6.0.x satisfies the peer bound; TS 6.1+ would exceed it.',
  };
}

const v7 = runSandbox('spikes/phase-0/gravity-v7');
const v8 = runSandbox('spikes/phase-0/gravity-v8');
const ts6Interop = checkTs6Interop();

const report = {
  schemaVersion: '1.0.0',
  probe: 'base-tools-and-fixtures',
  generatedAt: new Date().toISOString(),
  sandboxes: { v7, v8 },
  subpathFindings: {
    v7UikitLegacy: 'Exported symbols include Breadcrumbs, Popover, Tabs; @deprecated JSDoc caught by @typescript-eslint/no-deprecated.',
    v8UikitLegacy:
      'Exported symbols include Table, List, Menu (@deprecated JSDoc caught) AND DropdownMenu, MenuItem, TableSortIndicator (NO @deprecated JSDoc — missed by no-deprecated alone, requires subpath ban).',
    dynamicFormsDeprecated:
      '@gravity-ui/dynamic-forms/deprecated exports 24 components with NO @deprecated JSDoc — missed by no-deprecated alone, requires subpath ban.',
    chartsMigrationV1:
      '@gravity-ui/charts/migration/v1 exports inspectChartDataV1/migrateChartDataV1 with NO @deprecated JSDoc — missed by no-deprecated alone, requires subpath ban.',
    markdownEditorInternal:
      '@gravity-ui/markdown-editor/_/* resolves internal build/esm/* modules (e.g. /_/classname) with NO @deprecated JSDoc — requires internal subpath ban.',
  },
  ts6Interop,
};

const outPath = path.resolve('spikes/phase-0/outputs/base-tools-verification.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(`Wrote ${outPath}`);
console.log(
  JSON.stringify(
    {
      v7Summary: {
        tscValid: v7.tsc.validFixturePass,
        tscCaughtUndeclaredCardProp: v7.tsc.caughtUndeclaredCardProp,
        tscCaughtInvalidButtonEnum: v7.tsc.caughtInvalidButtonEnum,
        tscCaughtPolymorphicButtonExtraProp: v7.tsc.caughtPolymorphicButtonExtraProp,
        eslintValidMsgs: v7.eslint.validFixture.messageCount,
        eslintDeprecatedCaught: v7.eslint.deprecatedCaught,
        eslintA11yCaught: v7.eslint.a11yCaught,
        stylelintValidWarns: v7.stylelint.validFixture.warningCount,
        stylelintViolWarns: v7.stylelint.violationsFixture.warnings,
      },
      v8Summary: {
        tscValid: v8.tsc.validFixturePass,
        tscCaughtUndeclaredCardProp: v8.tsc.caughtUndeclaredCardProp,
        tscCaughtInvalidButtonEnum: v8.tsc.caughtInvalidButtonEnum,
        tscCaughtPolymorphicButtonExtraProp: v8.tsc.caughtPolymorphicButtonExtraProp,
        eslintValidMsgs: v8.eslint.validFixture.messageCount,
        eslintDeprecatedCaught: v8.eslint.deprecatedCaught,
        eslintA11yCaught: v8.eslint.a11yCaught,
        stylelintValidWarns: v8.stylelint.validFixture.warningCount,
        stylelintViolWarns: v8.stylelint.violationsFixture.warnings,
      },
      ts6Interop,
    },
    null,
    2,
  ),
);
