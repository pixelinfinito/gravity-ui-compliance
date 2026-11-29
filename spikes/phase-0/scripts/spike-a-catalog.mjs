#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function loadTruecanvasCore(sandboxDir) {
  const corePath = path.resolve(sandboxDir, 'node_modules/truecanvas/dist/core/index.js');
  return import(pathToFileURL(corePath).href);
}

async function probeLibraries(sandboxDir, librariesToTest) {
  const abs = path.resolve(sandboxDir);
  const { Catalog, loadConfig } = await loadTruecanvasCore(abs);
  const config = loadConfig(abs);

  const perLibrary = {};
  for (const lib of librariesToTest) {
    const start = Date.now();
    try {
      const cat = new Catalog(abs, [], [lib]);
      const specs = await cat.load();
      const elapsedMs = Date.now() - start;
      const buttonSpec = specs.find((s) => s.name === 'Button');
      const sampleWithUnion = specs.find((s) =>
        s.props.some((p) => (p.name === 'view' || p.name === 'size') && p.type === 'enum'),
      );
      const unionControls = {};
      for (const target of [buttonSpec, sampleWithUnion].filter(Boolean)) {
        unionControls[target.name] = target.props
          .filter((p) => ['view', 'size', 'theme', 'pin', 'width'].includes(p.name))
          .map((p) => ({
            name: p.name,
            type: p.type,
            options: p.options ?? null,
            typeText: p.typeText,
          }));
      }

      perLibrary[lib] = {
        pass: specs.length > 0,
        elapsedMs,
        componentCount: specs.length,
        components: specs.map((s) => s.name),
        hasViewOrSizeEnumControls: specs.some((s) =>
          s.props.some((p) => (p.name === 'view' || p.name === 'size') && p.type === 'enum' && (p.options?.length ?? 0) > 0),
        ),
        unionPropSamples: unionControls,
        error: null,
      };
    } catch (err) {
      perLibrary[lib] = {
        pass: false,
        elapsedMs: Date.now() - start,
        componentCount: 0,
        components: [],
        hasViewOrSizeEnumControls: false,
        unionPropSamples: {},
        error: err.message,
      };
    }
  }

  // Also test combined config.libraries from truecanvas.config.json
  const startCombined = Date.now();
  const combinedCat = new Catalog(abs, config.components, config.libraries);
  const combinedSpecs = await combinedCat.load();
  const combinedByLib = {};
  for (const s of combinedSpecs) {
    const key = s.library ?? '(project)';
    if (!combinedByLib[key]) combinedByLib[key] = [];
    combinedByLib[key].push(s.name);
  }

  // Specifically inspect @gravity-ui/uikit Button, Card, Text, Alert, TextInput prop controls
  const uikitInspectorDetails = {};
  for (const name of ['Button', 'Card', 'Text', 'Alert', 'TextInput', 'Label', 'Select']) {
    const s = combinedSpecs.find((c) => c.library === '@gravity-ui/uikit' && c.name === name);
    if (s) {
      uikitInspectorDetails[name] = {
        acceptsClassName: s.acceptsClassName,
        acceptsChildren: s.acceptsChildren,
        propCount: s.props.length,
        enumProps: s.props
          .filter((p) => p.type === 'enum')
          .map((p) => ({ name: p.name, options: p.options })),
        viewProp: s.props.find((p) => p.name === 'view') ?? null,
        sizeProp: s.props.find((p) => p.name === 'size') ?? null,
      };
    }
  }

  return {
    sandbox: path.basename(abs),
    configuredLibraries: config.libraries,
    perLibrary,
    combined: {
      elapsedMs: Date.now() - startCombined,
      totalComponents: combinedSpecs.length,
      countsByLibrary: Object.fromEntries(
        Object.entries(combinedByLib).map(([k, v]) => [k, v.length]),
      ),
    },
    uikitInspectorDetails,
  };
}

async function main() {
  const nextLibraries = [
    '@gravity-ui/uikit',
    '@gravity-ui/navigation',
    '@gravity-ui/components',
    '@gravity-ui/date-components',
    '@gravity-ui/aikit',
    '@gravity-ui/normalized-list/uikit',
    '@gravity-ui/aikit/atoms',
  ];
  const nextResult = await probeLibraries('spikes/phase-0/truecanvas-next', nextLibraries);
  const viteResult = await probeLibraries('spikes/phase-0/truecanvas-vite', ['@gravity-ui/uikit']);

  const report = {
    schemaVersion: '1.0.0',
    spike: 'spike-a-catalog-libraries',
    truecanvasVersion: '0.7.2',
    generatedAt: new Date().toISOString(),
    verdict: {
      uikitPass: nextResult.perLibrary['@gravity-ui/uikit'].pass && viteResult.perLibrary['@gravity-ui/uikit'].pass,
      companionRootKitsPass: ['@gravity-ui/navigation', '@gravity-ui/components', '@gravity-ui/date-components', '@gravity-ui/aikit'].every(
        (k) => nextResult.perLibrary[k].pass,
      ),
      subpathSpecifiersPass: Object.fromEntries(
        ['@gravity-ui/normalized-list/uikit', '@gravity-ui/aikit/atoms'].map((k) => [
          k,
          nextResult.perLibrary[k].pass,
        ]),
      ),
      uikitUnionPropsPopulated: nextResult.perLibrary['@gravity-ui/uikit'].hasViewOrSizeEnumControls,
    },
    sandboxes: {
      next: nextResult,
      vite: viteResult,
    },
  };

  const outPath = path.resolve('spikes/phase-0/outputs/spike-a-catalog.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${outPath}`);
  console.log(
    JSON.stringify(
      {
        verdict: report.verdict,
        nextPerLibSummary: Object.fromEntries(
          Object.entries(nextResult.perLibrary).map(([k, v]) => [
            k,
            { pass: v.pass, count: v.componentCount, hasEnum: v.hasViewOrSizeEnumControls, error: v.error },
          ]),
        ),
        uikitInspectorDetails: nextResult.uikitInspectorDetails,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
