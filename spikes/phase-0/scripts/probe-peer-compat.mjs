#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';

const UI_KITS = [
  '@gravity-ui/uikit',
  '@gravity-ui/components',
  '@gravity-ui/navigation',
  '@gravity-ui/table',
  '@gravity-ui/date-components',
  '@gravity-ui/icons',
  '@gravity-ui/illustrations',
  '@gravity-ui/charts',
  '@gravity-ui/chartkit',
  '@gravity-ui/yagr',
  '@gravity-ui/dashkit',
  '@gravity-ui/aikit',
  '@gravity-ui/markdown-editor',
  '@gravity-ui/page-constructor',
  '@gravity-ui/blog-constructor',
  '@gravity-ui/dynamic-forms',
  '@gravity-ui/dialog-fields',
  '@gravity-ui/graph',
  '@gravity-ui/timeline',
  '@gravity-ui/normalized-list',
  '@gravity-ui/onboarding',
  '@gravity-ui/querieskit',
  '@gravity-ui/react-data-table',
];

const TARGET_UIKIT = '8.3.0';
const TARGET_REACT = '19.1.0';

function parseSemver(v) {
  const m = String(v).trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

function cmp(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function satisfiesComparator(ver, token) {
  token = token.trim();
  if (!token || token === '*' || token === 'x') return true;
  if (token.startsWith('>=')) return cmp(ver, parseSemver(token.slice(2))) >= 0;
  if (token.startsWith('<=')) return cmp(ver, parseSemver(token.slice(2))) <= 0;
  if (token.startsWith('>')) return cmp(ver, parseSemver(token.slice(1))) > 0;
  if (token.startsWith('<')) return cmp(ver, parseSemver(token.slice(1))) < 0;
  if (token.startsWith('^')) {
    const base = parseSemver(token.slice(1));
    if (!base) return false;
    const upper =
      base[0] > 0
        ? [base[0] + 1, 0, 0]
        : base[1] > 0
          ? [0, base[1] + 1, 0]
          : [0, 0, base[2] + 1];
    return cmp(ver, base) >= 0 && cmp(ver, upper) < 0;
  }
  if (token.startsWith('~')) {
    const base = parseSemver(token.slice(1));
    if (!base) return false;
    const upper = [base[0], base[1] + 1, 0];
    return cmp(ver, base) >= 0 && cmp(ver, upper) < 0;
  }
  const exact = parseSemver(token);
  if (!exact) return false;
  return cmp(ver, exact) === 0;
}

function satisfies(versionStr, rangeStr) {
  if (!rangeStr) return true;
  const ver = parseSemver(versionStr);
  if (!ver) return false;
  const orBranches = String(rangeStr).split('||');
  return orBranches.some((branch) => {
    const cleaned = branch.trim();
    if (!cleaned) return false;
    // Handle hyphen ranges like "18.0.0 - 19.0.0"
    if (cleaned.includes(' - ')) {
      const [lo, hi] = cleaned.split(' - ').map((s) => parseSemver(s));
      return lo && hi && cmp(ver, lo) >= 0 && cmp(ver, hi) <= 0;
    }
    const tokens = cleaned
      .replace(/([<>]=?|~|\^)\s+/g, '$1')
      .split(/\s+/)
      .filter(Boolean);
    return tokens.every((tok) => satisfiesComparator(ver, tok));
  });
}

async function fetchLatestManifest(pkgName) {
  const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkgName)}/latest`);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${pkgName}: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

async function main() {
  const manifests = await Promise.all(
    UI_KITS.map(async (name) => {
      const m = await fetchLatestManifest(name);
      return m;
    }),
  );

  const kits = manifests.map((m) => {
    const peers = m.peerDependencies ?? {};
    const peerMeta = m.peerDependenciesMeta ?? {};
    const uikitRange = m.name === '@gravity-ui/uikit' ? `${m.version} (self)` : (peers['@gravity-ui/uikit'] ?? null);
    const reactRange = peers.react ?? null;
    const uikitOptional = Boolean(peerMeta['@gravity-ui/uikit']?.optional);
    const reactOptional = Boolean(peerMeta.react?.optional);

    const uikitV8Compatible =
      m.name === '@gravity-ui/uikit'
        ? parseSemver(m.version)?.[0] === 8
        : uikitRange
          ? satisfies(TARGET_UIKIT, uikitRange)
          : true;
    const uikitV7Compatible =
      m.name === '@gravity-ui/uikit'
        ? true
        : uikitRange
          ? satisfies('7.51.1', uikitRange)
          : true;
    const react19Compatible = reactRange ? satisfies(TARGET_REACT, reactRange) : true;
    const react18Compatible = reactRange ? satisfies('18.3.1', reactRange) : true;

    const blockers = [];
    if (!uikitV8Compatible) {
      blockers.push(`uikit-v7-only (peer: ${uikitRange})`);
    }
    if (!react19Compatible) {
      blockers.push(`react-capped-below-19 (peer: ${reactRange})`);
    }

    let status = 'v8-and-react19-ready';
    if (!uikitV8Compatible && !react19Compatible) {
      status = 'v7-only-and-react-capped';
    } else if (!uikitV8Compatible) {
      status = 'v7-only';
    } else if (!react19Compatible) {
      status = 'react-18-capped';
    } else if (!uikitRange && !reactRange) {
      status = 'peer-independent';
    }

    const exportsKeys =
      m.exports && typeof m.exports === 'object' ? Object.keys(m.exports) : null;

    return {
      name: m.name,
      latestVersion: m.version,
      hasExportsField: Boolean(m.exports),
      exportsKeys,
      main: m.main ?? null,
      types: m.types ?? m.typings ?? null,
      peerDependencies: peers,
      uikitPeer: uikitRange,
      uikitOptional,
      reactPeer: reactRange,
      reactOptional,
      uikitV8Compatible,
      uikitV7Compatible,
      react19Compatible,
      react18Compatible,
      truecanvasEligible: uikitV8Compatible && react19Compatible,
      status,
      blockers,
    };
  });

  // Detect cross-kit non-optional peer conflicts among v8/React 19 eligible kits
  const peerUsage = new Map();
  for (const k of kits) {
    for (const [dep, range] of Object.entries(k.peerDependencies)) {
      if (dep === 'react' || dep === 'react-dom' || dep === '@types/react' || dep === '@gravity-ui/uikit') continue;
      if (!peerUsage.has(dep)) peerUsage.set(dep, []);
      peerUsage.get(dep).push({ kit: k.name, version: k.latestVersion, range });
    }
  }
  const sharedPeerAudit = {};
  for (const [dep, entries] of peerUsage.entries()) {
    if (entries.length > 1) {
      sharedPeerAudit[dep] = entries;
    }
  }

  const summary = {
    totalKits: kits.length,
    targetUikit: TARGET_UIKIT,
    targetReact: TARGET_REACT,
    v8AndReact19Ready: kits.filter((k) => k.truecanvasEligible).map((k) => k.name),
    v7OnlyKits: kits.filter((k) => !k.uikitV8Compatible).map((k) => ({ name: k.name, version: k.latestVersion, uikitPeer: k.uikitPeer })),
    react18CappedKits: kits.filter((k) => !k.react19Compatible).map((k) => ({ name: k.name, version: k.latestVersion, reactPeer: k.reactPeer })),
    missingExportsFieldKits: kits.filter((k) => !k.hasExportsField).map((k) => k.name),
  };

  const report = {
    schemaVersion: '1.0.0',
    probe: 'peer-compatibility-23-kits',
    generatedAt: new Date().toISOString(),
    summary,
    sharedPeerAudit,
    kits,
  };

  const outPath = path.resolve(process.cwd(), 'spikes/phase-0/outputs/peer-compatibility-23-kits.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log(`Wrote ${outPath}`);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
