#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const checks = [];

function check(name, fn) {
  try {
    fn();
    checks.push({ name, pass: true });
  } catch (err) {
    checks.push({ name, pass: false, error: err.message });
  }
}

function readJson(rel) {
  const abs = path.join(root, rel);
  assert.ok(fs.existsSync(abs), `Missing JSON file: ${rel}`);
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

function checkFileNonEmpty(rel) {
  const abs = path.join(root, rel);
  assert.ok(fs.existsSync(abs), `Missing file: ${rel}`);
  assert.ok(fs.statSync(abs).size > 200, `File unexpectedly small: ${rel}`);
}

// Track A checks
check('Track A: registry-gravity-v7.json schema & cache verification', () => {
  const d = readJson('spikes/phase-0/outputs/registry-gravity-v7.json');
  assert.equal(d.schemaVersion, '1.0.0');
  assert.equal(d.summary.uikitVersion, '7.51.1');
  assert.ok(d.summary.uiKitCount >= 6);
  assert.ok(d.excludedPackages.some((p) => p.name === '@gravity-ui/eslint-config'));
  assert.ok(d.excludedPackages.some((p) => p.name === '@gravity-ui/uikit-themer'));
  assert.equal(d.cacheVerification.run1CacheHit, false);
  assert.equal(d.cacheVerification.run2CacheHit, true);
  assert.equal(d.cacheVerification.run3CacheHitAfterLockfileChange, false);
  assert.equal(d.cacheVerification.deterministicAcrossRuns, true);
});

check('Track A: registry-gravity-v8.json schema, fallback kits, subpaths & icon metadata', () => {
  const d = readJson('spikes/phase-0/outputs/registry-gravity-v8.json');
  assert.equal(d.schemaVersion, '1.0.0');
  assert.equal(d.summary.uikitVersion, '8.3.0');
  assert.ok(d.summary.fallbackKits.includes('@gravity-ui/navigation'));
  assert.ok(d.summary.fallbackKits.includes('@gravity-ui/illustrations'));
  assert.ok(d.uiKits['@gravity-ui/illustrations'].subpaths['.'].componentCount >= 20);
  assert.ok(d.uiKits['@gravity-ui/icons'].iconsMetadata.iconCount >= 800);
  assert.ok(d.uiKits['@gravity-ui/normalized-list'].subpaths['./uikit'].componentCount > 0);
  assert.ok(d.uiKits['@gravity-ui/navigation'].css.internalClassPrefixes.some((p) => p.prefix === '.gn-*'));
  assert.ok(d.uiKits['@gravity-ui/aikit'].css.internalClassPrefixes.some((p) => p.prefix === '.g-aikit-*'));
  assert.ok(d.uiKits['@gravity-ui/page-constructor'].css.internalClassPrefixes.some((p) => p.prefix === '.pc-*'));
  assert.equal(d.cacheVerification.run2CacheHit, true);
  assert.equal(d.cacheVerification.deterministicAcrossRuns, true);
});

function parseSemverTuple(v) {
  const m = String(v).trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

function cmpTuple(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function semverSatisfies(versionStr, rangeStr) {
  if (!rangeStr) return true;
  const ver = parseSemverTuple(versionStr);
  if (!ver) return false;
  return String(rangeStr)
    .split('||')
    .some((branch) => {
      const cleaned = branch.trim();
      if (!cleaned) return false;
      if (cleaned.includes(' - ')) {
        const [lo, hi] = cleaned.split(' - ').map((s) => parseSemverTuple(s));
        return Boolean(lo && hi && cmpTuple(ver, lo) >= 0 && cmpTuple(ver, hi) <= 0);
      }
      const tokens = cleaned
        .replace(/([<>]=?|~|\^)\s+/g, '$1')
        .split(/\s+/)
        .filter(Boolean);
      return tokens.every((tok) => {
        if (tok === '*' || tok === 'x') return true;
        if (tok.startsWith('>=')) return cmpTuple(ver, parseSemverTuple(tok.slice(2))) >= 0;
        if (tok.startsWith('<=')) return cmpTuple(ver, parseSemverTuple(tok.slice(2))) <= 0;
        if (tok.startsWith('>')) return cmpTuple(ver, parseSemverTuple(tok.slice(1))) > 0;
        if (tok.startsWith('<')) return cmpTuple(ver, parseSemverTuple(tok.slice(1))) < 0;
        if (tok.startsWith('^')) {
          const base = parseSemverTuple(tok.slice(1));
          if (!base) return false;
          const upper =
            base[0] > 0
              ? [base[0] + 1, 0, 0]
              : base[1] > 0
                ? [0, base[1] + 1, 0]
                : [0, 0, base[2] + 1];
          return cmpTuple(ver, base) >= 0 && cmpTuple(ver, upper) < 0;
        }
        if (tok.startsWith('~')) {
          const base = parseSemverTuple(tok.slice(1));
          if (!base) return false;
          return cmpTuple(ver, base) >= 0 && cmpTuple(ver, [base[0], base[1] + 1, 0]) < 0;
        }
        const exact = parseSemverTuple(tok);
        return Boolean(exact && cmpTuple(ver, exact) === 0);
      });
    });
}

check('Track A: peer-compatibility-23-kits.json flags v7-only and React 18-capped kits', () => {
  const d = readJson('spikes/phase-0/outputs/peer-compatibility-23-kits.json');
  assert.equal(d.schemaVersion, '1.0.0');
  assert.equal(d.summary.totalKits, 23);
  assert.equal(d.kits.length, 23);

  const targetUikit = d.summary.targetUikit;
  const targetReact = d.summary.targetReact;
  assert.ok(parseSemverTuple(targetUikit), `Invalid targetUikit: ${targetUikit}`);
  assert.ok(parseSemverTuple(targetReact), `Invalid targetReact: ${targetReact}`);

  // Independently verify each kit's compatibility flags against its recorded peer ranges
  for (const k of d.kits) {
    assert.ok(parseSemverTuple(k.latestVersion), `Invalid latestVersion for ${k.name}`);
    const expectedUikitV8 =
      k.name === '@gravity-ui/uikit'
        ? parseSemverTuple(k.latestVersion)?.[0] === 8
        : semverSatisfies(targetUikit, k.uikitPeer);
    const expectedReact19 = semverSatisfies(targetReact, k.reactPeer);
    assert.equal(
      k.uikitV8Compatible,
      expectedUikitV8,
      `${k.name}: uikitV8Compatible mismatch for peer "${k.uikitPeer}"`,
    );
    assert.equal(
      k.react19Compatible,
      expectedReact19,
      `${k.name}: react19Compatible mismatch for peer "${k.reactPeer}"`,
    );
    assert.equal(
      k.truecanvasEligible,
      expectedUikitV8 && expectedReact19,
      `${k.name}: truecanvasEligible mismatch`,
    );
  }

  const expectedV7Only = d.kits
    .filter((k) => !k.uikitV8Compatible)
    .map((k) => k.name)
    .sort();
  const actualV7Only = d.summary.v7OnlyKits.map((k) => k.name).sort();
  assert.deepEqual(actualV7Only, expectedV7Only, 'v7OnlyKits summary diverged from kit classifications');
  const expectedR18 = d.kits
    .filter((k) => !k.react19Compatible)
    .map((k) => k.name)
    .sort();
  const actualR18 = d.summary.react18CappedKits.map((k) => k.name).sort();
  assert.deepEqual(actualR18, expectedR18, 'react18CappedKits summary diverged from kit classifications');
  const expectedReady = d.kits
    .filter((k) => k.truecanvasEligible)
    .map((k) => k.name)
    .sort();
  const actualReady = [...d.summary.v8AndReact19Ready].sort();
  assert.deepEqual(actualReady, expectedReady, 'v8AndReact19Ready summary diverged from kit classifications');
  const expectedNoExports = d.kits
    .filter((k) => !k.hasExportsField)
    .map((k) => k.name)
    .sort();
  const actualNoExports = [...d.summary.missingExportsFieldKits].sort();
  assert.deepEqual(
    actualNoExports,
    expectedNoExports,
    'missingExportsFieldKits summary diverged from kit classifications',
  );
});

check('Track A: css-vars classification (v7 & v8) separates public, private, --_*, and component/kit vars', () => {
  for (const rel of ['spikes/phase-0/outputs/css-vars-gravity-v7.json', 'spikes/phase-0/outputs/css-vars-gravity-v8.json']) {
    const d = readJson(rel);
    assert.equal(d.schemaVersion, '1.0.0');
    assert.ok(d.summary.publicSemanticTokensCount > 200);
    assert.ok(d.summary.privatePaletteTokensCount > 200);
    assert.ok(d.summary.internalCalculationVarsCount > 100);
    assert.ok(d.summary.uikitComponentVarsCount > 20);
    assert.ok(d.summary.companionKitVarsCount > 100);
    assert.equal(d.summary.legacyOrOtherVarsCount, 0);
  }
});

check('Track A: base-tools-verification.json confirms tsc, eslint/a11y/no-deprecated, stylelint & TS 6.0 interop', () => {
  const d = readJson('spikes/phase-0/outputs/base-tools-verification.json');
  assert.equal(d.schemaVersion, '1.0.0');
  for (const key of ['v7', 'v8']) {
    const sb = d.sandboxes[key];
    assert.equal(sb.tsc.validFixturePass, true, `${key} valid tsc failed`);
    assert.equal(sb.tsc.caughtUndeclaredCardProp, true, `${key} tsc missed undeclared Card prop`);
    assert.equal(sb.tsc.caughtInvalidButtonEnum, true, `${key} tsc missed invalid Button view`);
    assert.equal(sb.eslint.validFixture.messageCount, 0, `${key} valid eslint had messages`);
    assert.ok(sb.eslint.deprecatedCaught.length >= 2, `${key} no-deprecated missed symbols`);
    assert.ok(sb.eslint.a11yCaught.length >= 1, `${key} a11y missed alt-text`);
    assert.equal(sb.stylelint.validFixture.warningCount, 0, `${key} valid stylelint failed`);
    assert.ok(sb.stylelint.violationsFixture.warningCount >= 2, `${key} stylelint missed violations`);
  }
  assert.equal(d.ts6Interop.truecanvasInstalledTypescript, '6.0.3');
  assert.equal(d.ts6Interop.ts6WithinGravityEslintPeerBound, true);
  assert.equal(d.ts6Interop.tsc6ValidFixturePass, true);
});

// Track B checks
check('Track B: spike-a-catalog.json confirms multi-kit & subpath libraries discovery', () => {
  const d = readJson('spikes/phase-0/outputs/spike-a-catalog.json');
  assert.equal(d.schemaVersion, '1.0.0');
  assert.equal(d.truecanvasVersion, '0.7.2');
  assert.equal(d.verdict.uikitPass, true);
  assert.equal(d.verdict.companionRootKitsPass, true);
  assert.equal(d.verdict.subpathSpecifiersPass['@gravity-ui/normalized-list/uikit'], true);
  assert.equal(d.verdict.subpathSpecifiersPass['@gravity-ui/aikit/atoms'], true);
  assert.equal(d.verdict.uikitUnionPropsPopulated, true);
});

check('Track B: spike-b-tokens.json confirms 40-file reach and resolved light/dark swatches', () => {
  const d = readJson('spikes/phase-0/outputs/spike-b-tokens.json');
  assert.equal(d.schemaVersion, '1.0.0');
  assert.equal(d.verdict.discoveredWithin40FileLimit, true);
  assert.equal(d.verdict.mcpGetDesignTokensReturnsGravityTokens, true);
  assert.equal(d.verdict.allColorSwatchesResolvedLightAndDark, true);
  assert.equal(d.verdict.customRadiusShadowTextFontPickersPopulated, true);
});

check('Track B: spike-c-provider.json & Chromium screenshots verify provider paths', () => {
  const d = readJson('spikes/phase-0/outputs/spike-c-provider.json');
  assert.equal(d.schemaVersion, '1.0.0');
  assert.equal(d.verdict.forkFreePathExists, true);
  assert.equal(d.verdict.nextRootLayout.frameLightStyled, true);
  assert.equal(d.verdict.nextRootLayout.frameDarkStyled, true);
  assert.equal(d.verdict.nextRootLayout.assetsPreviewLightStyled, true);
  assert.equal(d.verdict.vitePerFrameWrapper.frameLightStyled, true);
  assert.equal(d.verdict.vitePerFrameWrapper.frameDarkStyled, true);
  for (const fw of ['next', 'vite']) {
    for (const chk of Object.values(d.sandboxes[fw].checks)) {
      assert.ok(fs.existsSync(path.join(root, chk.screenshot)), `Missing screenshot: ${chk.screenshot}`);
    }
  }
});

check('Track B: spike-d-rollback.json proves undo hazard, real-editor 3-way merge, and fail-closed conflicts', () => {
  const d = readJson('spikes/phase-0/outputs/spike-d-rollback.json');
  assert.equal(d.schemaVersion, '1.0.0');
  assert.equal(d.verdict.truecanvasUndoDestroysInterveningHumanEdit, true);
  assert.equal(d.verdict.nonOverlappingThreeWayMergePreservesRealEditorHumanEdit, true);
  assert.equal(d.verdict.adjacentLineConflictFailsClosedPreservingHumanEdit, true);
  assert.equal(d.verdict.sameNodeOverlapConflictFailsClosedPreservingHumanEdit, true);
});

check('Track B: spike-e-gaps.json & truecanvas-0.7.2-tools.json capture canonical MCP tools & Gaps 1-5', () => {
  const tools = readJson('spikes/phase-0/truecanvas-0.7.2-tools.json');
  const gaps = readJson('spikes/phase-0/outputs/spike-e-gaps.json');
  assert.equal(tools.version, '0.7.2');
  assert.equal(tools.toolCount, tools.toolNames.length);
  assert.ok(tools.toolCount >= 40);
  assert.ok(tools.toolNames.includes('install_library'));
  assert.ok(tools.toolNames.includes('add_shadcn_components'));
  assert.equal(gaps.gaps.gap1_install_library.presentInMcp, true);
  assert.equal(gaps.gaps.gap2_add_shadcn_components.presentInMcp, true);
  assert.equal(gaps.gaps.gap3_basics_panel_raw_html.presentInEditorBundle, true);
  assert.equal(gaps.gaps.gap4_starter_canvas_inline_styles.presentInPackage, true);
  assert.equal(gaps.gaps.gap5_eslint_disable_generated_routeDir.presentInCanvasesTsx, true);
});

// Findings & ADRs checks
check('Docs: phase-0-findings.md and all 7 ADRs exist and are complete', () => {
  checkFileNonEmpty('docs/phase-0-findings.md');
  const adrs = [
    'docs/adr/0001-registry-extraction-contract.md',
    'docs/adr/0002-css-variable-classification.md',
    'docs/adr/0003-waiver-ux.md',
    'docs/adr/0004-native-table-policy.md',
    'docs/adr/0005-repo-packaging-layout.md',
    'docs/adr/0006-truecanvas-go-nogo-and-provider.md',
    'docs/adr/0007-multi-kit-ecosystem-and-compat.md',
  ];
  for (const adr of adrs) checkFileNonEmpty(adr);
});

const failed = checks.filter((c) => !c.pass);
console.log(JSON.stringify({ total: checks.length, passed: checks.length - failed.length, failed: failed.length, checks }, null, 2));
if (failed.length > 0) {
  process.exit(1);
}
